import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  DEFAULT_BIND_HOST,
  SWARM_DEFAULT,
  SWARM_MAX,
  SWARM_MIN,
  SWARM_QUOTA_GUARD_DEFAULT,
  SettingsCorruptError,
  type AuthSettings,
  type AutoPickConfig,
  type BlockedRule,
  type Choice,
  type DepartmentProfile,
  type EscalationConfig,
  type Profile,
  type RemoteAccessMode,
  type RemoteAccessSettings,
  type Settings,
  type SwarmConfig,
} from './types';

const ORCA_HOME = path.join(os.homedir(), '.orca');
const SUNDAY_DATA = path.join(ORCA_HOME, 'bots', 'sunday', 'data');

export const DEFAULT_OPTIONS_PATH = path.join(SUNDAY_DATA, 'departments.json');
export const DEFAULT_SUNDAY_THRESHOLDS_PATH = path.join(SUNDAY_DATA, 'thresholds.json');
export const DEFAULT_SUNDAY_LATEST_READING_PATH = path.join(SUNDAY_DATA, 'readings', 'latest.json');

const REMOTE_ACCESS_MODES: RemoteAccessMode[] = ['off', 'tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel'];
const PREFERRED_MODES: Array<Exclude<RemoteAccessMode, 'off'>> = ['tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel'];

function isObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function intInRange(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function newId(prefix: string): string {
  return `${prefix}-${randomBytes(8).toString('hex')}`;
}

export function migrateChoice(raw: unknown): Choice | null {
  if (!isObject(raw)) return null;
  if (typeof raw.provider !== 'string' || !raw.provider) return null;
  if (typeof raw.model !== 'string' || !raw.model) return null;
  const choice: Choice = {
    provider: raw.provider,
    agent: str(raw.agent, raw.provider),
    model: raw.model,
    effort: str(raw.effort, ''),
  };
  if (typeof raw.resolvedSlug === 'string' && raw.resolvedSlug) choice.resolvedSlug = raw.resolvedSlug;
  return choice;
}

function migrateChoiceList(raw: unknown): Choice[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(migrateChoice).filter((choice): choice is Choice => choice !== null);
}

export function migrateBlockedRule(raw: unknown): BlockedRule | null {
  if (!isObject(raw)) return null;
  if (typeof raw.provider !== 'string' || !raw.provider) return null;
  const rule: BlockedRule = {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId('blk'),
    provider: raw.provider,
    model: str(raw.model, '*') || '*',
    effort: str(raw.effort, '*') || '*',
  };
  if (typeof raw.reason === 'string' && raw.reason) rule.reason = raw.reason;
  return rule;
}

function migrateBlockedList(raw: unknown): BlockedRule[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(migrateBlockedRule).filter((rule): rule is BlockedRule => rule !== null);
}

export function defaultEscalation(): EscalationConfig {
  return {
    enabled: true,
    failThreshold: 2,
    strategy: 'increase_effort',
    maxEffort: 'high',
    escalationWorkers: [],
    returnToDesignOnFailure: true,
  };
}

export function defaultSwarm(): SwarmConfig {
  return {
    enabled: false,
    maxWorkers: SWARM_DEFAULT,
    reviewerRatio: '1:1',
    quotaGuardMinRemainingPercent: SWARM_QUOTA_GUARD_DEFAULT,
  };
}

export function defaultAutoPick(): AutoPickConfig {
  return { enabled: false };
}

export function defaultDepartmentProfile(): DepartmentProfile {
  return {
    workers: [],
    reviewersEnabled: false,
    reviewers: [],
    escalation: defaultEscalation(),
    coordinatorFallback: false,
    swarm: defaultSwarm(),
    autoPick: defaultAutoPick(),
    blocked: [],
  };
}

function migrateEscalation(raw: unknown): EscalationConfig {
  const base = defaultEscalation();
  if (!isObject(raw)) return base;
  return {
    enabled: bool(raw.enabled, base.enabled),
    failThreshold: intInRange(raw.failThreshold, base.failThreshold, 1, 10),
    strategy: raw.strategy === 'fallback_list' ? 'fallback_list' : 'increase_effort',
    maxEffort: str(raw.maxEffort, base.maxEffort),
    escalationWorkers: migrateChoiceList(raw.escalationWorkers),
    returnToDesignOnFailure: bool(raw.returnToDesignOnFailure, base.returnToDesignOnFailure),
  };
}

function migrateSwarm(raw: unknown): SwarmConfig {
  const base = defaultSwarm();
  if (!isObject(raw)) return base;
  return {
    enabled: bool(raw.enabled, base.enabled),
    maxWorkers: intInRange(raw.maxWorkers, base.maxWorkers, SWARM_MIN, SWARM_MAX),
    reviewerRatio: '1:1',
    quotaGuardMinRemainingPercent: intInRange(raw.quotaGuardMinRemainingPercent, base.quotaGuardMinRemainingPercent, 0, 90),
  };
}

export function migrateDepartmentProfile(raw: unknown): DepartmentProfile {
  const base = defaultDepartmentProfile();
  if (!isObject(raw)) return base;
  return {
    workers: migrateChoiceList(raw.workers),
    reviewersEnabled: bool(raw.reviewersEnabled, base.reviewersEnabled),
    reviewers: migrateChoiceList(raw.reviewers),
    escalation: migrateEscalation(raw.escalation),
    coordinatorFallback: bool(raw.coordinatorFallback, base.coordinatorFallback),
    swarm: migrateSwarm(raw.swarm),
    autoPick: { enabled: isObject(raw.autoPick) ? bool(raw.autoPick.enabled, false) : false },
    blocked: migrateBlockedList(raw.blocked),
  };
}

export function migrateProfile(raw: unknown): Profile {
  const source = isObject(raw) ? raw : {};
  const departments: Record<string, DepartmentProfile> = {};
  if (isObject(source.departments)) {
    for (const [key, value] of Object.entries(source.departments)) {
      departments[key] = migrateDepartmentProfile(value);
    }
  }
  const id = typeof source.id === 'string' && /^[a-f0-9-]{36}$/i.test(source.id)
    ? source.id
    : randomUUID();
  const profile: Profile = {
    schemaVersion: 2,
    id,
    name: typeof source.name === 'string' && source.name.trim() ? source.name : 'โปรไฟล์',
    blocked: migrateBlockedList(source.blocked),
    departments,
  };
  if (typeof source.savedAt === 'string' && source.savedAt) profile.savedAt = source.savedAt;
  return profile;
}

export function defaultProfile(name: string, departmentKeys: string[] | Record<string, unknown>): Profile {
  const keys = Array.isArray(departmentKeys) ? departmentKeys : Object.keys(departmentKeys || {});
  const departments: Record<string, DepartmentProfile> = {};
  for (const key of keys) departments[key] = defaultDepartmentProfile();
  return {
    schemaVersion: 2,
    id: randomUUID(),
    name: name.trim() || 'โปรไฟล์',
    blocked: [],
    departments,
  };
}

export function defaultRemoteAccess(raw: unknown): RemoteAccessSettings {
  const source = isObject(raw) ? raw : {};
  const funnel = isObject(source.tailscaleFunnel) ? source.tailscaleFunnel : {};
  const serve = isObject(source.tailscaleServe) ? source.tailscaleServe : {};
  const cloudflare = isObject(source.cloudflareTunnel) ? source.cloudflareTunnel : {};
  const mode = REMOTE_ACCESS_MODES.includes(source.mode as RemoteAccessMode) ? (source.mode as RemoteAccessMode) : 'off';
  const preferredMode = PREFERRED_MODES.includes(source.preferredMode as Exclude<RemoteAccessMode, 'off'>)
    ? (source.preferredMode as Exclude<RemoteAccessMode, 'off'>)
    : 'tailscale-funnel';
  return {
    mode,
    preferredMode,
    tailscaleFunnel: { url: str(funnel.url) },
    tailscaleServe: { url: str(serve.url) },
    cloudflareTunnel: {
      configured: bool(cloudflare.configured, false),
      hostname: str(cloudflare.hostname),
      tunnelName: str(cloudflare.tunnelName),
      accessConfigured: bool(cloudflare.accessConfigured, false),
    },
  };
}

export function defaultAuth(raw?: unknown): AuthSettings {
  const source = isObject(raw) ? raw : {};
  return {
    requirePasswordOnPc: bool(source.requirePasswordOnPc, true),
  };
}

export function defaultSettings(): Settings {
  return {
    schemaVersion: 2,
    optionsPath: DEFAULT_OPTIONS_PATH,
    sundayThresholdsPath: DEFAULT_SUNDAY_THRESHOLDS_PATH,
    sundayLatestReadingPath: DEFAULT_SUNDAY_LATEST_READING_PATH,
    coordinatorProvider: 'claude',
    auth: defaultAuth(),
    server: { port: 3000, bindHost: DEFAULT_BIND_HOST },
    remoteAccess: defaultRemoteAccess(null),
    desktop: { autoStart: true, minimizeToTray: true, autoCheckUpdates: true },
    globalBlocked: [],
  };
}

/**
 * ตรวจคู่รหัสผ่านที่เก็บไว้ก่อน migrate/ใช้งาน — fail-closed:
 * ถ้ามีฟิลด์ใดฟิลด์หนึ่งหรือรูปแบบ hash/salt ไม่ถูกต้อง ให้ถือว่า settings เสีย (ไม่ใช่ "ยังไม่ตั้งรหัส")
 */
export function validateStoredCredentials(raw: unknown): void {
  if (!isObject(raw)) return;
  const hash = raw.passwordHash;
  const salt = raw.passwordSalt;
  const hasHash = hash !== undefined;
  const hasSalt = salt !== undefined;
  if (!hasHash && !hasSalt) return;
  if (!hasHash || !hasSalt) throw new SettingsCorruptError();
  if (typeof hash !== 'string' || !/^[a-f0-9]{128}$/i.test(hash)) throw new SettingsCorruptError();
  if (typeof salt !== 'string' || !/^[a-f0-9]{32}$/i.test(salt)) throw new SettingsCorruptError();
}

export function migrateSettings(raw: unknown): Settings {
  validateStoredCredentials(raw);
  const source = isObject(raw) ? raw : {};
  const base = defaultSettings();
  const server = isObject(source.server) ? source.server : {};
  const desktop = isObject(source.desktop) ? source.desktop : {};
  // v1 เคยเก็บ tailscaleUrl ไว้ใน server และ bindHost เป็น 0.0.0.0 — ย้าย URL ไป remoteAccess
  // และบังคับ bindHost = 127.0.0.1 เสมอ (แอปห้าม bind 0.0.0.0 ในทุกโหมด)
  const remoteAccess = defaultRemoteAccess(source.remoteAccess);
  if (!remoteAccess.tailscaleFunnel.url && typeof server.tailscaleUrl === 'string') {
    remoteAccess.tailscaleFunnel.url = server.tailscaleUrl;
  }
  const settings: Settings = {
    schemaVersion: 2,
    optionsPath: str(source.optionsPath, base.optionsPath) || base.optionsPath,
    sundayThresholdsPath: str(source.sundayThresholdsPath, base.sundayThresholdsPath) || base.sundayThresholdsPath,
    sundayLatestReadingPath: str(source.sundayLatestReadingPath, base.sundayLatestReadingPath) || base.sundayLatestReadingPath,
    coordinatorProvider: str(source.coordinatorProvider, base.coordinatorProvider) || base.coordinatorProvider,
    auth: defaultAuth(source.auth),
    server: {
      port: intInRange(server.port, base.server.port, 1, 65535),
      bindHost: DEFAULT_BIND_HOST,
    },
    remoteAccess,
    desktop: {
      autoStart: bool(desktop.autoStart, base.desktop.autoStart),
      minimizeToTray: bool(desktop.minimizeToTray, base.desktop.minimizeToTray),
      autoCheckUpdates: bool(desktop.autoCheckUpdates, base.desktop.autoCheckUpdates),
    },
    globalBlocked: migrateBlockedList(source.globalBlocked),
  };
  if (typeof source.passwordHash === 'string' && source.passwordHash) settings.passwordHash = source.passwordHash;
  if (typeof source.passwordSalt === 'string' && source.passwordSalt) settings.passwordSalt = source.passwordSalt;
  return settings;
}

export function isV2Settings(raw: unknown): boolean {
  if (!isObject(raw)) return false;
  return raw.schemaVersion === 2
    && isObject(raw.server)
    && raw.server.bindHost === DEFAULT_BIND_HOST
    && isObject(raw.remoteAccess)
    && typeof raw.sundayThresholdsPath === 'string'
    && typeof raw.sundayLatestReadingPath === 'string'
    && isObject(raw.desktop)
    && Array.isArray(raw.globalBlocked);
}

export function isV2Profile(raw: unknown): boolean {
  if (!isObject(raw) || raw.schemaVersion !== 2 || !isObject(raw.departments) || !Array.isArray(raw.blocked)) return false;
  return Object.values(raw.departments).every((dept) => isObject(dept)
    && Array.isArray(dept.workers)
    && Array.isArray(dept.reviewers)
    && isObject(dept.escalation)
    && isObject(dept.swarm)
    && isObject(dept.autoPick)
    && Array.isArray(dept.blocked));
}
