// W3 · HTTP server v2: trust boundary, cookies, static UI shell and the
// default-deny router that enforces the access rules from
// docs/design/01-architecture.md §1.1.1 items 2 and 4.
//
// The server always listens on 127.0.0.1 (the public door is Tailscale /
// Cloudflare in front of it), streams request bodies with hard size limits,
// and refuses every API call that is not listed in the route table.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promises as fs, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_BIND_HOST, SettingsCorruptError, SetupConflictError } from './types';
import type { Store } from './store';
import { InMemoryAuthRateLimiter, type AuthRateLimiter } from './rate-limit';
import { defaultCliRunner, type CliRunner } from './adapters/orca-cli';
import {
  API_ROUTES,
  InvalidJsonError,
  PayloadTooLargeError,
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
}

const UNAUTHENTICATED: ApiAuth = { authenticated: false, token: null, method: null, deviceId: null };

export function isLoopbackAddress(address: string | undefined | null): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-proto',
  'forwarded',
  'tailscale-user-login',
  'cf-connecting-ip',
  'cf-ray',
  'cf-access-jwt-assertion',
] as const;

export function hasProxyHeaders(req: IncomingMessage): boolean {
  return PROXY_HEADERS.some((name) => req.headers[name] !== undefined);
}

/** The request reached the app directly from the main PC, with no proxy in front. */
export function isLoopbackDirect(req: IncomingMessage): boolean {
  return isLoopbackAddress(req.socket.remoteAddress) && !hasProxyHeaders(req);
}

function firstHeaderValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return String(raw ?? '').split(',')[0].trim();
}

export function isRequestHttps(req: IncomingMessage): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  // X-Forwarded-Proto is trusted only from a loopback proxy (Tailscale/Cloudflare).
  return isLoopbackAddress(req.socket.remoteAddress) && firstHeaderValue(req.headers['x-forwarded-proto']) === 'https';
}

/**
 * Rate-limit key: the main PC is a single distinct bucket; proxied requests
 * use the real client IP from Cloudflare or the first X-Forwarded-For hop.
 */
export function getClientKey(req: IncomingMessage): string {
  if (isLoopbackDirect(req)) return 'loopback-direct';
  if (isLoopbackAddress(req.socket.remoteAddress) && hasProxyHeaders(req)) {
    return firstHeaderValue(req.headers['cf-connecting-ip'])
      || firstHeaderValue(req.headers['x-forwarded-for'])
      || req.socket.remoteAddress
      || 'unknown';
  }
  return req.socket.remoteAddress || 'unknown';
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && !(name in cookies)) cookies[name] = decodeURIComponent(value);
  }
  return cookies;
}

function requestToken(req: IncomingMessage): string | null {
  const authorization = String(req.headers.authorization || '');
  if (/^Bearer\s+/i.test(authorization)) return authorization.replace(/^Bearer\s+/i, '').trim() || null;
  return parseCookies(req)['orca_session'] || null;
}

async function readAuth(req: IncomingMessage, store: Store): Promise<ApiAuth> {
  const token = requestToken(req);
  if (!token) return { ...UNAUTHENTICATED };
  if (await store.verifySession(token)) {
    return { authenticated: true, token, method: 'password', deviceId: null };
  }
  const device = store.verifyDeviceToken(token);
  if (device) {
    return { authenticated: true, token, method: 'device', deviceId: device.id };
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

export function createServerV2(store: Store, options: ServerV2Options = {}): Server {
  const publicDir = path.resolve(options.publicDir ?? 'public');
  const rateLimiter = options.rateLimiter ?? new InMemoryAuthRateLimiter();
  const cliRunner = options.cliRunner ?? defaultCliRunner;
  const now = options.now ?? (() => Date.now());
  const delay = options.delayFn ?? options.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      let url: URL;
      try {
        url = new URL(req.url || '/', 'http://localhost');
      } catch {
        sendJson(res, 400, { error: 'คำขอไม่ถูกต้อง' });
        return;
      }

      if (!url.pathname.startsWith('/api/')) {
        if (method === 'GET' || method === 'HEAD') {
          await serveStatic(res, publicDir, url.pathname, method);
          return;
        }
        sendJson(res, 404, { error: 'ไม่พบคำสั่ง' });
        return;
      }

      const loopbackDirect = isLoopbackDirect(req);
      const auth = await readAuth(req, store);
      const matched = matchApiRoute(method, url.pathname);

      if (!matched) {
        // Default-deny: an unknown API path is still a private endpoint.
        if (!auth.authenticated) sendJson(res, 401, { error: 'กรุณาเข้าสู่ระบบ' });
        else sendJson(res, 404, { error: 'ไม่พบคำสั่ง' });
        return;
      }

      const { route, params } = matched;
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

      const context: ApiRouteContext = {
        req,
        res,
        url,
        store,
        auth,
        loopbackDirect,
        https: isRequestHttps(req),
        clientKey: getClientKey(req),
        isRemote: !loopbackDirect,
        rateLimiter,
        cliRunner,
        now,
        listenPort: req.socket.localPort ?? 0,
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
  const settings = await store.getSettings();
  const port = options.port ?? settings.server.port ?? 3000;
  const host = DEFAULT_BIND_HOST;
  const server = createServerV2(store, options);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  const actualPort = address && typeof address !== 'string' ? address.port : port;
  return { server, port: actualPort, host };
}

/** Exposed for tests that need to assert the public route list. */
export const PUBLIC_ROUTE_IDS = API_ROUTES.filter((route) => route.access === 'public').map((route) => route.id);
