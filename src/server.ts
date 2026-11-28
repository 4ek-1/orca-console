import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { defaultProfile, passwordRecord, Store, validateOptions, verifyPassword, warnings, type Profile } from './app';
import { Store as StoreV2 } from './store';
import { startServerV2 } from './server-v2';

const SESSION_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const sessions = new Map<string, number>();
const loginAttempts = new Map<string, { failures: number; lockedUntil: number; lastAttempt: number }>();
const publicDir = path.resolve('public');
const port = Number(process.env.PORT || 3000);

async function body(req: any) {
  let raw = ''; for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}
function send(res: any, status: number, data: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}
function cookie(req: any) { return String(req.headers.cookie || '').split(';').map((s: string) => s.trim()).find((s: string) => s.startsWith('orca_session='))?.slice(13); }
function isAuthed(req: any) {
  const now=Date.now();
  for(const [token,expires] of sessions)if(expires<=now)sessions.delete(token);
  const token=cookie(req);return !!token&&!!sessions.get(token)&&sessions.get(token)!>now;
}
function createSession() {
  const token=randomBytes(32).toString('hex');sessions.set(token,Date.now()+SESSION_AGE_MS);
  return { 'set-cookie': `orca_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_AGE_MS/1000}` };
}
function clientKey(req: any) { return req.socket.remoteAddress || 'unknown'; }
function rateLimit(req: any) {
  const now=Date.now();
  for(const [key,attempt] of loginAttempts)if((attempt.lockedUntil&&attempt.lockedUntil<=now)||now-attempt.lastAttempt>15*60_000)loginAttempts.delete(key);
  const attempt=loginAttempts.get(clientKey(req));
  return !!attempt&&attempt.lockedUntil>now;
}
function noteLoginFailure(req: any) {
  const key=clientKey(req);const attempt=loginAttempts.get(key)||{failures:0,lockedUntil:0,lastAttempt:0};
  attempt.failures++;attempt.lastAttempt=Date.now();
  if(attempt.failures>=5){attempt.failures=0;attempt.lockedUntil=Date.now()+60_000;}
  loginAttempts.set(key,attempt);return attempt.lockedUntil>Date.now();
}

export function createAppServer(store: Store) { return createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/auth-state') {
      const settings = await store.getSettings();
      return send(res, 200, { needsSetup: !settings.passwordHash, authenticated: isAuthed(req) });
    }
    if (req.method === 'POST' && url.pathname === '/api/setup') {
      const settings = await store.getSettings();
      if (settings.passwordHash) return send(res, 409, { error: 'ตั้งรหัสผ่านไปแล้ว' });
      const { password } = await body(req);
      if (typeof password !== 'string' || password.length < 8) return send(res, 400, { error: 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร' });
      await store.saveSettings({ ...settings, ...passwordRecord(password) });
      return send(res, 200, { ok: true }, createSession());
    }
    if (req.method === 'POST' && url.pathname === '/api/login') {
      if(rateLimit(req))return send(res,429,{error:'ลองรหัสผ่านผิดหลายครั้ง กรุณารอ 1 นาทีแล้วลองใหม่'});
      const settings = await store.getSettings(); const { password } = await body(req);
      if (!verifyPassword(String(password || ''), settings)) {
        const locked=noteLoginFailure(req);
        return send(res, locked?429:401, { error: locked?'ลองรหัสผ่านผิดหลายครั้ง กรุณารอ 1 นาทีแล้วลองใหม่':'รหัสผ่านไม่ถูกต้อง' });
      }
      loginAttempts.delete(clientKey(req));
      return send(res, 200, { ok: true }, createSession());
    }
    if (url.pathname.startsWith('/api/') && !isAuthed(req)) return send(res, 401, { error: 'กรุณาเข้าสู่ระบบ' });
    if(req.method==='POST'&&url.pathname==='/api/profiles/new'){
      const input=await body(req);let departments={};
      try{departments=(await store.options()).departments;}catch{}
      return send(res,200,{profile:defaultProfile(typeof input.name==='string'?input.name:'โปรไฟล์ใหม่',departments)});
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const [settings, profiles, active] = await Promise.all([store.getSettings(), store.listProfiles(), store.activeProfile()]);
      let options={optionsByProvider:{},departments:{}};let optionsError='';
      try{options=await store.options();}catch(error){optionsError=error instanceof Error&&error.message.startsWith('ไฟล์ตัวเลือกต้องมี')?error.message:'อ่านไฟล์รายการตัวเลือกไม่ได้ กรุณาตรวจสอบ path และรูปแบบไฟล์';}
      return send(res, 200, { settings: { optionsPath: settings.optionsPath, coordinatorProvider: settings.coordinatorProvider }, profiles, active, options, optionsError, warnings: active ? warnings(active, settings, options, options.departments) : [] });
    }
    if (req.method === 'POST' && url.pathname === '/api/profiles') {
      const profile = await store.saveProfile(await body(req) as Profile);
      return send(res, 200, { profile });
    }
    const deleteMatch = url.pathname.match(/^\/api\/profiles\/([a-f0-9-]{36})$/i);
    if (req.method === 'DELETE' && deleteMatch) { await store.deleteProfile(deleteMatch[1]); return send(res, 200, { ok: true }); }
    if (req.method === 'POST' && url.pathname === '/api/active') {
      const { id } = await body(req); const profile = (await store.listProfiles()).find((p) => p.id === id);
      if (!profile) return send(res, 404, { error: 'ไม่พบโปรไฟล์' });
      await store.setActive(profile); return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/warnings') {
      const settings = await store.getSettings(); const profile = await body(req) as Profile;
      try {
        const options = await store.options();
        return send(res, 200, { warnings: warnings(profile, settings, options, options.departments) });
      } catch {
        return send(res, 200, { warnings: ['อ่านไฟล์รายการตัวเลือกไม่ได้ จึงตรวจคำเตือนไม่ได้'] });
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/settings') {
      const input = await body(req); const settings = await store.getSettings();
      if (typeof input.optionsPath !== 'string' || typeof input.coordinatorProvider !== 'string') return send(res, 400, { error: 'การตั้งค่าไม่ถูกต้อง' });
      const next = { ...settings, optionsPath: input.optionsPath, coordinatorProvider: input.coordinatorProvider || settings.coordinatorProvider };
      try{validateOptions(JSON.parse(await fs.readFile(next.optionsPath,'utf8')));}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      await store.saveSettings(next); return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      const token = cookie(req); if (token) sessions.delete(token);
      return send(res, 200, { ok: true }, { 'set-cookie': 'orca_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }
    if (req.method === 'GET') {
      const file = path.resolve(publicDir, `.${url.pathname === '/' ? '/index.html' : url.pathname}`);
      if (!file.startsWith(publicDir + path.sep)) return send(res, 404, { error: 'ไม่พบหน้า' });
      const content = await fs.readFile(file);
      const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      res.writeHead(200, { 'content-type': type });
      return res.end(content);
    }
    send(res, 404, { error: 'ไม่พบคำสั่ง' });
  } catch (error) {
    const message=error instanceof Error&&/^[\u0E00-\u0E7F]/.test(error.message)?error.message:'เกิดข้อผิดพลาด กรุณาตรวจสอบข้อมูลและการตั้งค่า';
    send(res, 400, { error: message });
  }
}); }

// Entry point: the Windows/web app runs the v2 server and always binds loopback.
// `createAppServer` above is kept as the legacy surface used by src/app.test.ts.
if (require.main === module) {
  const store = new StoreV2(process.env.DATA_DIR || process.env.ORCA_CONSOLE_DATA_DIR || path.resolve('data'));
  void (async () => {
    await store.init();
    const started = await startServerV2(store, { port, publicDir });
    console.log(`Orca Console: http://${started.host}:${started.port}`);
  })().catch((error) => {
    console.error(error instanceof Error ? error.message : 'เริ่มเซิร์ฟเวอร์ไม่สำเร็จ');
    process.exitCode = 1;
  });
}
