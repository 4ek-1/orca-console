// Core schema v2 types shared by every workstream of Orca Console.
// กติกา: ชื่อ type/ฟิลด์ในไฟล์นี้เป็นสัญญากลาง ห้ามเปลี่ยนชื่อเอง (ดู docs/design/03-implementation-plan.md §3.4.1)

export const MAX_BACKUPS = 10; // หลัก 1 + สำรองสูงสุด 10 = รวม 11 รายการ
export const DEFAULT_SLOTS = 3; // UI เริ่มต้น หลัก 1 + สำรอง 2
export const SWARM_MIN = 2;
export const SWARM_DEFAULT = 3;
export const SWARM_MAX = 5;
export const SWARM_QUOTA_GUARD_DEFAULT = 30; // 0..90 (0 = ปิด)
export const PASSWORD_MIN_LEN = 8;
export const PASSWORD_MAX_LEN = 128;
export const SESSION_WEB_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
export const DEVICE_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
export const DEVICE_LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
export const DEFAULT_BIND_HOST = '127.0.0.1';
export const RESET_COOLDOWN_MS = 60 * 1000;
export const RESET_WINDOW_MS = 15 * 60 * 1000;
export const RESET_MAX_PER_WINDOW = 3;
export const SECURITY_AUDIT_MAX_ENTRIES = 500;

export interface AuthSettings {
  requirePasswordOnPc: boolean;
}

export type ResetPasswordTrigger = 'tray-dialog' | 'local-cli';

export interface ResetPasswordOptions {
  trigger: ResetPasswordTrigger;
  nowMs?: number;
}

export type ResetPasswordErrorCode =
  | 'SETTINGS_CORRUPT'
  | 'PASSWORD_NOT_SET'
  | 'RESET_RATE_LIMITED'
  | 'RESET_LOCK_TIMEOUT'
  | 'BACKEND_RUNNING'
  | 'AUDIT_UNAVAILABLE'
  | 'AUDIT_WRITE_FAILED'
  | 'SETTINGS_INVALID_PATH'
  | 'SETTINGS_WRITE_FAILED'
  | 'SESSIONS_REVOKE_FAILED'
  | 'PAIRING_REVOKE_FAILED'
  | 'ROLLBACK_PARTIAL'
  | 'ROLLBACK_FAILED';

export type ResetPasswordResult =
  | {
      ok: true;
      revokedSessionCount: number;
      pairedDevicesUntouched: true;
      previousRequirePasswordOnPc: boolean;
      auditWritten: true;
    }
  | {
      ok: false;
      code: ResetPasswordErrorCode;
      message: string;
      retryAfterSec?: number;
      causeCode?: 'SESSIONS_REVOKE_FAILED' | 'PAIRING_REVOKE_FAILED' | 'AUDIT_WRITE_FAILED';
      rollback?: ChangePasswordRollbackStatus;
      auditWritten?: boolean;
    };

export interface SecurityAuditEntry {
  ts: string;
  event: 'password_reset' | 'pc_password_policy_changed';
  trigger: ResetPasswordTrigger | 'pc-http-policy';
  outcome: 'succeeded' | 'failed' | 'rate_limited';
  revokedSessions?: number;
  pairedDevicesUntouched?: boolean;
  previousRequirePasswordOnPc?: boolean;
  newRequirePasswordOnPc?: boolean;
  code?: string;
}

export const PAIRING_CODE_GROUPS = 6;
export const PAIRING_CODE_GROUP_LEN = 4;
export const PAIRING_CODE_MAX_INPUT_LEN = 64;

export class SettingsCorruptError extends Error {
  readonly code = 'SETTINGS_CORRUPT';
  constructor(message = 'ไฟล์การตั้งค่าเสียหายหรืออ่านไม่ได้ กรุณากู้คืนจากโฟลเดอร์ backups บนเครื่องหลัก') {
    super(message);
    this.name = 'SettingsCorruptError';
  }
}

export class SetupConflictError extends Error {
  readonly code = 'SETUP_ALREADY_COMPLETED';
  constructor(message = 'ตั้งรหัสผ่านไปแล้ว') {
    super(message);
    this.name = 'SetupConflictError';
  }
}

export type RemoteAccessMode = 'off' | 'tailscale-funnel' | 'tailscale-serve' | 'cloudflare-tunnel';

export interface RemoteAccessSettings {
  mode: RemoteAccessMode; // ค่าเริ่มต้นหลังติดตั้ง: 'off'
  preferredMode: Exclude<RemoteAccessMode, 'off'>; // ค่าเริ่มต้น: 'tailscale-funnel'
  tailscaleFunnel: { url: string };
  tailscaleServe: { url: string };
  cloudflareTunnel: {
    configured: boolean;
    hostname: string;
    tunnelName: string;
    accessConfigured: boolean;
  };
}

export interface PairedDeviceRecord {
  id: string;
  name: string;
  tokenHash: string; // SHA-256 hex เท่านั้น ห้ามเก็บ raw token
  createdAt: string;
  lastUsedAt: string;
  userAgentSummary: string;
}

export interface PairedDevicePublic {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
  userAgentSummary: string;
  isCurrent?: boolean;
}

export interface PairingCreateResult {
  code: string; // 24 ตัว Crockford Base32 กลุ่ม XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
  expiresAt: string; // ISO-8601 (~10 นาที)
}

export type PairingRedeemResult =
  | { ok: true; token: string; device: PairedDevicePublic }
  | { ok: false; reason: 'invalid_or_expired' };

export interface SundayThresholds {
  version: number;
  reserveProvider: string;
  gates: {
    stop: { fiveHour: number; weekly: number; monthly: number };
    reserve: { fiveHour: number; weekly: number };
    highFiveHour: number;
  };
  maxCacheAgeMinutes: number;
  antigravityPools: Record<string, string>;
  zeroPercentWithoutResetIsUnknown: boolean;
}

export interface Choice {
  provider: string;
  agent: string;
  model: string;
  effort: string; // "" เมื่อโมเดลไม่มี efforts
  resolvedSlug?: string; // เติมตอนเขียน active-profile.json
}

export interface BlockedRule {
  id: string;
  provider: string; // เช่น "codex"
  model: string; // "*" หรือ model id
  effort: string; // "*" หรือชื่อ effort
  reason?: string;
}

export interface EscalationConfig {
  enabled: boolean; // default: true
  failThreshold: number; // default: 2 (1..10)
  strategy: 'increase_effort' | 'fallback_list'; // default: 'increase_effort'
  maxEffort: string; // default: 'high'
  escalationWorkers: Choice[]; // หลัก 1 + สำรองสูงสุด 10
  returnToDesignOnFailure: boolean; // default: true
}

export interface SwarmConfig {
  enabled: boolean; // default: false
  maxWorkers: number; // default: 3 (2..5)
  reviewerRatio: '1:1'; // คงที่
  quotaGuardMinRemainingPercent: number; // default: 30 (0..90; 0 = ปิด)
}

export interface AutoPickConfig {
  enabled: boolean; // default: false
}

export interface DepartmentProfile {
  workers: Choice[];
  reviewersEnabled: boolean; // default: false
  reviewers: Choice[];
  escalation: EscalationConfig;
  coordinatorFallback: boolean; // default: false
  swarm: SwarmConfig;
  autoPick: AutoPickConfig;
  blocked: BlockedRule[]; // รายการห้ามใช้เฉพาะแผนก
}

export interface Profile {
  schemaVersion: 2;
  id: string;
  name: string;
  savedAt?: string;
  blocked: BlockedRule[]; // คงไว้ [] เพื่อความเข้ากันได้
  departments: Record<string, DepartmentProfile>;
}

export const SOURCE_PATH_FIELDS = ['optionsPath', 'sundayThresholdsPath', 'sundayLatestReadingPath'] as const;

export interface Settings {
  schemaVersion: 2;
  optionsPath: string;
  sundayThresholdsPath: string;
  sundayLatestReadingPath: string;
  coordinatorProvider: string;
  passwordHash?: string;
  passwordSalt?: string;
  auth: AuthSettings;
  server: { port: number; bindHost: string };
  remoteAccess: RemoteAccessSettings;
  desktop: { autoStart: boolean; minimizeToTray: boolean; autoCheckUpdates: boolean };
  globalBlocked: BlockedRule[];
}

export interface DepartmentMeta {
  key: string;
  label: string;
  botId: string | null;
  botName: string | null;
  specialty?: string;
  isCoordinator?: boolean;
}

export interface ActiveProfileMeta {
  departments?: DepartmentMeta[] | Record<string, any>;
  sources?: { optionsPath?: string; sundayLatestReadingPath?: string };
}

export interface ActiveDepartmentProfile extends Omit<DepartmentProfile, 'escalation'> {
  botName?: string | null;
  label?: string;
  escalation: EscalationConfig & { effectiveStrategy: 'increase_effort' | 'fallback_list' };
}

export interface ActiveProfile {
  schemaVersion: 2;
  id: string;
  name: string;
  savedAt?: string;
  activatedAt: string;
  coordinatorProvider: string;
  sources: { optionsPath: string; sundayLatestReadingPath: string };
  globalBlocked: BlockedRule[];
  blocked: BlockedRule[];
  departments: Record<string, ActiveDepartmentProfile>;
}

export interface SessionRecord {
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  rememberMe: boolean;
  clientType: string;
  label: string;
}

/**
 * ตัวเลือกตอนเปลี่ยนรหัสผ่าน (คำตัดสินเจ้าของ 28 พ.ย.):
 * - `keepSessionToken`: รักษาเซสชันของผู้เรียกไว้ (ล้างเฉพาะเซสชันรหัสผ่านอื่น)
 * - `revokeDevices`: ติ๊ก "ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย" → เพิกถอนอุปกรณ์ที่จับคู่ทั้งหมด
 */
export interface ChangePasswordOptions {
  keepSessionToken?: string;
  revokeDevices?: boolean;
}

export type ChangePasswordErrorCode =
  | 'PASSWORD_NOT_SET'
  | 'INVALID_CURRENT_PASSWORD'
  | 'INVALID_NEW_PASSWORD'
  | 'SETTINGS_INVALID_PATH'
  | 'SETTINGS_WRITE_FAILED'
  | 'DEVICES_READ_FAILED'
  | 'DEVICES_REVOKE_FAILED'
  | 'SESSIONS_REVOKE_FAILED'
  | 'ROLLBACK_PARTIAL'
  | 'ROLLBACK_FAILED';

export interface ChangePasswordRollbackStatus {
  /** true = กู้คืนรหัสผ่านเดิมลง settings.json สำเร็จ (หรือยังไม่เคยถูกเขียนทับ) */
  passwordRestored: boolean;
  /** 'not_needed' = ยังไม่เคยล้าง devices.json · 'restored' = กู้คืนรายการอุปกรณ์สำเร็จ · 'failed' = กู้คืน devices.json ไม่สำเร็จ */
  devicesRestored: 'not_needed' | 'restored' | 'failed';
  /** 'not_needed' = ยังไม่เคยล้าง sessions.json · 'restored' = กู้คืนเซสชันสำเร็จ · 'failed' = กู้คืน sessions.json ไม่สำเร็จ */
  sessionsRestored?: 'not_needed' | 'restored' | 'failed';
  /** 'not_needed' = ไม่มีรหัสจับคู่ค้าง · 'restored' = กู้คืน pending-pairing.json สำเร็จ · 'failed' = กู้คืน pending-pairing.json ไม่สำเร็จ */
  pairingRestored?: 'not_needed' | 'restored' | 'failed';
  /** จำนวนอุปกรณ์ที่ถูกเพิกถอนรายเครื่องแทรกระหว่างทางและไม่ถูกคืนชีพตอน rollback */
  preservedConcurrentRevocations: number;
  /** รายละเอียดเพิ่มเติมเฉพาะข้อผิดพลาดตอน rollback (ไม่มี path ภายในเครื่องหรือ stack trace) */
  details?: string[];
}

export type ChangePasswordResult =
  | {
      ok: true;
      revokedDeviceCount: number;
    }
  | {
      ok: false;
      code: ChangePasswordErrorCode;
      /** ข้อความภาษาไทยสำหรับแสดงผลให้ผู้ใช้ (ไม่มี stack trace หรือ path ภายในเครื่อง) */
      message: string;
      /** สาเหตุตั้งต้นเมื่อ code เป็น ROLLBACK_PARTIAL หรือ ROLLBACK_FAILED */
      causeCode?: 'DEVICES_REVOKE_FAILED' | 'SESSIONS_REVOKE_FAILED';
      rollback?: ChangePasswordRollbackStatus;
    };

export interface SessionsFile {
  schemaVersion: 1;
  sessions: SessionRecord[];
}

export interface DevicesFile {
  schemaVersion: 1;
  devices: PairedDeviceRecord[];
}

export type WarningCode =
  | 'coordinator-provider'
  | 'reviewer-same-provider'
  | 'missing-model'
  | 'blocked'
  | 'swarm-without-reviewers'
  | 'options-unreadable';

export interface WarningItem {
  code: WarningCode;
  message: string;
  departmentKey?: string;
}

export interface OptionsPayload {
  optionsByProvider: Record<string, any>;
  departments: Record<string, any>;
}
