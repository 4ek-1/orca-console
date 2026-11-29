// W3 · REST API route handlers (v2).
//
// Every handler assumes the security middleware in `server-v2.ts` already
// enforced the access rules declared in the route table below:
//   - `public`: reachable from the public Funnel without a session
//   - `auth`: requires a password session or a paired-device pass
//   - `health`: direct loopback OR authenticated
//   - `loopbackOnly`: direct loopback only (403 otherwise, even if authenticated)
//
// The pairing/eight-device flows, remote-access switching and the login
// rate-limit wiring all live here; `server-v2.ts` owns sockets, cookies,
// static files and guard enforcement.

import { readFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  DEFAULT_BIND_HOST,
  DEVICE_COOKIE_MAX_AGE_SEC,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  SESSION_REMEMBER_MS,
  SESSION_WEB_MS,
  SOURCE_PATH_FIELDS,
  type ActiveProfile,
  type BlockedRule,
  type Choice,
  type Profile,
  type RemoteAccessMode,
  type Settings,
} from './types';
import { defaultProfile, Store, verifyPasswordAsync } from './store';
import { getAllowedReadRoots, evaluateWarnings, validateAllowedReadPath } from './policy';
import type { AuthRateLimiter } from './rate-limit';
import { listBots, type CliRunner, type DiscoveredBot } from './adapters/orca-cli';
import {
  emptyDepartmentsConfig,
  loadDepartmentsConfig,
  normalizeDepartmentsConfig,
  saveDepartmentsConfig,
  syncDepartments,
  type DepartmentsConfig,
  type DepartmentsSyncResult,
  type SundayDepartmentsFile,
} from './adapters/departments';
import { getQuotaSnapshot, type QuotaSnapshot } from './adapters/quota';
import {
  applyRemoteAccessMode,
  CLOUDFLARE_QUICK_TUNNEL_HOST,
  getRemoteAccessStatus,
  type ApplyRemoteAccessResult,
  type RemoteAccessStatus,
} from './adapters/remote-access';
import { reorderByQuota } from './adapters/autopick';

export const AUTH_BODY_LIMIT = 16 * 1024;
export const DATA_BODY_LIMIT = 1024 * 1024;
const DEPARTMENTS_CONFIG_FILE = 'departments-config.json';
const PC_ONLY_SETTINGS_ERROR = 'แก้ไขช่องทางระยะไกล พอร์ตเซิร์ฟเวอร์ หรือการตั้งค่าโปรแกรมได้เฉพาะบนเครื่องคอมหลักเท่านั้น';

// S1 will widen the adapter signatures with `listenPort`; keep the call site
// ready so the real listener port is passed as soon as that branch merges.
type RemoteAccessStatusWithPort = (
  settings: Settings,
  cliRunner?: CliRunner,
  listenPort?: number,
) => Promise<RemoteAccessStatus>;
type ApplyRemoteAccessWithPort = (
  mode: RemoteAccessMode,
  settings: Settings,
  cliRunner?: CliRunner,
  listenPort?: number,
) => Promise<ApplyRemoteAccessResult>;
const getRemoteAccessStatusWithPort = getRemoteAccessStatus as RemoteAccessStatusWithPort;
const applyRemoteAccessModeWithPort = applyRemoteAccessMode as ApplyRemoteAccessWithPort;

export interface ApiAuth {
  authenticated: boolean;
  token: string | null;
  method: 'password' | 'device' | 'loopback-bypass' | null;
  deviceId: string | null;
}

export interface ApiRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  store: Store;
  auth: ApiAuth;
  loopbackDirect: boolean;
  https: boolean;
  clientKey: string;
  isRemote: boolean;
  rateLimiter: AuthRateLimiter;
  cliRunner: CliRunner;
  now: () => number;
  /** Port the HTTP listener actually bound to (may differ from settings.json). */
  listenPort: number;
  /** Injectable progressive-delay timer so tests never wait real seconds. */
  delay: (ms: number) => Promise<void>;
}

export interface ApiRoute {
  id: string;
  method: string;
  pattern: RegExp;
  access: 'public' | 'auth' | 'health';
  loopbackOnly: boolean;
  handler: (ctx: ApiRouteContext, params: string[]) => Promise<void>;
}

export class PayloadTooLargeError extends Error {
  readonly status = 413;
  constructor(readonly limitBytes: number) {
    super(`ข้อมูลที่ส่งมามีขนาดใหญ่เกินกำหนด (สูงสุด ${limitBytes} ไบต์)`);
    this.name = 'PayloadTooLargeError';
  }
}

export class InvalidJsonError extends Error {
  readonly status = 400;
  constructor() {
    super('ข้อมูล JSON ไม่ถูกต้อง');
    this.name = 'InvalidJsonError';
  }
}

export class UnsupportedMediaTypeError extends Error {
  readonly status = 415;
  constructor() {
    super('ต้องส่งข้อมูลเป็น application/json');
    this.name = 'UnsupportedMediaTypeError';
  }
}

/** `application/json` or `application/json; charset=...` only. */
export function isJsonContentType(req: IncomingMessage): boolean {
  const raw = req.headers['content-type'];
  if (typeof raw !== 'string') return false;
  return raw.split(';')[0].trim().toLowerCase() === 'application/json';
}

/** True when the request advertises a non-empty body. */
export function hasRequestBody(req: IncomingMessage): boolean {
  const length = Number(req.headers['content-length'] ?? 0);
  return (Number.isFinite(length) && length > 0) || req.headers['transfer-encoding'] !== undefined;
}

// ---------------------------------------------------------------------------
// Small HTTP helpers
// ---------------------------------------------------------------------------

export function sendJson(
  res: ServerResponse,
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

export function sessionCookie(token: string, maxAgeSec: number, secure: boolean): string {
  return `orca_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `orca_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}

export async function readJsonBody(req: IncomingMessage, limitBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buffer.length;
    if (total > limitBytes) {
      // Keep draining without buffering so the socket survives to send 413.
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    if (!tooLarge) chunks.push(buffer);
  }
  if (tooLarge) throw new PayloadTooLargeError(limitBytes);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  if (!isJsonContentType(req)) throw new UnsupportedMediaTypeError();
  try {
    return JSON.parse(raw);
  } catch {
    throw new InvalidJsonError();
  }
}

function asRecord(value: unknown): Record<string, any> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : null;
}

function stringValue(value: unknown, max = 400): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function sendRateLimited(res: ServerResponse, retryAfterSec: number, message: string): void {
  sendJson(
    res,
    429,
    { ok: false, error: message, retryAfterSec },
    { 'retry-after': String(retryAfterSec) },
  );
}

function hideSourcePaths<T extends Pick<Settings, typeof SOURCE_PATH_FIELDS[number]>>(settings: T) {
  const { optionsPath, sundayThresholdsPath, sundayLatestReadingPath, ...safe } = settings;
  return safe;
}

function sanitizeSettings(settings: Settings, loopbackDirect: boolean) {
  const { passwordHash: _hash, passwordSalt: _salt, ...safe } = settings;
  return loopbackDirect ? safe : hideSourcePaths(safe);
}

function sanitizeActiveProfile(active: ActiveProfile | null, loopbackDirect: boolean) {
  if (!active || loopbackDirect) return active;
  const { sources, ...safe } = active;
  return safe;
}

function appVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Only one async scrypt job per slot; at most two may run at the same time. */
class ScryptSemaphore {
  private active = 0;
  constructor(private readonly max = 2) {}
  tryAcquire(): (() => void) | null {
    if (this.active >= this.max) return null;
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }
}

/** Shared per-server semaphore; created with the route table. */
const semaphores = new WeakMap<Store, ScryptSemaphore>();
function semaphoreFor(store: Store): ScryptSemaphore {
  let semaphore = semaphores.get(store);
  if (!semaphore) {
    semaphore = new ScryptSemaphore(2);
    semaphores.set(store, semaphore);
  }
  return semaphore;
}

// ---------------------------------------------------------------------------
// Departments + quota helpers
// ---------------------------------------------------------------------------

async function readSundayDepartments(store: Store, settings: Settings): Promise<SundayDepartmentsFile | null> {
  if (!settings.optionsPath) return null;
  try {
    const file = validateAllowedReadPath(settings.optionsPath, getAllowedReadRoots(store.root));
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    const record = asRecord(raw);
    if (!record || !asRecord(record.departments)) return null;
    return { departments: record.departments as SundayDepartmentsFile['departments'] };
  } catch {
    return null;
  }
}

interface DepartmentsState {
  sync: DepartmentsSyncResult;
  config: DepartmentsConfig;
}

async function departmentsState(ctx: ApiRouteContext): Promise<DepartmentsState> {
  const settings = await ctx.store.getSettings();
  const configPath = path.join(ctx.store.root, DEPARTMENTS_CONFIG_FILE);
  let config = emptyDepartmentsConfig();
  try {
    config = await loadDepartmentsConfig(configPath);
  } catch {
    config = emptyDepartmentsConfig();
  }
  const sunday = await readSundayDepartments(ctx.store, settings);
  let bots: DiscoveredBot[] = [];
  let botListError: string | undefined;
  try {
    bots = await listBots(ctx.cliRunner);
  } catch {
    botListError = 'เรียก orca bot list ไม่สำเร็จ กำลังใช้รายชื่อบอทที่แคชไว้';
  }
  const sync = syncDepartments({ bots, sunday, config, botListError, nowMs: ctx.now() });
  return { sync, config };
}

function unavailableQuota(message: string): QuotaSnapshot {
  return {
    source: 'unavailable',
    fetchedAt: new Date().toISOString(),
    stale: true,
    thresholdsLoaded: false,
    thresholds: null,
    error: message,
    units: [],
  };
}

async function quotaSnapshot(ctx: ApiRouteContext): Promise<QuotaSnapshot> {
  try {
    const settings = await ctx.store.getSettings();
    const roots = getAllowedReadRoots(ctx.store.root);
    return await getQuotaSnapshot(settings, {
      cliRunner: ctx.cliRunner,
      pathValidator: (candidate) => validateAllowedReadPath(candidate, roots),
    });
  } catch {
    return unavailableQuota('อ่านผลโควตาไม่ได้ในขณะนี้');
  }
}

function warningMessages(profile: Profile | null, settings: Settings, options: unknown, departments: unknown): string[] {
  if (!profile) return [];
  try {
    return evaluateWarnings(profile, settings, options, departments as any).map((item) => item.message);
  } catch {
    return [];
  }
}

function activeBaseUrl(settings: Settings, listenPort: number): string {
  const remote = settings.remoteAccess;
  if (remote.mode === 'tailscale-funnel' && remote.tailscaleFunnel.url) return remote.tailscaleFunnel.url;
  if (remote.mode === 'tailscale-serve' && remote.tailscaleServe.url) return remote.tailscaleServe.url;
  if (remote.mode === 'cloudflare-tunnel' && remote.cloudflareTunnel.hostname) {
    return `https://${remote.cloudflareTunnel.hostname}`;
  }
  return `http://${DEFAULT_BIND_HOST}:${listenPort || settings.server.port}`;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleHealth(ctx: ApiRouteContext): Promise<void> {
  const settings = await ctx.store.getSettings();
  sendJson(ctx.res, 200, {
    ok: true,
    version: appVersion(),
    mode: settings.remoteAccess.mode,
    port: ctx.listenPort || settings.server.port,
    bindHost: DEFAULT_BIND_HOST,
  });
}

async function handleAuthState(ctx: ApiRouteContext): Promise<void> {
  let hasPassword = false;
  let requirePasswordOnPc = true;
  let settingsError = false;
  try {
    const settings = await ctx.store.getSettings();
    hasPassword = Boolean(settings.passwordHash && settings.passwordSalt);
    requirePasswordOnPc = settings.auth.requirePasswordOnPc;
  } catch {
    // Fail-closed: a broken settings file must never look like "needs setup".
    settingsError = true;
    hasPassword = false;
    requirePasswordOnPc = true;
  }
  const needsSetup = !settingsError && !hasPassword && requirePasswordOnPc;
  // Architecture §1.1.1 item 2 & 7: an unauthenticated remote request learns
  // only the four minimal fields (never leaking requirePasswordOnPc/hasPassword).
  const exposeDetails = !settingsError && (ctx.loopbackDirect || ctx.auth.authenticated);
  const payload: Record<string, unknown> = {
    authenticated: ctx.auth.authenticated,
    needsSetup: exposeDetails ? needsSetup : false,
    settingsError,
    isLoopbackDirect: ctx.loopbackDirect,
  };
  if (exposeDetails) {
    payload.requirePasswordOnPc = requirePasswordOnPc;
    payload.hasPassword = hasPassword;
  }
  if (ctx.auth.authenticated) {
    payload.authMethod = ctx.auth.method;
    if (ctx.auth.deviceId) payload.deviceId = ctx.auth.deviceId;
  } else if (ctx.loopbackDirect && needsSetup && !settingsError) {
    payload.setupRequiredOnPc = true;
  }
  sendJson(ctx.res, 200, payload);
}

async function handleSetup(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, AUTH_BODY_LIMIT));
  const password = stringValue(body?.password, PASSWORD_MAX_LEN + 1);
  if (password.length < PASSWORD_MIN_LEN || password.length > PASSWORD_MAX_LEN) {
    sendJson(ctx.res, 400, { error: `รหัสผ่านต้องมี ${PASSWORD_MIN_LEN}..${PASSWORD_MAX_LEN} ตัวอักษร` });
    return;
  }
  const settings = await ctx.store.getSettings();
  if (settings.passwordHash) {
    sendJson(ctx.res, 409, { error: 'ตั้งรหัสผ่านไปแล้ว' });
    return;
  }
  const nextRequirePasswordOnPc = typeof body?.requirePasswordOnPc === 'boolean'
    ? body.requirePasswordOnPc
    : settings.auth.requirePasswordOnPc;
  const release = semaphoreFor(ctx.store).tryAcquire();
  if (!release) {
    sendRateLimited(ctx.res, 5, 'ระบบกำลังตรวจสอบรหัสผ่าน กรุณาลองใหม่ในอีกสักครู่');
    return;
  }
  let credentials;
  try {
    credentials = await ctx.store.setupPasswordAtomic(password, {
      requirePasswordOnPc: nextRequirePasswordOnPc,
    });
  } finally {
    release();
  }
  const session = await ctx.store.createVerifiedSession(credentials, false, 'web', 'ตั้งรหัสผ่าน', ctx.now());
  if (!session) {
    sendJson(ctx.res, 409, { error: 'รหัสผ่านถูกเปลี่ยนแล้ว กรุณาเข้าสู่ระบบใหม่' });
    return;
  }
  sendJson(
    ctx.res,
    200,
    {
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      requirePasswordOnPc: nextRequirePasswordOnPc,
    },
    { 'set-cookie': sessionCookie(session.token, SESSION_WEB_MS / 1000, ctx.https) },
  );
}

async function handleAuthPcPolicy(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, AUTH_BODY_LIMIT));
  if (!body || typeof body.requirePasswordOnPc !== 'boolean') {
    sendJson(ctx.res, 400, { error: 'กรุณาระบุค่า requirePasswordOnPc เป็น true หรือ false' });
    return;
  }
  const target = body.requirePasswordOnPc;

  if (!target) {
    const pre = ctx.rateLimiter.check(ctx.clientKey, ctx.isRemote, ctx.now());
    if (!pre.allowed) {
      sendRateLimited(ctx.res, pre.retryAfterSec, 'ลองรหัสผ่านผิดหลายครั้ง กรุณารอสักครู่แล้วลองใหม่');
      return;
    }
    const release = semaphoreFor(ctx.store).tryAcquire();
    if (!release) {
      sendRateLimited(ctx.res, 5, 'ระบบกำลังตรวจสอบรหัสผ่าน กรุณาลองใหม่ในอีกสักครู่');
      return;
    }
    let result;
    try {
      result = await ctx.store.setRequirePasswordOnPc(false, {
        currentPassword: stringValue(body.currentPassword, PASSWORD_MAX_LEN + 1),
        nowMs: ctx.now(),
      });
    } finally {
      release();
    }
    if (!result.ok && result.code === 'INVALID_CURRENT_PASSWORD') {
      const after = ctx.rateLimiter.recordFailure(ctx.clientKey, ctx.isRemote, ctx.now());
      if (after.delayMs > 0) await ctx.delay(after.delayMs);
      if (!after.allowed) {
        sendRateLimited(ctx.res, after.retryAfterSec, 'ลองรหัสผิดหลายครั้งเกินกำหนด กรุณารอแล้วลองใหม่');
        return;
      }
      sendJson(ctx.res, 400, { error: result.message, code: result.code });
      return;
    }
    if (!result.ok) {
      sendJson(ctx.res, 400, { error: result.message, code: result.code });
      return;
    }
    if (result.changed) ctx.rateLimiter.recordSuccess(ctx.clientKey);
    sendJson(ctx.res, 200, {
      ok: true,
      settings: sanitizeSettings(result.settings, ctx.loopbackDirect),
      requiresLogin: false,
    });
    return;
  }

  const result = await ctx.store.setRequirePasswordOnPc(true, { nowMs: ctx.now() });
  if (!result.ok) {
    sendJson(ctx.res, 400, { error: result.message, code: result.code });
    return;
  }
  // เปิดกลับเป็น ON ขณะใช้ loopback-bypass: ห้ามออก session cookie แทน — ให้กลับหน้าล็อกอิน
  const requiresLogin = ctx.auth.method === 'loopback-bypass';
  sendJson(ctx.res, 200, {
    ok: true,
    settings: sanitizeSettings(result.settings, ctx.loopbackDirect),
    requiresLogin,
  });
}

async function handleLogin(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, AUTH_BODY_LIMIT));
  const password = stringValue(body?.password, PASSWORD_MAX_LEN + 1);
  const rememberMe = body?.rememberMe === true;
  const clientType = stringValue(body?.clientType, 40) || 'web';

  const pre = ctx.rateLimiter.check(ctx.clientKey, ctx.isRemote, ctx.now());
  if (!pre.allowed) {
    sendRateLimited(ctx.res, pre.retryAfterSec, 'ลองรหัสผ่านผิดหลายครั้ง กรุณารอสักครู่แล้วลองใหม่');
    return;
  }

  const settings = await ctx.store.getSettings();
  if (!settings.passwordHash || !settings.passwordSalt) {
    if (ctx.isRemote) {
      const after = ctx.rateLimiter.recordFailure(ctx.clientKey, ctx.isRemote, ctx.now());
      if (after.delayMs > 0) await ctx.delay(after.delayMs);
      if (!after.allowed) {
        sendRateLimited(ctx.res, after.retryAfterSec, 'ลองรหัสผิดหลายครั้งเกินกำหนด กรุณารอแล้วลองใหม่');
        return;
      }
      sendJson(ctx.res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
      return;
    }
    sendJson(ctx.res, 400, { error: 'ยังไม่ได้ตั้งรหัสผ่านบนเครื่องคอมหลัก' });
    return;
  }

  const release = semaphoreFor(ctx.store).tryAcquire();
  if (!release) {
    sendRateLimited(ctx.res, 5, 'ระบบกำลังตรวจสอบรหัสผ่าน กรุณาลองใหม่ในอีกสักครู่');
    return;
  }
  let valid = false;
  try {
    if (password.length >= PASSWORD_MIN_LEN && password.length <= PASSWORD_MAX_LEN) {
      valid = await verifyPasswordAsync(password, settings.passwordHash, settings.passwordSalt);
    }
  } finally {
    release();
  }

  if (!valid) {
    const after = ctx.rateLimiter.recordFailure(ctx.clientKey, ctx.isRemote, ctx.now());
    if (after.delayMs > 0) await ctx.delay(after.delayMs);
    if (!after.allowed) {
      sendRateLimited(ctx.res, after.retryAfterSec, 'ลองรหัสผิดหลายครั้งเกินกำหนด กรุณารอแล้วลองใหม่');
      return;
    }
    sendJson(ctx.res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
    return;
  }

  const session = await ctx.store.createVerifiedSession(
    { passwordHash: settings.passwordHash, passwordSalt: settings.passwordSalt },
    rememberMe, clientType, 'รหัสผ่าน', ctx.now(),
  );
  if (!session) {
    sendJson(ctx.res, 401, { error: 'รหัสผ่านถูกเปลี่ยนแล้ว กรุณาเข้าสู่ระบบใหม่' });
    return;
  }
  ctx.rateLimiter.recordSuccess(ctx.clientKey);
  const maxAgeSec = (rememberMe ? SESSION_REMEMBER_MS : SESSION_WEB_MS) / 1000;
  sendJson(
    ctx.res,
    200,
    { ok: true, token: session.token, expiresAt: session.expiresAt },
    { 'set-cookie': sessionCookie(session.token, maxAgeSec, ctx.https) },
  );
}

async function handlePairingRedeem(ctx: ApiRouteContext): Promise<void> {
  // Fail-closed: a corrupt settings file must answer 503 here as well.
  await ctx.store.getSettings();
  const body = asRecord(await readJsonBody(ctx.req, AUTH_BODY_LIMIT));
  const code = stringValue(body?.code, 64);
  const deviceName = stringValue(body?.deviceName, 80);

  const pre = ctx.rateLimiter.check(ctx.clientKey, ctx.isRemote, ctx.now());
  if (!pre.allowed) {
    sendRateLimited(ctx.res, pre.retryAfterSec, 'ลองรหัสผิดหลายครั้ง กรุณารอสักครู่แล้วลองใหม่');
    return;
  }

  const userAgent = stringValue(ctx.req.headers['user-agent'], 120);
  let result;
  try {
    result = ctx.store.redeemPairingCodeAtomic(code, deviceName, userAgent, ctx.now());
  } catch {
    sendJson(ctx.res, 500, { error: 'ไม่สามารถยกเลิกรหัสจับคู่ที่ใช้แล้วได้ กรุณาลองใหม่' });
    return;
  }
  if (!result.ok) {
    const after = ctx.rateLimiter.recordFailure(ctx.clientKey, ctx.isRemote, ctx.now());
    if (after.delayMs > 0) await ctx.delay(after.delayMs);
    if (!after.allowed) {
      sendRateLimited(ctx.res, after.retryAfterSec, 'ลองรหัสผิดหลายครั้งเกินกำหนด กรุณารอแล้วลองใหม่');
      return;
    }
    sendJson(ctx.res, 401, { error: 'รหัสจับคู่ไม่ถูกต้องหรือหมดอายุแล้ว' });
    return;
  }

  ctx.rateLimiter.recordSuccess(ctx.clientKey);
  sendJson(
    ctx.res,
    200,
    { ok: true, token: result.token, device: result.device },
    { 'set-cookie': sessionCookie(result.token, DEVICE_COOKIE_MAX_AGE_SEC, ctx.https) },
  );
}

async function handlePairingCreate(ctx: ApiRouteContext): Promise<void> {
  const settings = await ctx.store.getSettings();
  const pairing = ctx.store.createPairingCode(ctx.now());
  const pairPath = `/#pair=${encodeURIComponent(pairing.code)}`;
  const base = activeBaseUrl(settings, ctx.listenPort).replace(/\/+$/, '');
  sendJson(ctx.res, 200, {
    code: pairing.code,
    pairPath,
    pairUrl: `${base}${pairPath}`,
    expiresAt: pairing.expiresAt,
  });
}

async function handlePairingPendingCancel(ctx: ApiRouteContext): Promise<void> {
  try {
    ctx.store.cancelPendingPairing();
  } catch {
    sendJson(ctx.res, 500, { error: 'ไม่สามารถยกเลิกรหัสจับคู่ที่ค้างอยู่ได้' });
    return;
  }
  sendJson(ctx.res, 200, { ok: true });
}

async function handleDevices(ctx: ApiRouteContext): Promise<void> {
  sendJson(ctx.res, 200, {
    devices: ctx.store.listPairedDevices(ctx.auth.deviceId ?? undefined),
  });
}

async function handleDeviceDelete(ctx: ApiRouteContext, params: string[]): Promise<void> {
  const id = params[0] || '';
  const isCurrentDevice = ctx.auth.deviceId === id;
  if (!ctx.loopbackDirect && !isCurrentDevice) {
    sendJson(ctx.res, 403, { error: 'เพิกถอนอุปกรณ์เครื่องอื่นได้เฉพาะบนเครื่องคอมหลักเท่านั้น' });
    return;
  }
  if (!id || !ctx.store.revokePairedDevice(id)) {
    sendJson(ctx.res, 404, { error: 'ไม่พบอุปกรณ์นี้' });
    return;
  }
  sendJson(ctx.res, 200, { ok: true }, isCurrentDevice ? { 'set-cookie': clearSessionCookie(ctx.https) } : {});
}

async function handleDevicesRevokeAll(ctx: ApiRouteContext): Promise<void> {
  const revokedCount = ctx.store.revokeAllPairedDevices();
  sendJson(ctx.res, 200, { ok: true, revokedCount });
}

async function handleRemoteAccess(ctx: ApiRouteContext): Promise<void> {
  const settings = await ctx.store.getSettings();
  const status = await getRemoteAccessStatusWithPort(settings, ctx.cliRunner, ctx.listenPort);
  sendJson(ctx.res, 200, { status, canManageRemoteAccess: ctx.loopbackDirect });
}

const REMOTE_MODES: RemoteAccessMode[] = ['off', 'tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel'];

async function handleRemoteAccessMode(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, DATA_BODY_LIMIT));
  const mode = stringValue(body?.mode, 40) as RemoteAccessMode;
  if (!REMOTE_MODES.includes(mode)) {
    sendJson(ctx.res, 400, { error: 'โหมดการเข้าถึงระยะไกลไม่ถูกต้อง' });
    return;
  }

  const settings = await ctx.store.getSettings();
  let candidate = settings;
  const cloudflareInput = asRecord(body?.cloudflareTunnel);
  if (cloudflareInput) {
    const hostname = stringValue(cloudflareInput.hostname, 253).trim();
    if (hostname.toLocaleLowerCase().includes(CLOUDFLARE_QUICK_TUNNEL_HOST)) {
      sendJson(ctx.res, 400, {
        error: 'ปฏิเสธลิงก์ Quick Tunnel (trycloudflare.com) — ต้องใช้ Named Tunnel ที่ผูกโดเมนส่วนตัวเท่านั้น',
      });
      return;
    }
    candidate = {
      ...settings,
      remoteAccess: {
        ...settings.remoteAccess,
        cloudflareTunnel: {
          configured: cloudflareInput.configured === true,
          hostname,
          tunnelName: stringValue(cloudflareInput.tunnelName, 80).trim(),
          accessConfigured: cloudflareInput.accessConfigured === true,
        },
      },
    };
  }

  const result = await applyRemoteAccessModeWithPort(mode, candidate, ctx.cliRunner, ctx.listenPort);
  if (!result.ok) {
    const message = result.error || 'สลับโหมดการเข้าถึงระยะไกลไม่สำเร็จ';
    // Prerequisite failures (Tailscale logged out, Cloudflare not configured)
    // are actionable instructions for the owner, not server errors.
    sendJson(ctx.res, 400, { error: message, status: result.status });
    return;
  }

  await ctx.store.saveSettings({ remoteAccess: result.updatedRemoteAccess });
  sendJson(ctx.res, 200, { ok: true, status: result.status });
}

async function handleLogout(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, AUTH_BODY_LIMIT));
  let pcAutoLoginActive = false;
  if (ctx.loopbackDirect) {
    const current = await ctx.store.getSettings().catch(() => null);
    pcAutoLoginActive = Boolean(current && current.auth.requirePasswordOnPc === false);
  }
  const responseBody = pcAutoLoginActive ? { ok: true, pcAutoLoginActive: true } : { ok: true };
  // The dedicated password-session action leaves paired devices signed in.
  if (body?.allPasswordSessions === true) {
    await ctx.store.revokeAllSessions();
    sendJson(ctx.res, 200, responseBody, { 'set-cookie': clearSessionCookie(ctx.https) });
    return;
  }
  const allDevices = body?.allDevices === true;
  if (ctx.auth.deviceId) ctx.store.revokePairedDevice(ctx.auth.deviceId);
  else if (ctx.auth.token) await ctx.store.revokeSession(ctx.auth.token);
  if (allDevices) {
    await ctx.store.revokeAllSessions();
    // Only the main PC may revoke all paired-device passes.
    if (ctx.loopbackDirect) ctx.store.revokeAllPairedDevices();
  }
  sendJson(ctx.res, 200, responseBody, { 'set-cookie': clearSessionCookie(ctx.https) });
}

const CHANGE_PASSWORD_BAD_REQUEST = new Set([
  'PASSWORD_NOT_SET',
  'INVALID_CURRENT_PASSWORD',
  'INVALID_NEW_PASSWORD',
  'SETTINGS_INVALID_PATH',
]);

async function handleChangePassword(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, AUTH_BODY_LIMIT));
  const currentPassword = stringValue(body?.currentPassword, PASSWORD_MAX_LEN + 1);
  const newPassword = stringValue(body?.newPassword, PASSWORD_MAX_LEN + 1);
  // W4 sends `revokePairedDevices`; the design/owner wording uses
  // `signOutAllDevices`. Both mean the same change-time checkbox.
  const revokeDevices = body?.signOutAllDevices === true
    || body?.revokePairedDevices === true
    || body?.allDevices === true;

  // Owner decision (28 Nov): signing out all paired devices is a PC-only action,
  // exactly like POST /api/devices/revoke-all. A phone or proxied caller may
  // still change the password, but only without this checkbox.
  if (revokeDevices && !ctx.loopbackDirect) {
    sendJson(ctx.res, 403, { error: 'คำสั่งนี้ทำได้เฉพาะบนเครื่องคอมหลัก (direct loopback) เท่านั้น' });
    return;
  }

  // The store performs the all-or-nothing transaction and returns the exact
  // failure code (§3.4.1). W3 maps that code directly — it must never re-check
  // the password to guess why the operation failed (a concurrent successful
  // change could otherwise turn a device-store failure into "wrong password").
  const pre = ctx.rateLimiter.check(ctx.clientKey, ctx.isRemote, ctx.now());
  if (!pre.allowed) {
    sendRateLimited(ctx.res, pre.retryAfterSec, 'ลองรหัสผ่านผิดหลายครั้ง กรุณารอสักครู่แล้วลองใหม่');
    return;
  }
  const release = semaphoreFor(ctx.store).tryAcquire();
  if (!release) {
    sendRateLimited(ctx.res, 5, 'ระบบกำลังตรวจสอบรหัสผ่าน กรุณาลองใหม่ในอีกสักครู่');
    return;
  }
  let result;
  try {
    result = await ctx.store.changePassword(currentPassword, newPassword, {
      // เมื่อติ๊ก "ออกจากระบบทุกเครื่อง" ผู้เรียกก็ต้องถูกออกจากระบบด้วย — ไม่ส่ง
      // keepSessionToken เพื่อให้ store ล้างทุกเซสชันรหัสผ่าน (รวมของผู้เรียก)
      // และไม่สร้างเซสชันใหม่
      keepSessionToken: revokeDevices
        ? undefined
        : (ctx.auth.method === 'password' ? (ctx.auth.token ?? undefined) : undefined),
      revokeDevices,
    });
  } finally {
    release();
  }
  if (!result.ok && result.code === 'INVALID_CURRENT_PASSWORD') {
    const after = ctx.rateLimiter.recordFailure(ctx.clientKey, ctx.isRemote, ctx.now());
    if (after.delayMs > 0) await ctx.delay(after.delayMs);
    if (!after.allowed) {
      sendRateLimited(ctx.res, after.retryAfterSec, 'ลองรหัสผิดหลายครั้งเกินกำหนด กรุณารอแล้วลองใหม่');
      return;
    }
    sendJson(ctx.res, 400, { error: result.message, code: result.code });
    return;
  }
  if (!result.ok) {
    const status = CHANGE_PASSWORD_BAD_REQUEST.has(result.code) ? 400 : 500;
    sendJson(ctx.res, status, {
      error: result.message,
      code: result.code,
      ...(result.causeCode ? { causeCode: result.causeCode } : {}),
      ...(result.rollback ? { rollback: result.rollback } : {}),
    });
    return;
  }
  ctx.rateLimiter.recordSuccess(ctx.clientKey);
  // `signOutAllDevices` ออกจากระบบทุกเครื่อง รวมผู้เรียกด้วย: store ล้างอุปกรณ์
  // ที่จับคู่ทั้งหมดและ (เพราะไม่ส่ง keepSessionToken) ล้างทุกเซสชันรหัสผ่าน
  // แล้ว — ไม่สร้างเซสชันใหม่, ไม่คืน raw token ใน body, และล้าง cookie เพื่อให้
  // UI พาผู้ใช้กลับหน้า login
  if (revokeDevices) {
    sendJson(ctx.res, 200, {
      ok: true,
      revokedDeviceCount: result.revokedDeviceCount,
      signedOut: true,
    }, { 'set-cookie': clearSessionCookie(ctx.https) });
    return;
  }
  // เปลี่ยนรหัสผ่านโดยไม่ติ๊ก: store คงเซสชันรหัสผ่านของผู้เรียกไว้ (cookie เดิม
  // ยังใช้ได้) และไม่คืน token ใน body
  sendJson(ctx.res, 200, { ok: true, revokedDeviceCount: result.revokedDeviceCount });
}

async function handleState(ctx: ApiRouteContext): Promise<void> {
  const settings = await ctx.store.getSettings();
  const [profiles, active] = await Promise.all([ctx.store.listProfiles(), ctx.store.activeProfile()]);
  let options: { optionsByProvider: Record<string, any>; departments: Record<string, any> } = {
    optionsByProvider: {},
    departments: {},
  };
  let optionsError = '';
  try {
    options = await ctx.store.options();
  } catch {
    optionsError = 'อ่านไฟล์รายการตัวเลือกไม่ได้ กรุณาตรวจสอบ path และรูปแบบไฟล์';
  }

  const departments = await departmentsState(ctx).catch(() => null);
  const quota = await quotaSnapshot(ctx);
  const warnings = warningMessages(active as unknown as Profile | null, settings, options, departments?.sync.departments);
  const remoteAccess = await getRemoteAccessStatusWithPort(settings, ctx.cliRunner, ctx.listenPort);

  sendJson(ctx.res, 200, {
    settings: sanitizeSettings(settings, ctx.loopbackDirect),
    profiles,
    active: sanitizeActiveProfile(active, ctx.loopbackDirect),
    options,
    optionsError,
    departments: departments
      ? { ...departments.sync, config: departments.config }
      : { departments: [], warnings: [], usedCache: false, syncedAt: new Date().toISOString(), config: emptyDepartmentsConfig() },
    warnings,
    quota,
    remoteAccess,
    devices: ctx.store.listPairedDevices(ctx.auth.deviceId ?? undefined),
    canManageRemoteAccess: ctx.loopbackDirect,
    // ห้ามเปิดเผย path จริงของโฟลเดอร์ข้อมูล — ส่งเฉพาะข้อความแสดงผล (B3)
    ...(ctx.loopbackDirect ? { dataDir: '%USERPROFILE%\\.orca\\console-data' } : {}),
  });
}

async function handleProfileNew(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, DATA_BODY_LIMIT));
  const name = stringValue(body?.name, 120).trim() || 'โปรไฟล์ใหม่';
  let departments: Record<string, any> = {};
  try {
    departments = (await ctx.store.options()).departments;
  } catch {
    departments = {};
  }
  sendJson(ctx.res, 200, { profile: defaultProfile(name, departments) });
}

async function handleProfileSave(ctx: ApiRouteContext): Promise<void> {
  const body = await readJsonBody(ctx.req, DATA_BODY_LIMIT);
  const profile = await ctx.store.saveProfile(body as Profile);
  sendJson(ctx.res, 200, { profile });
}

async function handleProfileDelete(ctx: ApiRouteContext, params: string[]): Promise<void> {
  await ctx.store.deleteProfile(params[0] || '');
  sendJson(ctx.res, 200, { ok: true });
}

async function handleActive(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, DATA_BODY_LIMIT));
  const id = stringValue(body?.id, 64);
  const profile = (await ctx.store.listProfiles()).find((entry) => entry.id === id);
  if (!profile) {
    sendJson(ctx.res, 404, { error: 'ไม่พบโปรไฟล์' });
    return;
  }
  await ctx.store.setActive(profile);
  sendJson(ctx.res, 200, { ok: true });
}

async function handleWarnings(ctx: ApiRouteContext): Promise<void> {
  const body = await readJsonBody(ctx.req, DATA_BODY_LIMIT);
  const settings = await ctx.store.getSettings();
  let options: unknown = null;
  try {
    options = await ctx.store.options();
  } catch {
    sendJson(ctx.res, 200, { warnings: ['อ่านไฟล์รายการตัวเลือกไม่ได้ จึงตรวจคำเตือนไม่ได้'] });
    return;
  }
  sendJson(ctx.res, 200, { warnings: warningMessages(body as Profile, settings, options, null) });
}

async function handleSettings(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, DATA_BODY_LIMIT));
  if (!body) {
    sendJson(ctx.res, 400, { error: 'การตั้งค่าไม่ถูกต้อง' });
    return;
  }
  if (!ctx.loopbackDirect
    && (body.auth !== undefined || body.remoteAccess !== undefined || body.server !== undefined || body.desktop !== undefined)) {
    sendJson(ctx.res, 403, { error: PC_ONLY_SETTINGS_ERROR });
    return;
  }
  if (ctx.loopbackDirect && body.auth !== undefined) {
    const current = await ctx.store.getSettings();
    const authInput = asRecord(body.auth);
    if (!authInput || (authInput.requirePasswordOnPc !== undefined && authInput.requirePasswordOnPc !== current.auth.requirePasswordOnPc)) {
      sendJson(ctx.res, 400, {
        error: 'กรุณาเปลี่ยนนโยบายรหัสผ่านบนเครื่องคอมหลักผ่าน POST /api/auth/pc-policy',
      });
      return;
    }
  }
  const patch: Partial<Settings> = {};
  if (ctx.loopbackDirect) {
    for (const field of SOURCE_PATH_FIELDS) {
      if (typeof body[field] === 'string') patch[field] = body[field];
    }
  }
  if (typeof body.coordinatorProvider === 'string' && body.coordinatorProvider) {
    patch.coordinatorProvider = body.coordinatorProvider;
  }
  const desktop = asRecord(body.desktop);
  if (desktop) {
    patch.desktop = {
      autoStart: desktop.autoStart === true,
      minimizeToTray: desktop.minimizeToTray === true,
      autoCheckUpdates: desktop.autoCheckUpdates === true,
    };
  }
  if (Array.isArray(body.globalBlocked)) patch.globalBlocked = body.globalBlocked as BlockedRule[];
  const server = asRecord(body.server);
  if (server && Number.isInteger(server.port) && server.port >= 1 && server.port <= 65535) {
    patch.server = { port: server.port as number, bindHost: DEFAULT_BIND_HOST };
  }
  if (body.remoteAccess !== undefined && ctx.loopbackDirect) {
    patch.remoteAccess = body.remoteAccess as Settings['remoteAccess'];
  }

  const saved = await ctx.store.saveSettings(patch);
  sendJson(ctx.res, 200, { ok: true, settings: sanitizeSettings(saved, ctx.loopbackDirect) });
}

async function handleDepartments(ctx: ApiRouteContext): Promise<void> {
  const state = await departmentsState(ctx);
  sendJson(ctx.res, 200, { ...state.sync, config: state.config });
}

async function handleDepartmentsConfig(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, DATA_BODY_LIMIT));
  const raw = body?.config !== undefined ? body.config : body;
  const config = normalizeDepartmentsConfig(raw);
  const configPath = path.join(ctx.store.root, DEPARTMENTS_CONFIG_FILE);
  await saveDepartmentsConfig(configPath, config);
  const state = await departmentsState(ctx);
  sendJson(ctx.res, 200, { ok: true, ...state.sync, config: state.config });
}

async function handleQuota(ctx: ApiRouteContext): Promise<void> {
  sendJson(ctx.res, 200, await quotaSnapshot(ctx));
}

async function handleAutopickPreview(ctx: ApiRouteContext): Promise<void> {
  const body = asRecord(await readJsonBody(ctx.req, DATA_BODY_LIMIT));
  const rawChoices = Array.isArray(body?.choices) ? body!.choices : [];
  const choices: Choice[] = [];
  for (const entry of rawChoices) {
    const choice = asRecord(entry);
    if (!choice) continue;
    if (typeof choice.provider !== 'string' || typeof choice.agent !== 'string'
      || typeof choice.model !== 'string' || typeof choice.effort !== 'string') continue;
    choices.push({ provider: choice.provider, agent: choice.agent, model: choice.model, effort: choice.effort });
  }
  const settings = await ctx.store.getSettings();
  const quota = await quotaSnapshot(ctx);
  const blockedRules = Array.isArray(body?.blockedRules)
    ? (body!.blockedRules as BlockedRule[])
    : settings.globalBlocked;
  const coordinatorProvider = stringValue(body?.coordinatorProvider, 60) || settings.coordinatorProvider;
  sendJson(ctx.res, 200, reorderByQuota(choices, quota, { coordinatorProvider, blockedRules }));
}

async function handleBackupExport(ctx: ApiRouteContext): Promise<void> {
  const backup = await ctx.store.exportBackup();
  sendJson(ctx.res, 200, ctx.loopbackDirect ? backup : {
    ...backup,
    settings: hideSourcePaths(backup.settings),
    activeProfile: sanitizeActiveProfile(backup.activeProfile, false),
  });
}

async function handleBackupImport(ctx: ApiRouteContext): Promise<void> {
  const body = await readJsonBody(ctx.req, DATA_BODY_LIMIT);
  const record = asRecord(body);
  const payload = record && record.payload !== undefined ? record.payload : body;
  const payloadRecord = asRecord(payload);
  // A settings restore can change PC-only fields. Remote callers can restore
  // profiles, the active profile and departments.
  if (!ctx.loopbackDirect && payloadRecord && asRecord(payloadRecord.settings)) {
    sendJson(ctx.res, 403, {
      error: 'กู้คืนไฟล์สำรองที่มีการตั้งค่าทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น',
    });
    return;
  }
  const restored = await ctx.store.importBackup(payload);
  sendJson(ctx.res, 200, { ok: true, restored });
}

// ---------------------------------------------------------------------------
// Route table
// ---------------------------------------------------------------------------

export const API_ROUTES: ApiRoute[] = [
  { id: 'health', method: 'GET', pattern: /^\/api\/health$/, access: 'health', loopbackOnly: false, handler: (c) => handleHealth(c) },
  { id: 'auth-state', method: 'GET', pattern: /^\/api\/auth-state$/, access: 'public', loopbackOnly: false, handler: (c) => handleAuthState(c) },
  { id: 'setup', method: 'POST', pattern: /^\/api\/setup$/, access: 'public', loopbackOnly: true, handler: (c) => handleSetup(c) },
  { id: 'auth-pc-policy', method: 'POST', pattern: /^\/api\/auth\/pc-policy$/, access: 'auth', loopbackOnly: true, handler: (c) => handleAuthPcPolicy(c) },
  { id: 'login', method: 'POST', pattern: /^\/api\/login$/, access: 'public', loopbackOnly: false, handler: (c) => handleLogin(c) },
  { id: 'pairing-redeem', method: 'POST', pattern: /^\/api\/pairing\/redeem$/, access: 'public', loopbackOnly: false, handler: (c) => handlePairingRedeem(c) },
  { id: 'pairing-create', method: 'POST', pattern: /^\/api\/pairing\/create$/, access: 'auth', loopbackOnly: true, handler: (c) => handlePairingCreate(c) },
  { id: 'pairing-pending', method: 'DELETE', pattern: /^\/api\/pairing\/pending$/, access: 'auth', loopbackOnly: true, handler: (c) => handlePairingPendingCancel(c) },
  { id: 'devices-revoke-all', method: 'POST', pattern: /^\/api\/devices\/revoke-all$/, access: 'auth', loopbackOnly: true, handler: (c) => handleDevicesRevokeAll(c) },
  { id: 'devices', method: 'GET', pattern: /^\/api\/devices$/, access: 'auth', loopbackOnly: false, handler: (c) => handleDevices(c) },
  { id: 'device-delete', method: 'DELETE', pattern: /^\/api\/devices\/([^/]+)$/, access: 'auth', loopbackOnly: false, handler: handleDeviceDelete },
  { id: 'remote-access', method: 'GET', pattern: /^\/api\/remote-access$/, access: 'auth', loopbackOnly: false, handler: (c) => handleRemoteAccess(c) },
  { id: 'remote-access-mode', method: 'POST', pattern: /^\/api\/remote-access\/mode$/, access: 'auth', loopbackOnly: true, handler: (c) => handleRemoteAccessMode(c) },
  { id: 'logout', method: 'POST', pattern: /^\/api\/logout$/, access: 'auth', loopbackOnly: false, handler: (c) => handleLogout(c) },
  { id: 'change-password', method: 'POST', pattern: /^\/api\/change-password$/, access: 'auth', loopbackOnly: false, handler: (c) => handleChangePassword(c) },
  { id: 'state', method: 'GET', pattern: /^\/api\/state$/, access: 'auth', loopbackOnly: false, handler: (c) => handleState(c) },
  { id: 'profiles-new', method: 'POST', pattern: /^\/api\/profiles\/new$/, access: 'auth', loopbackOnly: false, handler: (c) => handleProfileNew(c) },
  { id: 'profiles-save', method: 'POST', pattern: /^\/api\/profiles$/, access: 'auth', loopbackOnly: false, handler: (c) => handleProfileSave(c) },
  { id: 'profiles-delete', method: 'DELETE', pattern: /^\/api\/profiles\/([^/]+)$/, access: 'auth', loopbackOnly: false, handler: handleProfileDelete },
  { id: 'active', method: 'POST', pattern: /^\/api\/active$/, access: 'auth', loopbackOnly: false, handler: (c) => handleActive(c) },
  { id: 'warnings', method: 'POST', pattern: /^\/api\/warnings$/, access: 'auth', loopbackOnly: false, handler: (c) => handleWarnings(c) },
  { id: 'settings', method: 'POST', pattern: /^\/api\/settings$/, access: 'auth', loopbackOnly: false, handler: (c) => handleSettings(c) },
  { id: 'departments', method: 'GET', pattern: /^\/api\/departments$/, access: 'auth', loopbackOnly: false, handler: (c) => handleDepartments(c) },
  { id: 'departments-config', method: 'POST', pattern: /^\/api\/departments\/config$/, access: 'auth', loopbackOnly: false, handler: (c) => handleDepartmentsConfig(c) },
  { id: 'quota', method: 'GET', pattern: /^\/api\/quota$/, access: 'auth', loopbackOnly: false, handler: (c) => handleQuota(c) },
  { id: 'autopick-preview', method: 'POST', pattern: /^\/api\/autopick\/preview$/, access: 'auth', loopbackOnly: false, handler: (c) => handleAutopickPreview(c) },
  { id: 'backup-export', method: 'GET', pattern: /^\/api\/backup\/export$/, access: 'auth', loopbackOnly: false, handler: (c) => handleBackupExport(c) },
  { id: 'backup-import', method: 'POST', pattern: /^\/api\/backup\/import$/, access: 'auth', loopbackOnly: false, handler: (c) => handleBackupImport(c) },
];

export interface MatchedRoute {
  route: ApiRoute;
  params: string[];
}

export function matchApiRoute(method: string, pathname: string): MatchedRoute | null {
  for (const route of API_ROUTES) {
    if (route.method !== method) continue;
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    try {
      return { route, params: match.slice(1).map((value) => decodeURIComponent(value)) };
    } catch {
      // path param ที่ percent-encoding ผิด → ไม่ถือว่าแมตช์เส้นทาง (default-deny 401/404) ไม่ใช่ 500
      return null;
    }
  }
  return null;
}
