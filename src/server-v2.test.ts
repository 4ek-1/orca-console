import { afterEach, test, type TestContext } from 'node:test';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';

const execFileAsync = promisify(execFile);
import { Store } from './store';
import {
  createServerV2,
  expectedRequestOrigin,
  getClientKey,
  hasProxyHeaders,
  isAllowedLoopbackHost,
  isLoopbackDirect,
  isRequestHttps,
  normalizeClientIp,
  startServerV2,
  trustedProxyForRequest,
} from './server-v2';
import { InMemoryAuthRateLimiter } from './rate-limit';
import type { CliRunner } from './adapters/orca-cli';
import { SOURCE_PATH_FIELDS, type Settings } from './types';

const PASSWORD = 'correct-horse-battery';
const dirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test('B2 includes the full Nayuki MIT notice and provenance in QR source and installer resources', async () => {
  const notice = (await readFile('THIRD_PARTY_NOTICES.txt', 'utf8')).trim();
  const mitBody = (await readFile('LICENSE', 'utf8')).split(/\r?\n\r?\n/).slice(2).join('\n\n').trim();
  assert.match(notice, /Copyright \(c\) Project Nayuki\./);
  assert.match(notice, /adapted minimal subset/i);
  assert.match(notice, /89a7a08/);
  assert.match(notice, /without a recorded\s+upstream commit SHA or release version tag/i);
  assert.ok(notice.replaceAll('\r\n', '\n').endsWith(mitBody.replaceAll('\r\n', '\n')));
  const source = await readFile('public/components/qr-svg.js', 'utf8');
  const header = source.match(/^\/\*\r?\n([\s\S]*?)\r?\n \*\//)?.[1] ?? '';
  assert.equal(header.split(/\r?\n/).map((line) => line.replace(/^ \* ?/, '')).join('\n'), notice.replaceAll('\r\n', '\n'));
  const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
  assert.equal(config.bundle.resources['../THIRD_PARTY_NOTICES.txt'], 'THIRD_PARTY_NOTICES.txt');
});

/**
 * Stateful Tailscale mock: both `serve status --json` and `funnel status --json`
 * return the shared ServeConfig shape, exactly like upstream Tailscale.
 */
function createFakeRunner(): CliRunner {
  let door: 'off' | 'funnel' | 'serve' = 'off';
  const config = (): string => {
    if (door === 'off') return '{}';
    return JSON.stringify({
      TCP: { '443': { HTTPS: true } },
      Web: { 'test-node.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
      ...(door === 'funnel' ? { AllowFunnel: { 'test-node.example.ts.net:443': true } } : {}),
    });
  };
  return async (file, args) => {
    if (file === 'tailscale') {
      if (args[0] === 'version') return { stdout: '1.104.7\n', stderr: '' };
      if (args[0] === 'status') {
        return {
          stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'test-node.example.ts.net.' } }),
          stderr: '',
        };
      }
      if ((args[0] === 'serve' || args[0] === 'funnel') && args.includes('status')) {
        return { stdout: config(), stderr: '' };
      }
      if (args[0] === 'serve' && args[1] === 'reset') {
        door = door === 'serve' ? 'off' : door;
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'funnel' && args[1] === 'reset') {
        door = door === 'funnel' ? 'off' : door;
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'funnel' && args.includes('--bg')) {
        door = 'funnel';
        return { stdout: '', stderr: '' };
      }
      if (args[0] === 'serve' && args.includes('--bg')) {
        door = 'serve';
        return { stdout: '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    }
    if (file === 'cloudflared') throw new Error('cloudflared is not installed');
    if (file === 'orca') return { stdout: JSON.stringify({ ok: true, result: { bots: [] } }), stderr: '' };
    throw new Error(`unexpected command in test: ${file}`);
  };
}

async function tempStore(): Promise<Store> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'orca-console-w3-'));
  dirs.push(dir);
  const store = new Store(dir);
  await store.init();
  return store;
}

async function start(
  store: Store,
  options: {
    rateLimiter?: InMemoryAuthRateLimiter;
    now?: () => number;
    delay?: (ms: number) => Promise<void>;
    remote?: Settings['remoteAccess']['mode'] | false;
  } = {},
): Promise<string> {
  if (options.remote !== false) await setRemoteMode(store, options.remote ?? 'tailscale-funnel');
  const server = createServerV2(store, {
    publicDir: path.resolve('public'),
    cliRunner: createFakeRunner(),
    rateLimiter: options.rateLimiter,
    now: options.now,
    delay: options.delay,
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  servers.push(server);
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

const jsonHeaders = { 'content-type': 'application/json' };
const tailscaleHost = 'test-node.example.ts.net';
const cloudflareHost = 'console.example.test';
const proxyHeaders = {
  'x-forwarded-host': tailscaleHost,
  'x-forwarded-proto': 'https',
  'x-forwarded-for': '198.51.100.10',
};
const cloudflareHeaders = {
  host: cloudflareHost,
  'x-forwarded-proto': 'https',
  'cf-access-jwt-assertion': 'header.payload.signature',
};

function post(base: string, route: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers: { ...jsonHeaders, ...headers },
    body: JSON.stringify(body ?? {}),
  });
}

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** Raw HTTP helper so tests can set Host / Origin / Sec-Fetch-Site. */
function rawRequest(
  port: number,
  method: string,
  pathname: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers,
    }, (response) => {
      let data = '';
      response.on('data', (chunk) => { data += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: data }));
    });
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

async function setupPassword(base: string, password = PASSWORD): Promise<string> {
  const response = await post(base, '/api/setup', { password });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie);
  return cookie.split(';')[0];
}

async function login(base: string, password: string, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}): Promise<Response> {
  return post(base, '/api/login', { password, ...extra }, headers);
}

async function setRemoteMode(store: Store, mode: Settings['remoteAccess']['mode']): Promise<void> {
  const settings = await store.getSettings();
  await store.saveSettings({
    remoteAccess: {
      ...settings.remoteAccess,
      mode,
      tailscaleFunnel: { url: `https://${tailscaleHost}` },
      tailscaleServe: { url: `https://${tailscaleHost}` },
      cloudflareTunnel: {
        configured: true, hostname: cloudflareHost, tunnelName: 'console-test', accessConfigured: true,
      },
    },
  });
}

// ---------------------------------------------------------------------------
// H3-1/H3-2 · bind address, health, zero unauthenticated endpoints
// ---------------------------------------------------------------------------

test('bind 127.0.0.1, /api/health เปิดเฉพาะ direct loopback และ /api/auth-state ไม่รั่วข้อมูล', async () => {
  const store = await tempStore();
  const started = await startServerV2(store, {
    port: 0,
    publicDir: path.resolve('public'),
    cliRunner: createFakeRunner(),
  });
  servers.push(started.server);
  const address = started.server.address();
  assert.ok(address && typeof address !== 'string');
  assert.equal(address.address, '127.0.0.1');
  assert.equal(address.port, started.port);
  const base = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.bindHost, '127.0.0.1');
  assert.equal(typeof healthBody.version, 'string');
  assert.equal(healthBody.mode, 'off');
  // Defect 4: the REST health payload reports the listener's real port,
  // even though settings.json still says 3000.
  assert.equal(healthBody.port, address.port);
  assert.equal(healthBody.port, started.port);
  assert.notEqual(healthBody.port, 3000);

  assert.equal((await fetch(`${base}/api/health`, { headers: proxyHeaders })).status, 403);
  await setRemoteMode(store, 'tailscale-funnel');
  assert.equal((await fetch(`${base}/api/health`, { headers: proxyHeaders })).status, 401);

  // Defect 1: a fresh install must not reveal `needsSetup: true` to the public.
  const remoteState = await fetch(`${base}/api/auth-state`, { headers: proxyHeaders });
  assert.equal(remoteState.status, 200);
  assert.deepEqual(await remoteState.json(), {
    authenticated: false,
    needsSetup: false,
    settingsError: false,
    isLoopbackDirect: false,
  });

  const loopbackState = await (await fetch(`${base}/api/auth-state`)).json();
  assert.deepEqual(loopbackState, {
    authenticated: false,
    needsSetup: true,
    settingsError: false,
    isLoopbackDirect: true,
    requirePasswordOnPc: true,
    hasPassword: false,
    setupRequiredOnPc: true,
  });

  await setupPassword(base);
  const initializedRemote = await (await fetch(`${base}/api/auth-state`, { headers: proxyHeaders })).json();
  assert.deepEqual(initializedRemote, {
    authenticated: false,
    needsSetup: false,
    settingsError: false,
    isLoopbackDirect: false,
  });
});

test('zero unauthenticated endpoints ผ่าน proxy/Funnel และ loopback-only ต้องได้ 403', async () => {
  const store = await tempStore();
  const base = await start(store);
  await setupPassword(base);
  const endpoints: Array<[string, string]> = [
    ['GET', '/api/state'],
    ['GET', '/api/devices'],
    ['GET', '/api/quota'],
    ['GET', '/api/departments'],
    ['GET', '/api/remote-access'],
    ['GET', '/api/backup/export'],
    ['POST', '/api/profiles'],
    ['POST', '/api/settings'],
  ];
  for (const [method, route] of endpoints) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...jsonHeaders, ...proxyHeaders },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(response.status, 401, `${method} ${route} must be 401 without a session`);
  }

  assert.equal((await post(base, '/api/setup', { password: PASSWORD }, proxyHeaders)).status, 403);
  assert.equal((await post(base, '/api/pairing/create', {}, proxyHeaders)).status, 403);
  assert.equal((await fetch(`${base}/api/pairing/pending`, { method: 'DELETE', headers: proxyHeaders })).status, 403);
  assert.equal((await post(base, '/api/devices/revoke-all', {}, proxyHeaders)).status, 403);
});

// ---------------------------------------------------------------------------
// H3-3 · rate limit, progressive delay, lockout, global remote bucket
// ---------------------------------------------------------------------------

test('ล็อกอินผิด: หน่วง 1s/3s แล้วล็อก 15 นาที พร้อม Retry-After', async () => {
  const store = await tempStore();
  const base = await start(store);
  await setupPassword(base);
  const attacker = { ...proxyHeaders, 'x-forwarded-for': '203.0.113.5' };

  const times: number[] = [];
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const startedAt = Date.now();
    const response = await login(base, 'wrong-password', attacker);
    times.push(Date.now() - startedAt);
    assert.equal(response.status, 401, `attempt ${attempt}`);
  }
  assert.ok(times[0] < 800, `attempt 1 should be fast, was ${times[0]}ms`);
  assert.ok(times[1] < 800, `attempt 2 should be fast, was ${times[1]}ms`);
  assert.ok(times[2] >= 900, `attempt 3 should be delayed ~1s, was ${times[2]}ms`);
  assert.ok(times[3] >= 2900, `attempt 4 should be delayed ~3s, was ${times[3]}ms`);

  const locked = await login(base, 'wrong-password', attacker);
  assert.equal(locked.status, 429);
  const retryAfter = Number(locked.headers.get('retry-after'));
  assert.ok(retryAfter >= 890 && retryAfter <= 900, `Retry-After must be ~900s, was ${retryAfter}`);
  const body = await locked.json();
  assert.equal(body.retryAfterSec, retryAfter);
  assert.equal((await login(base, PASSWORD, attacker)).status, 429);
});

test('การแลกรหัสจับคู่ก็ถูกล็อกด้วย และเพดานรวม remote ไม่ล็อกเครื่องคอมหลัก', async () => {
  const store = await tempStore();
  const base = await start(store);
  await setupPassword(base);
  await setRemoteMode(store, 'tailscale-funnel');
  const attacker = { ...proxyHeaders, 'x-forwarded-for': '203.0.113.9' };
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, attacker);
    assert.equal(response.status, 401, `redeem attempt ${attempt}`);
  }
  const locked = await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, attacker);
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) >= 890);

  // A different remote IP is still not blocked by the per-IP lock.
  const other = await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, {
    ...proxyHeaders,
    'x-forwarded-for': '203.0.113.10',
  });
  assert.equal(other.status, 401);

  // 15 failures across many remote IPs lock the whole remote side…
  for (let attempt = 0; attempt < 15; attempt += 1) {
    await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, {
      ...proxyHeaders,
      'x-forwarded-for': `198.51.100.${attempt + 1}`,
    });
  }
  const remoteLogin = await login(base, PASSWORD, {
    ...proxyHeaders,
    'x-forwarded-for': '198.51.100.200',
  });
  assert.equal(remoteLogin.status, 429);
  // …but the main PC (direct loopback) still signs in normally.
  assert.equal((await login(base, PASSWORD)).status, 200);
});

// ---------------------------------------------------------------------------
// H3-4 · pairing flow end to end + revoke
// ---------------------------------------------------------------------------

test('จับคู่มือถือ E2E: สร้างเฉพาะ loopback, redeem ใช้ครั้งเดียว, cookie Secure, เพิกถอนแล้ว 401', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  assert.equal((await post(base, '/api/pairing/create', {}, { ...proxyHeaders, cookie })).status, 403);

  const created = await post(base, '/api/pairing/create', {}, { cookie });
  assert.equal(created.status, 200);
  const pairing = await created.json();
  assert.match(pairing.code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
  assert.ok(Date.parse(pairing.expiresAt) > Date.now());
  assert.match(pairing.pairPath, /^\/#pair=/);
  assert.ok(pairing.pairUrl.endsWith(pairing.pairPath));

  const redeemHeaders = { ...proxyHeaders, 'x-forwarded-for': '203.0.113.30', 'user-agent': 'TestPhone/1.0' };
  const redeemed = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: 'มือถือทดสอบ' }, redeemHeaders);
  assert.equal(redeemed.status, 200);
  const setCookie = redeemed.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Path=\//);
  assert.match(setCookie, /Secure/);
  const redeemedBody = await redeemed.json();
  assert.equal(redeemedBody.ok, true);
  assert.equal(redeemedBody.device.name, 'มือถือทดสอบ');
  assert.match(redeemedBody.token, /^[A-Za-z0-9_-]{40,}$/);

  const second = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: 'ซ้ำ' }, redeemHeaders);
  assert.equal(second.status, 401);

  const bearer = { authorization: `Bearer ${redeemedBody.token}` };
  const stateResponse = await fetch(`${base}/api/state`, { headers: bearer });
  assert.equal(stateResponse.status, 200);
  const stateBody = await stateResponse.json();
  assert.equal('passwordHash' in stateBody.settings, false);
  assert.equal('passwordSalt' in stateBody.settings, false);

  const devices = await (await fetch(`${base}/api/devices`, { headers: bearer })).json();
  assert.equal(devices.devices.length, 1);
  assert.equal(devices.devices[0].name, 'มือถือทดสอบ');
  assert.equal(typeof devices.devices[0].lastUsedAt, 'string');
  assert.equal(devices.devices[0].isCurrent, true);
  assert.equal('tokenHash' in devices.devices[0], false);

  const revoked = await fetch(`${base}/api/devices/${devices.devices[0].id}`, { method: 'DELETE', headers: bearer });
  assert.equal(revoked.status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer })).status, 401);
});

// ---------------------------------------------------------------------------
// H3-5 · remote access switching is loopback-only
// ---------------------------------------------------------------------------

test('สลับโหมดระยะไกลได้เฉพาะ loopback และปฏิเสธ Cloudflare ที่ยังไม่ตั้งค่า', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  const fromPhone = await post(base, '/api/remote-access/mode', { mode: 'tailscale-funnel' }, { ...proxyHeaders, cookie });
  assert.equal(fromPhone.status, 403);

  for (const mode of ['tailscale-funnel', 'tailscale-serve', 'off']) {
    const response = await post(base, '/api/remote-access/mode', { mode }, { cookie });
    assert.equal(response.status, 200, `switch to ${mode}`);
    const body = await response.json();
    assert.equal(body.ok, true);
    const status = await (await fetch(`${base}/api/remote-access`, { headers: { cookie } })).json();
    assert.equal(status.status.mode, mode);
    assert.equal(status.canManageRemoteAccess, true);
  }

  const settingsFile = path.join(store.root, 'settings.json');
  assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).remoteAccess.mode, 'off');

  const cloudflare = await post(base, '/api/remote-access/mode', { mode: 'cloudflare-tunnel' }, { cookie });
  assert.equal(cloudflare.status, 400);
  const cloudflareBody = await cloudflare.json();
  assert.match(cloudflareBody.error, /โดเมน|cloudflared|Named Tunnel/);

  const quickTunnel = await post(base, '/api/remote-access/mode', {
    mode: 'cloudflare-tunnel',
    cloudflareTunnel: { configured: true, hostname: 'random.trycloudflare.com', tunnelName: 'x', accessConfigured: true },
  }, { cookie });
  assert.equal(quickTunnel.status, 400);
  assert.match((await quickTunnel.json()).error, /Quick Tunnel/);
});

// ---------------------------------------------------------------------------
// H3-6 · previous security requirements
// ---------------------------------------------------------------------------

test('ตั้งรหัสครั้งแรก atomic เฉพาะ loopback: ผ่าน proxy 403, พร้อมกันได้ 200 และ 409', async () => {
  const store = await tempStore();
  const base = await start(store);

  assert.equal((await post(base, '/api/setup', { password: PASSWORD }, proxyHeaders)).status, 403);

  const [first, second] = await Promise.all([
    post(base, '/api/setup', { password: PASSWORD }),
    post(base, '/api/setup', { password: PASSWORD }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  assert.equal((await post(base, '/api/setup', { password: PASSWORD })).status, 409);
});

test('บอดี้เกิน 16 KB ได้ 413, scrypt เกิน 2 งานได้ 429, และ cookie เป็น Secure เฉพาะ HTTPS จาก loopback', async () => {
  const store = await tempStore();
  const base = await start(store);
  await setupPassword(base);

  const huge = await post(base, '/api/login', { password: 'x'.repeat(17 * 1024) });
  assert.equal(huge.status, 413);

  const [a, b, c] = await Promise.all([
    login(base, PASSWORD, { ...proxyHeaders, 'x-forwarded-for': '203.0.113.41' }),
    login(base, PASSWORD, { ...proxyHeaders, 'x-forwarded-for': '203.0.113.42' }),
    login(base, PASSWORD, { ...proxyHeaders, 'x-forwarded-for': '203.0.113.43' }),
  ]);
  const statuses = [a.status, b.status, c.status].sort();
  assert.deepEqual(statuses, [200, 200, 429]);

  const secure = await login(base, PASSWORD, proxyHeaders, { rememberMe: true });
  assert.equal(secure.status, 200);
  const secureCookie = secure.headers.get('set-cookie') || '';
  assert.match(secureCookie, /Max-Age=2592000/);
  assert.match(secureCookie, /Secure/);

  const plain = await login(base, PASSWORD);
  assert.equal(plain.status, 200);
  assert.equal(/Secure/.test(plain.headers.get('set-cookie') || ''), false);
});

test('Bearer, UNC 400, path traversal 404 และ fail-closed 503 เมื่อ settings เสีย', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  const login = await post(base, '/api/login', { password: PASSWORD });
  assert.equal(login.status, 200);
  const token = (await login.json()).token as string;
  assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${token}` } })).status, 200);

  const unc = await post(base, '/api/settings', { optionsPath: '\\\\server\\share\\options.json' }, { cookie });
  assert.equal(unc.status, 400);
  assert.match((await unc.json()).error, /UNC|เครือข่าย|device path/);

  assert.equal((await fetch(`${base}/%2e%2e%2f%2e%2e%2fpackage.json`)).status, 404);

  const corruptStore = await tempStore();
  await writeFile(path.join(corruptStore.root, 'settings.json'), '{ this is not json');
  const corruptBase = await start(corruptStore, { remote: false });
  const authState = await (await fetch(`${corruptBase}/api/auth-state`)).json();
  assert.equal(authState.settingsError, true);
  assert.equal(authState.needsSetup, false);
  assert.equal((await post(corruptBase, '/api/setup', { password: PASSWORD })).status, 503);
  assert.equal((await post(corruptBase, '/api/login', { password: PASSWORD })).status, 503);
  assert.equal((await post(corruptBase, '/api/pairing/redeem', { code: 'x' })).status, 503);
});

test('เปลี่ยนรหัสผ่าน: ไม่เพิกถอนมือถือเมื่อไม่ติ๊ก และเพิกถอนทั้งหมดเมื่อติ๊ก', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  const pairing = await (await post(base, '/api/pairing/create', {}, { cookie })).json();
  const redeemed = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: 'มือถือ' }, proxyHeaders);
  assert.equal(redeemed.status, 200);
  const deviceToken = (await redeemed.json()).token as string;

  // A second password session must be cleared while the caller stays signed in.
  const otherSession = await login(base, PASSWORD);
  assert.equal(otherSession.status, 200);
  const otherCookie = (otherSession.headers.get('set-cookie') || '').split(';')[0];

  const firstChange = await post(base, '/api/change-password', {
    currentPassword: PASSWORD,
    newPassword: 'new-password-123',
    signOutAllDevices: false,
  }, { cookie });
  assert.equal(firstChange.status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: otherCookie } })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${deviceToken}` } })).status, 200);

  // W4 sends `revokePairedDevices`; it is accepted as the same checkbox.
  const secondChange = await post(base, '/api/change-password', {
    currentPassword: 'new-password-123',
    newPassword: 'another-password-123',
    revokePairedDevices: true,
  }, { cookie });
  assert.equal(secondChange.status, 200);
  const secondBody = await secondChange.json();
  assert.equal(secondBody.signedOut, true);
  assert.equal('token' in secondBody, false, 'ห้ามคืน raw token ใน body');
  assert.match(secondChange.headers.get('set-cookie') || '', /Max-Age=0/);
  // ผู้เรียกก็ถูกออกจากระบบด้วย — session เดิมใช้ไม่ได้แล้ว
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${deviceToken}` } })).status, 401);
  assert.equal((await login(base, PASSWORD)).status, 401);
  assert.equal((await login(base, 'another-password-123')).status, 200);
});

test('แก้ remoteAccess ผ่าน POST /api/settings จากมือถือ/proxy ได้ 403', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  const response = await post(base, '/api/settings', { remoteAccess: { mode: 'off' } }, { ...proxyHeaders, cookie });
  assert.equal(response.status, 403);
});

test('เปลี่ยนรหัสผ่านจากมือถือ: ไม่ติ๊กสำเร็จ แต่ signOutAllDevices เป็นคำสั่ง PC-only (403)', async () => {
  const store = await tempStore();
  const base = await start(store);
  const desktopCookie = await setupPassword(base);

  async function pair(name: string): Promise<string> {
    const pairing = await (await post(base, '/api/pairing/create', {}, { cookie: desktopCookie })).json();
    const redeemed = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: name }, proxyHeaders);
    assert.equal(redeemed.status, 200);
    return (await redeemed.json()).token as string;
  }
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const initiatingToken = await pair('เบราว์เซอร์มือถือ');
  const secondPhoneToken = await pair('มือถือเครื่องที่สอง');

  // Unchecked from a paired phone: allowed, and both pairings keep working.
  const unchecked = await post(base, '/api/change-password', {
    currentPassword: PASSWORD,
    newPassword: 'phone-change-123',
    signOutAllDevices: false,
  }, { ...proxyHeaders, ...bearer(initiatingToken) });
  assert.equal(unchecked.status, 200);
  assert.equal(unchecked.headers.get('set-cookie'), null);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(initiatingToken) })).status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(secondPhoneToken) })).status, 200);

  // A password session for the remaining remote checks (the phone change
  // revoked every old password session).
  const desktopLogin = await login(base, 'phone-change-123');
  assert.equal(desktopLogin.status, 200);
  const desktop2 = (desktopLogin.headers.get('set-cookie') || '').split(';')[0];

  // Checked from a paired phone through the proxy: refused, nothing revoked.
  const checkedPhone = await post(base, '/api/change-password', {
    currentPassword: 'phone-change-123',
    newPassword: 'phone-change-456',
    revokePairedDevices: true,
  }, { ...proxyHeaders, ...bearer(initiatingToken) });
  assert.equal(checkedPhone.status, 403);
  assert.match((await checkedPhone.json()).error, /คอมหลัก|direct loopback/);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(initiatingToken) })).status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(secondPhoneToken) })).status, 200);

  // Checked through the proxy with a password session (alias `allDevices`): 403.
  const checkedProxy = await post(base, '/api/change-password', {
    currentPassword: 'phone-change-123',
    newPassword: 'phone-change-456',
    allDevices: true,
  }, { ...proxyHeaders, cookie: desktop2 });
  assert.equal(checkedProxy.status, 403);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(initiatingToken) })).status, 200);
  assert.equal((await login(base, 'phone-change-123')).status, 200);

  // Checked on direct loopback: allowed, revokes every paired device.
  const checkedDesktop = await post(base, '/api/change-password', {
    currentPassword: 'phone-change-123',
    newPassword: 'phone-change-456',
    signOutAllDevices: true,
  }, { cookie: desktop2 });
  assert.equal(checkedDesktop.status, 200);
  const checkedBody = await checkedDesktop.json();
  assert.equal(checkedBody.revokedDeviceCount, 2);
  assert.equal(checkedBody.signedOut, true);
  assert.equal('token' in checkedBody, false, 'ห้ามคืน raw token ใน body');
  assert.match(checkedDesktop.headers.get('set-cookie') || '', /Max-Age=0/);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(initiatingToken) })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(secondPhoneToken) })).status, 401);
  // ผู้เรียก (desktop2) ก็ถูกออกจากระบบด้วย
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: desktop2 } })).status, 401);
  assert.equal((await login(base, 'phone-change-456')).status, 200);
  assert.equal((await login(base, 'phone-change-123')).status, 401);
});

test('change-password ที่ติ๊กเพิกถอนอุปกรณ์แต่ devices.json เสีย: แจ้ง error คนละแบบและไม่เปลี่ยนรหัส', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  const pairing = await (await post(base, '/api/pairing/create', {}, { cookie })).json();
  const redeemed = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: 'มือถือ' }, proxyHeaders);
  assert.equal(redeemed.status, 200);
  const deviceToken = (await redeemed.json()).token as string;
  const deviceHeaders = { authorization: `Bearer ${deviceToken}` };

  const settingsFile = path.join(store.root, 'settings.json');
  const devicesFile = path.join(store.root, 'devices.json');
  const devicesBefore = await readFile(devicesFile, 'utf8');
  const settingsBefore = await readFile(settingsFile, 'utf8');

  // Wrong current password with the checkbox still gets the credential error.
  const wrongPassword = await post(base, '/api/change-password', {
    currentPassword: 'not-the-password',
    newPassword: 'replacement-123',
    revokePairedDevices: true,
  }, { cookie });
  assert.equal(wrongPassword.status, 400);
  assert.match((await wrongPassword.json()).error, /รหัสผ่านปัจจุบันไม่ถูกต้อง/);

  await writeFile(devicesFile, '{ this is not json');

  const corrupt = await post(base, '/api/change-password', {
    currentPassword: PASSWORD,
    newPassword: 'replacement-123',
    revokePairedDevices: true,
  }, { cookie });
  assert.equal(corrupt.status, 500);
  const corruptBody = await corrupt.json();
  assert.equal(corruptBody.code, 'DEVICES_READ_FAILED');
  assert.match(corruptBody.error, /devices\.json/);
  assert.doesNotMatch(corruptBody.error, /รหัสผ่านปัจจุบันไม่ถูกต้อง/);
  assert.equal(corrupt.headers.get('set-cookie'), null);

  // No partial change: settings stay byte-identical, the old password still
  // works and the proposed one does not.
  assert.equal(await readFile(settingsFile, 'utf8'), settingsBefore);
  assert.equal((await login(base, PASSWORD)).status, 200);
  assert.equal((await login(base, 'replacement-123')).status, 401);

  // Restoring the device store proves nothing was revoked either.
  await writeFile(devicesFile, devicesBefore);
  assert.equal((await fetch(`${base}/api/state`, { headers: deviceHeaders })).status, 200);
});

// ---------------------------------------------------------------------------
// H3-7 · change-password failure codes come from the store, never re-verified
// ---------------------------------------------------------------------------

async function pairPhone(base: string, desktopCookie: string, name: string) {
  const pairing = await (await post(base, '/api/pairing/create', {}, { cookie: desktopCookie })).json();
  const redeemed = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: name }, proxyHeaders);
  assert.equal(redeemed.status, 200);
  return (await redeemed.json()).token as string;
}

test('C2 paired logout revokes its stored pass and leaves other devices signed in', async () => {
  const store = await tempStore();
  const base = await start(store);
  const desktop = await setupPassword(base);
  const phone = await pairPhone(base, desktop, 'Phone');
  const other = await pairPhone(base, desktop, 'Other');
  const headers = { ...proxyHeaders, cookie: `orca_session=${phone}` };

  const response = await post(base, '/api/logout', {}, headers);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie') ?? '', /Max-Age=0; Secure/);
  assert.equal(store.verifyDeviceToken(phone), null);
  assert.equal((await fetch(`${base}/api/state`, { headers })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { ...proxyHeaders, authorization: `Bearer ${phone}` } })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { ...proxyHeaders, authorization: `Bearer ${other}` } })).status, 200);
});

function pauseScrypt(t: TestContext, count: number) {
  const scrypt = crypto.scrypt;
  const release: Array<() => void> = [];
  let remaining = count;
  const paused = new Promise<void>((resolve) => {
    t.mock.method(crypto, 'scrypt', function (
      password: Parameters<typeof crypto.scrypt>[0], salt: Parameters<typeof crypto.scrypt>[1],
      length: number, callback: (error: Error | null, derivedKey: Buffer) => void,
    ) {
      if (remaining === 0) return scrypt(password, salt, length, callback);
      remaining -= 1;
      return scrypt(password, salt, length, (error, derivedKey) => {
        release.push(() => callback(error, derivedKey));
        if (release.length === count) resolve();
      });
    });
  });
  return { paused, resume: () => release.forEach((callback) => callback()) };
}

test('C3 login verifying the old password cannot issue a session after password change', async (t) => {
  const store = await tempStore();
  const base = await start(store);
  const desktop = await setupPassword(base);
  const verification = pauseScrypt(t, 1);
  const staleLogin = login(base, PASSWORD);
  await verification.paused;
  const replacement = 'replacement-123';
  try {
    const changed = await post(base, '/api/change-password', {
      currentPassword: PASSWORD, newPassword: replacement, signOutAllDevices: true,
    }, { cookie: desktop });
    assert.equal(changed.status, 200);
  } finally {
    verification.resume();
  }

  const stale = await staleLogin;
  assert.equal(stale.status, 401);
  assert.equal(stale.headers.get('set-cookie'), null);
  assert.equal((await stale.json()).token, undefined);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: desktop } })).status, 401);
  assert.equal((await login(base, replacement)).status, 200);
});

test('C8 a phone may revoke only its own device pass', async () => {
  const store = await tempStore();
  const base = await start(store);
  const desktop = await setupPassword(base);
  const phone = await pairPhone(base, desktop, 'Phone');
  const other = await pairPhone(base, desktop, 'Other');
  const phoneId = store.verifyDeviceToken(phone)!.id;
  const otherId = store.verifyDeviceToken(other)!.id;
  const remove = (id: string, headers: Record<string, string>) =>
    fetch(`${base}/api/devices/${id}`, { method: 'DELETE', headers });

  const phoneHeaders = { ...proxyHeaders, authorization: `Bearer ${phone}` };
  assert.equal((await remove(otherId, phoneHeaders)).status, 403);
  assert.equal((await remove(otherId, { ...proxyHeaders, cookie: desktop })).status, 403);
  assert.ok(store.verifyDeviceToken(other));
  const self = await remove(phoneId, phoneHeaders);
  assert.equal(self.status, 200);
  assert.match(self.headers.get('set-cookie') ?? '', /Max-Age=0; Secure/);
  assert.equal((await fetch(`${base}/api/state`, { headers: phoneHeaders })).status, 401);
  assert.equal((await remove(otherId, { cookie: desktop })).status, 200);
  assert.equal(store.verifyDeviceToken(other), null);
});

function denySessionWrites(): () => void {
  const original = (fsp as any).writeFile;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('sessions.json')) {
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    return original(file, ...args);
  };
  return () => {
    (fsp as any).writeFile = original;
  };
}

test('H3-7 sessions.json เขียนล้มเหลว: 500 SESSIONS_REVOKE_FAILED พร้อม rollback และรหัสเดิมยังใช้ได้', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  const phoneToken = await pairPhone(base, cookie, 'มือถือ');
  // Another password session must exist, otherwise no sessions.json write is
  // attempted and the fault cannot be injected.
  assert.equal((await login(base, PASSWORD)).status, 200);

  const restore = denySessionWrites();
  let response: Response;
  try {
    response = await post(base, '/api/change-password', {
      currentPassword: PASSWORD,
      newPassword: 'replacement-123',
      signOutAllDevices: true,
    }, { cookie });
  } finally {
    restore();
  }
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.code, 'SESSIONS_REVOKE_FAILED');
  assert.equal(body.rollback?.passwordRestored, true);
  assert.equal(body.rollback?.devicesRestored, 'restored');
  assert.doesNotMatch(body.error, /รหัสผ่านปัจจุบันไม่ถูกต้อง/);

  assert.equal((await login(base, PASSWORD)).status, 200);
  assert.equal((await login(base, 'replacement-123')).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { authorization: `Bearer ${phoneToken}` } })).status, 200);
});

test('H3-7 settings.json เสียหายระหว่างใช้งาน: change-password ตอบ 503 (fail-closed)', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  await writeFile(path.join(store.root, 'settings.json'), '{ broken');
  const response = await post(base, '/api/change-password', {
    currentPassword: PASSWORD,
    newPassword: 'replacement-123',
    signOutAllDevices: true,
  }, { cookie });
  assert.equal(response.status, 503);
});

test('H3-7 sessions ล้มเหลว + กู้ devices ไม่ได้: 500 ROLLBACK_PARTIAL และรหัสเดิมยังใช้ได้', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  await pairPhone(base, cookie, 'มือถือ');
  assert.equal((await login(base, PASSWORD)).status, 200);

  const restoreSessions = denySessionWrites();
  const originalSyncWrite = fs.writeFileSync;
  let devicesWrites = 0;
  (fs as any).writeFileSync = (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('devices.json')) {
      devicesWrites += 1;
      if (devicesWrites > 1) {
        const error: NodeJS.ErrnoException = new Error('denied');
        error.code = 'EACCES';
        throw error;
      }
    }
    return (originalSyncWrite as any)(file, ...args);
  };
  let response: Response;
  try {
    response = await post(base, '/api/change-password', {
      currentPassword: PASSWORD,
      newPassword: 'replacement-123',
      signOutAllDevices: true,
    }, { cookie });
  } finally {
    restoreSessions();
    (fs as any).writeFileSync = originalSyncWrite;
  }
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.code, 'ROLLBACK_PARTIAL');
  assert.equal(body.causeCode, 'SESSIONS_REVOKE_FAILED');
  assert.equal(body.rollback?.passwordRestored, true);
  assert.equal(body.rollback?.devicesRestored, 'failed');

  assert.equal((await login(base, PASSWORD)).status, 200);
  assert.equal((await login(base, 'replacement-123')).status, 401);
});

// ---------------------------------------------------------------------------
// H3-5 · backup import must not race a desktop remoteAccess change
// ---------------------------------------------------------------------------

test('backup import จากมือถือ: ไฟล์ที่มีการตั้งค่าได้ 403 และไม่ทับโหมดที่เพิ่งเปลี่ยนบนคอม', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  const settingsFile = path.join(store.root, 'settings.json');
  const current = JSON.parse(await readFile(settingsFile, 'utf8'));
  const staleBackup = {
    settings: {
      ...current,
      remoteAccess: {
        ...current.remoteAccess,
        mode: 'tailscale-funnel',
        tailscaleFunnel: { url: 'https://test-node.example.ts.net' },
      },
    },
  };
  const persistedMode = async (): Promise<string> =>
    JSON.parse(await readFile(settingsFile, 'utf8')).remoteAccess.mode;

  // The desktop switches mode while a phone still holds an older snapshot.
  const desktopSwitch = await post(base, '/api/remote-access/mode', { mode: 'tailscale-serve' }, { cookie });
  assert.equal(desktopSwitch.status, 200);
  assert.equal(await persistedMode(), 'tailscale-serve');

  const remote = await post(base, '/api/backup/import', staleBackup, { ...proxyHeaders, cookie });
  assert.equal(remote.status, 403);
  assert.match((await remote.json()).error, /เครื่องคอมหลัก/);
  assert.equal(await persistedMode(), 'tailscale-serve');

  // Authenticated remote import still restores everything except settings.
  const profilesOnly = await post(base, '/api/backup/import', { profiles: [] }, { ...proxyHeaders, cookie });
  assert.equal(profilesOnly.status, 200);

  // Even raced against a live desktop switch, the stale snapshot never lands.
  const [racedRestore, racedSwitch] = await Promise.all([
    post(base, '/api/backup/import', staleBackup, { ...proxyHeaders, cookie }),
    post(base, '/api/remote-access/mode', { mode: 'off' }, { cookie }),
  ]);
  assert.equal(racedRestore.status, 403);
  assert.equal(racedSwitch.status, 200);
  assert.equal(await persistedMode(), 'off');

  // Direct loopback restores the settings block, but the machine's real
  // remote-access door mode is never taken from the backup file.
  const desktop = await post(base, '/api/backup/import', staleBackup, { cookie });
  assert.equal(desktop.status, 200);
  assert.equal(await persistedMode(), 'off');

  const unc = await post(base, '/api/backup/import', {
    settings: { ...current, optionsPath: '\\\\server\\share\\options.json' },
  }, { cookie });
  assert.equal(unc.status, 400);
});

test('backup import ไม่รับโหมดจากไฟล์: CF-Connecting-IP ปลอมไม่ถูกเชื่อเมื่อเครื่องเปิด Funnel', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  await setRemoteMode(store, 'tailscale-funnel');
  const settingsFile = path.join(store.root, 'settings.json');
  const current = JSON.parse(await readFile(settingsFile, 'utf8'));

  // ไฟล์สำรองพยายามตั้ง cloudflare-tunnel ขณะที่ประตูจริงคือ Funnel
  const backup = {
    settings: { ...current, remoteAccess: {
      ...current.remoteAccess, mode: 'cloudflare-tunnel', tailscaleFunnel: { url: 'https://other.example.ts.net' },
    } },
  };
  const response = await post(base, '/api/backup/import', backup, { cookie });
  assert.equal(response.status, 200);

  // โหมดที่เขียนลงดิสก์ต้องยังเป็น Funnel (ไม่รับ cloudflare-tunnel จากไฟล์)
  const persisted = JSON.parse(await readFile(settingsFile, 'utf8')).remoteAccess.mode as string;
  assert.equal(persisted, 'tailscale-funnel');

  // activeMode ที่ server อ่านได้จึงเป็น Funnel → CF-Connecting-IP ปลอมถูกเมิน
  // (เชื่อเฉพาะ rightmost X-Forwarded-For) ไม่ใช่ถูกเชื่อเป็น client IP
  const req = {
    headers: { ...proxyHeaders, host: '127.0.0.1:3000', 'cf-connecting-ip': '203.0.113.66' },
    socket: { remoteAddress: '127.0.0.1' },
  } as never;
  const proxy = trustedProxyForRequest(req, (await store.getSettings()).remoteAccess, 3000);
  assert.equal(getClientKey(req, proxy, 3000), 'ip:198.51.100.10');
});

test('GET /api/state คืน dataDir เป็นข้อความแสดงผล ไม่ใช่ path จริง (B3)', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  // direct loopback → คืนข้อความแสดงผลเท่านั้น ไม่ใช่ store.root
  const direct = await fetch(`${base}/api/state`, { headers: { cookie } });
  assert.equal(direct.status, 200);
  const directBody = await direct.json();
  assert.equal(directBody.dataDir, '%USERPROFILE%\\.orca\\console-data');
  assert.notEqual(directBody.dataDir, store.root);

  // ผ่าน proxy → ละฟิลด์ dataDir
  const proxied = await fetch(`${base}/api/state`, { headers: { ...proxyHeaders, cookie } });
  assert.equal(proxied.status, 200);
  const proxiedBody = await proxied.json();
  assert.equal('dataDir' in proxiedBody, false);
});

test('logout allDevices จากมือถือไม่เพิกถอนอุปกรณ์ แต่ direct loopback เพิกถอนได้', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  const pairing = await (await post(base, '/api/pairing/create', {}, { cookie })).json();
  const redeemed = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: 'มือถือ' }, proxyHeaders);
  assert.equal(redeemed.status, 200);
  const deviceToken = (await redeemed.json()).token as string;
  const deviceHeaders = { authorization: `Bearer ${deviceToken}` };

  const remoteLogout = await post(base, '/api/logout', { allDevices: true }, { ...proxyHeaders, cookie });
  assert.equal(remoteLogout.status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: deviceHeaders })).status, 200);

  const relogin = await login(base, PASSWORD);
  assert.equal(relogin.status, 200);
  const freshCookie = (relogin.headers.get('set-cookie') || '').split(';')[0];
  const desktopLogout = await post(base, '/api/logout', { allDevices: true }, { cookie: freshCookie });
  assert.equal(desktopLogout.status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: deviceHeaders })).status, 401);
});

test('logout allPasswordSessions ล้างทุกเซสชันรหัสผ่านและไม่แตะอุปกรณ์ที่จับคู่', async () => {
  const store = await tempStore();
  const base = await start(store);
  const desktopCookie = await setupPassword(base);

  const pairing = await (await post(base, '/api/pairing/create', {}, { cookie: desktopCookie })).json();
  const redeemed = await post(base, '/api/pairing/redeem', { code: pairing.code, deviceName: 'มือถือ' }, proxyHeaders);
  assert.equal(redeemed.status, 200);
  const deviceToken = (await redeemed.json()).token as string;
  const deviceHeaders = { authorization: `Bearer ${deviceToken}` };

  const second = await login(base, PASSWORD);
  assert.equal(second.status, 200);
  const secondCookie = (second.headers.get('set-cookie') || '').split(';')[0];

  const logout = await post(base, '/api/logout', { allPasswordSessions: true }, { cookie: desktopCookie });
  assert.equal(logout.status, 200);
  assert.deepEqual(await logout.json(), { ok: true });
  assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);

  // Every password session goes — the caller's included — and the cookie clears.
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: desktopCookie } })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: secondCookie } })).status, 401);
  assert.equal((await login(base, PASSWORD)).status, 200);

  // Paired devices are untouched: the phone pass still authenticates and the
  // device list still shows it.
  assert.equal((await fetch(`${base}/api/state`, { headers: deviceHeaders })).status, 200);
  const relogin = await login(base, PASSWORD);
  const freshCookie = (relogin.headers.get('set-cookie') || '').split(';')[0];
  const devices = await (await fetch(`${base}/api/devices`, { headers: { cookie: freshCookie } })).json();
  assert.equal(devices.devices.length, 1);
  assert.equal(devices.devices[0].name, 'มือถือ');

  // A paired caller may run the same action: still only password sessions go.
  const third = await login(base, PASSWORD);
  const thirdCookie = (third.headers.get('set-cookie') || '').split(';')[0];
  const fromPhone = await post(base, '/api/logout', { allPasswordSessions: true }, { ...proxyHeaders, ...deviceHeaders });
  assert.equal(fromPhone.status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: thirdCookie } })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: deviceHeaders })).status, 200);
});

test('delayFn ถูกฉีดเข้าทั้ง login และ pairing redeem โดยไม่ต้องรอเวลาจริง', async () => {
  const delays: number[] = [];
  const store = await tempStore();
  const base = await start(store, {
    delay: async (ms) => {
      delays.push(ms);
    },
  });
  await setupPassword(base);
  await setRemoteMode(store, 'tailscale-funnel');
  const startedAt = Date.now();

  const loginHeaders = { ...proxyHeaders, 'x-forwarded-for': '203.0.113.71' };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.equal((await login(base, 'wrong-password', loginHeaders)).status, 401);
  }
  assert.deepEqual(delays.splice(0), [1000, 3000]);

  const redeemHeaders = { ...proxyHeaders, 'x-forwarded-for': '203.0.113.72' };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, redeemHeaders);
    assert.equal(response.status, 401);
  }
  assert.deepEqual(delays, [1000, 3000]);
  assert.ok(Date.now() - startedAt < 2000, 'injected delays must not wait real seconds');
});

test('request helpers: loopback-direct, proxy headers, trusted X-Forwarded-Proto และ client key', async () => {
  const store = await tempStore();
  const server = createServerV2(store, { publicDir: path.resolve('public'), cliRunner: createFakeRunner() });
  const seen: Array<{ loopback: boolean; https: boolean; key: string; proxy: boolean }> = [];
  server.on('request', (req) => {
    const listenPort = req.socket.localPort ?? 0;
    seen.push({
      loopback: isLoopbackDirect(req, listenPort),
      https: isRequestHttps(req),
      key: getClientKey(req, null, listenPort),
      proxy: hasProxyHeaders(req),
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  servers.push(server);
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;

  await fetch(`${base}/api/health`);
  await fetch(`${base}/api/health`, { headers: { 'x-forwarded-for': '198.51.100.7', 'x-forwarded-proto': 'https' } });
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(seen[0].loopback, true);
  assert.equal(seen[0].https, false);
  assert.equal(seen[0].key, 'loopback-direct');
  assert.equal(seen[1].loopback, false);
  assert.equal(seen[1].https, false);
  assert.equal(seen[1].key, 'proxy-unknown', 'โหมด off ห้ามเชื่อ proxy header');

  assert.equal(isAllowedLoopbackHost(`127.0.0.1:${address.port}`, address.port), true);
  assert.equal(isAllowedLoopbackHost(`localhost:${address.port}`, address.port), true);
  assert.equal(isAllowedLoopbackHost(`[::1]:${address.port}`, address.port), true);
  assert.equal(isAllowedLoopbackHost(`attacker.example:${address.port}`, address.port), false);
  assert.equal(isAllowedLoopbackHost(`127.0.0.1.nip.io:${address.port}`, address.port), false);
  assert.equal(normalizeClientIp('::ffff:198.51.100.9'), '198.51.100.9');
  assert.equal(normalizeClientIp('not-an-ip'), null);
  assert.equal(expectedRequestOrigin({ headers: { host: `localhost:${address.port}` }, socket: { remoteAddress: '127.0.0.1' } } as never), `http://localhost:${address.port}`);
});

// ---------------------------------------------------------------------------
// H3-8 · real-PC detection (Host / Origin / Sec-Fetch-Site / Content-Type)
// ---------------------------------------------------------------------------

function portOf(base: string): number {
  return Number(new URL(base).port);
}

test('H3-8 (ก) DNS rebinding Host is 403 on static and every PC route', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  const port = portOf(base);
  const host = `attacker.example:${port}`;
  const json = { host, 'content-type': 'application/json' };

  for (const [method, route, body] of [
    ['GET', '/api/auth-state', undefined],
    ['GET', '/api/health', undefined],
    ['GET', '/', undefined],
    ['POST', '/api/setup', JSON.stringify({ password: PASSWORD })],
    ['POST', '/api/pairing/create', '{}'],
    ['POST', '/api/login', JSON.stringify({ password: PASSWORD })],
  ] as Array<[string, string, string | undefined]>) {
    const response = await rawRequest(port, method, route, json, body);
    assert.equal(response.status, 403, `${method} ${route}`);
  }
  assert.equal((await store.getSettings()).passwordHash, undefined, 'ห้ามตั้งรหัสผ่านจาก DNS rebinding');
});

test('H3-8 (ข) cross-origin text/plain POST is 403 before state/rate/scrypt', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  const port = portOf(base);
  const crossOrigin = {
    origin: 'https://attacker.example',
    'sec-fetch-site': 'cross-site',
    'content-type': 'text/plain',
  };

  const setup = await rawRequest(port, 'POST', '/api/setup', crossOrigin, JSON.stringify({ password: PASSWORD }));
  assert.equal(setup.status, 403);
  assert.equal((await store.getSettings()).passwordHash, undefined);

  await setupPassword(base);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await rawRequest(port, 'POST', '/api/login', crossOrigin, JSON.stringify({ password: 'wrong-password' }));
    assert.equal(response.status, 403, `cross-origin attempt ${attempt + 1}`);
  }
  assert.equal((await login(base, PASSWORD)).status, 200, 'คีย์ loopback-direct ต้องไม่ถูกล็อกจากคำขอข้ามต้นทาง');
});

test('H3-8 (ค) Origin null, Host/Origin mismatch and same-site are 403', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  await setupPassword(base);
  const port = portOf(base);
  const host = `127.0.0.1:${port}`;

  const nullOrigin = await rawRequest(port, 'POST', '/api/login', {
    host, origin: 'null', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json',
  }, JSON.stringify({ password: PASSWORD }));
  assert.equal(nullOrigin.status, 403);

  const mismatched = await rawRequest(port, 'POST', '/api/login', {
    host, origin: `http://localhost:${port}`, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json',
  }, JSON.stringify({ password: PASSWORD }));
  assert.equal(mismatched.status, 403);

  const sameSite = await rawRequest(port, 'POST', '/api/login', {
    host, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-site', 'content-type': 'application/json',
  }, JSON.stringify({ password: PASSWORD }));
  assert.equal(sameSite.status, 403);
});

test('H3-8 (ง) local text/plain JSON routes get 415 before state/rate/scrypt', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  const port = portOf(base);
  const textPlain = { 'content-type': 'text/plain' };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await rawRequest(port, 'POST', '/api/setup', textPlain, JSON.stringify({ password: PASSWORD }));
    assert.equal(response.status, 415, `setup attempt ${attempt + 1}`);
  }
  const state = await (await fetch(`${base}/api/auth-state`)).json();
  assert.equal(state.needsSetup, true, 'ต้องยังไม่ตั้งรหัสผ่าน');

  await setupPassword(base);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await rawRequest(port, 'POST', '/api/login', textPlain, JSON.stringify({ password: 'wrong-password' }));
    assert.equal(response.status, 415, `login attempt ${attempt + 1}`);
  }
  assert.equal((await login(base, PASSWORD)).status, 200, '415 ต้องไม่นับเป็นความผิดของ rate limiter');
});

test('H3-8 (จ) correct PC Host/Origin/Sec-Fetch-Site combinations are accepted', async () => {
  const store = await tempStore();
  const base = await start(store);
  const port = portOf(base);
  const cases: Array<{ name: string; headers: Record<string, string> }> = [
    { name: '127 + same-origin', headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' } },
    { name: 'localhost no origin', headers: { host: `localhost:${port}` } },
    { name: '[::1] no origin', headers: { host: `[::1]:${port}` } },
    { name: 'CLI no origin', headers: { host: `127.0.0.1:${port}` } },
  ];
  for (const entry of cases) {
    const response = await rawRequest(port, 'GET', '/api/auth-state', entry.headers);
    assert.equal(response.status, 200, entry.name);
    assert.equal(JSON.parse(response.body).isLoopbackDirect, true, entry.name);
  }
});

// ---------------------------------------------------------------------------
// H3-9 · mode-aware trusted client-address headers
// ---------------------------------------------------------------------------

test('C4 only configured HTTPS proxy traffic may reach the shell or set a Secure cookie', async () => {
  const store = await tempStore();
  const base = await start(store, { remote: 'off' });
  const port = portOf(base);
  await setupPassword(base);
  const attempt = (headers: Record<string, string>) =>
    rawRequest(port, 'POST', '/api/login', { ...jsonHeaders, ...headers }, JSON.stringify({ password: PASSWORD }));
  const blocked = async (headers: Record<string, string>) => {
    const response = await attempt(headers);
    assert.equal(response.status, 403, JSON.stringify(headers));
    assert.equal(response.headers['set-cookie'], undefined);
  };
  const trusted = { ...proxyHeaders, origin: `https://${tailscaleHost}` };

  await blocked(trusted);
  assert.equal((await rawRequest(port, 'GET', '/', proxyHeaders)).status, 403);
  assert.equal((await rawRequest(port, 'GET', '/api/auth-state', proxyHeaders)).status, 403);
  await setRemoteMode(store, 'tailscale-funnel');
  await blocked({ ...trusted, host: 'other.example.test' });
  await blocked({ ...trusted, origin: 'https://other.example.test', 'x-forwarded-host': 'other.example.test' });
  await blocked({ ...trusted, 'x-forwarded-host': `${tailscaleHost}, other.example.test` });
  await blocked({ ...trusted, 'x-forwarded-proto': 'https, http' });
  await blocked({ ...trusted, 'x-forwarded-proto': 'http' });
  await blocked({ ...trusted, origin: `http://${tailscaleHost}` });
  const accepted = await attempt(trusted);
  assert.equal(accepted.status, 200);
  assert.match(String(accepted.headers['set-cookie']), /; Secure$/);
  const direct = await attempt({});
  assert.equal(direct.status, 200);
  assert.doesNotMatch(String(direct.headers['set-cookie']), /; Secure/);

  await setRemoteMode(store, 'tailscale-serve');
  await blocked({ ...trusted, 'tailscale-funnel-request': '?1' });
  assert.equal((await attempt(trusted)).status, 200);

  await setRemoteMode(store, 'cloudflare-tunnel');
  const cloudflare = { ...cloudflareHeaders, origin: `https://${cloudflareHost}` };
  await blocked(trusted);
  await blocked({ ...cloudflare, host: tailscaleHost });
  await blocked({ ...cloudflare, 'cf-access-jwt-assertion': '' });
  await blocked({ ...cloudflare, 'x-forwarded-host': tailscaleHost });
  await blocked({ ...cloudflare, 'x-forwarded-proto': 'http' });
  const cloudflareLogin = await attempt(cloudflare);
  assert.equal(cloudflareLogin.status, 200);
  assert.match(String(cloudflareLogin.headers['set-cookie']), /; Secure$/);

  const remote = (await store.getSettings()).remoteAccess;
  await store.saveSettings({ remoteAccess: {
    ...remote,
    cloudflareTunnel: { ...remote.cloudflareTunnel, accessConfigured: false },
  } });
  await blocked(cloudflare);
  await writeFile(path.join(store.root, 'settings.json'), '{ invalid');
  await blocked(cloudflare);
});

test('H3-9 forged client-IP headers cannot bypass lockout in any mode', async () => {
  const cases: Array<{ mode: Settings['remoteAccess']['mode']; headers: (attempt: number) => Record<string, string> }> = [
    {
      mode: 'tailscale-funnel',
      headers: (attempt) => ({ ...proxyHeaders, 'cf-connecting-ip': `203.0.113.${attempt}` }),
    },
    {
      mode: 'tailscale-serve',
      headers: (attempt) => ({ ...proxyHeaders, 'x-forwarded-for': `203.0.113.${attempt}, 198.51.100.11`, 'cf-connecting-ip': `203.0.113.${attempt}` }),
    },
    {
      mode: 'cloudflare-tunnel',
      headers: (attempt) => ({ ...cloudflareHeaders, 'cf-connecting-ip': '198.51.100.20', 'x-forwarded-for': `203.0.113.${attempt}` }),
    },
    {
      mode: 'cloudflare-tunnel',
      headers: (attempt) => ({ ...cloudflareHeaders, 'cf-connecting-ip': 'invalid', 'x-forwarded-for': `203.0.113.${attempt}, 198.51.100.21` }),
    },
    {
      mode: 'tailscale-funnel',
      headers: (attempt) => ({ ...proxyHeaders, 'x-forwarded-for': `203.0.113.${attempt}, not-an-ip` }),
    },
  ];

  for (const entry of cases) {
    const store = await tempStore();
    const base = await start(store, { delay: async () => undefined });
    await setupPassword(base);
    await setRemoteMode(store, entry.mode);
    const port = portOf(base);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await rawRequest(port, 'POST', '/api/login', { ...jsonHeaders, ...entry.headers(attempt) }, JSON.stringify({ password: 'wrong-password' }));
      if (attempt < 5) {
        assert.equal(response.status, 401, `${entry.mode} attempt ${attempt}`);
      } else {
        assert.equal(response.status, 429, `${entry.mode} attempt 5`);
        assert.equal(Number(response.headers['retry-after']), 900);
      }
    }
    assert.equal((await login(base, PASSWORD)).status, 200, `${entry.mode}: loopback-direct must stay usable`);
  }

  // Non-loopback socket: forged headers are ignored and the socket IP is the key.
  const lanReq = {
    headers: { 'cf-connecting-ip': '203.0.113.99', 'x-forwarded-for': '203.0.113.98' },
    socket: { remoteAddress: '192.0.2.10' },
  } as never;
  assert.equal(getClientKey(lanReq, null, 3000), 'ip:192.0.2.10');
  const limiter = new InMemoryAuthRateLimiter();
  let last = limiter.check('ip:192.0.2.10', true, 1_000);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    last = limiter.recordFailure('ip:192.0.2.10', true, 1_000 + attempt);
  }
  assert.equal(last.allowed, false);
  assert.equal(last.retryAfterSec, 900);
});

// ---------------------------------------------------------------------------
// H3-10 · change-password rate limit + shared scrypt semaphore
// ---------------------------------------------------------------------------

test('H3-10 (ก) paired phone current-password failures lock at 5 with Retry-After 900', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  const desktop = await setupPassword(base);
  const phone = await pairPhone(base, desktop, 'มือถือ H3-10');
  const headers = { ...proxyHeaders, authorization: `Bearer ${phone}` };

  const statuses: number[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await post(base, '/api/change-password', {
      currentPassword: 'wrong-password',
      newPassword: 'replacement-123',
    }, headers);
    statuses.push(response.status);
  }
  assert.deepEqual(statuses.slice(0, 4), [400, 400, 400, 400]);
  assert.equal(statuses[4], 429);
  const locked = await post(base, '/api/change-password', {
    currentPassword: 'wrong-password',
    newPassword: 'replacement-123',
  }, headers);
  assert.equal(locked.status, 429);
  assert.equal(Number(locked.headers.get('retry-after')), 900);
});

test('H3-10 (ข) change-password shares the two-slot scrypt semaphore with login', async (t) => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  const cookie = await setupPassword(base);

  const verification = pauseScrypt(t, 2);
  const signedIn = login(base, PASSWORD);
  const passwordChange = post(base, '/api/change-password', {
    currentPassword: 'wrong-password', newPassword: 'replacement-123',
  }, { cookie });
  await verification.paused;
  try {
    const rejected = await login(base, PASSWORD);
    assert.equal(rejected.status, 429);
    assert.equal(Number(rejected.headers.get('retry-after')), 5);
  } finally {
    verification.resume();
  }
  assert.equal((await signedIn).status, 200);
  assert.equal((await passwordChange).status, 400);
});

test('H3-10 (ค) PC-only signOutAllDevices is 403 and does not count as a failure', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  const desktop = await setupPassword(base);
  const phone = await pairPhone(base, desktop, 'มือถือ H3-10c');
  const headers = { ...proxyHeaders, authorization: `Bearer ${phone}` };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await post(base, '/api/change-password', {
      currentPassword: 'wrong-password',
      newPassword: 'replacement-123',
      signOutAllDevices: true,
    }, headers);
    assert.equal(response.status, 403);
  }
  const unchecked = await post(base, '/api/change-password', {
    currentPassword: 'wrong-password',
    newPassword: 'replacement-123',
  }, headers);
  assert.equal(unchecked.status, 400, '403 PC-only ต้องไม่นับเพิ่มใน rate limiter');
});

// ---------------------------------------------------------------------------
// H3-11 · server/desktop/remoteAccess are PC-only settings fields
// ---------------------------------------------------------------------------

test('H3-11 POST /api/settings: server/desktop/remoteAccess are 403 off the PC', async () => {
  const store = await tempStore();
  const base = await start(store);
  const desktop = await setupPassword(base);
  const phone = await pairPhone(base, desktop, 'มือถือ H3-11');
  const headers = { ...proxyHeaders, authorization: `Bearer ${phone}` };
  const settingsFile = path.join(store.root, 'settings.json');
  const before = await readFile(settingsFile, 'utf8');

  for (const body of [
    { server: { port: 9999 } },
    { desktop: { autoStart: false } },
    { remoteAccess: { mode: 'tailscale-funnel' } },
  ]) {
    const response = await post(base, '/api/settings', body, headers);
    assert.equal(response.status, 403, JSON.stringify(body));
  }
  assert.equal(await readFile(settingsFile, 'utf8'), before, 'ห้ามเขียน settings จากระยะไกล');

  const allowed = await post(base, '/api/settings', {
    coordinatorProvider: 'codex',
    globalBlocked: [{ id: 'b1', provider: 'claude', model: '*', effort: '*', reason: 'test' }],
  }, headers);
  assert.equal(allowed.status, 200, 'ฟิลด์ที่ไม่ใช่ PC-only ยังแก้ได้จากมือถือ');

  const loopback = await post(base, '/api/settings', {
    server: { port: 4321 },
    desktop: { autoStart: false, minimizeToTray: true, autoCheckUpdates: true },
    remoteAccess: { ...(await store.getSettings()).remoteAccess, mode: 'off' },
    coordinatorProvider: 'claude',
  }, { cookie: desktop });
  assert.equal(loopback.status, 200, 'direct loopback แก้ได้ครบ');
  assert.equal((await store.getSettings()).server.port, 4321);
});

// ---------------------------------------------------------------------------
// Data-source path settings are PC-only.
// ---------------------------------------------------------------------------

test('C1 stale paths in a remote settings save cannot undo a concurrent PC save', async (t) => {
  const store = await tempStore();
  const base = await start(store);
  const desktop = await setupPassword(base);
  const phoneToken = await pairPhone(base, desktop, 'มือถือ paths');
  const phone = { ...proxyHeaders, authorization: `Bearer ${phoneToken}` };
  const oldPaths = Object.fromEntries(SOURCE_PATH_FIELDS.map((field) => [field, path.join(store.root, `old-${field}.json`)]));
  const newPaths = Object.fromEntries(SOURCE_PATH_FIELDS.map((field) => [field, path.join(store.root, `new-${field}.json`)]));
  assert.equal((await post(base, '/api/settings', oldPaths, { cookie: desktop })).status, 200);

  const save = store.saveSettings.bind(store);
  let beginWrite!: () => void;
  const resume = new Promise<void>((resolve) => { beginWrite = resolve; });
  const remoteReady = new Promise<void>((resolve) => {
    t.mock.method(store, 'saveSettings', async (patch: Partial<Settings>) => {
      if (patch.coordinatorProvider === 'codex') {
        resolve();
        await resume;
      }
      return save(patch);
    });
  });
  const remoteSave = post(base, '/api/settings', { ...oldPaths, coordinatorProvider: 'codex' }, phone);
  await remoteReady;
  try {
    assert.equal((await post(base, '/api/settings', newPaths, { cookie: desktop })).status, 200);
  } finally {
    beginWrite();
  }
  assert.equal((await remoteSave).status, 200);

  // Proxy password sessions also silently omit attempted path changes.
  assert.equal((await post(base, '/api/settings', oldPaths, { ...proxyHeaders, cookie: desktop })).status, 200);
  const saved = await store.getSettings();
  for (const field of SOURCE_PATH_FIELDS) assert.equal(saved[field], newPaths[field]);
  assert.equal(saved.coordinatorProvider, 'codex');
});

// ---------------------------------------------------------------------------
// The settings tab shows source paths and device controls according to the caller.
// ---------------------------------------------------------------------------

function settingsTabApp(isPc: boolean): any {
  return {
    isLoopbackDirect: isPc,
    canManage: () => isPc,
    state: {
      settings: {
        optionsPath: 'C:\\data\\options.json',
        sundayThresholdsPath: 'C:\\data\\thresholds.json',
        sundayLatestReadingPath: 'C:\\data\\latest.json',
        coordinatorProvider: 'claude',
      },
    },
    options: { optionsByProvider: { claude: { label: 'Claude' } } },
    ui: { selectedMode: 'off' },
    remoteStatus: () => ({
      mode: 'off', preferredMode: 'off', options: [], port: 3000, tailscale: {}, cloudflare: {},
    }),
    devices: () => [
      { id: 'dev-current', name: 'Current', isCurrent: true },
      { id: 'dev-other', name: 'Other', isCurrent: false },
    ],
    formatRelative: () => '',
    isDesktop: () => false,
  };
}

function renderSettingsTab(isPc: boolean): string {
  const context: any = {};
  vm.runInNewContext(fs.readFileSync(path.resolve('public/components/settings-panel.js'), 'utf8'), context);
  return context.OrcaSettingsPanel.render(settingsTabApp(isPc));
}

test('C7 and C8 settings tab hides source paths and other device revocation on mobile', () => {
  const inputTag = (html: string, name: string): string =>
    html.match(new RegExp('<input name="' + name + '"[^>]*>'))?.[0] || '';

  const phoneHtml = renderSettingsTab(false);
  for (const name of SOURCE_PATH_FIELDS) assert.equal(inputTag(phoneHtml, name), '');
  assert.match(phoneHtml, /เปลี่ยนได้เฉพาะบนเครื่องคอมหลัก/);
  assert.match(phoneHtml, /<select name="coordinatorProvider">/, 'ฟิลด์อื่นยังแก้ได้จากมือถือ');
  assert.match(phoneHtml, /data-revoke-device="dev-current"/);
  assert.doesNotMatch(phoneHtml, /data-revoke-device="dev-other"/);

  const pcHtml = renderSettingsTab(true);
  for (const name of SOURCE_PATH_FIELDS) {
    assert.ok(inputTag(pcHtml, name), `missing input for ${name}`);
    assert.doesNotMatch(inputTag(pcHtml, name), /readonly/, `${name} ต้องแก้ได้บนเครื่องคอมหลัก`);
  }
  assert.match(pcHtml, /data-revoke-device="dev-other"/);
});

test('C7 remote state, settings saves and backup export omit all local source paths', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  const desktop = { cookie };
  const phone = { ...proxyHeaders, cookie };
  const paths = Object.fromEntries(SOURCE_PATH_FIELDS.map((field) => [field, path.join(store.root, `${field}.json`)]));
  assert.equal((await post(base, '/api/settings', paths, desktop)).status, 200);

  const created = await post(base, '/api/profiles/new', { name: 'Path test' }, desktop);
  assert.equal(created.status, 200);
  const { profile } = await created.json();
  assert.equal((await post(base, '/api/profiles', profile, desktop)).status, 200);
  assert.equal((await post(base, '/api/active', { id: profile.id }, desktop)).status, 200);

  const get = async (route: string, headers: Record<string, string>) => {
    const response = await fetch(`${base}${route}`, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  const pcState = await get('/api/state', desktop);
  const pcBackup = await get('/api/backup/export', desktop);
  const state = await get('/api/state', phone);
  const backup = await get('/api/backup/export', phone);
  const saved = await post(base, '/api/settings', { coordinatorProvider: 'codex' }, phone);
  assert.equal(saved.status, 200);

  for (const settings of [state.settings, backup.settings, (await saved.json()).settings]) {
    for (const field of SOURCE_PATH_FIELDS) assert.equal(Object.hasOwn(settings, field), false);
  }
  assert.equal(Object.hasOwn(state, 'dataDir'), false);
  assert.equal(Object.hasOwn(state.active, 'sources'), false);
  assert.equal(Object.hasOwn(backup.activeProfile, 'sources'), false);
  assert.ok(!JSON.stringify({ state, backup }).includes(JSON.stringify(store.root).slice(1, -1)));
  for (const field of SOURCE_PATH_FIELDS) {
    assert.equal(pcState.settings[field], paths[field]);
    assert.equal(pcBackup.settings[field], paths[field]);
  }
  assert.equal(pcState.active.sources.optionsPath, paths.optionsPath);
  assert.equal(pcBackup.activeProfile.sources.sundayLatestReadingPath, paths.sundayLatestReadingPath);

  assert.equal((await post(base, '/api/backup/import', backup, desktop)).status, 200);
  const restored = await store.getSettings();
  for (const field of SOURCE_PATH_FIELDS) assert.equal(restored[field], paths[field]);
});
// ---------------------------------------------------------------------------
// Reviewer fix · backup export never carries credential material
// ---------------------------------------------------------------------------

test('GET /api/backup/export ไม่ส่ง passwordHash/passwordSalt', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);
  const backup = await (await fetch(`${base}/api/backup/export`, { headers: { cookie } })).json();
  assert.equal('passwordHash' in (backup.settings || {}), false);
  assert.equal('passwordSalt' in (backup.settings || {}), false);
  assert.equal('devices' in backup, false);
  assert.equal('sessions' in backup, false);
});

// ---------------------------------------------------------------------------
// Part B r2 Fix #1 · import ของ backup ที่ export เองต้องไม่เปิด /api/setup กลับมา
// ---------------------------------------------------------------------------

test('export → import backup คงรหัสผ่านเดิม: /api/setup ยังปิด และล็อกอินเดิมยังใช้ได้', async () => {
  const store = await tempStore();
  const base = await start(store);
  const cookie = await setupPassword(base);

  const backup = await (await fetch(`${base}/api/backup/export`, { headers: { cookie } })).json();
  const imported = await post(base, '/api/backup/import', backup, { cookie });
  assert.equal(imported.status, 200);
  assert.ok((await imported.json()).restored >= 1);

  const state = await (await fetch(`${base}/api/auth-state`)).json();
  assert.equal(state.needsSetup, false, '/api/setup ต้องไม่กลับมาเปิดหลัง import');
  assert.equal((await post(base, '/api/setup', { password: 'another-password-1' })).status, 409);
  assert.equal((await login(base, PASSWORD)).status, 200);
  assert.equal((await login(base, 'another-password-1')).status, 401);
});

// ---------------------------------------------------------------------------
// Later item 3 · malformed percent-encoding ต้องไม่กลายเป็น 500
// ---------------------------------------------------------------------------

test('cookie/URL param ที่ percent-encoding ผิดต้องไม่ทำให้เกิด 500', async () => {
  const store = await tempStore();
  const base = await start(store);
  const port = Number(new URL(base).port);
  await setupPassword(base);

  const authState = await rawRequest(port, 'GET', '/api/auth-state', { cookie: 'orca_session=%E0%A4%A' });
  assert.equal(authState.status, 200);
  assert.equal(JSON.parse(authState.body).authenticated, false);

  const badParam = await rawRequest(port, 'DELETE', '/api/devices/%E0%A4%A');
  assert.equal(badParam.status, 401, 'malformed path param ต้องถูกปฏิเสธด้วย 401 ก่อนถึง handler');
});

// ---------------------------------------------------------------------------
// H3-12 · Optional PC Password state matrix S1–S5 & remote never bypassed
// ---------------------------------------------------------------------------

test('H3-12 optional PC password S1-S5: PC loopback-bypass works only when OFF and healthy; remote is never bypassed', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });

  // S1: fresh install (hasPassword=false, requirePasswordOnPc=true)
  const s1Pc = await (await fetch(`${base}/api/auth-state`)).json();
  assert.equal(s1Pc.authenticated, false);
  assert.equal(s1Pc.needsSetup, true);
  assert.equal(s1Pc.hasPassword, false);
  assert.equal(s1Pc.requirePasswordOnPc, true);
  assert.equal(s1Pc.setupRequiredOnPc, true);

  // S2 -> S3: setup with requirePasswordOnPc: false
  const setupRes = await post(base, '/api/setup', { password: PASSWORD, requirePasswordOnPc: false });
  assert.equal(setupRes.status, 200);
  const setupBody = await setupRes.json();
  assert.equal(setupBody.requirePasswordOnPc, false);
  const pcCookie = (setupRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(pcCookie);

  // S3 on PC without cookie -> loopback-bypass
  const s3PcAuth = await (await fetch(`${base}/api/auth-state`)).json();
  assert.equal(s3PcAuth.authenticated, true);
  assert.equal(s3PcAuth.authMethod, 'loopback-bypass');
  assert.equal(s3PcAuth.requirePasswordOnPc, false);
  assert.equal(s3PcAuth.hasPassword, true);
  assert.equal((await fetch(`${base}/api/state`)).status, 200);

  // S3 via proxy without cookie -> NEVER bypassed, /api/auth-state returns only 4 minimal fields
  const s3RemoteAuth = await (await fetch(`${base}/api/auth-state`, { headers: proxyHeaders })).json();
  assert.deepEqual(Object.keys(s3RemoteAuth).sort(), ['authenticated', 'isLoopbackDirect', 'needsSetup', 'settingsError']);
  assert.equal(s3RemoteAuth.authenticated, false);
  assert.equal((await fetch(`${base}/api/state`, { headers: proxyHeaders })).status, 401);

  // S4: no password + requirePasswordOnPc=false + paired phone
  const phoneToken = await pairPhone(base, pcCookie, 'มือถือ S4');
  const rawSettings = JSON.parse(await readFile(path.join(store.root, 'settings.json'), 'utf8'));
  delete rawSettings.passwordHash;
  delete rawSettings.passwordSalt;
  rawSettings.auth = { requirePasswordOnPc: false };
  await writeFile(path.join(store.root, 'settings.json'), JSON.stringify(rawSettings, null, 2), 'utf8');

  const s4PcAuth = await (await fetch(`${base}/api/auth-state`)).json();
  assert.equal(s4PcAuth.authenticated, true);
  assert.equal(s4PcAuth.authMethod, 'loopback-bypass');
  assert.equal(s4PcAuth.hasPassword, false);
  assert.equal(s4PcAuth.needsSetup, false);
  assert.equal((await fetch(`${base}/api/state`)).status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: { ...proxyHeaders, authorization: `Bearer ${phoneToken}` } })).status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: proxyHeaders })).status, 401);
  assert.equal((await post(base, '/api/login', { password: PASSWORD }, proxyHeaders)).status, 401);

  // S5: corrupt settings.json after OFF -> fail-closed, NEVER loopback-bypass
  await writeFile(path.join(store.root, 'settings.json'), '{broken', 'utf8');
  const s5PcAuth = await (await fetch(`${base}/api/auth-state`)).json();
  assert.equal(s5PcAuth.authenticated, false);
  assert.equal(s5PcAuth.settingsError, true);
  assert.equal(s5PcAuth.needsSetup, false);
  assert.equal((await fetch(`${base}/api/state`)).status, 401);
  assert.equal((await post(base, '/api/setup', { password: PASSWORD })).status, 503);
});

// ---------------------------------------------------------------------------
// H3-13 · PC Password OFF still enforces Gate 0–3 (anti-CSRF & anti-DNS-rebinding)
// ---------------------------------------------------------------------------

test('H3-13 requirePasswordOnPc=false still enforces Gate 0-3 (Host, Origin, Sec-Fetch-Site, Content-Type)', async () => {
  const store = await tempStore();
  const base = await start(store);
  const port = Number(new URL(base).port);
  assert.equal((await post(base, '/api/setup', { password: PASSWORD, requirePasswordOnPc: false })).status, 200);

  // Confirm legitimate loopback-bypass works first
  assert.equal((await fetch(`${base}/api/state`)).status, 200);

  // (ก) Cross-origin POST /api/settings & /api/profiles
  const csrfPost = await rawRequest(port, 'POST', '/api/settings', {
    host: `127.0.0.1:${port}`,
    origin: 'https://evil.example',
    'sec-fetch-site': 'cross-site',
    'content-type': 'application/json',
  }, JSON.stringify({ coordinatorProvider: 'codex' }));
  assert.equal(csrfPost.status, 403);

  // (ข) Cross-origin GET /api/state (evil origin, null origin, same-site)
  const crossOriginHeaders: Array<Record<string, string>> = [
    { host: `127.0.0.1:${port}`, origin: 'https://evil.example' },
    { host: `127.0.0.1:${port}`, origin: 'null' },
    { host: `127.0.0.1:${port}`, 'sec-fetch-site': 'same-site' },
  ];
  for (const headers of crossOriginHeaders) {
    const res = await rawRequest(port, 'GET', '/api/state', headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
  }

  // (ค) DNS rebinding Host: evil.example:<port>
  for (const [method, route] of [
    ['GET', '/api/state'],
    ['POST', '/api/settings'],
    ['POST', '/api/pairing/create'],
    ['GET', '/'],
  ] as const) {
    const res = await rawRequest(port, method, route, {
      host: `evil.example:${port}`,
      'content-type': 'application/json',
    }, method === 'POST' ? '{}' : '');
    assert.equal(res.status, 403, `${method} ${route}`);
  }

  // (ง) Cross-host loopback (Host 127.0.0.1 vs Origin localhost)
  const crossLoopback = await rawRequest(port, 'GET', '/api/state', {
    host: `127.0.0.1:${port}`,
    origin: `http://localhost:${port}`,
  });
  assert.equal(crossLoopback.status, 403);

  // (จ) Local non-browser text/plain POST -> 415 at Gate 3
  const plainPost = await rawRequest(port, 'POST', '/api/settings', {
    host: `127.0.0.1:${port}`,
    'content-type': 'text/plain',
  }, JSON.stringify({ coordinatorProvider: 'codex' }));
  assert.equal(plainPost.status, 415);
});

// ---------------------------------------------------------------------------
// H3-14 · PC-only POST /api/auth/pc-policy, password confirmation & PC logout
// ---------------------------------------------------------------------------

test('H3-14 POST /api/auth/pc-policy is PC-only, rate-limited on OFF, and ON from bypass requires login', async () => {
  const store = await tempStore();
  const delays: number[] = [];
  const base = await start(store, { delay: async (ms) => { delays.push(ms); } });
  const desktop = await setupPassword(base);
  const phone = await pairPhone(base, desktop, 'มือถือ H3-14');
  const remotePasswordLogin = await login(base, PASSWORD, proxyHeaders);
  assert.equal(remotePasswordLogin.status, 200);
  const remotePasswordCookie = (remotePasswordLogin.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(remotePasswordCookie);
  const phoneHeaders = { ...proxyHeaders, authorization: `Bearer ${phone}` };

  // (ก) Remote paired phone -> 403 for both /api/auth/pc-policy and /api/settings { auth }
  assert.equal((await post(base, '/api/auth/pc-policy', { requirePasswordOnPc: false, currentPassword: PASSWORD }, phoneHeaders)).status, 403);
  assert.equal((await post(base, '/api/settings', { auth: { requirePasswordOnPc: false } }, phoneHeaders)).status, 403);

  // (ข) PC trying to change auth.requirePasswordOnPc via /api/settings -> 400
  assert.equal((await post(base, '/api/settings', { auth: { requirePasswordOnPc: false } }, { cookie: desktop })).status, 400);

  // (ค) Wrong currentPassword 5 times -> delays 1000/3000 + 429 Retry-After: 900
  const wrongStatuses: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const res = await post(base, '/api/auth/pc-policy', {
      requirePasswordOnPc: false,
      currentPassword: 'wrong-password-1',
    }, { cookie: desktop });
    wrongStatuses.push(res.status);
    if (i === 4) assert.equal(Number(res.headers.get('retry-after')), 900);
  }
  assert.deepEqual(wrongStatuses, [400, 400, 400, 400, 429]);
  assert.deepEqual(delays, [1000, 3000]);

  // (ง) Fresh server: turn OFF with correct password -> logout allPasswordSessions revokes remote password session, returns pcAutoLoginActive: true
  const store2 = await tempStore();
  const base2 = await start(store2, { delay: async () => undefined });
  const pc2 = await setupPassword(base2);
  const remoteLogin2 = await login(base2, PASSWORD, proxyHeaders);
  assert.equal(remoteLogin2.status, 200);
  const remotePass2 = (remoteLogin2.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(remotePass2);
  const turnOff = await post(base2, '/api/auth/pc-policy', {
    requirePasswordOnPc: false,
    currentPassword: PASSWORD,
  }, { cookie: pc2 });
  assert.equal(turnOff.status, 200);
  assert.equal((await store2.getSettings()).auth.requirePasswordOnPc, false);

  const logoutAll = await post(base2, '/api/logout', { allPasswordSessions: true }, { cookie: pc2 });
  assert.equal(logoutAll.status, 200);
  assert.equal((await logoutAll.json()).pcAutoLoginActive, true);
  assert.equal((await fetch(`${base2}/api/state`, { headers: { ...proxyHeaders, cookie: remotePass2 } })).status, 401);
  assert.equal((await fetch(`${base2}/api/state`)).status, 200, 'PC still enters via loopback-bypass');

  // (จ) Turn ON from loopback-bypass -> requiresLogin: true, no Set-Cookie, next PC /api/state is 401
  const turnOn = await post(base2, '/api/auth/pc-policy', { requirePasswordOnPc: true });
  assert.equal(turnOn.status, 200);
  assert.equal(turnOn.headers.get('set-cookie'), null, 'must not issue a session cookie');
  const turnOnBody = await turnOn.json();
  assert.equal(turnOnBody.requiresLogin, true);
  assert.equal((await fetch(`${base2}/api/state`)).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { ...proxyHeaders, cookie: remotePasswordCookie } })).status, 200);
});

test('Blocker 1: POST /api/auth/pc-policy rejects ON->OFF when no password exists (e.g. post-reset retained local device pass)', async () => {
  const store = await tempStore();
  const base = await start(store, { delay: async () => undefined });
  const desktop = await setupPassword(base);
  const localDeviceToken = await pairPhone(base, desktop, 'เครื่องนี้');

  // Reset password: passwordHash removed, requirePasswordOnPc restored to true, paired device retained
  const reset = await store.resetPassword({ trigger: 'tray-dialog', nowMs: 1_000_000 });
  assert.equal(reset.ok, true);
  assert.equal((await store.getSettings()).passwordHash, undefined);
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, true);

  // Retained device token can still authenticate on loopback, but MUST NOT turn PC password OFF without a password
  const attempt = await post(
    base,
    '/api/auth/pc-policy',
    { requirePasswordOnPc: false },
    { authorization: `Bearer ${localDeviceToken}` },
  );
  assert.equal(attempt.status, 400);
  const body = await attempt.json();
  assert.equal(body.code, 'PASSWORD_NOT_SET');
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, true);
});

// ---------------------------------------------------------------------------
// H3-15 · Zero HTTP Password Reset Surface
// ---------------------------------------------------------------------------

test('H3-15 no HTTP endpoint exists to reset the password (401 unauth remote, 404 auth/PC)', async () => {
  const store = await tempStore();
  const base = await start(store);
  const desktop = await setupPassword(base);
  const phone = await pairPhone(base, desktop, 'มือถือ H3-15');
  const hashBefore = (await store.getSettings()).passwordHash;

  const routes: Array<[string, string]> = [
    ['POST', '/api/reset-password'],
    ['POST', '/api/auth/reset'],
    ['DELETE', '/api/password'],
  ];
  for (const [method, route] of routes) {
    // (ก) Unauthenticated remote -> 401
    const remoteUnauth = await fetch(`${base}${route}`, {
      method,
      headers: { ...proxyHeaders, 'content-type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(remoteUnauth.status, 401, `remote unauth ${method} ${route}`);

    // (ข) Paired phone -> 404
    const phoneRes = await fetch(`${base}${route}`, {
      method,
      headers: { ...proxyHeaders, authorization: `Bearer ${phone}`, 'content-type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(phoneRes.status, 404, `phone ${method} ${route}`);

    // (ค) Authenticated PC -> 404
    const pcRes = await fetch(`${base}${route}`, {
      method,
      headers: { cookie: desktop, 'content-type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(pcRes.status, 404, `pc ${method} ${route}`);
  }

  // Also test under loopback-bypass -> 404
  assert.equal((await post(base, '/api/auth/pc-policy', { requirePasswordOnPc: false, currentPassword: PASSWORD }, { cookie: desktop })).status, 200);
  const bypassRes = await post(base, '/api/reset-password', {});
  assert.equal(bypassRes.status, 404);
  assert.equal((await store.getSettings()).passwordHash, hashBefore, 'passwordHash must remain untouched');
});

// ---------------------------------------------------------------------------
// Owner order + H4-6/H4-7 · Remote-access radio reflects active mode + PC policy UI
// ---------------------------------------------------------------------------

function renderSettingsTabWith(overrides: Record<string, any>): string {
  const context: any = { OrcaQR: { toSvg: () => '<svg></svg>' } };
  vm.runInNewContext(fs.readFileSync(path.resolve('public/components/settings-panel.js'), 'utf8'), context);
  const app = Object.assign(settingsTabApp(true), overrides);
  return context.OrcaSettingsPanel.render(app);
}

test('remote-access radio selects the active server mode on open, not preferredMode', () => {
  const checkedMode = (html: string): string | null => {
    const match = html.match(/<input type="radio" name="remoteMode" value="([^"]+)"[^>]*checked[^>]*>/);
    return match ? match[1] : null;
  };

  // Server mode is `off` while preferredMode is `tailscale-funnel`: `off` MUST be selected
  const offHtml = renderSettingsTabWith({
    ui: { selectedMode: null },
    remoteStatus: () => ({
      mode: 'off',
      preferredMode: 'tailscale-funnel',
      options: [
        { mode: 'tailscale-funnel', available: true, active: false },
        { mode: 'tailscale-serve', available: true, active: false },
        { mode: 'cloudflare-tunnel', available: false, active: false },
        { mode: 'off', available: true, active: true },
      ],
      port: 3000,
      tailscale: {},
      cloudflare: {},
    }),
  });
  assert.equal(checkedMode(offHtml), 'off', 'must select active mode off, not recommended tailscale-funnel');

  // Server mode is `tailscale-serve` while preferredMode is `tailscale-funnel`: `tailscale-serve` MUST be selected
  const serveHtml = renderSettingsTabWith({
    ui: { selectedMode: null },
    remoteStatus: () => ({
      mode: 'tailscale-serve',
      preferredMode: 'tailscale-funnel',
      activeUrl: 'https://test-node.example.ts.net',
      options: [
        { mode: 'tailscale-funnel', available: true, active: false },
        { mode: 'tailscale-serve', available: true, active: true },
        { mode: 'cloudflare-tunnel', available: false, active: false },
        { mode: 'off', available: true, active: false },
      ],
      port: 3000,
      tailscale: { installed: true, loggedIn: true },
      cloudflare: {},
    }),
  });
  assert.equal(checkedMode(serveHtml), 'tailscale-serve');
});

test('H4-6/H4-7 settings panel renders PC-only password policy toggle, S4 banner, reset guidance, and uses no secure-context-only APIs', () => {
  const pcHtml = renderSettingsTabWith({
    auth: { hasPassword: false, requirePasswordOnPc: false },
    state: {
      settings: {
        ...settingsTabApp(true).state.settings,
        auth: { requirePasswordOnPc: false },
      },
    },
  });
  assert.match(pcHtml, /data-pc-password-policy/);
  assert.doesNotMatch(pcHtml, /data-pc-password-policy[^>]*disabled/);
  assert.match(pcHtml, /data-setup-backup-password/);
  assert.match(pcHtml, /หยุดเซิร์ฟเวอร์ก่อน.*npm run reset-password/);
  assert.match(fs.readFileSync(path.resolve('public/app.js'), 'utf8'), /หยุดเซิร์ฟเวอร์ Orca Console ก่อน.*npm run reset-password/);

  const mobileHtml = renderSettingsTabWith({
    isLoopbackDirect: false,
    canManage: () => false,
    auth: { hasPassword: true, requirePasswordOnPc: true },
    state: {
      settings: {
        ...settingsTabApp(false).state.settings,
        auth: { requirePasswordOnPc: true },
      },
    },
  });
  assert.match(mobileHtml, /data-pc-password-policy[^>]*disabled/);
  assert.doesNotMatch(mobileHtml, /data-setup-backup-password/);

  // UI files must not reference secure-context-only browser APIs (plain HTTP loopback must work without them)
  for (const rel of [
    'public/app.js',
    'public/components/settings-panel.js',
    'public/components/pairing-modal.js',
    'public/components/qr-svg.js',
    'public/index.html',
  ]) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(content.includes('randomUUID'), false, `${rel} must not use crypto.randomUUID()`);
    assert.equal(content.includes('navigator.clipboard'), false, `${rel} must not use navigator.clipboard`);
    assert.equal(content.includes('crypto.subtle'), false, `${rel} must not use crypto.subtle`);
  }
});

test('Blocker 2 E2E: CLI refuses while startServerV2 is live (exit 6), succeeds after shutdown, and invalidates old session & pending pairing while keeping paired device', async () => {
  const store = await tempStore();
  await setRemoteMode(store, 'tailscale-funnel');
  const started = await startServerV2(store, {
    port: 0,
    publicDir: path.resolve('public'),
    cliRunner: createFakeRunner(),
    delay: async () => undefined,
  });
  const base = `http://127.0.0.1:${started.port}`;

  const desktopCookie = await setupPassword(base);
  const pairedPhoneToken = await pairPhone(base, desktopCookie, 'มือถือที่ต้องอยู่ต่อ');
  const pendingRes = await post(base, '/api/pairing/create', {}, { cookie: desktopCookie });
  assert.equal(pendingRes.status, 200);
  const { code: pendingCode } = await pendingRes.json();

  const cliPath = path.resolve('dist/reset-password-cli.js');
  const runCli = async () => {
    try {
      const out = await execFileAsync(process.execPath, [cliPath, '--yes-physical-confirm', '--json'], {
        env: { ...process.env, DATA_DIR: store.root, ORCA_CONSOLE_DATA_DIR: store.root },
      });
      return { code: 0, stdout: out.stdout };
    } catch (error: any) {
      return { code: typeof error.code === 'number' ? error.code : 1, stdout: String(error.stdout || '') };
    }
  };

  // While live server holds server.lock -> CLI refuses with exit 6
  const blocked = await runCli();
  assert.equal(blocked.code, 6);
  assert.equal(JSON.parse(blocked.stdout).code, 'BACKEND_RUNNING');

  // Stop server -> server.lock released -> CLI reset succeeds with exit 0
  await new Promise<void>((resolve) => started.server.close(() => resolve()));
  const reset = await runCli();
  assert.equal(reset.code, 0);

  // Restart server -> old password session is 401, old pending pairing is 401, paired phone is still 200
  const restarted = await startServerV2(store, {
    port: 0,
    publicDir: path.resolve('public'),
    cliRunner: createFakeRunner(),
    delay: async () => undefined,
  });
  servers.push(restarted.server);
  const base2 = `http://127.0.0.1:${restarted.port}`;

  assert.equal((await fetch(`${base2}/api/state`, { headers: { cookie: desktopCookie } })).status, 401);
  assert.equal((await post(base2, '/api/pairing/redeem', { code: pendingCode, deviceName: 'late' }, proxyHeaders)).status, 401);
  assert.equal(
    (await fetch(`${base2}/api/state`, { headers: { ...proxyHeaders, authorization: `Bearer ${pairedPhoneToken}` } })).status,
    200,
  );
});

test('Blocker 2 routes: DELETE /api/pairing/pending and POST /api/pairing/redeem fail closed with 500 when pairing deletion fails', async () => {
  const store = await tempStore();
  await setRemoteMode(store, 'tailscale-funnel');
  const started = await startServerV2(store, {
    port: 0,
    publicDir: path.resolve('public'),
    cliRunner: createFakeRunner(),
    delay: async () => undefined,
  });
  servers.push(started.server);
  const base = `http://127.0.0.1:${started.port}`;
  const desktopCookie = await setupPassword(base);
  const createRes = await post(base, '/api/pairing/create', {}, { cookie: desktopCookie });
  assert.equal(createRes.status, 200);
  const { code } = await createRes.json();

  const origUnlinkSync = (fs as any).unlinkSync;
  (fs as any).unlinkSync = (file: unknown) => {
    if (String(file).includes('pending-pairing.json')) {
      throw Object.assign(new Error('cannot remove pending pairing'), { code: 'EACCES' });
    }
    return origUnlinkSync(file);
  };
  try {
    const delRes = await fetch(`${base}/api/pairing/pending`, {
      method: 'DELETE',
      headers: { cookie: desktopCookie, origin: base },
    });
    assert.equal(delRes.status, 500, 'DELETE /api/pairing/pending must not report 200 when deletion fails');

    const redeemRes = await post(base, '/api/pairing/redeem', { code, deviceName: 'blocked-phone' }, proxyHeaders);
    assert.equal(redeemRes.status, 500, 'POST /api/pairing/redeem must fail closed when invalidation fails');
    assert.equal(redeemRes.headers.get('set-cookie'), null, 'no device cookie may be issued on failed invalidation');
    assert.equal(store.listPairedDevices().length, 0, 'no device pass may be saved when invalidation fails');
  } finally {
    (fs as any).unlinkSync = origUnlinkSync;
  }
});

test('narrow-screen CSS lets the department card header wrap instead of squeezing the title', () => {
  const css = fs.readFileSync(path.resolve('public/style.css'), 'utf8');
  const media = css.slice(css.indexOf('@media (max-width: 700px)'));
  assert.match(media, /\.dept-head\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(media, /\.dept-head \.dept-main\s*\{[^}]*flex:\s*1 1 100%/);
});

test('settings sections are numbered by visible order: web 1..4 without a gap, desktop keeps 1..5', () => {
  const nums = (html: string): string[] => [...html.matchAll(/<h2[^>]*>(\d+)\. ([^<]*)<\/h2>/g)].map((m) => m[1]);
  assert.deepEqual(nums(renderSettingsTabWith({ isDesktop: () => false })), ['1', '2', '3', '4']);
  const desktopHtml = renderSettingsTabWith({
    isDesktop: () => true,
    desktopSettings: () => ({ autoStart: false }),
    desktopVersion: () => '2.0.0',
  });
  assert.deepEqual(nums(desktopHtml), ['1', '2', '3', '4', '5']);
  assert.match(desktopHtml, /<h2 id="winTitle">4\. โปรแกรม Windows/);
  assert.match(desktopHtml, /<h2 id="secTitle">5\. /);
  assert.match(renderSettingsTabWith({ isDesktop: () => false }), /<h2 id="secTitle">4\. /);
});

test('disable-PC-password dialog stays open on a rejected password, shows the error inline, clears and focuses the field', async () => {
  const context: any = { OrcaQR: { toSvg: () => '' } };
  vm.runInNewContext(fs.readFileSync(path.resolve('public/components/settings-panel.js'), 'utf8'), context);

  const input: any = { value: '', focused: 0, focus() { this.focused += 1; } };
  const classes = new Set<string>(['hidden']);
  const error: any = {
    textContent: '',
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
  };
  const dialog: any = {
    querySelector: (sel: string) => (sel === '[data-pc-policy-password]' ? input : sel === '[data-pc-policy-error]' ? error : null),
    querySelectorAll: () => [],
    setAttribute: () => {},
  };

  let modalOptions: any = null;
  let closed: any = null;
  let resolveModal: (v: any) => void = () => {};
  const policyCalls: Array<{ on: boolean; pw: string }> = [];
  let nextError: string | null = 'รหัสผ่านปัจจุบันไม่ถูกต้อง';
  const toasts: string[] = [];
  let renders = 0;
  const app: any = Object.assign(settingsTabApp(true), {
    modal: (options: any) => {
      modalOptions = options;
      return new Promise((resolve) => {
        resolveModal = resolve;
        options.onMount(dialog, { close: (v: any) => { closed = v; resolve(v); }, attempt: () => {} });
      });
    },
    setPcPasswordPolicy: async (on: boolean, pw: string, onError?: (m: string) => void) => {
      policyCalls.push({ on, pw });
      if (nextError) { onError!(nextError); return false; }
      return true;
    },
    toast: (m: string) => toasts.push(m),
    renderView: () => { renders += 1; },
  });

  const root: any = {};
  context.OrcaSettingsPanel.bind(root, app);
  const checkbox: any = { checked: false, matches: (sel: string) => sel === '[data-pc-password-policy]' };
  root.onchange({ target: checkbox });
  assert.ok(modalOptions, 'turning the policy off opens the confirm dialog');
  const flush = () => new Promise((r) => setImmediate(r));

  // wrong password -> dialog stays open (beforeClose returns false), inline error, field cleared + focused
  input.value = 'wrong';
  assert.equal(modalOptions.beforeClose('confirm', dialog), false);
  await flush();
  assert.deepEqual(policyCalls, [{ on: false, pw: 'wrong' }]);
  assert.equal(error.textContent, 'รหัสผ่านปัจจุบันไม่ถูกต้อง');
  assert.equal(classes.has('hidden'), false, 'error must be visible');
  assert.equal(input.value, '');
  assert.ok(input.focused >= 1);
  assert.equal(closed, null, 'dialog must not close on failure');
  assert.deepEqual(toasts, [], 'failure must not be a toast');
  assert.equal(renders, 0);

  // empty field -> inline validation, no request
  assert.equal(modalOptions.beforeClose('confirm', dialog), false);
  assert.equal(policyCalls.length, 1);
  assert.equal(error.textContent, 'กรุณากรอกรหัสผ่านปัจจุบัน');

  // lockout message is inline too
  nextError = 'ลองผิดหลายครั้งเกินไป กรุณารอ 15 นาที';
  input.value = 'again';
  assert.equal(modalOptions.beforeClose('confirm', dialog), false);
  await flush();
  assert.equal(error.textContent, nextError);
  assert.equal(closed, null);

  // correct password -> dialog closes after the server accepts
  nextError = null;
  input.value = 'right';
  assert.equal(modalOptions.beforeClose('confirm', dialog), false);
  await flush();
  assert.equal(closed, 'done');
  await flush();
  assert.equal(renders, 0, 'success path leaves rendering to setPcPasswordPolicy');
  void resolveModal;
});

test('disable-PC-password dialog cancel re-renders so the checkbox returns to checked', async () => {
  const context: any = { OrcaQR: { toSvg: () => '' } };
  vm.runInNewContext(fs.readFileSync(path.resolve('public/components/settings-panel.js'), 'utf8'), context);
  let renders = 0;
  const app: any = Object.assign(settingsTabApp(true), {
    modal: () => Promise.resolve(null),
    renderView: () => { renders += 1; },
  });
  const root: any = {};
  context.OrcaSettingsPanel.bind(root, app);
  root.onchange({ target: { checked: false, matches: (sel: string) => sel === '[data-pc-password-policy]' } });
  await new Promise((r) => setImmediate(r));
  assert.equal(renders, 1);
});

test('disable-PC-password dialog cannot be dismissed while the request is pending; the switch ends in the server state', async () => {
  const context: any = { OrcaQR: { toSvg: () => '' } };
  vm.runInNewContext(fs.readFileSync(path.resolve('public/components/settings-panel.js'), 'utf8'), context);

  const input: any = { value: '', disabled: false, focus() {} };
  const submit: any = { disabled: false };
  const cancel: any = { disabled: false };
  const error: any = { textContent: '', classList: { add() {}, remove() {} } };
  const attrs: Record<string, string> = {};
  const dialog: any = {
    querySelector: (sel: string) => (sel === '[data-pc-policy-password]' ? input : sel === '[data-pc-policy-error]' ? error : null),
    querySelectorAll: () => [input, submit, cancel],
    setAttribute: (k: string, v: string) => { attrs[k] = v; },
  };

  let modalOptions: any = null;
  let closed: any = null;
  let resolveModal: (v: any) => void = () => {};
  let release: (ok: boolean) => void = () => {};
  let serverRequiresPassword = true; // the real (server) state
  let renders = 0;
  const app: any = Object.assign(settingsTabApp(true), {
    modal: (options: any) => {
      modalOptions = options;
      return new Promise((resolve) => {
        resolveModal = resolve;
        options.onMount(dialog, { close: (v: any) => { closed = v; resolve(v); }, attempt: () => {} });
      });
    },
    // deferred server response
    setPcPasswordPolicy: (on: boolean, _pw: string) => new Promise<boolean>((resolve) => {
      release = (ok) => { if (ok) serverRequiresPassword = on; resolve(ok); };
    }),
    toast: () => {},
    renderView: () => { renders += 1; },
  });
  const root: any = {};
  context.OrcaSettingsPanel.bind(root, app);
  const modalPromise: Promise<void> = (root.onchange({ target: { checked: false, matches: (s: string) => s === '[data-pc-password-policy]' } }), Promise.resolve());
  void modalPromise;
  const flush = () => new Promise((r) => setImmediate(r));

  input.value = 'right-password';
  assert.equal(modalOptions.beforeClose('confirm', dialog), false);
  assert.equal(input.disabled && submit.disabled && cancel.disabled, true, 'controls are disabled while pending');
  assert.equal(attrs['aria-busy'], 'true');

  // Cancel / X / Esc / backdrop all call beforeClose(null): must be refused while pending
  assert.equal(modalOptions.beforeClose(null, dialog), false, 'cancel is refused while pending');
  assert.equal(modalOptions.beforeClose('confirm', dialog), false, 'second submit is ignored');
  assert.equal(closed, null);
  assert.equal(serverRequiresPassword, true);

  // the delayed success arrives: dialog closes, state is the server's (OFF), no stale re-render
  release(true);
  await flush();
  assert.equal(closed, 'done');
  assert.equal(serverRequiresPassword, false);
  assert.equal(attrs['aria-busy'], 'false');
  assert.equal(input.disabled || submit.disabled || cancel.disabled, false, 'controls re-enabled afterwards');
  await flush();
  assert.equal(renders, 0, 'success re-render is done by setPcPasswordPolicy from server state');

  // after the request has finished, cancelling is allowed again (a fresh dialog, request fails)
  closed = null;
  root.onchange({ target: { checked: false, matches: (s: string) => s === '[data-pc-password-policy]' } });
  assert.equal(modalOptions.beforeClose(null, dialog), null, 'cancel works when idle');
  void resolveModal;
});
