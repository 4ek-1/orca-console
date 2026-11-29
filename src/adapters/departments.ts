// W2 · Dynamic departments.
// Merges the Orca bot list (`orca bot list --json`) with Sunday's read-only
// `departments.json` plus this app's own `departments-config.json`
// (hidden departments, label overrides, owner-added departments and the last
// discovered bot cache). No department or bot name is hardcoded here: a bot
// that appears in Orca shows up automatically.

import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { DiscoveredBot } from './orca-cli';

export interface DepartmentSelection {
  agent: string;
  model: string;
  effort: string;
}

/** The subset of Sunday's `departments.json` this adapter consumes. */
export interface SundayDepartmentsFile {
  departments: Record<
    string,
    {
      label?: string;
      bot?: string;
      selected?: { agent?: string | null; model?: string | null; effort?: string | null } | null;
      notes?: string;
    }
  >;
}

export interface DepartmentOverride {
  label?: string;
  hidden?: boolean;
}

export interface CustomDepartment {
  /** Stable key stored in `departments-config.json` (e.g. `qa-custom`). */
  key: string;
  label: string;
  /** Optional Orca bot name this custom department belongs to. */
  bot?: string;
}

export interface DepartmentsConfig {
  version: 1;
  /** Department keys the owner hid. */
  hidden: string[];
  /** Per-department label overrides / hide flags. */
  overrides: Record<string, DepartmentOverride>;
  /** Departments the owner added manually. */
  custom: CustomDepartment[];
  /** Last successful `orca bot list` result, used when the CLI is unavailable. */
  discoveredBotsCache: { fetchedAt: string; bots: DiscoveredBot[] } | null;
}

export interface DepartmentRecord {
  key: string;
  label: string;
  /** Orca bot name bound to this department (original casing), if any. */
  bot: string | null;
  agent: string | null;
  source: 'sunday' | 'discovered' | 'custom';
  hidden: boolean;
  /** `true` when the bound bot currently exists in the Orca bot list. */
  available: boolean;
  selected: DepartmentSelection | null;
  notes: string;
}

export interface DepartmentsSyncResult {
  departments: DepartmentRecord[];
  warnings: string[];
  /** `true` when the bot list came from the cached copy instead of the CLI. */
  usedCache: boolean;
  syncedAt: string;
}

export interface SyncDepartmentsInput {
  /** Bots discovered through `orca bot list --json` (empty when the CLI failed). */
  bots: DiscoveredBot[];
  sunday: SundayDepartmentsFile | null;
  config?: DepartmentsConfig;
  /** Message from a failed CLI call, surfaced as a Thai warning. */
  botListError?: string;
  nowMs?: number;
}

export function emptyDepartmentsConfig(): DepartmentsConfig {
  return { version: 1, hidden: [], overrides: {}, custom: [], discoveredBotsCache: null };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function departmentKey(name: string): string {
  return (
    name
      .normalize('NFKC')
      .trim()
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'department'
  );
}

function botKey(name: string): string {
  return name.normalize('NFKC').trim().toLocaleLowerCase();
}

/** Tolerant normalization so a hand-edited config never crashes the app. */
export function normalizeDepartmentsConfig(raw: unknown): DepartmentsConfig {
  const record = asRecord(raw);
  const base = emptyDepartmentsConfig();
  if (!record) return base;
  const hidden = Array.isArray(record.hidden)
    ? record.hidden.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
  const overrides: Record<string, DepartmentOverride> = {};
  const rawOverrides = asRecord(record.overrides);
  if (rawOverrides) {
    for (const [key, value] of Object.entries(rawOverrides)) {
      const entry = asRecord(value);
      if (!entry) continue;
      const override: DepartmentOverride = {};
      if (typeof entry.label === 'string' && entry.label.trim()) override.label = entry.label.trim();
      if (typeof entry.hidden === 'boolean') override.hidden = entry.hidden;
      if (Object.keys(override).length) overrides[key] = override;
    }
  }
  const custom: CustomDepartment[] = [];
  if (Array.isArray(record.custom)) {
    for (const value of record.custom) {
      const entry = asRecord(value);
      if (!entry) continue;
      const label = asString(entry.label).trim();
      if (!label) continue;
      const key = asString(entry.key).trim() || departmentKey(label);
      const bot = asString(entry.bot).trim();
      custom.push({ key, label, ...(bot ? { bot } : {}) });
    }
  }
  let discoveredBotsCache: DepartmentsConfig['discoveredBotsCache'] = null;
  const cache = asRecord(record.discoveredBotsCache);
  if (cache && Array.isArray(cache.bots) && typeof cache.fetchedAt === 'string') {
    discoveredBotsCache = {
      fetchedAt: cache.fetchedAt,
      bots: cache.bots
        .map((value) => asRecord(value))
        .filter((bot): bot is Record<string, unknown> => bot !== null)
        .map((bot) => ({
          id: asString(bot.id),
          name: asString(bot.name),
          agent: asString(bot.agent),
          paused: bot.paused === true,
          ...(asString(bot.specialty) ? { specialty: asString(bot.specialty) } : {}),
        }))
        .filter((bot) => bot.name.trim() !== ''),
    };
  }
  return { version: 1, hidden, overrides, custom, discoveredBotsCache };
}

function selectionOf(
  value: { agent?: string | null; model?: string | null; effort?: string | null } | null | undefined,
): DepartmentSelection | null {
  if (!value) return null;
  return { agent: asString(value.agent ?? ''), model: asString(value.model ?? ''), effort: asString(value.effort ?? '') };
}

/**
 * Merges Sunday's departments, the discovered bots and the owner config.
 * Custom departments and hidden flags therefore survive every re-sync.
 */
export function syncDepartments(input: SyncDepartmentsInput): DepartmentsSyncResult {
  const config = normalizeDepartmentsConfig(input.config ?? emptyDepartmentsConfig());
  const nowMs = input.nowMs ?? Date.now();
  const warnings: string[] = [];
  let bots = input.bots;
  let usedCache = false;
  if (bots.length === 0 && config.discoveredBotsCache && config.discoveredBotsCache.bots.length > 0) {
    bots = config.discoveredBotsCache.bots;
    usedCache = true;
  }
  if (input.botListError) {
    warnings.push(`ดึงรายชื่อบอทจาก Orca ไม่สำเร็จ: ${input.botListError} — ใช้รายชื่อที่แคชไว้ล่าสุด`);
  } else if (usedCache) {
    warnings.push('ใช้รายชื่อบอทจากแคชล่าสุด (CLI ไม่พร้อมใช้งาน)');
  }

  const botsByName = new Map<string, DiscoveredBot>();
  for (const bot of bots) {
    const key = botKey(bot.name);
    if (!botsByName.has(key)) botsByName.set(key, bot);
  }

  const departments: DepartmentRecord[] = [];
  const seenKeys = new Set<string>();
  const sundayDepartments = input.sunday?.departments ?? {};
  const matchedBots = new Set<string>();

  for (const [key, entry] of Object.entries(sundayDepartments)) {
    const departmentKeyValue = key.trim() || departmentKey(entry.label ?? key);
    if (seenKeys.has(departmentKeyValue)) continue;
    seenKeys.add(departmentKeyValue);
    const botName = asString(entry.bot).trim();
    const bot = botName ? botsByName.get(botKey(botName)) ?? null : null;
    if (botName && bot) matchedBots.add(botKey(botName));
    if (botName && !bot) {
      warnings.push(`ไม่พบบอท ${botName} ในรายชื่อ Orca ล่าสุด (แผนก ${entry.label ?? departmentKeyValue})`);
    }
    const override = config.overrides[departmentKeyValue] ?? {};
    departments.push({
      key: departmentKeyValue,
      label: override.label ?? (asString(entry.label).trim() || departmentKeyValue),
      bot: bot?.name ?? (botName || null),
      agent: bot?.agent || null,
      source: 'sunday',
      hidden: config.hidden.includes(departmentKeyValue) || override.hidden === true,
      available: bot !== null,
      selected: selectionOf(entry.selected),
      notes: asString(entry.notes),
    });
  }

  const customDepartments: DepartmentRecord[] = [];
  for (const custom of config.custom) {
    const key = custom.key.trim() || departmentKey(custom.label);
    if (seenKeys.has(key) || customDepartments.some((entry) => entry.key === key)) {
      warnings.push(`ข้ามแผนกที่เพิ่มเอง "${custom.label}" เพราะรหัส ${key} ซ้ำกับแผนกที่มีอยู่`);
      continue;
    }
    const botName = (custom.bot ?? '').trim();
    const bot = botName ? botsByName.get(botKey(botName)) ?? null : null;
    if (botName && bot) matchedBots.add(botKey(botName));
    const override = config.overrides[key] ?? {};
    customDepartments.push({
      key,
      label: override.label ?? custom.label,
      bot: bot?.name ?? (botName || null),
      agent: bot?.agent || null,
      source: 'custom',
      hidden: config.hidden.includes(key) || override.hidden === true,
      available: bot !== null || botName === '',
      selected: null,
      notes: '',
    });
  }

  // Only bots that are neither bound to a Sunday department nor to an
  // owner-added department become discovered departments of their own.
  for (const entry of customDepartments) seenKeys.add(entry.key);
  const discovered = bots
    .filter((bot) => !matchedBots.has(botKey(bot.name)))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'th'));
  for (const bot of discovered) {
    let key = departmentKey(bot.name);
    while (seenKeys.has(key)) key = `${key}-bot`;
    seenKeys.add(key);
    const override = config.overrides[key] ?? {};
    departments.push({
      key,
      label: override.label ?? bot.name,
      bot: bot.name,
      agent: bot.agent || null,
      source: 'discovered',
      hidden: config.hidden.includes(key) || override.hidden === true,
      available: true,
      selected: null,
      notes: '',
    });
  }
  departments.push(...customDepartments);

  return { departments, warnings, usedCache, syncedAt: new Date(nowMs).toISOString() };
}

/** Reads `departments-config.json`; a missing/broken file yields an empty config. */
export async function loadDepartmentsConfig(configPath: string): Promise<DepartmentsConfig> {
  try {
    const text = await fs.readFile(configPath, 'utf8');
    return normalizeDepartmentsConfig(JSON.parse(text));
  } catch {
    return emptyDepartmentsConfig();
  }
}

/** Atomically writes `departments-config.json` (temp file + rename). */
export async function saveDepartmentsConfig(configPath: string, config: DepartmentsConfig): Promise<DepartmentsConfig> {
  const normalized = normalizeDepartmentsConfig(config);
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  const temp = `${configPath}.${randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  await fs.rename(temp, configPath);
  return normalized;
}
