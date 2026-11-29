import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import {
  DEVICE_LAST_USED_THROTTLE_MS,
  PAIRING_CODE_MAX_INPUT_LEN,
  PAIRING_CODE_TTL_MS,
  PASSWORD_MAX_LEN,
  PASSWORD_MIN_LEN,
  RESET_COOLDOWN_MS,
  RESET_MAX_PER_WINDOW,
  RESET_WINDOW_MS,
  SECURITY_AUDIT_MAX_ENTRIES,
  SESSION_REMEMBER_MS,
  SESSION_WEB_MS,
  SOURCE_PATH_FIELDS,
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
  type ResetPasswordOptions,
  type ResetPasswordResult,
  type SecurityAuditEntry,
  type SessionRecord,
  type SessionsFile,
  type Settings,
  type OptionsPayload,
  type WarningItem,
  type ChangePasswordOptions,
  type ChangePasswordResult,
  type ChangePasswordRollbackStatus,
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
const SECURITY_AUDIT_FILE = 'security-audit.jsonl';
const SETTINGS_LOCK_FILE = 'settings.lock';
const SERVER_LOCK_FILE = 'server.lock';
const PENDING_PAIRING_FILE = 'pending-pairing.json';
const UNREADABLE_LOCK_STALE_MS = 5_000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

class SettingsLockTimeoutError extends Error {
  constructor() {
    super('กำลังบันทึกการตั้งค่าอยู่ กรุณารอสักครู่แล้วลองใหม่');
    this.name = 'SettingsLockTimeoutError';
  }
}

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

function changePasswordFailure(
  code: Exclude<ChangePasswordResult, { ok: true }>['code'],
  message: string,
): ChangePasswordResult {
  return { ok: false, code, message };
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

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const dataDir = env.DATA_DIR?.trim();
  if (dataDir) return dataDir;
  const orcaDir = env.ORCA_CONSOLE_DATA_DIR?.trim();
  if (orcaDir) return orcaDir;
  return path.resolve('data');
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

/**
 * คิว mutation ของ settings.json ใช้ร่วมกันทั้งโปรเซสต่อ "โฟลเดอร์จริง" ของ DATA_DIR
 * (เหมือน sessionMutationQueues) เพื่อให้ read-modify-write ของ settings — โดยเฉพาะ
 * `remoteAccess.mode` — ไม่แย่งกัน: importBackup กับ saveSettings (สลับโหมดระยะไกล)
 * ต้องอ่านค่าโหมด ณ ขณะเขียน ไม่ใช่ค่าที่อ่านไว้ก่อนแล้วถูกสลับแทรกกลางทาง
 */
const settingsMutationQueues = new Map<string, Promise<unknown>>();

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

export interface StoreOptions {
  /** บังคับเลือกกลไก lock guard สำหรับทดสอบข้ามแพลตฟอร์มบน Windows CI ('auto' = เลือกตาม OS) */
  lockGuardStrategy?: 'auto' | 'win32-pipe' | 'directory';
  /** กำหนด timeout ของ lock guard (มิลลิวินาที) */
  lockGuardTimeoutMs?: number;
  /** hook ภายในสำหรับทดสอบ race ของ stale-guard reaper แบบ deterministic */
  beforeFallbackGuardReapClaim?: () => Promise<void>;
}

export class Store {
  readonly root: string;
  private settingsCorrupt = false;
  private readonly lockGuardStrategy: 'auto' | 'win32-pipe' | 'directory';
  private readonly lockGuardTimeoutMs: number;
  private readonly beforeFallbackGuardReapClaim?: () => Promise<void>;
  /**
   * สถานะธุรกรรม changePassword ที่กำลังเพิกถอนอุปกรณ์แบบ bulk อยู่ (null = ไม่มี)
   * ใช้บันทึก id ที่ถูกเพิกถอนรายเครื่องแทรกระหว่างทาง เพื่อไม่ให้ rollback คืนชีพอุปกรณ์นั้น
   */
  private activePasswordChangeRevocation: { snapshot: PairedDeviceRecord[]; tombstoneIds: Set<string> } | null = null;

  constructor(root: string = defaultDataDir(), options: StoreOptions = {}) {
    this.root = path.resolve(root);
    this.lockGuardStrategy = options.lockGuardStrategy ?? 'auto';
    this.lockGuardTimeoutMs = options.lockGuardTimeoutMs ?? 3_000;
    this.beforeFallbackGuardReapClaim = options.beforeFallbackGuardReapClaim;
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

  /** สร้างโฟลเดอร์ข้อมูล + migrate v1→v2 โดยสำรองของเดิมลง backups/pre-v2-* ก่อนเขียนทับ (ใต้ settings.lock) */
  async init(): Promise<void> {
    await fsp.mkdir(this.file('profiles'), { recursive: true });
    await this.serializeSettingsMutation(async () => {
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
    });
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
      auth: { ...current.auth, ...(patch.auth || {}) },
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

  /**
   * ย้ายไดเรกทอรีอย่างปลอดภัยโดย retry เฉพาะ transient EPERM/EACCES/EBUSY บน Windows NTFS
   * เมื่อโปรเซสอื่นเพิ่งเปิดไฟล์ภายในเพื่ออ่านชั่วคราว (ไม่ retry หาก ENOENT)
   */
  private async renameDirectorySafe(src: string, dst: string): Promise<boolean> {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        await fsp.rename(src, dst);
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return false;
        if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
          await new Promise((resolve) => setTimeout(resolve, 10));
          continue;
        }
        return false;
      }
    }
    return false;
  }

  /**
   * จองสิทธิ์ reaper ด้วยไฟล์ claim แบบ monotonic generation (`<pathPrefix>.g<gen>.claim`, `flag: 'wx'`):
   * - สำหรับ published dead owner: `pathPrefix` อยู่ภายใน `guardDir` (`<guardDir>/reap.<instanceId>`)
   * - สำหรับ legacy/ownerless guardDir: `pathPrefix` อยู่นอก `guardDir` (`<lockPath>.guard.uninit`)
   *   เพื่อไม่ให้การสร้าง claim ไปเปลี่ยน `mtime`/`ino` ของ `guardDir` ระหว่างตรวจซ้ำ
   */
  private async claimDirectoryGuardReapAt(
    pathPrefix: string,
    targetKey: string,
  ): Promise<{ claimPath: string; claimBody: string } | null> {
    for (let gen = 1; gen <= 8; gen += 1) {
      const claimPath = `${pathPrefix}.g${gen}.claim`;
      const claimBody = JSON.stringify({
        reaperPid: process.pid,
        reaperToken: randomBytes(8).toString('hex'),
        targetKey,
        gen,
      });
      try {
        await fsp.writeFile(claimPath, claimBody, { flag: 'wx', encoding: 'utf8' });
        return { claimPath, claimBody };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return null;
        if (code !== 'EEXIST') return null;
        const existingRaw = await fsp.readFile(claimPath, 'utf8').catch(() => null);
        if (existingRaw === null) return null;
        try {
          const parsed = JSON.parse(existingRaw);
          if (isObject(parsed) && typeof parsed.reaperPid === 'number') {
            if (isProcessAlive(parsed.reaperPid)) return null;
            continue;
          }
        } catch {
          // ไฟล์ claim อาจกำลังถูกเขียน — ตรวจ grace period ก่อนข้ามไป generation ถัดไป
        }
        const stat = await fsp.stat(claimPath).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > UNREADABLE_LOCK_STALE_MS) continue;
        return null;
      }
    }
    return null;
  }

  private async cleanupOwnReapClaim(claimPath: string, claimBody: string): Promise<void> {
    const current = await fsp.readFile(claimPath, 'utf8').catch(() => null);
    if (current === claimBody) {
      await fsp.rm(claimPath, { force: true }).catch(() => undefined);
    }
  }

  /**
   * กู้คืน fallback guard directory ที่ค้างอย่างปลอดภัย:
   * - หากมี owner.json ที่สมบูรณ์ (`{ pid, instanceId }`): ถือว่าค้างเฉพาะเมื่อ `!isProcessAlive(pid)` เท่านั้น
   *   (ห้ามใช้อายุ/mtime ลบ guard ของโปรเซสที่ยังมีชีวิตอยู่เด็ดขาด)
   * - ผูกการลบกับ instanceId เดิมผ่าน `<guardDir>/reap.<instanceId>.g<gen>.claim` แล้วอ่าน owner.json ซ้ำหลังได้ claim
   *   หาก guardDir ถูกแทนที่ด้วย owner ใหม่แล้ว ให้ลบเฉพาะ claim ของตนเองและยกเลิกโดยไม่แตะ guardDir
   * - กรณี legacy/ownerless guardDir (ไม่มี owner.json หรือเสียหาย): รอเกิน UNREADABLE_LOCK_STALE_MS
   *   แล้ววาง claim นอก guardDir (`<lockPath>.guard.uninit.g<gen>.claim`) เพื่อไม่ให้ mtime/ino เปลี่ยน
   *   จากนั้นตรวจซ้ำว่ายังไม่มี valid owner และ mtime/ino เดิมไม่เปลี่ยนก่อนย้ายลบ
   */
  private async tryReapStaleGuardDir(guardDir: string, lockPath: string): Promise<boolean> {
    const ownerPath = path.join(guardDir, 'owner.json');
    const rawOwner = await fsp.readFile(ownerPath, 'utf8').catch(() => null);

    let parsedOwner: { pid: number; instanceId: string } | null = null;
    if (rawOwner !== null) {
      try {
        const parsed = JSON.parse(rawOwner);
        if (
          isObject(parsed)
          && typeof parsed.pid === 'number'
          && typeof parsed.instanceId === 'string'
          && /^[a-z0-9_-]{4,64}$/i.test(parsed.instanceId)
        ) {
          parsedOwner = { pid: parsed.pid, instanceId: parsed.instanceId };
        }
      } catch {
        parsedOwner = null;
      }
    }

    if (parsedOwner) {
      // เจ้าของยังมีชีวิตอยู่: ห้ามลบไม่ว่า guard จะเปิดมานานเท่าไร
      if (isProcessAlive(parsedOwner.pid)) return false;

      if (this.beforeFallbackGuardReapClaim) {
        await this.beforeFallbackGuardReapClaim();
      }

      const claim = await this.claimDirectoryGuardReapAt(
        path.join(guardDir, `reap.${parsedOwner.instanceId}`),
        parsedOwner.instanceId,
      );
      if (!claim) return false;

      // ตรวจซ้ำหลังได้ claim ว่า guardDir ยังเป็น instance เดิมที่ตายแล้วจริง (ไม่ถูกแทนที่ด้วย owner ใหม่)
      const recheckRaw = await fsp.readFile(ownerPath, 'utf8').catch(() => null);
      let stillSameDeadInstance = false;
      if (recheckRaw === rawOwner && recheckRaw !== null) {
        stillSameDeadInstance = !isProcessAlive(parsedOwner.pid);
      } else if (recheckRaw !== null) {
        try {
          const recheck = JSON.parse(recheckRaw);
          stillSameDeadInstance = isObject(recheck)
            && recheck.instanceId === parsedOwner.instanceId
            && typeof recheck.pid === 'number'
            && !isProcessAlive(recheck.pid);
        } catch {
          stillSameDeadInstance = false;
        }
      }

      if (!stillSameDeadInstance) {
        await this.cleanupOwnReapClaim(claim.claimPath, claim.claimBody);
        return false;
      }

      const staleDir = `${lockPath}.guard.stale.${randomBytes(4).toString('hex')}`;
      const moved = await this.renameDirectorySafe(guardDir, staleDir);
      if (moved) {
        await fsp.rm(staleDir, { recursive: true, force: true }).catch(() => undefined);
        return true;
      }
      await this.cleanupOwnReapClaim(claim.claimPath, claim.claimBody);
      return false;
    }

    // กรณี legacy/ownerless guardDir (ไม่มี owner.json หรือเสียหาย): ต้องรอพ้น grace period เสมอ
    // และวางไฟล์ claim นอก guardDir เพื่อไม่ให้ mtime/ino ของ guardDir เปลี่ยนแปลงระหว่างตรวจซ้ำ
    const stat = await fsp.stat(guardDir).catch(() => null);
    if (!stat || Date.now() - stat.mtimeMs <= UNREADABLE_LOCK_STALE_MS) return false;
    const observedMtimeMs = stat.mtimeMs;
    const observedIno = stat.ino;

    if (this.beforeFallbackGuardReapClaim) {
      await this.beforeFallbackGuardReapClaim();
    }

    const claim = await this.claimDirectoryGuardReapAt(`${lockPath}.guard.uninit`, 'uninit');
    if (!claim) return false;

    try {
      const recheckOwner = await fsp.readFile(ownerPath, 'utf8').catch(() => null);
      let recheckValidOwner = false;
      if (recheckOwner !== null) {
        try {
          const parsed = JSON.parse(recheckOwner);
          recheckValidOwner = isObject(parsed) && typeof parsed.pid === 'number' && typeof parsed.instanceId === 'string';
        } catch {
          recheckValidOwner = false;
        }
      }
      const recheckStat = await fsp.stat(guardDir).catch(() => null);
      if (
        recheckValidOwner
        || !recheckStat
        || recheckStat.mtimeMs !== observedMtimeMs
        || recheckStat.ino !== observedIno
      ) {
        return false;
      }

      const staleDir = `${lockPath}.guard.stale.${randomBytes(4).toString('hex')}`;
      const moved = await this.renameDirectorySafe(guardDir, staleDir);
      if (moved) {
        await fsp.rm(staleDir, { recursive: true, force: true }).catch(() => undefined);
        return true;
      }
      return false;
    } finally {
      await this.cleanupOwnReapClaim(claim.claimPath, claim.claimBody);
    }
  }

  /**
   * รัน critical section ของการตรวจสอบ/ยึด/กู้คืน/ปล่อย lockfile ใต้ guard เดียวกัน:
   * - บน Windows: ใช้ kernel named pipe (`exclusive: true`) ซึ่ง OS จะปลดให้อัตโนมัติทันทีหากโปรเซสตาย
   * - บนแพลตฟอร์มอื่น (fallback directory guard): เตรียม temp dir + `owner.json` (`{ pid, instanceId, createdAt }`)
   *   ให้สมบูรณ์ก่อนแล้ว `rename(stagingDir, guardDir)` แบบ atomic เพื่อไม่ให้สร้าง guardDir ว่างไร้ owner;
   *   ถือว่า published owner ค้างเฉพาะเมื่อ `!isProcessAlive(pid)` และผูก stale recovery กับ `instanceId` เดิม
   *   ส่วน legacy ownerless guardDir วาง claim นอก guardDir เพื่อไม่เปลี่ยน mtime/ino ระหว่างตรวจซ้ำ
   * ทุก contender (ทั้ง acquire, stale recovery และ release) ต้องผ่าน guard เดียวกันเพื่อไม่ให้เกิด TOCTOU
   */
  private async withLockGuard<T>(canonicalRoot: string, lockPath: string, task: () => Promise<T>): Promise<T> {
    const lockName = path.basename(lockPath);
    const deadline = Date.now() + this.lockGuardTimeoutMs;
    const useWin32Pipe = this.lockGuardStrategy === 'win32-pipe'
      || (this.lockGuardStrategy === 'auto' && process.platform === 'win32');

    if (useWin32Pipe) {
      const hash = sha256Hex(`${canonicalRoot}::${lockName}`).slice(0, 32);
      const pipePath = `\\\\.\\pipe\\orca-console-lg-${hash}`;
      let guardServer: net.Server | null = null;
      while (!guardServer) {
        guardServer = await new Promise<net.Server | null>((resolve, reject) => {
          const srv = net.createServer((socket) => socket.destroy());
          srv.unref();
          srv.once('error', (error: NodeJS.ErrnoException) => {
            srv.close();
            if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
              resolve(null);
              return;
            }
            reject(error);
          });
          srv.listen({ path: pipePath, exclusive: true }, () => {
            resolve(srv);
          });
        });
        if (!guardServer) {
          if (Date.now() >= deadline) throw new SettingsLockTimeoutError();
          await new Promise((resolve) => setTimeout(resolve, 5 + Math.floor(Math.random() * 10)));
        }
      }
      try {
        return await task();
      } finally {
        await new Promise<void>((resolve) => guardServer!.close(() => resolve()));
      }
    }

    const guardDir = `${lockPath}.guard`;
    const ownerPath = path.join(guardDir, 'owner.json');
    const instanceId = randomBytes(12).toString('hex');
    const ownerRecord = JSON.stringify({
      pid: process.pid,
      instanceId,
      createdAt: Date.now(),
    });
    const stagingDir = `${lockPath}.guard.init.${instanceId}`;
    await fsp.mkdir(stagingDir);
    try {
      await fsp.writeFile(path.join(stagingDir, 'owner.json'), ownerRecord, { flag: 'wx', encoding: 'utf8' });
    } catch (writeError) {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      throw writeError;
    }

    let acquired = false;
    try {
      while (!acquired) {
        try {
          await fsp.rename(stagingDir, guardDir);
          acquired = true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
            const existsNow = Boolean(await fsp.stat(guardDir).catch(() => null));
            if (!existsNow) {
              // บน Windows NTFS, guardDir อาจถูกเจ้าของเดิมปล่อยไประหว่าง rename() กับ stat()
              // ลอง rename ซ้ำอีกครั้งก่อนถือว่าเป็น permission error จริง
              try {
                await fsp.rename(stagingDir, guardDir);
                acquired = true;
                continue;
              } catch (retryError) {
                const retryCode = (retryError as NodeJS.ErrnoException).code;
                const retryContention = retryCode === 'EEXIST' || retryCode === 'ENOTEMPTY'
                  || ((retryCode === 'EPERM' || retryCode === 'EACCES' || retryCode === 'EBUSY')
                    && Boolean(await fsp.stat(guardDir).catch(() => null)));
                if (!retryContention) throw retryError;
              }
            }
          } else if (code !== 'EEXIST' && code !== 'ENOTEMPTY') {
            throw error;
          }
          const reaped = await this.tryReapStaleGuardDir(guardDir, lockPath);
          if (reaped) continue;
          if (Date.now() >= deadline) throw new SettingsLockTimeoutError();
          await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 15)));
        }
      }
    } finally {
      if (!acquired) {
        await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    try {
      return await task();
    } finally {
      const currentOwner = await fsp.readFile(ownerPath, 'utf8').catch(() => null);
      if (currentOwner === ownerRecord) {
        const releaseDir = `${lockPath}.guard.rel.${instanceId}`;
        const moved = await this.renameDirectorySafe(guardDir, releaseDir);
        if (moved) {
          await fsp.rm(releaseDir, { recursive: true, force: true }).catch(() => undefined);
        } else {
          // Fallback เฉพาะกรณี Windows NTFS มีผู้อ่านเปิด handle ค้างใน guardDir:
          // ยืนยันอีกครั้งว่ายังเป็น ownerRecord ของเรา (PID ยังมีชีวิตจึงไม่มี reaper ยุ่งได้) แล้วลบ owner.json + rmdir
          const recheck = await fsp.readFile(ownerPath, 'utf8').catch(() => null);
          if (recheck === ownerRecord) {
            await fsp.rm(ownerPath, { force: true }).catch(() => undefined);
            for (let attempt = 0; attempt < 20; attempt += 1) {
              try {
                await fsp.rmdir(guardDir);
                break;
              } catch (err) {
                const code = (err as NodeJS.ErrnoException).code;
                if (code === 'ENOENT') break;
                await new Promise((resolve) => setTimeout(resolve, 10));
              }
            }
          }
        }
      }
    }
  }

  /** Test-only helper เพื่อทดสอบการถือ/กู้คืน lock guard ของ server.lock และ settings.lock แบบ deterministic */
  async withLockGuardForTest<T>(lockName: 'settings.lock' | 'server.lock', task: () => Promise<T>): Promise<T> {
    await fsp.mkdir(this.root, { recursive: true });
    const canonicalRoot = await canonicalRootKey(this.root);
    return this.withLockGuard(canonicalRoot, this.file(lockName), task);
  }

  /**
   * ยึด lockfile หนึ่งครั้งใต้ withLockGuard:
   * - ถ้ายังไม่มีไฟล์: สร้างแบบ `wx` แล้วคืน `true`
   * - ถ้ามีไฟล์อยู่: ตรวจว่าเจ้าของตายแล้ว (stale) หรือไม่ ใต้ guard เดียวกัน
   *   - ถ้าเจ้าของยังมีชีวิต: คืน `false` โดยไม่แตะไฟล์
   *   - ถ้าเจ้าของตายแล้ว: ตรวจซ้ำว่าเนื้อหาไม่เปลี่ยน ลบแล้วสร้าง lock ของเราทันทีใน guard เดียวกัน
   */
  private async tryAcquireManagedLockOnce(
    canonicalRoot: string,
    lockPath: string,
    lockBody: string,
  ): Promise<boolean> {
    return this.withLockGuard(canonicalRoot, lockPath, async () => {
      try {
        await fsp.writeFile(lockPath, lockBody, { flag: 'wx', encoding: 'utf8' });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }

      let raw: string;
      try {
        raw = await fsp.readFile(lockPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          try {
            await fsp.writeFile(lockPath, lockBody, { flag: 'wx', encoding: 'utf8' });
            return true;
          } catch (retryError) {
            if ((retryError as NodeJS.ErrnoException).code === 'EEXIST') return false;
            throw retryError;
          }
        }
        return false;
      }

      let isStale = false;
      try {
        const parsed = JSON.parse(raw);
        if (isObject(parsed) && typeof parsed.pid === 'number') {
          isStale = !isProcessAlive(parsed.pid);
        } else {
          const stat = await fsp.stat(lockPath).catch(() => null);
          isStale = Boolean(stat && Date.now() - stat.mtimeMs > UNREADABLE_LOCK_STALE_MS);
        }
      } catch {
        const stat = await fsp.stat(lockPath).catch(() => null);
        isStale = Boolean(stat && Date.now() - stat.mtimeMs > UNREADABLE_LOCK_STALE_MS);
      }

      if (!isStale) return false;

      // Revalidate และแทนที่ lock ภายใน guard เดียวกัน (ไม่มีช่องว่างระหว่างลบกับสร้างใหม่)
      const current = await fsp.readFile(lockPath, 'utf8').catch(() => null);
      if (current !== raw) return false;
      await fsp.rm(lockPath, { force: true });
      try {
        await fsp.writeFile(lockPath, lockBody, { flag: 'wx', encoding: 'utf8' });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw error;
      }
    });
  }

  private async releaseManagedLock(canonicalRoot: string, lockPath: string, lockBody: string): Promise<void> {
    await this.withLockGuard(canonicalRoot, lockPath, async () => {
      const current = await fsp.readFile(lockPath, 'utf8').catch(() => null);
      if (current === lockBody) {
        await fsp.rm(lockPath, { force: true }).catch(() => undefined);
      }
    }).catch(async () => {
      const current = await fsp.readFile(lockPath, 'utf8').catch(() => null);
      if (current === lockBody) {
        await fsp.rm(lockPath, { force: true }).catch(() => undefined);
      }
    });
  }

  /**
   * จองสิทธิ์การใช้งานโฟลเดอร์ข้อมูลแบบ exclusive ผ่าน `<DATA_DIR>/server.lock`:
   * - เซิร์ฟเวอร์ (`startServerV2`) ถือ lock นี้ตลอดเวลาที่ทำงานอยู่
   * - คำสั่งรีเซ็ตออฟไลน์ (`reset-password-cli`) ต้องถือ lock นี้ก่อนรีเซ็ต และจะปฏิเสธหากเซิร์ฟเวอร์ยังทำงานอยู่
   * - การสร้างและกู้คืน stale lockfile ถูก serialize ใต้ OS guard เดียวกัน (`withLockGuard`)
   */
  private async tryAcquireServerLock(owner: 'server' | 'reset-cli'): Promise<(() => Promise<void>) | null> {
    await fsp.mkdir(this.root, { recursive: true });
    const canonicalRoot = await canonicalRootKey(this.root);
    const lockPath = this.file(SERVER_LOCK_FILE);
    const lockBody = JSON.stringify({
      pid: process.pid,
      token: randomBytes(8).toString('hex'),
      owner,
      startedAt: Date.now(),
    });
    const acquired = await this.tryAcquireManagedLockOnce(canonicalRoot, lockPath, lockBody);
    if (!acquired) return null;

    let released = false;
    const syncCleanup = () => {
      if (released) return;
      released = true;
      try {
        if (fs.readFileSync(lockPath, 'utf8') === lockBody) {
          fs.rmSync(lockPath, { force: true });
        }
      } catch {
        // ข้ามหากไฟล์ถูกลบไปแล้ว
      }
    };
    process.once('exit', syncCleanup);

    return async () => {
      if (released) return;
      released = true;
      process.removeListener('exit', syncCleanup);
      await this.releaseManagedLock(canonicalRoot, lockPath, lockBody);
    };
  }

  acquireServerOwnership(): Promise<(() => Promise<void>) | null> {
    return this.tryAcquireServerLock('server');
  }

  acquireOfflineResetOwnership(): Promise<(() => Promise<void>) | null> {
    return this.tryAcquireServerLock('reset-cli');
  }

  /** Cross-process lockfile `<DATA_DIR>/settings.lock` (serialized under withLockGuard + PID stale recovery) */
  private async withSettingsLock<T>(task: () => Promise<T>): Promise<T> {
    await fsp.mkdir(this.root, { recursive: true });
    const canonicalRoot = await canonicalRootKey(this.root);
    const lockPath = this.file(SETTINGS_LOCK_FILE);
    const lockToken = randomBytes(8).toString('hex');
    const lockBody = JSON.stringify({ pid: process.pid, token: lockToken, createdAt: Date.now() });
    let acquired = false;
    for (let attempt = 0; attempt < 100 && !acquired; attempt += 1) {
      acquired = await this.tryAcquireManagedLockOnce(canonicalRoot, lockPath, lockBody);
      if (!acquired) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    if (!acquired) throw new SettingsLockTimeoutError();
    try {
      return await task();
    } finally {
      await this.releaseManagedLock(canonicalRoot, lockPath, lockBody);
    }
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
    return this.serializeSettingsMutation(async () => {
      const current = await this.getSettings();
      const next = this.composeSettings(current, patch);
      this.assertSettingsPathsAllowed(next);
      await this.writeSettingsAndSync(next);
      return next;
    });
  }

  /** Atomic setup: mutex ในโปรเซส + cross-process settings.lock + ตรวจซ้ำใน critical section */
  async setupPasswordAtomic(
    password: string,
    options: { requirePasswordOnPc?: boolean } = {},
  ): Promise<{ passwordHash: string; passwordSalt: string }> {
    assertPasswordLength(password);
    return this.serializeSettingsMutation(() => this.setupPasswordCritical(password, options));
  }

  private async setupPasswordCritical(
    password: string,
    options: { requirePasswordOnPc?: boolean },
  ): Promise<{ passwordHash: string; passwordSalt: string }> {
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
    const requirePasswordOnPc = typeof options.requirePasswordOnPc === 'boolean'
      ? options.requirePasswordOnPc
      : current.auth.requirePasswordOnPc;
    const next: Settings = {
      ...current,
      passwordHash: hash,
      passwordSalt: salt,
      auth: { requirePasswordOnPc },
    };
    await this.atomicWrite(settingsFile, JSON.stringify(next, null, 2));
    return { passwordHash: hash, passwordSalt: salt };
  }

  private isValidSecurityAuditEntry(parsed: unknown): parsed is SecurityAuditEntry {
    if (!isObject(parsed)) return false;
    if (typeof parsed.ts !== 'string' || !parsed.ts.trim() || !Number.isFinite(Date.parse(parsed.ts))) return false;
    if (parsed.event !== 'password_reset' && parsed.event !== 'pc_password_policy_changed') return false;
    if (parsed.trigger !== 'tray-dialog' && parsed.trigger !== 'local-cli' && parsed.trigger !== 'pc-http-policy') {
      return false;
    }
    if (parsed.outcome !== 'succeeded' && parsed.outcome !== 'failed' && parsed.outcome !== 'rate_limited') {
      return false;
    }
    return true;
  }

  async readSecurityAudit(options: { strict?: boolean } = {}): Promise<SecurityAuditEntry[]> {
    const strict = options.strict !== false;
    const raw = await fsp.readFile(this.file(SECURITY_AUDIT_FILE), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    if (!raw) return [];
    const entries: SecurityAuditEntry[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        if (strict) throw error;
        continue;
      }
      if (this.isValidSecurityAuditEntry(parsed)) {
        entries.push(parsed);
      } else if (strict) {
        throw new Error('บันทึกความปลอดภัยมีรูปแบบไม่ถูกต้อง');
      }
    }
    return entries;
  }

  /**
   * ตัดขนาด audit ไม่เกิน SECURITY_AUDIT_MAX_ENTRIES (500) บรรทัด โดยรักษา
   * รายการ `password_reset` ที่ `succeeded` และยังอยู่ในหน้าต่าง RESET_WINDOW_MS (15 นาที)
   * ไว้เสมอ ไม่ให้ถูกเหตุการณ์อื่นเบียดหลุดหน้าต่างบังคับใช้ cooldown/rate-limit
   */
  private rotateSecurityAudit(entries: SecurityAuditEntry[], nowMs: number): SecurityAuditEntry[] {
    if (entries.length <= SECURITY_AUDIT_MAX_ENTRIES) return entries;
    const isProtectedSuccess = (entry: SecurityAuditEntry): boolean => {
      if (entry.event !== 'password_reset' || entry.outcome !== 'succeeded') return false;
      const ts = Date.parse(entry.ts);
      return Number.isFinite(ts) && ts <= nowMs && nowMs - ts < RESET_WINDOW_MS;
    };
    const keep = new Set<number>();
    for (let i = entries.length - 1; i >= 0 && keep.size < SECURITY_AUDIT_MAX_ENTRIES; i -= 1) {
      if (isProtectedSuccess(entries[i])) keep.add(i);
    }
    for (let i = entries.length - 1; i >= 0 && keep.size < SECURITY_AUDIT_MAX_ENTRIES; i -= 1) {
      keep.add(i);
    }
    return entries.filter((_, index) => keep.has(index));
  }

  private async persistSecurityAudit(
    existing: SecurityAuditEntry[],
    entry: SecurityAuditEntry,
    nowMs: number,
  ): Promise<void> {
    const bounded = this.rotateSecurityAudit([...existing, entry], nowMs);
    const body = bounded.map((item) => JSON.stringify(item)).join('\n') + '\n';
    await this.atomicWrite(this.file(SECURITY_AUDIT_FILE), body);
  }

  private async appendSecurityAudit(entry: SecurityAuditEntry, nowMs: number = Date.now()): Promise<boolean> {
    try {
      // อ่านแบบ strict เสมอ: ห้ามข้ามบรรทัดเสียแล้วเขียนทับไฟล์เดิม เพื่อคงหลักฐานให้ resetPassword ปฏิเสธแบบ fail-closed
      const existing = await this.readSecurityAudit({ strict: true });
      await this.persistSecurityAudit(existing, entry, nowMs);
      return true;
    } catch {
      return false;
    }
  }

  async setRequirePasswordOnPc(
    requirePasswordOnPc: boolean,
    options: { currentPassword?: string; nowMs?: number } = {},
  ): Promise<
    | { ok: true; settings: Settings; changed: boolean }
    | { ok: false; code: 'INVALID_CURRENT_PASSWORD' | 'PASSWORD_NOT_SET'; message: string }
  > {
    return this.serializeSettingsMutation(async () => {
      const current = await this.getSettings();
      const hasPassword = Boolean(current.passwordHash && current.passwordSalt);
      if (requirePasswordOnPc && !hasPassword) {
        return {
          ok: false,
          code: 'PASSWORD_NOT_SET',
          message: 'ยังไม่ได้ตั้งรหัสผ่านสำหรับเครื่องนี้ กรุณาตั้งรหัสผ่านก่อน',
        };
      }
      if (!requirePasswordOnPc && current.auth.requirePasswordOnPc) {
        if (!hasPassword) {
          return {
            ok: false,
            code: 'PASSWORD_NOT_SET',
            message: 'ยังไม่ได้ตั้งรหัสผ่านสำหรับเครื่องนี้ กรุณาตั้งรหัสผ่านก่อนจึงจะปิดการถามรหัสผ่านบนคอมหลักได้',
          };
        }
        const valid = await verifyPasswordAsync(
          options.currentPassword ?? '',
          current.passwordHash!,
          current.passwordSalt!,
        );
        if (!valid) {
          return {
            ok: false,
            code: 'INVALID_CURRENT_PASSWORD',
            message: 'รหัสผ่านปัจจุบันไม่ถูกต้อง',
          };
        }
      }
      if (current.auth.requirePasswordOnPc === requirePasswordOnPc) {
        return { ok: true, settings: current, changed: false };
      }
      const next = this.composeSettings(current, { auth: { requirePasswordOnPc } });
      this.assertSettingsPathsAllowed(next);
      await this.writeSettingsAndSync(next);
      const nowMs = options.nowMs ?? Date.now();
      await this.appendSecurityAudit({
        ts: new Date(nowMs).toISOString(),
        event: 'pc_password_policy_changed',
        trigger: 'pc-http-policy',
        outcome: 'succeeded',
        previousRequirePasswordOnPc: current.auth.requirePasswordOnPc,
        newRequirePasswordOnPc: requirePasswordOnPc,
      }, nowMs);
      return { ok: true, settings: next, changed: true };
    });
  }

  /**
   * รีเซ็ตรหัสผ่านบนเครื่องคอมหลักแบบ all-or-nothing (03 §3.4.1, 04 H1-14/H1-15):
   * - ใช้ serializeSettingsMutation + cross-process settings.lock ร่วมกับ changePassword / setup
   * - ล้าง sessions.json ทั้งหมด และไม่แตะ devices.json (คำตัดสินเจ้าของ D5)
   * - คืนค่า auth.requirePasswordOnPc = true เสมอ
   * - Cooldown 60 วิ + ไม่เกิน 3 ครั้งใน 15 นาที ผ่าน security-audit.jsonl
   */
  async resetPassword(options: ResetPasswordOptions): Promise<ResetPasswordResult> {
    try {
      return await this.serializeSettingsMutation(() => this.resetPasswordCritical(options));
    } catch (error) {
      if (error instanceof SettingsLockTimeoutError) {
        return {
          ok: false,
          code: 'RESET_LOCK_TIMEOUT',
          message: 'ระบบกำลังบันทึกการตั้งค่าอยู่ กรุณารอสักครู่แล้วลองใหม่อีกครั้ง',
        };
      }
      throw error;
    }
  }

  private async resetPasswordCritical(options: ResetPasswordOptions): Promise<ResetPasswordResult> {
    const nowMs = options.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // --- Preflight (ห้ามเขียน settings.json หรือ sessions.json) ---
    const settings = await this.getSettings();

    // Fail-safe: ถ้าอ่านหรือตรวจสอบ security-audit.jsonl ไม่ได้ ห้ามรีเซ็ต (ไม่ยอมข้าม cooldown/limit)
    let auditEntries: SecurityAuditEntry[];
    try {
      auditEntries = await this.readSecurityAudit({ strict: true });
    } catch {
      return {
        ok: false,
        code: 'AUDIT_UNAVAILABLE',
        message: 'ไม่สามารถอ่านบันทึกความปลอดภัย (security-audit.jsonl) ได้ จึงปฏิเสธการรีเซ็ตรหัสผ่านเพื่อความปลอดภัย',
        auditWritten: false,
      };
    }

    const succeededTimestamps = auditEntries
      .filter((entry) => entry.event === 'password_reset' && entry.outcome === 'succeeded')
      .map((entry) => Date.parse(entry.ts))
      .filter((ts) => Number.isFinite(ts) && ts <= nowMs)
      .sort((a, b) => a - b);

    let retryAfterSec = 0;
    if (succeededTimestamps.length > 0) {
      const latest = succeededTimestamps[succeededTimestamps.length - 1];
      if (nowMs - latest < RESET_COOLDOWN_MS) {
        retryAfterSec = Math.max(retryAfterSec, Math.max(1, Math.ceil((latest + RESET_COOLDOWN_MS - nowMs) / 1000)));
      }
      const inWindow = succeededTimestamps.filter((ts) => nowMs - ts < RESET_WINDOW_MS);
      if (inWindow.length >= RESET_MAX_PER_WINDOW) {
        const blocking = inWindow[inWindow.length - RESET_MAX_PER_WINDOW];
        retryAfterSec = Math.max(retryAfterSec, Math.max(1, Math.ceil((blocking + RESET_WINDOW_MS - nowMs) / 1000)));
      }
    }
    if (retryAfterSec > 0) {
      let auditWritten = false;
      try {
        await this.persistSecurityAudit(auditEntries, {
          ts: nowIso,
          event: 'password_reset',
          trigger: options.trigger,
          outcome: 'rate_limited',
          code: 'RESET_RATE_LIMITED',
        }, nowMs);
        auditWritten = true;
      } catch {
        auditWritten = false;
      }
      return {
        ok: false,
        code: 'RESET_RATE_LIMITED',
        message: `รีเซ็ตรหัสผ่านถี่เกินกำหนด กรุณารอ ${retryAfterSec} วินาที แล้วลองใหม่อีกครั้ง`,
        retryAfterSec,
        auditWritten,
      };
    }

    if (!settings.passwordHash && !settings.passwordSalt && settings.auth.requirePasswordOnPc === true) {
      return {
        ok: false,
        code: 'PASSWORD_NOT_SET',
        message: 'ยังไม่ได้ตั้งรหัสผ่านสำหรับเครื่องนี้',
      };
    }

    const { passwordHash: _oldHash, passwordSalt: _oldSalt, ...restSettings } = settings;
    const nextSettings: Settings = {
      ...restSettings,
      auth: { requirePasswordOnPc: true },
    };
    try {
      this.assertSettingsPathsAllowed(nextSettings);
    } catch {
      return {
        ok: false,
        code: 'SETTINGS_INVALID_PATH',
        message: 'ที่อยู่ไฟล์ใน settings.json ไม่ถูกต้องหรืออยู่นอกโฟลเดอร์ที่อนุญาต (รหัสผ่านยังไม่ถูกรีเซ็ต)',
      };
    }

    // Preflight ตรวจ sessions.json และ pending-pairing.json แบบ strict ก่อนแตะ settings.json
    let preflightSessions: { exists: boolean; file: SessionsFile };
    try {
      preflightSessions = await this.readSessionsStrict();
    } catch {
      const auditWritten = await this.appendSecurityAudit({
        ts: nowIso,
        event: 'password_reset',
        trigger: options.trigger,
        outcome: 'failed',
        code: 'SESSIONS_REVOKE_FAILED',
      }, nowMs);
      return {
        ok: false,
        code: 'SESSIONS_REVOKE_FAILED',
        message: 'ไม่สามารถอ่านไฟล์เซสชัน (sessions.json) เพื่อยืนยันการล้างเซสชันได้ (รหัสผ่านยังไม่ถูกรีเซ็ต)',
        auditWritten,
      };
    }

    let previousPendingPairingRaw: string | null = null;
    try {
      previousPendingPairingRaw = await fsp.readFile(this.file(PENDING_PAIRING_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        const auditWritten = await this.appendSecurityAudit({
          ts: nowIso,
          event: 'password_reset',
          trigger: options.trigger,
          outcome: 'failed',
          code: 'PAIRING_REVOKE_FAILED',
        }, nowMs);
        return {
          ok: false,
          code: 'PAIRING_REVOKE_FAILED',
          message: 'ไม่สามารถอ่านไฟล์รหัสจับคู่ที่ค้างอยู่ (pending-pairing.json) เพื่อยืนยันการยกเลิกได้ (รหัสผ่านยังไม่ถูกรีเซ็ต)',
          auditWritten,
        };
      }
    }

    // --- Commit 1: เขียน settings.json (ลบ hash/salt + คืน requirePasswordOnPc = true) ---
    const previousState = {
      passwordHash: settings.passwordHash,
      passwordSalt: settings.passwordSalt,
      requirePasswordOnPc: settings.auth.requirePasswordOnPc,
    };
    try {
      await this.writeSettingsAndSync(nextSettings);
    } catch {
      const auditWritten = await this.appendSecurityAudit({
        ts: nowIso,
        event: 'password_reset',
        trigger: options.trigger,
        outcome: 'failed',
        code: 'SETTINGS_WRITE_FAILED',
      }, nowMs);
      return {
        ok: false,
        code: 'SETTINGS_WRITE_FAILED',
        message: 'เขียนไฟล์ settings.json ไม่สำเร็จ (รหัสผ่านยังไม่ถูกรีเซ็ต)',
        auditWritten,
      };
    }

    // --- Commit 2: ล้าง sessions.json แบบ strict และยืนยันการเขียนจริง (ไม่แตะ devices.json ตาม D5) ---
    let previousSessions: SessionsFile = preflightSessions.file;
    let revokedSessionCount = 0;
    let sessionsModified = false;
    try {
      const revoked = await this.revokeAllSessionsStrict();
      previousSessions = revoked.previousSessions;
      revokedSessionCount = revoked.revokedCount;
      sessionsModified = revoked.hadFile || revoked.revokedCount > 0;
    } catch {
      const passwordRestored = await this.restoreStoredCredentials(previousState);
      const rollback: ChangePasswordRollbackStatus = {
        passwordRestored,
        devicesRestored: 'not_needed',
        sessionsRestored: 'not_needed',
        pairingRestored: 'not_needed',
        preservedConcurrentRevocations: 0,
        ...(passwordRestored ? {} : { details: ['กู้คืนรหัสผ่านเดิมลง settings.json ไม่สำเร็จ'] }),
      };
      const code = passwordRestored ? 'SESSIONS_REVOKE_FAILED' : 'ROLLBACK_FAILED';
      const auditWritten = await this.appendSecurityAudit({
        ts: nowIso,
        event: 'password_reset',
        trigger: options.trigger,
        outcome: 'failed',
        code,
      }, nowMs);
      if (!passwordRestored) {
        return {
          ok: false,
          code: 'ROLLBACK_FAILED',
          causeCode: 'SESSIONS_REVOKE_FAILED',
          message: 'รีเซ็ตรหัสผ่านไม่สำเร็จ และกู้คืนรหัสผ่านเดิมไม่สำเร็จ กรุณาตรวจสอบ settings.json',
          rollback,
          auditWritten,
        };
      }
      return {
        ok: false,
        code: 'SESSIONS_REVOKE_FAILED',
        causeCode: 'SESSIONS_REVOKE_FAILED',
        message: 'ล้างเซสชันรหัสผ่านเดิมไม่สำเร็จ จึงย้อนรหัสผ่านเดิมกลับแล้ว',
        rollback,
        auditWritten,
      };
    }

    // --- Commit 3: ยืนยันการลบรหัสจับคู่ที่ค้างอยู่ (pending-pairing.json) เป็นส่วนหนึ่งของ transaction ---
    try {
      this.cancelPendingPairing();
    } catch {
      const passwordRestored = await this.restoreStoredCredentials(previousState);
      let sessionsRestored: 'not_needed' | 'restored' | 'failed' = 'not_needed';
      if (sessionsModified) {
        try {
          await this.serializeSessionMutation(() => this.writeSessions(previousSessions));
          sessionsRestored = 'restored';
        } catch {
          sessionsRestored = 'failed';
        }
      }
      const details: string[] = [];
      if (!passwordRestored) details.push('กู้คืนรหัสผ่านเดิมลง settings.json ไม่สำเร็จ');
      if (sessionsRestored === 'failed') details.push('กู้คืนเซสชันเดิมลง sessions.json ไม่สำเร็จ (เซสชันเดิมอาจถูกยกเลิกไปแล้ว)');
      const rollback: ChangePasswordRollbackStatus = {
        passwordRestored,
        devicesRestored: 'not_needed',
        sessionsRestored,
        pairingRestored: 'not_needed',
        preservedConcurrentRevocations: 0,
        ...(details.length > 0 ? { details } : {}),
      };
      const code = !passwordRestored
        ? 'ROLLBACK_FAILED'
        : sessionsRestored === 'failed'
          ? 'ROLLBACK_PARTIAL'
          : 'PAIRING_REVOKE_FAILED';
      const auditWritten = await this.appendSecurityAudit({
        ts: nowIso,
        event: 'password_reset',
        trigger: options.trigger,
        outcome: 'failed',
        code,
      }, nowMs);
      if (!passwordRestored) {
        return {
          ok: false,
          code: 'ROLLBACK_FAILED',
          causeCode: 'PAIRING_REVOKE_FAILED',
          message: sessionsRestored === 'failed'
            ? 'ยกเลิกรหัสจับคู่ที่ค้างอยู่ไม่สำเร็จ และกู้คืนทั้งรหัสผ่านเดิมและเซสชันเดิมไม่สำเร็จ กรุณาตรวจสอบ settings.json และ sessions.json'
            : 'ยกเลิกรหัสจับคู่ที่ค้างอยู่ไม่สำเร็จ และกู้คืนรหัสผ่านเดิมไม่สำเร็จ กรุณาตรวจสอบ settings.json',
          rollback,
          auditWritten,
        };
      }
      if (sessionsRestored === 'failed') {
        return {
          ok: false,
          code: 'ROLLBACK_PARTIAL',
          causeCode: 'PAIRING_REVOKE_FAILED',
          message: 'ยกเลิกรหัสจับคู่ที่ค้างอยู่ไม่สำเร็จ กู้คืนรหัสผ่านเดิมแล้ว แต่กู้คืนเซสชันเดิมใน sessions.json ไม่สำเร็จ (เซสชันเดิมอาจถูกยกเลิกไปแล้ว)',
          rollback,
          auditWritten,
        };
      }
      return {
        ok: false,
        code: 'PAIRING_REVOKE_FAILED',
        causeCode: 'PAIRING_REVOKE_FAILED',
        message: 'ไม่สามารถยกเลิกรหัสจับคู่ที่ค้างอยู่ (pending-pairing.json) ได้ จึงย้อนการรีเซ็ตรหัสผ่านกลับแล้ว',
        rollback,
        auditWritten,
      };
    }

    // --- Commit 4: บันทึก cooldown/audit แบบ durable ใต้ reset lock — ถ้าเขียนไม่ได้ต้อง rollback และปฏิเสธ ---
    try {
      await this.persistSecurityAudit(auditEntries, {
        ts: nowIso,
        event: 'password_reset',
        trigger: options.trigger,
        outcome: 'succeeded',
        revokedSessions: revokedSessionCount,
        pairedDevicesUntouched: true,
        previousRequirePasswordOnPc: previousState.requirePasswordOnPc,
        newRequirePasswordOnPc: true,
      }, nowMs);
    } catch {
      const passwordRestored = await this.restoreStoredCredentials(previousState);
      let sessionsRestored: 'not_needed' | 'restored' | 'failed' = 'not_needed';
      if (sessionsModified) {
        try {
          await this.serializeSessionMutation(() => this.writeSessions(previousSessions));
          sessionsRestored = 'restored';
        } catch {
          sessionsRestored = 'failed';
        }
      }
      let pairingRestored: 'not_needed' | 'restored' | 'failed' = 'not_needed';
      if (previousPendingPairingRaw !== null) {
        try {
          atomicWriteSync(this.file(PENDING_PAIRING_FILE), previousPendingPairingRaw);
          pairingRestored = 'restored';
        } catch {
          pairingRestored = 'failed';
        }
      }
      const details: string[] = [];
      if (!passwordRestored) details.push('กู้คืนรหัสผ่านเดิมลง settings.json ไม่สำเร็จ');
      if (sessionsRestored === 'failed') details.push('กู้คืนเซสชันเดิมลง sessions.json ไม่สำเร็จ (เซสชันเดิมอาจถูกยกเลิกไปแล้ว)');
      if (pairingRestored === 'failed') details.push('กู้คืนรหัสจับคู่เดิมลง pending-pairing.json ไม่สำเร็จ');
      const rollback: ChangePasswordRollbackStatus = {
        passwordRestored,
        devicesRestored: 'not_needed',
        sessionsRestored,
        pairingRestored,
        preservedConcurrentRevocations: 0,
        ...(details.length > 0 ? { details } : {}),
      };
      if (!passwordRestored) {
        return {
          ok: false,
          code: 'ROLLBACK_FAILED',
          causeCode: 'AUDIT_WRITE_FAILED',
          message: sessionsRestored === 'failed'
            ? 'บันทึกประวัติความปลอดภัยไม่สำเร็จ และกู้คืนทั้งรหัสผ่านเดิมและเซสชันเดิมไม่สำเร็จ กรุณาตรวจสอบ settings.json และ sessions.json'
            : 'บันทึกประวัติการรีเซ็ตรหัสผ่านไม่สำเร็จ และกู้คืนรหัสผ่านเดิมไม่สำเร็จ กรุณาตรวจสอบ settings.json',
          rollback,
          auditWritten: false,
        };
      }
      if (sessionsRestored === 'failed' || pairingRestored === 'failed') {
        return {
          ok: false,
          code: 'ROLLBACK_PARTIAL',
          causeCode: 'AUDIT_WRITE_FAILED',
          message: sessionsRestored === 'failed'
            ? 'บันทึกประวัติความปลอดภัยไม่สำเร็จ กู้คืนรหัสผ่านเดิมแล้ว แต่กู้คืนเซสชันเดิมใน sessions.json ไม่สำเร็จ (เซสชันเดิมอาจถูกยกเลิกไปแล้ว)'
            : 'บันทึกประวัติความปลอดภัยไม่สำเร็จ กู้คืนรหัสผ่านและเซสชันเดิมแล้ว แต่กู้คืนรหัสจับคู่ค้างใน pending-pairing.json ไม่สำเร็จ',
          rollback,
          auditWritten: false,
        };
      }
      return {
        ok: false,
        code: 'AUDIT_WRITE_FAILED',
        causeCode: 'AUDIT_WRITE_FAILED',
        message: 'ไม่สามารถบันทึกประวัติความปลอดภัย (security-audit.jsonl) ได้ จึงย้อนการรีเซ็ตรหัสผ่านกลับเพื่อความปลอดภัย',
        rollback,
        auditWritten: false,
      };
    }

    return {
      ok: true,
      revokedSessionCount,
      pairedDevicesUntouched: true,
      previousRequirePasswordOnPc: previousState.requirePasswordOnPc,
      auditWritten: true,
    };
  }

  /**
   * เปลี่ยนรหัสผ่านแบบ all-or-nothing (03 §3.4.1, 04 H1-12):
   * Preflight → Commit 1 (settings.json) → Commit 2 (ล้าง devices.json) → Commit 3 (sessions.json)
   * ถ้า Commit 2/3 ล้มเหลว จะ Rollback แยก try/catch อิสระ: R1 กู้รหัสเดิมก่อนเสมอ
   * แล้ว R2 กู้เฉพาะอุปกรณ์ที่ไม่อยู่ใน tombstone (ไม่คืนชีพอุปกรณ์ที่ถูกเพิกถอนรายเครื่องแทรก)
   * และคืน ChangePasswordResult พร้อมรหัสสาเหตุให้ W3 — ไม่โยน Error เปล่า
   * (ยกเว้น SettingsCorruptError ตอนอ่าน settings.json ซึ่งต้องคงไว้เพื่อ fail-closed 503)
   */
  async changePassword(
    currentPassword: string,
    newPassword: string,
    options: ChangePasswordOptions = {},
  ): Promise<ChangePasswordResult> {
    return this.serializeSettingsMutation(() =>
      this.changePasswordCritical(currentPassword, newPassword, options),
    );
  }

  private async changePasswordCritical(
    currentPassword: string,
    newPassword: string,
    options: ChangePasswordOptions,
  ): Promise<ChangePasswordResult> {
    // --- Preflight: ห้ามเขียนไฟล์ใด ---
    const settings = await this.getSettings();
    if (!settings.passwordHash || !settings.passwordSalt) {
      return changePasswordFailure('PASSWORD_NOT_SET', 'ยังไม่ได้ตั้งรหัสผ่านสำหรับเครื่องนี้ กรุณาตั้งรหัสผ่านก่อน');
    }
    if (!(await verifyPasswordAsync(currentPassword, settings.passwordHash, settings.passwordSalt))) {
      return changePasswordFailure('INVALID_CURRENT_PASSWORD', 'รหัสผ่านปัจจุบันไม่ถูกต้อง');
    }
    if (
      typeof newPassword !== 'string'
      || newPassword.length < PASSWORD_MIN_LEN
      || newPassword.length > PASSWORD_MAX_LEN
    ) {
      return changePasswordFailure(
        'INVALID_NEW_PASSWORD',
        `รหัสผ่านใหม่ต้องมี ${PASSWORD_MIN_LEN}..${PASSWORD_MAX_LEN} ตัวอักษร`,
      );
    }
    const { hash, salt } = await hashPasswordAsync(newPassword);
    let next: Settings;
    try {
      next = this.composeSettings(settings, { passwordHash: hash, passwordSalt: salt });
      this.assertSettingsPathsAllowed(next);
    } catch {
      return changePasswordFailure(
        'SETTINGS_INVALID_PATH',
        'ที่อยู่ไฟล์ใน settings.json ไม่ถูกต้องหรืออยู่นอกโฟลเดอร์ที่อนุญาต (รหัสผ่านยังไม่ถูกเปลี่ยน)',
      );
    }
    if (options.revokeDevices) {
      try {
        this.readDevices();
      } catch {
        return changePasswordFailure(
          'DEVICES_READ_FAILED',
          'อ่านไฟล์ devices.json ไม่ได้ จึงยังไม่เพิกถอนอุปกรณ์และยังไม่เปลี่ยนรหัสผ่าน',
        );
      }
    }

    // --- Commit 1: เขียนรหัสใหม่ (ล้มเหลว = ยังไม่ได้แตะ devices/sessions) ---
    const previousCreds = { passwordHash: settings.passwordHash, passwordSalt: settings.passwordSalt };
    try {
      await this.writeSettingsAndSync(next);
    } catch {
      return changePasswordFailure(
        'SETTINGS_WRITE_FAILED',
        'เขียนรหัสผ่านใหม่ลง settings.json ไม่สำเร็จ (รหัสผ่านยังไม่ถูกเปลี่ยน)',
      );
    }

    let devicesRevoked = false;
    let revokedDeviceCount = 0;
    let causeCode: 'DEVICES_REVOKE_FAILED' | 'SESSIONS_REVOKE_FAILED' | null = null;

    try {
      // --- Commit 2: อ่าน devices.json สดใหม่หลัง await แล้วล้าง (ห้ามใช้ snapshot จาก preflight) ---
      if (options.revokeDevices) {
        let fresh: DevicesFile | null = null;
        try {
          fresh = this.readDevices();
        } catch {
          causeCode = 'DEVICES_REVOKE_FAILED';
        }
        if (fresh !== null && causeCode === null) {
          this.activePasswordChangeRevocation = {
            snapshot: fresh.devices.slice(),
            tombstoneIds: new Set<string>(),
          };
          if (fresh.devices.length > 0) {
            try {
              this.writeDevices({ schemaVersion: 1, devices: [] });
              devicesRevoked = true;
              revokedDeviceCount = fresh.devices.length;
            } catch {
              causeCode = 'DEVICES_REVOKE_FAILED';
            }
          }
        }
      }

      // --- Commit 3: ล้างเซสชันรหัสผ่านอื่น (คง token ผู้เรียกถ้าระบุ) ---
      if (causeCode === null) {
        try {
          await this.revokeAllSessionsExcept(options.keepSessionToken);
        } catch {
          causeCode = 'SESSIONS_REVOKE_FAILED';
        }
      }

      if (causeCode === null) return { ok: true, revokedDeviceCount };
      return await this.rollbackPasswordChange(previousCreds, causeCode, devicesRevoked);
    } finally {
      this.activePasswordChangeRevocation = null;
    }
  }

  /** R1 → R2 (try/catch อิสระ) แล้วคืนผลตาม R3 — ห้าม throw ออกไปให้ W3 เดาสาเหตุ */
  private async rollbackPasswordChange(
    previousCreds: { passwordHash?: string; passwordSalt?: string },
    causeCode: 'DEVICES_REVOKE_FAILED' | 'SESSIONS_REVOKE_FAILED',
    devicesRevoked: boolean,
  ): Promise<ChangePasswordResult> {
    const transaction = this.activePasswordChangeRevocation;
    const snapshot = transaction?.snapshot ?? [];
    const tombstones = transaction?.tombstoneIds ?? new Set<string>();
    const details: string[] = [];
    const rollback: ChangePasswordRollbackStatus = {
      passwordRestored: false,
      devicesRestored: 'not_needed',
      preservedConcurrentRevocations: 0,
    };

    // R1 — กู้รหัสผ่านเดิมก่อนเสมอ (independent try/catch)
    try {
      rollback.passwordRestored = await this.restoreStoredCredentials(previousCreds);
    } catch {
      rollback.passwordRestored = false;
    }
    if (!rollback.passwordRestored) details.push('กู้คืนรหัสผ่านเดิมลง settings.json ไม่สำเร็จ');

    // R2 — กู้เฉพาะอุปกรณ์ที่ไม่อยู่ใน tombstone + รวมอุปกรณ์ที่จับคู่เพิ่มระหว่างทาง
    if (devicesRevoked) {
      const restorable = snapshot.filter((device) => !tombstones.has(device.id));
      rollback.preservedConcurrentRevocations = snapshot.length - restorable.length;
      try {
        let current: DevicesFile | null = null;
        try {
          current = this.readDevices();
        } catch {
          current = null;
        }
        const merged = restorable.slice();
        const seen = new Set(merged.map((device) => device.id));
        if (current) {
          for (const device of current.devices) {
            if (tombstones.has(device.id) || seen.has(device.id)) continue;
            merged.push(device);
            seen.add(device.id);
          }
        }
        this.writeDevices({ schemaVersion: 1, devices: merged });
        rollback.devicesRestored = 'restored';
      } catch {
        rollback.devicesRestored = 'failed';
        details.push('กู้คืนรายการอุปกรณ์ที่จับคู่ใน devices.json ไม่สำเร็จ');
      }
    }
    if (details.length > 0) rollback.details = details;

    // R3 — เลือก code จากผล rollback จริง
    if (!rollback.passwordRestored) {
      return {
        ok: false,
        code: 'ROLLBACK_FAILED',
        causeCode,
        message: 'เปลี่ยนรหัสผ่านไม่สำเร็จ และกู้คืนรหัสผ่านเดิมไม่สำเร็จ กรุณาตรวจสอบ settings.json',
        rollback,
      };
    }
    if (rollback.devicesRestored === 'failed') {
      return {
        ok: false,
        code: 'ROLLBACK_PARTIAL',
        causeCode,
        message: 'เปลี่ยนรหัสผ่านไม่สำเร็จ และกู้คืนรายการอุปกรณ์ได้เพียงบางส่วน รหัสผ่านเดิมยังใช้งานได้',
        rollback,
      };
    }
    const message = causeCode === 'DEVICES_REVOKE_FAILED'
      ? 'เพิกถอนอุปกรณ์ที่จับคู่ไม่สำเร็จ จึงย้อนรหัสผ่านเดิมแล้ว'
      : 'ล้างเซสชันรหัสผ่านอื่นไม่สำเร็จ จึงย้อนรหัสผ่านเดิมและอุปกรณ์ที่จับคู่แล้ว';
    return { ok: false, code: causeCode, message, causeCode, rollback };
  }

  /** ย้อน credential เดิมหลัง commit ล้มเหลว — อ่าน settings ล่าสุดแล้วแก้เฉพาะ hash/salt (+ auth policy ถ้ามี) */
  private async restoreStoredCredentials(
    previous: { passwordHash?: string; passwordSalt?: string; requirePasswordOnPc?: boolean },
  ): Promise<boolean> {
    try {
      const current = await this.getSettings();
      const restored: Settings = { ...current };
      if (previous.passwordHash === undefined) delete restored.passwordHash;
      else restored.passwordHash = previous.passwordHash;
      if (previous.passwordSalt === undefined) delete restored.passwordSalt;
      else restored.passwordSalt = previous.passwordSalt;
      if (typeof previous.requirePasswordOnPc === 'boolean') {
        restored.auth = { requirePasswordOnPc: previous.requirePasswordOnPc };
      }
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

  /** อ่าน sessions.json แบบ strict สำหรับ resetPassword: อ่านไม่ได้หรือโครงสร้างเสียต้องโยน error (ห้ามตีความเป็นลิสต์ว่าง) */
  private async readSessionsStrict(): Promise<{ exists: boolean; file: SessionsFile }> {
    let text: string;
    try {
      text = await fsp.readFile(this.file('sessions.json'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { exists: false, file: { schemaVersion: 1, sessions: [] } };
      }
      throw error;
    }
    const raw = JSON.parse(text);
    if (!isObject(raw) || !Array.isArray(raw.sessions)) {
      throw new Error('ไฟล์ sessions.json มีรูปแบบไม่ถูกต้อง');
    }
    const sessions: SessionRecord[] = [];
    for (const entry of raw.sessions) {
      if (
        !isObject(entry)
        || typeof entry.tokenHash !== 'string'
        || typeof entry.createdAt !== 'number'
        || !Number.isFinite(entry.createdAt)
        || typeof entry.expiresAt !== 'number'
        || !Number.isFinite(entry.expiresAt)
      ) {
        throw new Error('รายการใน sessions.json มีรูปแบบไม่ถูกต้อง');
      }
      sessions.push(entry as SessionRecord);
    }
    return { exists: true, file: { schemaVersion: 1, sessions } };
  }

  private async readSessions(): Promise<SessionsFile> {
    try {
      const { file } = await this.readSessionsStrict();
      return file;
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

  /**
   * Serialize การอ่าน-แก้-เขียน settings.json ด้วยคิวร่วมต่อ DATA_DIR จริง
   * คิวเดียวสำหรับ setup, changePassword, createVerifiedSession, saveSettings
   * และการนำเข้า settings เพื่อให้ตัดสินใจจากค่าปัจจุบันตอนเขียน
   */
  private async serializeSettingsMutation<T>(task: () => Promise<T>): Promise<T> {
    const key = await canonicalRootKey(this.root);
    const previous = settingsMutationQueues.get(key) ?? Promise.resolve();
    const lockedTask = () => this.withSettingsLock(task);
    const run = previous.then(lockedTask, lockedTask);
    const tail = run.then(() => undefined, () => undefined);
    settingsMutationQueues.set(key, tail);
    void tail.then(() => {
      if (settingsMutationQueues.get(key) === tail) settingsMutationQueues.delete(key);
    });
    return run;
  }

  /** Issue only against the credential that was verified. The settings queue
   * holds password changes through session revocation or rollback. Lock order
   * is settings then sessions. */
  async createVerifiedSession(
    credentials: { passwordHash: string; passwordSalt: string },
    rememberMe: boolean,
    clientType: string,
    label: string,
    nowMs: number,
  ) {
    return this.serializeSettingsMutation(async () => {
      const current = await this.getSettings();
      if (current.passwordHash !== credentials.passwordHash || current.passwordSalt !== credentials.passwordSalt) {
        return null;
      }
      return this.createSession(rememberMe, clientType, label, nowMs);
    });
  }

  /** Persist only SHA-256(token). HTTP callers must use createVerifiedSession. */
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

  /** ล้างเซสชันรหัสผ่านทั้งหมดแบบ strict สำหรับ resetPassword: อ่าน strict และยืนยันการเขียนจริงเมื่อมีไฟล์อยู่ */
  private async revokeAllSessionsStrict(): Promise<{
    revokedCount: number;
    previousSessions: SessionsFile;
    hadFile: boolean;
  }> {
    return this.serializeSessionMutation(async () => {
      const { exists, file } = await this.readSessionsStrict();
      const revokedCount = file.sessions.length;
      if (exists || revokedCount > 0) {
        await this.writeSessions({ schemaVersion: 1, sessions: [] });
      }
      return { revokedCount, previousSessions: file, hadFile: exists };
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

  private readPendingPairing(): { codeHash: Buffer; expiresAt: number } | null {
    let raw: unknown;
    try {
      raw = readJsonSync(this.file(PENDING_PAIRING_FILE));
    } catch {
      return null;
    }
    if (
      !isObject(raw)
      || typeof raw.codeHashHex !== 'string'
      || !/^[a-f0-9]{64}$/i.test(raw.codeHashHex)
      || typeof raw.expiresAt !== 'number'
      || !Number.isFinite(raw.expiresAt)
    ) {
      return null;
    }
    return { codeHash: Buffer.from(raw.codeHashHex, 'hex'), expiresAt: raw.expiresAt };
  }

  /** สร้างรหัสจับคู่ 120-bit ใช้ครั้งเดียว อายุ 10 นาที (เก็บเฉพาะ SHA-256 hash ลง pending-pairing.json เพื่อใช้ร่วมข้ามโปรเซส) */
  createPairingCode(nowMs: number = Date.now()): PairingCreateResult {
    const bytes = randomBytes(15);
    const normalized = encodeCrockford(bytes);
    const expiresAt = nowMs + PAIRING_CODE_TTL_MS;
    atomicWriteSync(
      this.file(PENDING_PAIRING_FILE),
      JSON.stringify({ schemaVersion: 1, codeHashHex: sha256Hex(normalized), expiresAt }, null, 2),
    );
    return { code: formatPairingCode(normalized), expiresAt: new Date(expiresAt).toISOString() };
  }

  /** ลบ pending-pairing.json แบบ fail-closed: ยอมรับเฉพาะ ENOENT; error อื่นต้องโยนต่อเพื่อไม่ให้ถือว่ายกเลิกสำเร็จ */
  cancelPendingPairing(): void {
    try {
      fs.unlinkSync(this.file(PENDING_PAIRING_FILE));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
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
    const pending = this.readPendingPairing();
    if (!pending) return invalid;
    if (nowMs >= pending.expiresAt) {
      this.cancelPendingPairing();
      return invalid;
    }
    const normalized = normalizePairingCode(code);
    if (normalized.length !== 24) return invalid;
    const actual = sha256Buffer(normalized);
    if (actual.length !== pending.codeHash.length || !timingSafeEqual(actual, pending.codeHash)) return invalid;

    // Critical section: ลบไฟล์ hash รหัสจับคู่แบบ synchronous ก่อนออก token กัน double-redeem
    this.cancelPendingPairing();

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
    const file = this.readDevices();
    const transaction = this.activePasswordChangeRevocation;
    const inSnapshot = transaction?.snapshot.some((record) => record.id === deviceId) === true;
    const before = file.devices.length;
    file.devices = file.devices.filter((record) => record.id !== deviceId);
    const removed = file.devices.length !== before;
    if (transaction && (removed || inSnapshot)) {
      // บันทึก tombstone ก่อนเขียน เพื่อให้ rollback ไม่คืนชีพอุปกรณ์นี้แม้เขียนล้มเหลว
      transaction.tombstoneIds.add(deviceId);
    }
    if (!removed) {
      // อุปกรณ์ถูกล้างแบบ bulk ไปแล้วในธุรกรรมนี้: ถ้าอยู่ใน snapshot ถือว่าเพิกถอนสำเร็จ
      return transaction !== null && inSnapshot;
    }
    this.writeDevices(file);
    return true;
  }

  revokeAllPairedDevices(): number {
    // อ่าน devices.json ไม่ได้ = ไม่รู้ว่าเพิกถอนครบหรือยัง → ต้องโยน error ไม่ใช่คืน 0 เงียบๆ
    const file = this.readDevices();
    const count = file.devices.length;
    const transaction = this.activePasswordChangeRevocation;
    if (transaction) {
      // ทุก id ที่ bulk-clear ไปแล้วต้องไม่ถูก rollback คืนชีพ
      for (const record of transaction.snapshot) transaction.tombstoneIds.add(record.id);
      for (const record of file.devices) transaction.tombstoneIds.add(record.id);
    }
    if (count) this.writeDevices({ schemaVersion: 1, devices: [] });
    return count;
  }

  /** สำรองข้อมูล — ไม่รวม sessions.json และ devices.json เด็ดขาด */
  async exportBackup() {
    const settings = await this.getSettings();
    const { passwordHash: _hash, passwordSalt: _salt, ...safeSettings } = settings;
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
      settings: safeSettings,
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
    const backupSettings = isObject(payload.settings) ? payload.settings : null;
    if (backupSettings) {
      // backup ไม่เก็บ passwordHash/passwordSalt (exportBackup ตัดออก) และห้ามเขียนทับ credential
      // ของเครื่องนี้ไม่ว่ากรณีใด — ทิ้งฟิลด์ credential ที่ติดมากับไฟล์ แล้วเติมของเดิมกลับตอนเขียน
      const { passwordHash: _ignoredHash, passwordSalt: _ignoredSalt, ...importedSettings } = backupSettings;
      nextSettings = migrateSettings(importedSettings);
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
    if (nextSettings && backupSettings) {
      const next = nextSettings;
      // อ่านค่า credential + remoteAccess.mode ปัจจุบัน และเขียน settings.json ภายใน
      // critical section เดียวกับ saveSettings (สลับโหมดระยะไกล) เพื่อให้โหมดที่เขียนเป็น
      // ค่าจริง ณ ขณะเขียน ไม่ใช่ค่าที่อ่านไว้ตอนต้นแล้วถูกสลับแทรกกลางทาง (ไฟล์สำรองที่ตั้ง
      // cloudflare-tunnel ขณะเครื่องเปิด Funnel จะไม่เปลี่ยนโหมด และโหมดที่สลับระหว่าง
      // import จะไม่ถูกเขียนทับด้วยค่าเก่า)
      await this.serializeSettingsMutation(async () => {
        const current = await this.getSettings();
        if (current.passwordHash && current.passwordSalt) {
          next.passwordHash = current.passwordHash;
          next.passwordSalt = current.passwordSalt;
        }
        next.auth = { requirePasswordOnPc: current.auth.requirePasswordOnPc };
        next.remoteAccess.mode = current.remoteAccess.mode;
        // Preserve the host that the active door uses for ingress trust.
        switch (current.remoteAccess.mode) {
          case 'tailscale-funnel':
            next.remoteAccess.tailscaleFunnel = current.remoteAccess.tailscaleFunnel;
            break;
          case 'tailscale-serve':
            next.remoteAccess.tailscaleServe = current.remoteAccess.tailscaleServe;
            break;
          case 'cloudflare-tunnel':
            next.remoteAccess.cloudflareTunnel = current.remoteAccess.cloudflareTunnel;
            break;
        }
        for (const field of SOURCE_PATH_FIELDS) {
          if (!Object.hasOwn(backupSettings, field)) next[field] = current[field];
        }
        await this.atomicWrite(this.file('settings.json'), JSON.stringify(next, null, 2));
      });
      // settings ใหม่อาจเปลี่ยน source/coordinator/provider ของ active profile ที่มีอยู่
      if (!activeProfile) await this.syncActiveProfileBestEffort({ refreshSources: true });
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
