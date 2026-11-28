// W3 · HTTP server v2: trust boundary, cookies, static UI shell and the
// default-deny router that enforces the access rules from
// docs/design/01-architecture.md §1.1.1 items 2 and 4.
//
// The server always listens on 127.0.0.1 (the public door is Tailscale /
// Cloudflare in front of it), streams request bodies with hard size limits,
// and refuses every API call that is not listed in the route table.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { promises as fs, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_BIND_HOST, SettingsCorruptError, SetupConflictError, type RemoteAccessSettings } from './types';
import type { Store } from './store';
import { InMemoryAuthRateLimiter, type AuthRateLimiter } from './rate-limit';
import { defaultCliRunner, type CliRunner } from './adapters/orca-cli';
import {
  API_ROUTES,
  InvalidJsonError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  hasRequestBody,
  isJsonContentType,
  matchApiRoute,
  sendJson,
  type ApiAuth,
  type ApiRouteContext,
} from './routes';

export interface ServerV2Options {
  /** Absolute or relative path to the static UI shell. Defaults to `public/`. */
  publicDir?: string;
  /** Injectable for tests; one shared limiter protects login + pairing redeem. */
  rateLimiter?: AuthRateLimiter;
  /** Injectable so tests never spawn Tailscale/Cloudflare/Orca commands. */
  cliRunner?: CliRunner;
  /** Injectable clock for the rate limiter and pairing codes. */
  now?: () => number;
  /** Injectable progressive-delay timer (design §3.5 W3) so tests never sleep. */
  delayFn?: (ms: number) => Promise<void>;
  /** Backwards-compatible alias for `delayFn`. */
  delay?: (ms: number) => Promise<void>;
  /** Fallback listener port when the socket has not bound one yet (tests). */
  listenPort?: number;
}

const UNAUTHENTICATED: ApiAuth = { authenticated: false, token: null, method: null, deviceId: null };

export function isLoopbackAddress(address: string | undefined | null): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'forwarded',
  'tailscale-user-login',
  'tailscale-funnel-request',
  'cf-connecting-ip',
  'cf-ray',
  'cf-access-jwt-assertion',
] as const;

export function hasProxyHeaders(req: IncomingMessage): boolean {
  return PROXY_HEADERS.some((name) => req.headers[name] !== undefined);
}

const BAD_HOST_CHARS = /[\s@/\\?#\u0000-\u001f\u007f]/;

function isValidHostHeader(raw: string | string[] | undefined): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 255) return false;
  return !BAD_HOST_CHARS.test(trimmed) && !trimmed.includes(',');
}

/** Host values that denote the real PC for the port the server actually bound. */
export function isAllowedLoopbackHost(host: string | string[] | undefined, listenPort: number): boolean {
  if (typeof host !== 'string') return false;
  const normalized = host.trim().toLowerCase();
  if (!normalized) return false;
  const allowed = [
    `127.0.0.1:${listenPort}`,
    `localhost:${listenPort}`,
    `[::1]:${listenPort}`,
  ];
  if (listenPort === 80) allowed.push('127.0.0.1', 'localhost', '[::1]');
  return allowed.includes(normalized);
}

/** IPv4 / IPv6 only; `::ffff:` mapped IPv4 is folded back to plain IPv4. */
export function normalizeClientIp(raw: string): string | null {
  const candidate = String(raw ?? '').trim().toLowerCase().replace(/^::ffff:/, '');
  if (!candidate) return null;
  return isIP(candidate) === 0 ? null : candidate;
}

/** Last X-Forwarded-For hop only — the one appended by the local proxy. */
export function rightmostXffIp(req: IncomingMessage): string | null {
  const raw = req.headers['x-forwarded-for'];
  if (raw === undefined) return null;
  const joined = Array.isArray(raw) ? raw.join(',') : String(raw);
  const parts = joined.split(',');
  return normalizeClientIp(parts[parts.length - 1] ?? '');
}

function cloudflareClientIp(req: IncomingMessage): string | null {
  const raw = req.headers['cf-connecting-ip'];
  if (typeof raw !== 'string') return null;
  return normalizeClientIp(raw);
}

interface TrustedProxy {
  mode: Exclude<RemoteAccessSettings['mode'], 'off'>;
  origin: string;
}

function matchesHttpsHost(value: string | string[] | undefined, hostname: string): boolean {
  if (!isValidHostHeader(value)) return false;
  const host = value.trim().toLowerCase();
  return host === hostname || host === `${hostname}:443`;
}

export function trustedProxyForRequest(
  req: IncomingMessage, remote: RemoteAccessSettings, listenPort: number,
): TrustedProxy | null {
  if (!isLoopbackAddress(req.socket.remoteAddress) || req.headers['x-forwarded-proto'] !== 'https') return null;
  const { mode } = remote;
  const forwardedHost = req.headers['x-forwarded-host'];
  if (mode === 'cloudflare-tunnel') {
    const tunnel = remote.cloudflareTunnel;
    const hostname = tunnel.hostname.trim().toLowerCase();
    const assertion = req.headers['cf-access-jwt-assertion'];
    // The connector validates the signature, issuer and audience. Its assertion
    // must reach this origin over the configured HTTPS hostname.
    if (!tunnel.configured || !tunnel.accessConfigured || !tunnel.tunnelName.trim()
      || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(hostname)
      || hostname.endsWith('.trycloudflare.com')
      || hostname === 'trycloudflare.com' || !matchesHttpsHost(req.headers.host, hostname)
      || (forwardedHost !== undefined && !matchesHttpsHost(forwardedHost, hostname))
      || typeof assertion !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(assertion)) return null;
    return { mode, origin: `https://${hostname}` };
  }
  if (mode === 'off') return null;
  const endpoint = mode === 'tailscale-funnel' ? remote.tailscaleFunnel.url : remote.tailscaleServe.url;
  let expected: URL;
  try {
    expected = new URL(endpoint);
  } catch {
    return null;
  }
  const { hostname } = expected;
  if (expected.protocol !== 'https:' || expected.port || !hostname.endsWith('.ts.net')
    || expected.username || expected.password || expected.pathname !== '/' || expected.search || expected.hash
    || !matchesHttpsHost(forwardedHost, hostname)
    || (!isAllowedLoopbackHost(req.headers.host, listenPort) && !matchesHttpsHost(req.headers.host, hostname))
    || (mode === 'tailscale-serve' && req.headers['tailscale-funnel-request'] !== undefined)) return null;
  return { mode, origin: expected.origin };
}

/** Origin the browser must have used, or null when it cannot be established. */
export function expectedRequestOrigin(req: IncomingMessage, proxy: TrustedProxy | null = null): string | null {
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
  if (!host) return null;
  if (isLoopbackAddress(req.socket.remoteAddress) && hasProxyHeaders(req)) return proxy?.origin ?? null;
  const scheme = isRequestHttps(req) ? 'https' : 'http';
  try {
    return new URL(`${scheme}://${host}`).origin;
  } catch {
    return null;
  }
}

function originHeaderAllowed(req: IncomingMessage, proxy: TrustedProxy | null = null): boolean {
  const raw = req.headers.origin;
  if (raw === undefined) return true;
  if (Array.isArray(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const expected = expectedRequestOrigin(req, proxy);
  return expected !== null && parsed.origin === expected;
}

function secFetchSiteAllowed(req: IncomingMessage): boolean {
  const raw = req.headers['sec-fetch-site'];
  if (raw === undefined) return true;
  if (Array.isArray(raw)) return false;
  const value = String(raw).trim().toLowerCase();
  return value === 'same-origin' || value === 'none';
}

/**
 * The request came from the real PC: loopback socket, no proxy headers, an
 * allow-listed Host for the actual listener port, and (when a browser sends
 * them) a same-origin `Origin` and a non-cross-site `Sec-Fetch-Site`.
 */
export function isLoopbackDirect(
  req: IncomingMessage,
  listenPort: number = req.socket.localPort ?? 0,
): boolean {
  return isLoopbackAddress(req.socket.remoteAddress)
    && !hasProxyHeaders(req)
    && isAllowedLoopbackHost(req.headers.host, listenPort)
    && originHeaderAllowed(req)
    && secFetchSiteAllowed(req);
}

/**
 * Client key per the mode × header table (§1.1.1 item 5.1). Forged
 * CF-Connecting-IP / left-side X-Forwarded-For values cannot change the key.
 */
export function getClientKey(
  req: IncomingMessage,
  proxy: TrustedProxy | null = null,
  listenPort: number = req.socket.localPort ?? 0,
): string {
  const socketIp = normalizeClientIp(req.socket.remoteAddress ?? '') ?? 'unknown';
  if (!isLoopbackAddress(req.socket.remoteAddress)) return `ip:${socketIp}`;
  if (!hasProxyHeaders(req)) {
    return isLoopbackDirect(req, listenPort) ? 'loopback-direct' : `untrusted-loopback:${socketIp}`;
  }
  if (!proxy) return 'proxy-unknown';
  const cloudflare = proxy.mode === 'cloudflare-tunnel' ? cloudflareClientIp(req) : null;
  const clientIp = cloudflare ?? rightmostXffIp(req);
  return clientIp ? `ip:${clientIp}` : 'proxy-unknown';
}

export function isRequestHttps(req: IncomingMessage, proxy: TrustedProxy | null = null): boolean {
  return Boolean((req.socket as { encrypted?: boolean }).encrypted) || proxy !== null;
}

/**
 * Rate-limit key: the main PC is a single distinct bucket; proxied requests
 * use the mode-aware trusted header (see `getClientKey` above).
 */

function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name || name in cookies) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      // percent-encoding ไม่ถูกต้อง → เมินคุกกี้นี้ (ถือว่ายังไม่ล็อกอิน) ไม่ใช่ 500
    }
  }
  return cookies;
}

function requestToken(req: IncomingMessage): string | null {
  const authorization = String(req.headers.authorization || '');
  if (/^Bearer\s+/i.test(authorization)) return authorization.replace(/^Bearer\s+/i, '').trim() || null;
  return parseCookies(req)['orca_session'] || null;
}

async function readAuth(req: IncomingMessage, store: Store, loopbackDirect: boolean): Promise<ApiAuth> {
  const token = requestToken(req);
  if (token) {
    if (await store.verifySession(token)) {
      return { authenticated: true, token, method: 'password', deviceId: null };
    }
    const device = store.verifyDeviceToken(token);
    if (device) {
      return { authenticated: true, token, method: 'device', deviceId: device.id };
    }
  }
  if (loopbackDirect) {
    const settings = await store.getSettings().catch(() => null);
    if (settings && settings.auth.requirePasswordOnPc === false) {
      return { authenticated: true, token: null, method: 'loopback-bypass', deviceId: null };
    }
  }
  return { ...UNAUTHENTICATED };
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInside(child: string, parent: string): boolean {
  const normalizedChild = normalizeForCompare(child);
  const normalizedParent = normalizeForCompare(parent);
  if (normalizedChild === normalizedParent) return true;
  const prefix = normalizedParent.endsWith(path.sep) ? normalizedParent : normalizedParent + path.sep;
  return normalizedChild.startsWith(prefix);
}

function contentTypeFor(file: string): string {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.json')) return 'application/json; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.ico')) return 'image/x-icon';
  return 'application/octet-stream';
}

/** Canonical `realpathSync` check so `..` or symlinks cannot escape `public/`. */
function resolveStaticFile(publicDir: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^[/\\]+/, '');
  const candidate = path.resolve(publicDir, relative);
  let real: string;
  try {
    real = realpathSync(candidate);
    if (!statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(publicDir);
  } catch {
    return null;
  }
  return isInside(real, realRoot) ? real : null;
}

async function serveStatic(res: ServerResponse, publicDir: string, pathname: string, method: string): Promise<void> {
  const file = resolveStaticFile(publicDir, pathname);
  if (!file) {
    sendJson(res, 404, { error: 'ไม่พบหน้า' });
    return;
  }
  try {
    const content = await fs.readFile(file);
    res.writeHead(200, { 'content-type': contentTypeFor(file), 'cache-control': 'no-cache' });
    if (method === 'HEAD') res.end();
    else res.end(content);
  } catch {
    sendJson(res, 404, { error: 'ไม่พบหน้า' });
  }
}

function handleError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) return;
  if (error instanceof PayloadTooLargeError) {
    sendJson(res, 413, { error: error.message });
    return;
  }
  if (error instanceof InvalidJsonError) {
    sendJson(res, 400, { error: error.message });
    return;
  }
  if (error instanceof UnsupportedMediaTypeError) {
    sendJson(res, 415, { error: error.message });
    return;
  }
  if (error instanceof SettingsCorruptError) {
    sendJson(res, 503, {
      error: 'ไฟล์การตั้งค่าเสียหายหรืออ่านไม่ได้ กรุณากู้คืนจากโฟลเดอร์ backups บนเครื่องหลัก',
      settingsError: true,
    });
    return;
  }
  if (error instanceof SetupConflictError) {
    sendJson(res, 409, { error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : '';
  if (message && /^[\u0E00-\u0E7F]/.test(message)) {
    sendJson(res, 400, { error: message });
    return;
  }
  sendJson(res, 500, { error: 'เกิดข้อผิดพลาด กรุณาตรวจสอบข้อมูลและการตั้งค่า' });
}

/** Routes whose body must always be `application/json` (§1.1.1 item 4.2). */
const JSON_BODY_ROUTE_IDS = new Set([
  'setup',
  'auth-pc-policy',
  'login',
  'pairing-redeem',
  'remote-access-mode',
  'change-password',
  'profiles-new',
  'profiles-save',
  'active',
  'warnings',
  'settings',
  'departments-config',
  'autopick-preview',
  'backup-import',
]);

/** Bodyless/optional-body mutating routes: enforce JSON only when a body exists. */
const OPTIONAL_BODY_ROUTE_IDS = new Set([
  'pairing-create',
  'pairing-pending',
  'devices-revoke-all',
  'device-delete',
  'profiles-delete',
  'logout',
]);

function hostHeaderProblem(req: IncomingMessage, listenPort: number): 'malformed' | 'forbidden' | null {
  const raw = req.headers.host;
  if (!isValidHostHeader(raw) || (req.headersDistinct?.host?.length ?? 0) > 1) return 'malformed';
  if (isLoopbackAddress(req.socket.remoteAddress) && !hasProxyHeaders(req)
    && !isAllowedLoopbackHost(raw, listenPort)) {
    return 'forbidden';
  }
  return null;
}

function crossOriginProblem(req: IncomingMessage, proxy: TrustedProxy | null): boolean {
  return !originHeaderAllowed(req, proxy) || !secFetchSiteAllowed(req);
}

function contentTypeProblem(route: { id: string; method: string }, req: IncomingMessage): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.method)) return false;
  if (JSON_BODY_ROUTE_IDS.has(route.id)) return !isJsonContentType(req);
  if (OPTIONAL_BODY_ROUTE_IDS.has(route.id)) {
    if (req.headers['content-type'] !== undefined || hasRequestBody(req)) {
      return !isJsonContentType(req);
    }
  }
  return false;
}

export function createServerV2(store: Store, options: ServerV2Options = {}): Server {
  const publicDir = path.resolve(options.publicDir ?? 'public');
  const rateLimiter = options.rateLimiter ?? new InMemoryAuthRateLimiter();
  const cliRunner = options.cliRunner ?? defaultCliRunner;
  const now = options.now ?? (() => Date.now());
  const delay = options.delayFn ?? options.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const listenPort = req.socket.localPort || options.listenPort || 0;
      let url: URL;
      try {
        url = new URL(req.url || '/', 'http://localhost');
      } catch {
        sendJson(res, 400, { error: 'คำขอไม่ถูกต้อง' });
        return;
      }

      // Gate 0 — Host allowlist / anti-DNS-rebinding (static and /api/*).
      const hostProblem = hostHeaderProblem(req, listenPort);
      if (hostProblem === 'malformed') {
        sendJson(res, 400, { error: 'คำขอไม่ถูกต้อง' });
        return;
      }
      if (hostProblem === 'forbidden') {
        sendJson(res, 403, { error: 'คำขอจาก Host นี้ไม่ได้รับอนุญาต' });
        return;
      }
      let proxy: TrustedProxy | null = null;
      if (isLoopbackAddress(req.socket.remoteAddress) && hasProxyHeaders(req)) {
        const settings = await store.getSettings().catch((error: unknown) => {
          if (error instanceof SettingsCorruptError) return null;
          throw error;
        });
        if (settings) proxy = trustedProxyForRequest(req, settings.remoteAccess, listenPort);
        if (!proxy) {
          sendJson(res, 403, { error: 'คำขอผ่าน proxy นี้ไม่ได้รับอนุญาต' });
          return;
        }
      }

      // Static shell: no Sec-Fetch-Site gate so a phone camera can open `/#pair=`.
      if (!url.pathname.startsWith('/api/')) {
        if (method === 'GET' || method === 'HEAD') {
          await serveStatic(res, publicDir, url.pathname, method);
          return;
        }
        sendJson(res, 404, { error: 'ไม่พบคำสั่ง' });
        return;
      }

      // Gate 1 — Origin / Sec-Fetch-Site (every /api/* call, GET included).
      if (crossOriginProblem(req, proxy)) {
        sendJson(res, 403, { error: 'คำขอข้ามต้นทางไม่ได้รับอนุญาต' });
        return;
      }

      const loopbackDirect = isLoopbackDirect(req, listenPort);
      const auth = await readAuth(req, store, loopbackDirect);
      const matched = matchApiRoute(method, url.pathname);

      if (!matched) {
        // Default-deny: an unknown API path is still a private endpoint.
        if (!auth.authenticated) sendJson(res, 401, { error: 'กรุณาเข้าสู่ระบบ' });
        else sendJson(res, 404, { error: 'ไม่พบคำสั่ง' });
        return;
      }

      const { route, params } = matched;

      // Gate 2 — loopback-only routes and default-deny authentication.
      if (route.loopbackOnly && !loopbackDirect) {
        sendJson(res, 403, { error: 'คำสั่งนี้ทำได้เฉพาะบนเครื่องคอมหลัก (direct loopback) เท่านั้น' });
        return;
      }
      if (route.access === 'auth' && !auth.authenticated) {
        sendJson(res, 401, { error: 'กรุณาเข้าสู่ระบบ' });
        return;
      }
      if (route.access === 'health' && !loopbackDirect && !auth.authenticated) {
        sendJson(res, 401, { error: 'กรุณาเข้าสู่ระบบ' });
        return;
      }

      // Gate 3 — Content-Type must be application/json for mutating routes.
      if (contentTypeProblem(route, req)) {
        sendJson(res, 415, { error: 'ต้องส่งข้อมูลเป็น application/json' });
        return;
      }

      const context: ApiRouteContext = {
        req,
        res,
        url,
        store,
        auth,
        loopbackDirect,
        https: isRequestHttps(req, proxy),
        clientKey: getClientKey(req, proxy, listenPort),
        isRemote: !loopbackDirect,
        rateLimiter,
        cliRunner,
        now,
        listenPort,
        delay,
      };
      await route.handler(context, params);
      if (!res.headersSent) sendJson(res, 204, {});
    } catch (error) {
      handleError(res, error);
    }
  });
}

/** Start the v2 server; `HOST` is enforced to loopback regardless of env. */
export async function startServerV2(
  store: Store,
  options: ServerV2Options & { port?: number; host?: string } = {},
): Promise<{ server: Server; port: number; host: string }> {
  const releaseOwnership = await store.acquireServerOwnership();
  if (!releaseOwnership) {
    throw new Error('มีเซิร์ฟเวอร์ Orca Console หรือคำสั่งรีเซ็ตกำลังใช้งานโฟลเดอร์ข้อมูลนี้อยู่แล้ว');
  }
  try {
    const settings = await store.getSettings();
    const port = options.port ?? settings.server.port ?? 3000;
    const host = DEFAULT_BIND_HOST;
    const server = createServerV2(store, options);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve());
    });
    server.once('close', () => {
      void releaseOwnership();
    });
    const address = server.address();
    const actualPort = address && typeof address !== 'string' ? address.port : port;
    return { server, port: actualPort, host };
  } catch (error) {
    await releaseOwnership();
    throw error;
  }
}

/** Exposed for tests that need to assert the public route list. */
export const PUBLIC_ROUTE_IDS = API_ROUTES.filter((route) => route.access === 'public').map((route) => route.id);
