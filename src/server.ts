import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { defaultProfile, passwordRecord, Store, verifyPassword, warnings, type Profile } from './app';

const sessions = new Set<string>();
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
function isAuthed(req: any) { const token = cookie(req); return !!token && sessions.has(token); }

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
      const token = randomBytes(32).toString('hex'); sessions.add(token);
      return send(res, 200, { ok: true }, { 'set-cookie': `orca_session=${token}; HttpOnly; SameSite=Strict; Path=/` });
    }
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const settings = await store.getSettings(); const { password } = await body(req);
      if (!verifyPassword(String(password || ''), settings)) return send(res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
      const token = randomBytes(32).toString('hex'); sessions.add(token);
      return send(res, 200, { ok: true }, { 'set-cookie': `orca_session=${token}; HttpOnly; SameSite=Strict; Path=/` });
    }
    if (url.pathname.startsWith('/api/') && !isAuthed(req)) return send(res, 401, { error: 'กรุณาเข้าสู่ระบบ' });
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const [settings, profiles, active, options] = await Promise.all([
        store.getSettings(), store.listProfiles(), store.activeProfile(), store.options()
      ]);
      return send(res, 200, { settings: { optionsPath: settings.optionsPath, coordinatorProvider: settings.coordinatorProvider }, profiles, active, options, warnings: active ? warnings(active, settings, options, options.departments) : [] });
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
      const settings = await store.getSettings(); const options = await store.options();
      return send(res, 200, { warnings: warnings(await body(req) as Profile, settings, options, options.departments) });
    }
    if (req.method === 'POST' && url.pathname === '/api/settings') {
      const input = await body(req); const settings = await store.getSettings();
      if (typeof input.optionsPath !== 'string' || typeof input.coordinatorProvider !== 'string') return send(res, 400, { error: 'การตั้งค่าไม่ถูกต้อง' });
      const next = { ...settings, optionsPath: input.optionsPath, coordinatorProvider: input.coordinatorProvider };
      JSON.parse(await fs.readFile(next.optionsPath, 'utf8')); // validate/read selected file only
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
  } catch (error) { send(res, 400, { error: error instanceof Error ? error.message : 'เกิดข้อผิดพลาด' }); }
}); }

if (require.main === module) {
  const store = new Store(process.env.DATA_DIR || path.resolve('data'));
  store.init().then(() => createAppServer(store).listen(port, '0.0.0.0', () => console.log(`Orca Console: http://localhost:${port}`)));
}
