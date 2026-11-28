import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Store } from './store';
import { createServerV2, getClientKey, hasProxyHeaders, isLoopbackDirect, isRequestHttps, startServerV2 } from './server-v2';
import { InMemoryAuthRateLimiter } from './rate-limit';
import type { CliRunner } from './adapters/orca-cli';

const PASSWORD = 'correct-horse-battery';
const dirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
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
  options: { rateLimiter?: InMemoryAuthRateLimiter; now?: () => number; delay?: (ms: number) => Promise<void> } = {},
): Promise<string> {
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
const proxyHeaders = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.10' };

function post(base: string, route: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers: { ...jsonHeaders, ...headers },
    body: JSON.stringify(body ?? {}),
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
  const attacker = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.5' };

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
  const attacker = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9' };
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, attacker);
    assert.equal(response.status, 401, `redeem attempt ${attempt}`);
  }
  const locked = await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, attacker);
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) >= 890);

  // A different remote IP is still not blocked by the per-IP lock.
  const other = await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, {
    'x-forwarded-proto': 'https',
    'x-forwarded-for': '203.0.113.10',
  });
  assert.equal(other.status, 401);

  // 15 failures across many remote IPs lock the whole remote side…
  for (let attempt = 0; attempt < 15; attempt += 1) {
    await post(base, '/api/pairing/redeem', { code: 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF' }, {
      'x-forwarded-proto': 'https',
      'x-forwarded-for': `198.51.100.${attempt + 1}`,
    });
  }
  const remoteLogin = await login(base, PASSWORD, {
    'x-forwarded-proto': 'https',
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

  const redeemHeaders = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.30', 'user-agent': 'TestPhone/1.0' };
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
    login(base, PASSWORD, { 'x-forwarded-for': '203.0.113.41', 'x-forwarded-proto': 'https' }),
    login(base, PASSWORD, { 'x-forwarded-for': '203.0.113.42', 'x-forwarded-proto': 'https' }),
    login(base, PASSWORD, { 'x-forwarded-for': '203.0.113.43', 'x-forwarded-proto': 'https' }),
  ]);
  const statuses = [a.status, b.status, c.status].sort();
  assert.deepEqual(statuses, [200, 200, 429]);

  const secure = await login(base, PASSWORD, { 'x-forwarded-for': '203.0.113.44', 'x-forwarded-proto': 'https' }, { rememberMe: true });
  assert.equal(secure.status, 200);
  const secureCookie = secure.headers.get('set-cookie') || '';
  assert.match(secureCookie, /Max-Age=2592000/);
  assert.match(secureCookie, /Secure/);

  const plain = await login(base, PASSWORD, { 'x-forwarded-for': '203.0.113.45' });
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
  const corruptBase = await start(corruptStore);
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
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 200);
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
  assert.equal((await checkedDesktop.json()).revokedDeviceCount, 2);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(initiatingToken) })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer(secondPhoneToken) })).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: desktop2 } })).status, 200);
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

  // Even raced against a live desktop switch, the stale snapshot never lands.
  const [racedRestore, racedSwitch] = await Promise.all([
    post(base, '/api/backup/import', staleBackup, { ...proxyHeaders, cookie }),
    post(base, '/api/remote-access/mode', { mode: 'off' }, { cookie }),
  ]);
  assert.equal(racedRestore.status, 403);
  assert.equal(racedSwitch.status, 200);
  assert.equal(await persistedMode(), 'off');

  // Authenticated remote import still restores everything except settings.
  const profilesOnly = await post(base, '/api/backup/import', { profiles: [] }, { ...proxyHeaders, cookie });
  assert.equal(profilesOnly.status, 200);
  assert.equal(await persistedMode(), 'off');

  // Direct loopback restores the settings block as before.
  const desktop = await post(base, '/api/backup/import', staleBackup, { cookie });
  assert.equal(desktop.status, 200);
  assert.equal(await persistedMode(), 'tailscale-funnel');

  const unc = await post(base, '/api/backup/import', {
    settings: { ...current, optionsPath: '\\\\server\\share\\options.json' },
  }, { cookie });
  assert.equal(unc.status, 400);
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
  const base = await start(await tempStore(), {
    delay: async (ms) => {
      delays.push(ms);
    },
  });
  await setupPassword(base);
  const startedAt = Date.now();

  const loginHeaders = { 'x-forwarded-for': '203.0.113.71', 'x-forwarded-proto': 'https' };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.equal((await login(base, 'wrong-password', loginHeaders)).status, 401);
  }
  assert.deepEqual(delays.splice(0), [1000, 3000]);

  const redeemHeaders = { 'x-forwarded-for': '203.0.113.72', 'x-forwarded-proto': 'https' };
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
    seen.push({
      loopback: isLoopbackDirect(req),
      https: isRequestHttps(req),
      key: getClientKey(req),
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
  assert.equal(seen[1].https, true);
  assert.equal(seen[1].key, '198.51.100.7');
});
