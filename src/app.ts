import { randomBytes, scryptSync, timingSafeEqual, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Choice = { provider: string; agent: string; model: string; effort: string };
export type DepartmentProfile = { workers: Choice[]; reviewersEnabled: boolean; reviewers: Choice[] };
export type Profile = { id: string; name: string; departments: Record<string, DepartmentProfile>; savedAt?: string };
export type Settings = { optionsPath: string; coordinatorProvider: string; passwordHash?: string; passwordSalt?: string };
export const DEFAULT_OPTIONS_PATH = path.join(os.homedir(), '.orca', 'bots', 'sunday', 'data', 'departments.json');
function profileFileName(profile: Profile) {
  const slug = profile.name.normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'profile';
  return `${slug}-${profile.id.slice(0, 8)}.json`;
}
function normalizedProfileName(name: string) { return name.normalize('NFKC').trim().toLocaleLowerCase(); }

export function validateOptions(value: any) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !value.optionsByProvider || typeof value.optionsByProvider !== 'object' || Array.isArray(value.optionsByProvider) ||
      !value.departments || typeof value.departments !== 'object' || Array.isArray(value.departments)) {
    throw new Error('ไฟล์ตัวเลือกต้องมี optionsByProvider และ departments');
  }
  return value;
}

export function duplicateChoice(items: Choice[]): boolean {
  const keys = items.map((item) => [item.provider, item.agent, item.model, item.effort].join('\0'));
  return new Set(keys).size !== keys.length;
}

export function warnings(profile: Profile, settings: Settings, choices: any, departments: any): string[] {
  const result: string[] = [];
  const all = Object.values(profile.departments);
  for (const dept of all) {
    if (dept.workers[0]?.provider === settings.coordinatorProvider) result.push('ตัวหลักของคนทำอยู่ค่ายเดียวกับผู้ประสาน');
    if (dept.reviewersEnabled && dept.reviewers[0] && dept.workers[0]?.provider === dept.reviewers[0].provider) {
      result.push('ตัวหลักของคนตรวจอยู่ค่ายเดียวกับคนทำ');
    }
  }
  const providers = choices?.optionsByProvider ?? {};
  for (const dept of all) {
    for (const item of [...dept.workers, ...(dept.reviewersEnabled ? dept.reviewers : [])]) {
      const provider = providers[item.provider];
      const model = provider?.models?.find((entry: any) => entry.id === item.model);
      if (!departments || !model || !provider.agentIds?.includes(item.agent) ||
          (model.efforts?.length ? !model.efforts.includes(item.effort) : item.effort !== '')) {
        result.push(`ตัวเลือก ${item.provider}/${item.model} (${item.effort || 'ไม่มี effort'}) ไม่มีในรายการล่าสุดแล้ว`);
      }
    }
  }
  return [...new Set(result)];
}

export class Store {
  readonly root: string;
  constructor(root = path.resolve('data')) { this.root = root; }
  private file(...parts: string[]) { return path.join(this.root, ...parts); }
  private async atomicWrite(file: string, data: string) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, data, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(temp, file);
  }
  async init() {
    await fs.mkdir(this.file('profiles'), { recursive: true });
    try { await fs.access(this.file('settings.json')); }
    catch { await this.saveSettings({ optionsPath: DEFAULT_OPTIONS_PATH, coordinatorProvider: 'claude' }); }
  }
  async getSettings(): Promise<Settings> {
    try { return JSON.parse(await fs.readFile(this.file('settings.json'), 'utf8')); }
    catch { return { optionsPath: DEFAULT_OPTIONS_PATH, coordinatorProvider: 'claude' }; }
  }
  async saveSettings(settings: Settings) { await this.atomicWrite(this.file('settings.json'), JSON.stringify(settings, null, 2)); }
  async options() {
    const settings = await this.getSettings();
    return validateOptions(JSON.parse(await fs.readFile(settings.optionsPath, 'utf8')));
  }
  async listProfiles(): Promise<Profile[]> {
    const names = await fs.readdir(this.file('profiles')).catch(() => []);
    return Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) =>
      JSON.parse(await fs.readFile(this.file('profiles', name), 'utf8')) as Profile));
  }
  async saveProfile(profile: Profile): Promise<Profile> {
    const clean = { ...profile, savedAt: new Date().toISOString() };
    if (Object.values(clean.departments).some((dept) => duplicateChoice(dept.workers) || duplicateChoice(dept.reviewers))) {
      throw new Error('เลือกตัวเลือกซ้ำในแผนกเดียวกันไม่ได้');
    }
    if (!/^[a-f0-9-]{36}$/i.test(clean.id)) throw new Error('รหัสโปรไฟล์ไม่ถูกต้อง');
    if (!clean.name?.trim()) throw new Error('กรุณาตั้งชื่อโปรไฟล์');
    const filename=profileFileName(clean); const files=await fs.readdir(this.file('profiles')).catch(()=>[] as string[]);
    for(const name of files.filter((entry)=>entry.endsWith('.json'))){
      const existing=JSON.parse(await fs.readFile(this.file('profiles',name),'utf8')) as Profile;
      if(existing.id!==clean.id&&normalizedProfileName(existing.name)===normalizedProfileName(clean.name))throw new Error('มีชื่อโปรไฟล์นี้แล้ว');
    }
    await this.atomicWrite(this.file('profiles', filename), JSON.stringify(clean, null, 2));
    for(const name of files.filter((entry)=>entry.endsWith('.json'))){
      const existing=JSON.parse(await fs.readFile(this.file('profiles',name),'utf8')) as Profile;
      if(existing.id===clean.id&&name!==filename)await fs.rm(this.file('profiles',name),{force:true});
    }
    return clean;
  }
  async deleteProfile(id: string) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('รหัสโปรไฟล์ไม่ถูกต้อง');
    const files=await fs.readdir(this.file('profiles')).catch(()=>[] as string[]);
    for(const name of files.filter((entry)=>entry.endsWith('.json'))){
      const profile=JSON.parse(await fs.readFile(this.file('profiles',name),'utf8')) as Profile;
      if(profile.id===id)await fs.rm(this.file('profiles',name),{force:true});
    }
    const active = await this.activeProfile();
    if (active?.id === id) await fs.rm(this.file('active-profile.json'), { force: true });
  }
  async activeProfile(): Promise<Profile | null> {
    try { return JSON.parse(await fs.readFile(this.file('active-profile.json'), 'utf8')); }
    catch { return null; }
  }
  async setActive(profile: Profile) {
    const full = { ...profile, savedAt: new Date().toISOString() };
    await this.atomicWrite(this.file('active-profile.json'), JSON.stringify(full, null, 2));
  }
}

export function passwordRecord(password: string) {
  const salt = randomBytes(16).toString('hex');
  return { passwordSalt: salt, passwordHash: scryptSync(password, salt, 64).toString('hex') };
}
export function verifyPassword(password: string, settings: Settings): boolean {
  if (!settings.passwordSalt || !settings.passwordHash) return false;
  const actual = scryptSync(password, settings.passwordSalt, 64);
  const expected = Buffer.from(settings.passwordHash, 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

export function defaultProfile(name: string, departments: any): Profile {
  return { id: randomUUID(), name, departments: Object.fromEntries(Object.entries(departments ?? {}).map(([key]) =>
    [key, { workers: [], reviewersEnabled: false, reviewers: [] }])) };
}
