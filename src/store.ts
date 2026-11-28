import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import {
  DEVICE_LAST_USED_THROTTLE_MS,
  PAIRING_CODE_MAX_INPUT_LEN,
  PAIRING_CODE_TTL_MS,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  SESSION_REMEMBER_MS,
  SESSION_WEB_MS,
  SettingsCorruptError,
  SetupConflictError,
  type ActiveDepartmentProfile,
  type ActiveProfile,
  type ActiveProfileMeta,
  type DevicesFile,
  type DepartmentMeta,
  type PairedDevicePublic,
  type PairedDeviceRecord,
  type PairingCreateResult,
  type PairingRedeemResult,
  type Profile,
  type SessionRecord,
  type SessionsFile,
  type Settings,
  type OptionsPayload,
  type WarningItem,
  type ChangePasswordOptions,
} from './types';
import {
  defaultProfile as buildDefaultProfile,
  isV2Profile,
  isV2Settings,
  migrateProfile,
  migrateSettings,
  defaultSettings,
  validateStoredCredentials,
} from './migration';
import {
  evaluateWarnings,
  getAllowedReadRoots,
  resolveModelSlug,
  sanitizeOptionsPayload,
  validateAllowedReadPath,
  validateProfile,
  validateProfileInput,
} from './policy';

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CROCKFORD_CONFUSABLE: Record<string, string> = { O: '0', I: '1', L: '1' };

function isObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey as Buffer);
    });
  });
}

function assertPasswordLength(password: string): void {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LEN || password.length > PASSWORD_MAX_LEN) {
    throw new Error(`รหัสผ่านต้องมี ${PASSWORD_MIN_LEN}..${PASSWORD_MAX_LEN} ตัวอักษร`);
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** scrypt แบบ async + ตรวจความยาว 8..128 (ไม่บล็อก event loop) */
export async function hashPasswordAsync(password: string, saltHex?: string): Promise<{ hash: string; salt: string }> {
  assertPasswordLength(password);
  const salt = saltHex ?? randomBytes(16).toString('hex');
  if (!/^[a-f0-9]{32}$/i.test(salt)) throw new Error('ค่า salt ของรหัสผ่านไม่ถูกต้อง');
  const derived = await scryptAsync(password, salt, 64);
  return { hash: derived.toString('hex'), salt };
}

export async function verifyPasswordAsync(password: string, hashHex: string, saltHex: string): Promise<boolean> {
  if (typeof password !== 'string' || typeof hashHex !== 'string' || typeof saltHex !== 'string') return false;
  // ตรวจขอบเขตรหัสผ่านก่อนเรียก scrypt ทุกครั้ง (architecture §1.1.1 ข้อ 4)
  if (password.length < PASSWORD_MIN_LEN || password.length > PASSWORD_MAX_LEN) return false;
  if (!/^[a-f0-9]{128}$/i.test(hashHex) || !/^[a-f0-9]{32}$/i.test(saltHex)) return false;
  const derived = await scryptAsync(password, saltHex, 64);
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === derived.length && timingSafeEqual(derived, expected);
}

export function encodeCrockford(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += CROCKFORD_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += CROCKFORD_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

/** ตัดขีด/ช่องว่าง, ทำเป็นตัวพิมพ์ใหญ่ และแทนตัวอักษรสับสน (O→0, I/L→1) */
export function normalizePairingCode(input: string): string {
  return String(input || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .split('')
    .map((char) => CROCKFORD_CONFUSABLE[char] ?? char)
    .join('');
}

export function formatPairingCode(raw: string): string {
  return raw.match(/.{1,4}/g)?.join('-') ?? raw;
}

function atomicWriteSync(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(temp, data, { encoding: 'utf8', flag: 'wx' });
  fs.renameSync(temp, file);
}

function readJsonSync(file: string): unknown | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function publicDevice(record: PairedDeviceRecord, currentDeviceId?: string): PairedDevicePublic {
  const device: PairedDevicePublic = {
    id: record.id,
    name: record.name,
    createdAt: record.createdAt,
    lastUsedAt: record.lastUsedAt,
    userAgentSummary: record.userAgentSummary,
  };
  if (currentDeviceId) device.isCurrent = record.id === currentDeviceId;
  return device;
}

function validDeviceRecord(raw: unknown): raw is PairedDeviceRecord {
  return isObject(raw)
    && typeof raw.id === 'string' && Boolean(raw.id)
    && typeof raw.name === 'string'
    && typeof raw.tokenHash === 'string' && /^[a-f0-9]{64}$/i.test(raw.tokenHash)
    && typeof raw.createdAt === 'string'
    && typeof raw.lastUsedAt === 'string'
    && typeof raw.userAgentSummary === 'string';
}

export function defaultDataDir(): string {
  return process.env.ORCA_CONSOLE_DATA_DIR || process.env.DATA_DIR || path.resolve('data');
}

function timestampSlug(date: Date): string {
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
}

function profileFileName(profile: Profile): string {
  const slug = profile.name
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'profile';
  return `${slug}-${profile.id.slice(0, 8)}.json`;
}

function normalizedProfileName(name: string): string {
  return name.normalize('NFKC').trim().toLocaleLowerCase();
}

function isV2ActiveProfile(raw: unknown): boolean {
  if (!isObject(raw) || raw.schemaVersion !== 2) return false;
  if (typeof raw.coordinatorProvider !== 'string') return false;
  if (!Array.isArray(raw.globalBlocked) || !isObject(raw.departments)) return false;
  return Object.values(raw.departments).every((dept) => isObject(dept)
    && isObject(dept.escalation)
    && (dept.escalation.effectiveStrategy === 'increase_effort' || dept.escalation.effectiveStrategy === 'fallback_list'));
}

/**
 * คิว mutation ของ sessions.json ใช้ร่วมกันทั้งโปรเซสต่อ "โฟลเดอร์จริง" ของ DATA_DIR
 * (ไม่ใช่ต่อ Store instance และไม่ใช่ต่อ spelling ของ path) เพื่อให้หลาย Store ที่ชี้โฟลเดอร์
 * เดียวกัน — เช่น W3 สร้าง Store ในหลาย route หรือผู้ใช้ส่ง path ผ่าน Windows junction/
 * symlink alias — ไม่แย่งกัน read-modify-write แล้วทำให้ token ที่ล็อกอินสำเร็จหายไป
 */
const sessionMutationQueues = new Map<string, Promise<unknown>>();

/** คีย์คิวจาก realpath ของ DATA_DIR ( junction/symlink alias และตัวพิมพ์ต่างกันต้องได้คีย์เดียว ) */
async function canonicalRootKey(root: string): Promise<string> {
  const resolved = path.resolve(root);
  let canonical = resolved;
  try {
    // สร้างโฟลเดอร์ก่อนเพื่อให้ realpath ทำงานได้ตั้งแต่ session แรก (atomicWrite จะสร้างอยู่แล้ว)
    await fsp.mkdir(resolved, { recursive: true });
    canonical = await fsp.realpath(resolved);
  } catch {
    // สร้าง/อ่านโฟลเดอร์ไม่ได้ — ใช้ spelling ที่ resolve แล้วไปก่อน (writeSessions จะรายงาน error เอง)
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

export class Store {
  readonly root: string;
  private settingsCorrupt = false;
  private setupQueue: Promise<unknown> = Promise.resolve();
  private pendingPairing: { codeHash: Buffer; expiresAt: number } | null = null;

  constructor(root: string = defaultDataDir()) {
    this.root = path.resolve(root);
  }

  private file(...parts: string[]): string {
    return path.join(this.root, ...parts);
  }

  private allowedRoots(): string[] {
    return getAllowedReadRoots(this.root);
  }

  private async atomicWrite(file: string, data: string): Promise<void> {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    await fsp.writeFile(temp, data, { encoding: 'utf8', flag: 'wx' });
    await fsp.rename(temp, file);
  }

  /** สร้างโฟลเดอร์ข้อมูล + migrate v1→v2 โดยสำรองของเดิมลง backups/pre-v2-* ก่อนเขียนทับ */
  async init(): Promise<void> {
    await fsp.mkdir(this.file('profiles'), { recursive: true });

    const settingsFile = this.file('settings.json');
    let rawSettings: unknown = null;
    let settingsExists = false;
    try {
      rawSettings = JSON.parse(await fsp.readFile(settingsFile, 'utf8'));
      settingsExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        settingsExists = false;
      } else {
        this.settingsCorrupt = true;
        throw new SettingsCorruptError();
      }
    }
    if (settingsExists && !isObject(rawSettings)) {
      this.settingsCorrupt = true;
      throw new SettingsCorruptError();
    }
    if (settingsExists) {
      try {
        validateStoredCredentials(rawSettings);
      } catch {
        this.settingsCorrupt = true;
        throw new SettingsCorruptError();
      }
    }

    const profileNames = (await fsp.readdir(this.file('profiles')).catch(() => [] as string[]))
      .filter((name) => name.toLowerCase().endsWith('.json'));
    const profileEntries: Array<{ name: string; raw: unknown }> = [];
    for (const name of profileNames) {
      try {
        profileEntries.push({ name, raw: JSON.parse(await fsp.readFile(this.file('profiles', name), 'utf8')) });
      } catch {
        // ไฟล์โปรไฟล์ที่เสียหายไม่บล็อกการเริ่มระบบ — เก็บไว้ให้ผู้ใช้ตรวจเอง
      }
    }

    const activeFile = this.file('active-profile.json');
    let rawActive: unknown = null;
    try {
      rawActive = JSON.parse(await fsp.readFile(activeFile, 'utf8'));
    } catch {
      rawActive = null;
    }

    const settingsNeedsMigration = settingsExists && !isV2Settings(rawSettings);
    const profilesNeedMigration = profileEntries.filter((entry) => !isV2Profile(entry.raw));
    const activeNeedsMigration = Boolean(rawActive) && !isV2ActiveProfile(rawActive);

    if (settingsNeedsMigration || profilesNeedMigration.length || activeNeedsMigration) {
      const backupDir = this.file('backups', `pre-v2-${timestampSlug(new Date())}`);
      await fsp.mkdir(path.join(backupDir, 'profiles'), { recursive: true });
      // สำรองทุกไฟล์ที่จะถูกเขียนทับ — ถ้าสำเนาล้มเหลวต้อง abort ก่อนแตะข้อมูลเดิม
      if (settingsNeedsMigration) {
        await fsp.copyFile(settingsFile, path.join(backupDir, 'settings.json'));
      }
      for (const entry of profilesNeedMigration) {
        await fsp.copyFile(this.file('profiles', entry.name), path.join(backupDir, 'profiles', entry.name));
      }
      if (activeNeedsMigration) {
        await fsp.copyFile(activeFile, path.join(backupDir, 'active-profile.json'));
      }
    }

    if (settingsNeedsMigration) {
      await this.atomicWrite(settingsFile, JSON.stringify(migrateSettings(rawSettings), null, 2));
    }
    for (const entry of profilesNeedMigration) {
      await this.atomicWrite(this.file('profiles', entry.name), JSON.stringify(migrateProfile(entry.raw), null, 2));
    }
    if (activeNeedsMigration) {
      await this.setActive(migrateProfile(rawActive));
    }
  }

  hasCorruptSettings(): boolean {
    return this.settingsCorrupt;
  }

  /** Fail-closed: ไฟล์มีอยู่แต่อ่าน/parse ไม่ได้ → โยน SettingsCorruptError (ห้าม fallback เป็นไร้รหัส) */
  async getSettings(): Promise<Settings> {
    const text = await fsp.readFile(this.file('settings.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      this.settingsCorrupt = true;
      throw new SettingsCorruptError();
    });
    if (text === null) return defaultSettings();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.settingsCorrupt = true;
      throw new SettingsCorruptError();
    }
    if (!isObject(parsed)) {
      this.settingsCorrupt = true;
      throw new SettingsCorruptError();
    }
    try {
      validateStoredCredentials(parsed);
    } catch {
      this.settingsCorrupt = true;
      throw new SettingsCorruptError();
    }
    return migrateSettings(parsed);
  }

  /** ประกอบ Settings ถัดไปจากของเดิม + patch (ใช้ร่วมกันระหว่าง saveSettings และ preflight ของ changePassword) */
  private composeSettings(current: Settings, patch: Partial<Settings>): Settings {
    return migrateSettings({
      ...current,
      ...patch,
      server: { ...current.server, ...(patch.server || {}) },
      remoteAccess: {
        ...current.remoteAccess,
        ...(patch.remoteAccess || {}),
        tailscaleFunnel: { ...current.remoteAccess.tailscaleFunnel, ...(patch.remoteAccess?.tailscaleFunnel || {}) },
        tailscaleServe: { ...current.remoteAccess.tailscaleServe, ...(patch.remoteAccess?.tailscaleServe || {}) },
        cloudflareTunnel: { ...current.remoteAccess.cloudflareTunnel, ...(patch.remoteAccess?.cloudflareTunnel || {}) },
      },
      desktop: { ...current.desktop, ...(patch.desktop || {}) },
      globalBlocked: patch.globalBlocked ?? current.globalBlocked,
    });
  }

  /** ตรวจ allowed read paths ของ settings (โยน error โดยยังไม่เขียนอะไร) */
  private assertSettingsPathsAllowed(settings: Settings): void {
    const roots = this.allowedRoots();
    for (const candidate of [settings.optionsPath, settings.sundayThresholdsPath, settings.sundayLatestReadingPath]) {
      if (candidate) validateAllowedReadPath(candidate, roots);
    }
  }

  /** เขียน settings.json แบบ atomic แล้วซิงก์ active-profile (best effort) */
  private async writeSettingsAndSync(settings: Settings): Promise<void> {
    await this.atomicWrite(this.file('settings.json'), JSON.stringify(settings, null, 2));
    await this.syncActiveProfileBestEffort({ refreshSources: true });
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    const current = await this.getSettings();
    const next = this.composeSettings(current, patch);
    this.assertSettingsPathsAllowed(next);
    await this.writeSettingsAndSync(next);
    return next;
  }

  /** Atomic setup: mutex ในโปรเซส + lockfile `wx` + ตรวจซ้ำใน critical section */
  async setupPasswordAtomic(password: string): Promise<{ passwordHash: string; passwordSalt: string }> {
    assertPasswordLength(password);
    const run = this.setupQueue.then(() => this.setupPasswordCritical(password));
    this.setupQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async setupPasswordCritical(password: string): Promise<{ passwordHash: string; passwordSalt: string }> {
    const lockPath = this.file('setup.lock');
    let lock: FileHandle | null = null;
    for (let attempt = 0; attempt < 100 && !lock; attempt += 1) {
      try {
        lock = await fsp.open(lockPath, 'wx');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    if (!lock) throw new Error('กำลังตั้งรหัสผ่านอยู่ กรุณารอสักครู่แล้วลองใหม่');
    try {
      const settingsFile = this.file('settings.json');
      let current: Settings;
      const text = await fsp.readFile(settingsFile, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        this.settingsCorrupt = true;
        throw new SettingsCorruptError();
      });
      if (text === null) {
        current = defaultSettings();
      } else {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
          if (!isObject(parsed)) throw new SettingsCorruptError();
          validateStoredCredentials(parsed);
        } catch {
          // ตั้ง flag แบบเดียวกับ getSettings()/init() เพื่อให้ API รายงาน settingsError ได้สม่ำเสมอ
          this.settingsCorrupt = true;
          throw new SettingsCorruptError();
        }
        current = migrateSettings(parsed);
      }
      if (current.passwordHash) throw new SetupConflictError();
      const { hash, salt } = await hashPasswordAsync(password);
      const next: Settings = { ...current, passwordHash: hash, passwordSalt: salt };
      await this.atomicWrite(settingsFile, JSON.stringify(next, null, 2));
      return { passwordHash: hash, passwordSalt: salt };
    } finally {
      await lock.close().catch(() => undefined);
      await fsp.rm(lockPath, { force: true }).catch(() => undefined);
    }
  }

  /**
   * เปลี่ยนรหัสผ่าน: async scrypt + ล้างเซสชันรหัสผ่านอื่น (คงเซสชันผู้เรียกถ้าระบุ)
   * และเพิกถอนอุปกรณ์ที่จับคู่ทั้งหมดเมื่อ `revokeDevices` (ติ๊ก "ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย")
   *
   * ลำดับที่บังคับ: ตรวจ/เตรียมทุกอย่างที่ "ปฏิเสธได้" ให้ผ่านก่อน (รหัสเดิม, ขอบเขตไฟล์ settings,
   * อ่าน devices.json ได้) → เขียนรหัสใหม่ → เพิกถอนอุปกรณ์ → ล้างเซสชัน
   * เพื่อให้คำขอที่ถูกปฏิเสธไม่ทิ้งผลข้างเคียง (ห้ามเพิกถอนมือถือก่อน validation ผ่าน)
   * และถ้าขั้นหลังการเขียนรหัสล้มเหลว จะย้อนรหัสเดิม/devices.json ให้ผลลัพธ์ทั้งชุดสำเร็จหรือไม่เกิดเลย
   */
  async changePassword(
    currentPassword: string,
    newPassword: string,
    options: ChangePasswordOptions = {},
  ): Promise<boolean> {
    const settings = await this.getSettings();
    if (!settings.passwordHash || !settings.passwordSalt) return false;
    if (!(await verifyPasswordAsync(currentPassword, settings.passwordHash, settings.passwordSalt))) return false;
    assertPasswordLength(newPassword);
    const { hash, salt } = await hashPasswordAsync(newPassword);

    // --- ตรวจทุกเงื่อนไขที่ปฏิเสธได้ก่อนแตะ settings/devices/sessions (all-or-nothing) ---
    const next = this.composeSettings(settings, { passwordHash: hash, passwordSalt: salt });
    // ใช้ validator ชุดเดียวกับ saveSettings: path ที่หลุด allowed roots ต้องโยนที่นี่ ก่อนเพิกถอนใด ๆ
    this.assertSettingsPathsAllowed(next);
    let devicesSnapshot: DevicesFile | null = null;
    if (options.revokeDevices) {
      try {
        devicesSnapshot = this.readDevices();
      } catch {
        // อ่าน devices.json ไม่ได้ = เพิกถอนไม่ได้ → ไม่เริ่มเปลี่ยนอะไรเลย
        return false;
      }
    }

    // --- commit: เขียนรหัสใหม่ก่อน (ขั้นนี้ล้มเหลว = ยังไม่มีผลข้างเคียงอื่นให้ย้อน) ---
    await this.writeSettingsAndSync(next);

    let devicesRevoked = false;
    try {
      if (options.revokeDevices) {
        this.revokeAllPairedDevices();
        devicesRevoked = true;
      }
      await this.revokeAllSessionsExcept(options.keepSessionToken);
      return true;
    } catch {
      // ขั้นหลังเขียนรหัสล้มเหลว → ย้อนทุกอย่างเพื่อไม่ให้เหลือสถานะครึ่งเดียวหรือ sign-out ที่อธิบายไม่ได้
      if (devicesRevoked && devicesSnapshot) {
        try {
          this.writeDevices(devicesSnapshot);
        } catch {
          throw new Error('เปลี่ยนรหัสผ่านไม่สำเร็จ และกู้คืนรายการอุปกรณ์ที่จับคู่ไม่สำเร็จ กรุณาตรวจสอบ devices.json');
        }
      }
      if (!(await this.restoreStoredCredentials(settings))) {
        throw new Error('เปลี่ยนรหัสผ่านไม่สำเร็จ และกู้คืนรหัสผ่านเดิมไม่สำเร็จ กรุณาตรวจสอบ settings.json');
      }
      return false;
    }
  }

  /** ย้อน credential เดิมหลัง commit ล้มเหลว — อ่าน settings ล่าสุดแล้วแก้เฉพาะ hash/salt (ไม่ทับฟิลด์อื่น) */
  private async restoreStoredCredentials(previous: Settings): Promise<boolean> {
    try {
      const current = await this.getSettings();
      const restored: Settings = {
        ...current,
        passwordHash: previous.passwordHash,
        passwordSalt: previous.passwordSalt,
      };
      if (previous.passwordHash === undefined) delete restored.passwordHash;
      if (previous.passwordSalt === undefined) delete restored.passwordSalt;
      await this.atomicWrite(this.file('settings.json'), JSON.stringify(restored, null, 2));
      return true;
    } catch {
      return false;
    }
  }

  async options(): Promise<OptionsPayload> {
    const settings = await this.getSettings();
    const file = validateAllowedReadPath(settings.optionsPath, this.allowedRoots());
    const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
    return sanitizeOptionsPayload(raw);
  }

  async listProfiles(): Promise<Profile[]> {
    const names = await fsp.readdir(this.file('profiles')).catch(() => [] as string[]);
    const profiles: Profile[] = [];
    for (const name of names.filter((entry) => entry.toLowerCase().endsWith('.json'))) {
      try {
        const raw = JSON.parse(await fsp.readFile(this.file('profiles', name), 'utf8'));
        profiles.push(isV2Profile(raw) ? raw as Profile : migrateProfile(raw));
      } catch {
        // ข้ามไฟล์ที่อ่านไม่ได้
      }
    }
    return profiles;
  }

  async saveProfile(profile: Profile): Promise<Profile> {
    // ตรวจค่าที่ส่งเข้ามาก่อน (ห้าม clobber ค่าเกินขอบเขตด้วย default) แล้วค่อย migrate/normalize
    validateProfileInput(profile);
    const clean = migrateProfile({ ...profile, savedAt: new Date().toISOString() });
    validateProfile(clean);
    const filename = profileFileName(clean);
    const files = await fsp.readdir(this.file('profiles')).catch(() => [] as string[]);
    for (const name of files.filter((entry) => entry.toLowerCase().endsWith('.json'))) {
      try {
        const existing = migrateProfile(JSON.parse(await fsp.readFile(this.file('profiles', name), 'utf8')));
        if (existing.id !== clean.id && normalizedProfileName(existing.name) === normalizedProfileName(clean.name)) {
          throw new Error('มีชื่อโปรไฟล์นี้แล้ว');
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'มีชื่อโปรไฟล์นี้แล้ว') throw error;
      }
    }
    await this.atomicWrite(this.file('profiles', filename), JSON.stringify(clean, null, 2));
    for (const name of files.filter((entry) => entry.toLowerCase().endsWith('.json'))) {
      try {
        const existing = migrateProfile(JSON.parse(await fsp.readFile(this.file('profiles', name), 'utf8')));
        if (existing.id === clean.id && name !== filename) {
          await fsp.rm(this.file('profiles', name), { force: true });
        }
      } catch {
        // ข้ามไฟล์ที่อ่านไม่ได้
      }
    }
    const activeRaw = await this.readActiveRaw();
    if (isObject(activeRaw) && activeRaw.id === clean.id) {
      await this.setActive(clean, this.activeMetadata(activeRaw));
    }
    return clean;
  }

  async deleteProfile(id: string): Promise<void> {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('รหัสโปรไฟล์ไม่ถูกต้อง');
    const files = await fsp.readdir(this.file('profiles')).catch(() => [] as string[]);
    for (const name of files.filter((entry) => entry.toLowerCase().endsWith('.json'))) {
      try {
        const profile = migrateProfile(JSON.parse(await fsp.readFile(this.file('profiles', name), 'utf8')));
        if (profile.id === id) await fsp.rm(this.file('profiles', name), { force: true });
      } catch {
        // ข้ามไฟล์ที่อ่านไม่ได้
      }
    }
    const active = await this.activeProfile();
    if (active?.id === id) await fsp.rm(this.file('active-profile.json'), { force: true });
  }

  private async readActiveRaw(): Promise<unknown | null> {
    try {
      return JSON.parse(await fsp.readFile(this.file('active-profile.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /** กู้ metadata แผนก (label/botName/sources) จาก active-profile.json เดิม เพื่อไม่ให้ resync ทำข้อมูลหาย */
  private activeMetadata(raw: unknown): ActiveProfileMeta {
    const meta: ActiveProfileMeta = {};
    if (!isObject(raw)) return meta;
    if (isObject(raw.departments)) {
      const departments: DepartmentMeta[] = [];
      for (const [key, value] of Object.entries(raw.departments)) {
        if (!isObject(value)) continue;
        departments.push({
          key,
          label: typeof value.label === 'string' ? value.label : key,
          botId: null,
          botName: typeof value.botName === 'string' ? value.botName : null,
        });
      }
      meta.departments = departments;
    }
    if (isObject(raw.sources)) {
      meta.sources = {
        optionsPath: typeof raw.sources.optionsPath === 'string' ? raw.sources.optionsPath : undefined,
        sundayLatestReadingPath: typeof raw.sources.sundayLatestReadingPath === 'string'
          ? raw.sources.sundayLatestReadingPath
          : undefined,
      };
    }
    return meta;
  }

  async activeProfile(): Promise<ActiveProfile | null> {
    const raw = await this.readActiveRaw();
    return isV2ActiveProfile(raw) ? raw as ActiveProfile : null;
  }

  /** เขียน active-profile.json แบบ atomic พร้อม resolvedSlug / effectiveStrategy */
  async setActive(profile: Profile, meta: ActiveProfileMeta = {}): Promise<ActiveProfile> {
    validateProfileInput(profile);
    const clean = migrateProfile(profile);
    validateProfile(clean);
    const settings = await this.getSettings();
    const options = await this.options().catch(() => null);
    const metaMap = new Map<string, DepartmentMeta>();
    if (Array.isArray(meta.departments)) {
      for (const department of meta.departments) metaMap.set(department.key, department);
    } else if (meta.departments && typeof meta.departments === 'object') {
      for (const [key, value] of Object.entries(meta.departments)) {
        const entry = isObject(value) ? value : {};
        metaMap.set(key, {
          key,
          label: typeof entry.label === 'string' ? entry.label : key,
          botId: null,
          botName: typeof entry.bot === 'string' ? entry.bot : (typeof entry.botName === 'string' ? entry.botName : null),
        });
      }
    }
    const now = new Date().toISOString();
    const withSlug = (choice: any) => ({ ...choice, resolvedSlug: resolveModelSlug(choice, options) });
    const departments: Record<string, ActiveDepartmentProfile> = {};
    for (const [key, dept] of Object.entries(clean.departments)) {
      const departmentMeta = metaMap.get(key);
      departments[key] = {
        botName: departmentMeta?.botName ?? null,
        label: departmentMeta?.label,
        workers: dept.workers.map(withSlug),
        reviewersEnabled: dept.reviewersEnabled,
        reviewers: dept.reviewers.map(withSlug),
        escalation: {
          ...dept.escalation,
          escalationWorkers: dept.escalation.escalationWorkers.map(withSlug),
          effectiveStrategy: dept.escalation.strategy === 'fallback_list' && dept.escalation.escalationWorkers.length > 0
            ? 'fallback_list'
            : 'increase_effort',
        },
        coordinatorFallback: dept.coordinatorFallback,
        swarm: dept.swarm,
        autoPick: dept.autoPick,
        blocked: dept.blocked,
      };
    }
    const active: ActiveProfile = {
      schemaVersion: 2,
      id: clean.id,
      name: clean.name,
      savedAt: clean.savedAt,
      activatedAt: now,
      coordinatorProvider: settings.coordinatorProvider,
      sources: {
        optionsPath: meta.sources?.optionsPath ?? settings.optionsPath,
        sundayLatestReadingPath: meta.sources?.sundayLatestReadingPath ?? settings.sundayLatestReadingPath,
      },
      globalBlocked: settings.globalBlocked,
      blocked: clean.blocked,
      departments,
    };
    await this.atomicWrite(this.file('active-profile.json'), JSON.stringify(active, null, 2));
    return active;
  }

  private async syncActiveProfileBestEffort(opts: { refreshSources?: boolean } = {}): Promise<void> {
    try {
      const raw = await this.readActiveRaw();
      if (!isObject(raw)) return;
      const profile = migrateProfile(raw);
      if (!profile.id) return;
      const meta = this.activeMetadata(raw);
      // เมื่อ settings เปลี่ยน (เช่น optionsPath) ต้อง refresh source provenance จาก settings ใหม่
      // แต่ยังคง metadata แผนก (label/botName) ของ active snapshot ไว้
      if (opts.refreshSources) delete meta.sources;
      await this.setActive(profile, meta);
    } catch {
      // ไม่มี active-profile.json หรือไฟล์เสีย — ไม่ต้องซิงก์
    }
  }

  warnings(profile: Profile, options: any, departmentList?: DepartmentMeta[]): Promise<WarningItem[]> {
    return this.getSettings().then((settings) => evaluateWarnings(profile, settings, options, departmentList));
  }

  private async readSessions(): Promise<SessionsFile> {
    try {
      const raw = JSON.parse(await fsp.readFile(this.file('sessions.json'), 'utf8'));
      if (!isObject(raw) || !Array.isArray(raw.sessions)) return { schemaVersion: 1, sessions: [] };
      const sessions = raw.sessions.filter((entry: any): entry is SessionRecord => isObject(entry)
        && typeof entry.tokenHash === 'string'
        && typeof entry.createdAt === 'number'
        && typeof entry.expiresAt === 'number');
      return { schemaVersion: 1, sessions };
    } catch {
      return { schemaVersion: 1, sessions: [] };
    }
  }

  private async writeSessions(file: SessionsFile): Promise<void> {
    await this.atomicWrite(this.file('sessions.json'), JSON.stringify(file, null, 2));
  }

  /** Serialize การอ่าน-แก้-เขียน sessions.json ด้วยคิวร่วมต่อ DATA_DIR จริง กัน token ของ login ที่สำเร็จหายจาก race */
  private async serializeSessionMutation<T>(task: () => Promise<T>): Promise<T> {
    const key = await canonicalRootKey(this.root);
    const previous = sessionMutationQueues.get(key) ?? Promise.resolve();
    const run = previous.then(() => task(), () => task());
    const tail = run.then(() => undefined, () => undefined);
    sessionMutationQueues.set(key, tail);
    void tail.then(() => {
      if (sessionMutationQueues.get(key) === tail) sessionMutationQueues.delete(key);
    });
    return run;
  }

  /** สร้างเซสชันรหัสผ่านสำรอง — เก็บเฉพาะ SHA-256(token) ลง sessions.json */
  async createSession(
    rememberMe: boolean,
    clientType = 'web',
    label = '',
    nowMs: number = Date.now(),
  ): Promise<{ token: string; expiresAt: string; expiresAtMs: number }> {
    return this.serializeSessionMutation(async () => {
      const token = randomBytes(32).toString('base64url');
      const expiresAtMs = nowMs + (rememberMe ? SESSION_REMEMBER_MS : SESSION_WEB_MS);
      const file = await this.readSessions();
      const tokenHash = sha256Hex(token);
      file.sessions = file.sessions.filter((session) => session.expiresAt > nowMs);
      file.sessions.push({
        tokenHash,
        createdAt: nowMs,
        expiresAt: expiresAtMs,
        rememberMe: Boolean(rememberMe),
        clientType: String(clientType || 'web').slice(0, 40),
        label: String(label || '').slice(0, 80),
      });
      await this.writeSessions(file);
      return { token, expiresAt: new Date(expiresAtMs).toISOString(), expiresAtMs };
    });
  }

  async verifySession(rawToken: string, nowMs: number = Date.now()): Promise<boolean> {
    if (typeof rawToken !== 'string' || !rawToken) return false;
    return this.serializeSessionMutation(async () => {
      const file = await this.readSessions();
      const actual = Buffer.from(sha256Hex(rawToken), 'hex');
      let matched = false;
      let pruned = false;
      const kept: SessionRecord[] = [];
      for (const session of file.sessions) {
        let equal = false;
        try {
          const expected = Buffer.from(session.tokenHash, 'hex');
          equal = expected.length === actual.length && timingSafeEqual(actual, expected);
        } catch {
          equal = false;
        }
        if (session.expiresAt <= nowMs) {
          pruned = true;
          if (equal) matched = false;
          continue;
        }
        if (equal) matched = true;
        kept.push(session);
      }
      if (pruned) await this.writeSessions({ schemaVersion: 1, sessions: kept });
      return matched;
    });
  }

  async revokeSession(rawToken: string): Promise<boolean> {
    if (typeof rawToken !== 'string' || !rawToken) return false;
    return this.serializeSessionMutation(async () => {
      const file = await this.readSessions();
      const hash = sha256Hex(rawToken);
      const before = file.sessions.length;
      file.sessions = file.sessions.filter((session) => session.tokenHash !== hash);
      if (file.sessions.length === before) return false;
      await this.writeSessions(file);
      return true;
    });
  }

  /** ล้างเซสชันรหัสผ่านทั้งหมด ยกเว้น token ของผู้เรียก (ถ้าให้มา) */
  async revokeAllSessionsExcept(rawToken?: string): Promise<number> {
    return this.serializeSessionMutation(async () => {
      const file = await this.readSessions();
      const keepHash = typeof rawToken === 'string' && rawToken ? sha256Hex(rawToken) : null;
      const kept = keepHash ? file.sessions.filter((session) => session.tokenHash === keepHash) : [];
      const removed = file.sessions.length - kept.length;
      if (removed > 0) await this.writeSessions({ schemaVersion: 1, sessions: kept });
      return removed;
    });
  }

  async revokeAllSessions(): Promise<number> {
    return this.revokeAllSessionsExcept();
  }

  private readDevices(): DevicesFile {
    let raw: unknown;
    try {
      raw = readJsonSync(this.file('devices.json'));
    } catch {
      throw new Error('ไฟล์ devices.json เสียหาย กรุณากู้คืนจาก backups หรือสร้างรายการใหม่');
    }
    if (raw === null) return { schemaVersion: 1, devices: [] };
    if (!isObject(raw) || !Array.isArray(raw.devices)) {
      throw new Error('ไฟล์ devices.json เสียหาย กรุณากู้คืนจาก backups หรือสร้างรายการใหม่');
    }
    return { schemaVersion: 1, devices: raw.devices.filter(validDeviceRecord) };
  }

  private writeDevices(file: DevicesFile): void {
    atomicWriteSync(this.file('devices.json'), JSON.stringify(file, null, 2));
  }

  /** สร้างรหัสจับคู่ 120-bit ใช้ครั้งเดียว อายุ 10 นาที (เก็บเฉพาะ hash ในหน่วยความจำ) */
  createPairingCode(nowMs: number = Date.now()): PairingCreateResult {
    const bytes = randomBytes(15);
    const normalized = encodeCrockford(bytes);
    const expiresAt = nowMs + PAIRING_CODE_TTL_MS;
    this.pendingPairing = { codeHash: sha256Buffer(normalized), expiresAt };
    return { code: formatPairingCode(normalized), expiresAt: new Date(expiresAt).toISOString() };
  }

  cancelPendingPairing(): void {
    this.pendingPairing = null;
  }

  /** แลกรหัสแบบ synchronous/atomic: ผ่านได้ครั้งเดียว และลบรหัสก่อนออก token */
  redeemPairingCodeAtomic(
    code: string,
    deviceName: string,
    userAgentSummary: string,
    nowMs: number = Date.now(),
  ): PairingRedeemResult {
    const invalid: PairingRedeemResult = { ok: false, reason: 'invalid_or_expired' };
    if (typeof code !== 'string' || code.length > PAIRING_CODE_MAX_INPUT_LEN) return invalid;
    const pending = this.pendingPairing;
    if (!pending) return invalid;
    if (nowMs >= pending.expiresAt) {
      this.pendingPairing = null;
      return invalid;
    }
    const normalized = normalizePairingCode(code);
    if (normalized.length !== 24) return invalid;
    const actual = sha256Buffer(normalized);
    if (actual.length !== pending.codeHash.length || !timingSafeEqual(actual, pending.codeHash)) return invalid;

    // Critical section: ทำเครื่องหมายใช้แล้วแบบ synchronous ก่อนออก token กัน double-redeem
    this.pendingPairing = null;

    const token = randomBytes(32).toString('base64url');
    const nowIso = new Date(nowMs).toISOString();
    const record: PairedDeviceRecord = {
      id: `dev-${randomBytes(6).toString('hex')}`,
      name: String(deviceName || '').trim().slice(0, 80) || 'อุปกรณ์มือถือ',
      tokenHash: sha256Hex(token),
      createdAt: nowIso,
      lastUsedAt: nowIso,
      userAgentSummary: String(userAgentSummary || '').trim().slice(0, 120) || 'ไม่ทราบเบราว์เซอร์',
    };
    const file = this.readDevices();
    file.devices.push(record);
    this.writeDevices(file);
    return { ok: true, token, device: publicDevice(record) };
  }

  /** ตรวจ per-device token (SHA-256 + timingSafeEqual) และอัปเดต lastUsedAt แบบ throttle ≥ 5 นาที */
  verifyDeviceToken(rawToken: string, nowMs: number = Date.now()): PairedDevicePublic | null {
    if (typeof rawToken !== 'string' || !rawToken) return null;
    let file: DevicesFile;
    try {
      file = this.readDevices();
    } catch {
      return null;
    }
    const actual = Buffer.from(sha256Hex(rawToken), 'hex');
    for (const record of file.devices) {
      const expected = Buffer.from(record.tokenHash, 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) continue;
      const lastUsed = Date.parse(record.lastUsedAt);
      if (!Number.isFinite(lastUsed) || nowMs - lastUsed >= DEVICE_LAST_USED_THROTTLE_MS) {
        record.lastUsedAt = new Date(nowMs).toISOString();
        try {
          this.writeDevices(file);
        } catch {
          // เขียนไม่ได้ก็ยังยืนยันตัวตนได้ด้วย hash ที่อ่านมาแล้ว
        }
      }
      return publicDevice(record);
    }
    return null;
  }

  listPairedDevices(currentDeviceId?: string): PairedDevicePublic[] {
    try {
      return this.readDevices().devices.map((record) => publicDevice(record, currentDeviceId));
    } catch {
      return [];
    }
  }

  revokePairedDevice(deviceId: string): boolean {
    if (typeof deviceId !== 'string' || !deviceId) return false;
    let file: DevicesFile;
    try {
      file = this.readDevices();
    } catch {
      return false;
    }
    const before = file.devices.length;
    file.devices = file.devices.filter((record) => record.id !== deviceId);
    if (file.devices.length === before) return false;
    this.writeDevices(file);
    return true;
  }

  revokeAllPairedDevices(): number {
    // อ่าน devices.json ไม่ได้ = ไม่รู้ว่าเพิกถอนครบหรือยัง → ต้องโยน error ไม่ใช่คืน 0 เงียบๆ
    const file = this.readDevices();
    const count = file.devices.length;
    if (count) this.writeDevices({ schemaVersion: 1, devices: [] });
    return count;
  }

  /** สำรองข้อมูล — ไม่รวม sessions.json และ devices.json เด็ดขาด */
  async exportBackup(): Promise<Record<string, any>> {
    const settings = await this.getSettings();
    const profiles = await this.listProfiles();
    const active = await this.activeProfile();
    let departmentsConfig: unknown = null;
    try {
      departmentsConfig = JSON.parse(await fsp.readFile(this.file('departments-config.json'), 'utf8'));
    } catch {
      departmentsConfig = null;
    }
    return {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      settings,
      profiles,
      activeProfile: active,
      departmentsConfig,
    };
  }

  async importBackup(payload: unknown): Promise<number> {
    if (!isObject(payload)) throw new Error('ไฟล์สำรองไม่ถูกต้อง');
    // ตรวจทุกส่วนให้ผ่านก่อน แล้วค่อยเขียน เพื่อไม่ให้ backup ที่ไม่ผ่าน bounds ทำให้ข้อมูลบางส่วนถูกเขียนทับ
    const roots = this.allowedRoots();
    let nextSettings: Settings | null = null;
    if (isObject(payload.settings)) {
      nextSettings = migrateSettings(payload.settings);
      for (const candidate of [nextSettings.optionsPath, nextSettings.sundayThresholdsPath, nextSettings.sundayLatestReadingPath]) {
        if (candidate) validateAllowedReadPath(candidate, roots);
      }
    }
    const profiles: Profile[] = [];
    if (Array.isArray(payload.profiles)) {
      for (const raw of payload.profiles) {
        validateProfileInput(raw);
        const profile = migrateProfile(raw);
        validateProfile(profile);
        profiles.push(profile);
      }
    }
    let activeProfile: Profile | null = null;
    let activeMeta: ActiveProfileMeta = {};
    if (isObject(payload.activeProfile)) {
      // ตรวจ bounds ของ payload ดิบก่อน migrate: ห้ามค่าเกินช่วงถูกกลืนเป็น default (H1-3)
      validateProfileInput(payload.activeProfile);
      activeProfile = migrateProfile(payload.activeProfile);
      validateProfile(activeProfile);
      // คง activation metadata (label/botName/sources) ของ snapshot ที่สำรองไว้
      activeMeta = this.activeMetadata(payload.activeProfile);
    }

    let restored = 0;
    if (nextSettings) {
      await this.atomicWrite(this.file('settings.json'), JSON.stringify(nextSettings, null, 2));
      restored += 1;
    }
    for (const profile of profiles) {
      await this.atomicWrite(this.file('profiles', profileFileName(profile)), JSON.stringify(profile, null, 2));
      restored += 1;
    }
    if (isObject(payload.departmentsConfig)) {
      await this.atomicWrite(this.file('departments-config.json'), JSON.stringify(payload.departmentsConfig, null, 2));
      restored += 1;
    }
    if (activeProfile) {
      await this.setActive(activeProfile, activeMeta);
      restored += 1;
    }
    return restored;
  }
}

export { buildDefaultProfile as defaultProfile };
