// W2 · Dynamic quota.
// Reads Sunday's `thresholds.json` and `readings/latest.json` read-only
// (through the allowed-root path guard) and evaluates each quota unit against
// those thresholds. No threshold number is hardcoded: the file is the only
// source of truth. When the latest reading is missing or stale the adapter
// falls back to `orca account list --json` (cached for 60s).

import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Settings, SundayThresholds } from '../types';
import { getAllowedReadRoots, validateAllowedReadPath } from '../policy';
import {
  defaultCliRunner,
  listAccountQuota,
  parseCliJson,
  type CliQuotaUnit,
  type CliQuotaWindow,
  type CliRunner,
} from './orca-cli';

export interface QuotaWindowReading {
  usedPercent: number;
  resetsAt: number | null;
  windowMinutes: number;
}

export type QuotaProvider = 'claude' | 'codex' | 'opencodeGo' | 'antigravity';

export interface QuotaUnitSnapshot {
  provider: QuotaProvider;
  pool: string | null;
  status: 'ready' | 'high' | 'reserve' | 'stop' | 'unreadable';
  critical: boolean;
  /** true when the coordinator provider reached the reserve gate. */
  workerBlockedByReserve: boolean;
  fiveHour: QuotaWindowReading | null;
  weekly: QuotaWindowReading | null;
  /** null when the provider has no monthly window (never treated as 0%). */
  monthly: QuotaWindowReading | null;
}

export interface QuotaSnapshot {
  source: 'sunday-file' | 'orca-cli' | 'unavailable';
  fetchedAt: string;
  stale: boolean;
  thresholdsLoaded: boolean;
  thresholds: SundayThresholds | null;
  error?: string;
  units: QuotaUnitSnapshot[];
}

export interface QuotaOptions {
  forceRefresh?: boolean;
  cliRunner?: CliRunner;
  pathValidator?: (path: string) => string;
}

/** Default guard: W1's allowed-root validation rooted at `~/.orca` and DATA_DIR. */
function defaultPathValidator(value: string): string {
  const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve('data');
  return validateAllowedReadPath(value, getAllowedReadRoots(dataDir));
}

export const SUPPORTED_PROVIDERS: QuotaProvider[] = ['claude', 'codex', 'opencodeGo', 'antigravity'];

/** A window at (or above) 100% is exhausted by definition. */
export const EXHAUSTED_PERCENT = 100;
export const CLI_QUOTA_CACHE_MS = 60_000;

let cliQuotaCache: { at: number; units: CliQuotaUnit[] } | null = null;

/** Clears the 60s `orca account list` cache (used by manual refresh and tests). */
export function resetQuotaCliCache(): void {
  cliQuotaCache = null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeThresholds(raw: unknown): SundayThresholds | null {
  const record = asRecord(raw);
  if (!record) return null;
  // Sunday's `thresholds.json` nests gates; `latest.json` flattens them under `thresholds`.
  const gatesRecord = asRecord(record.gates);
  const stop = asRecord(gatesRecord?.stop) ?? asRecord(record.stop);
  const reserve = asRecord(gatesRecord?.reserve) ?? asRecord(record.reserve);
  const highFiveHour = asNumber(gatesRecord?.highFiveHour) ?? asNumber(record.highFiveHour);
  const fiveHourStop = asNumber(stop?.fiveHour);
  const weeklyStop = asNumber(stop?.weekly);
  const monthlyStop = asNumber(stop?.monthly);
  const fiveHourReserve = asNumber(reserve?.fiveHour);
  const weeklyReserve = asNumber(reserve?.weekly);
  const reserveProvider = asString(record.reserveProvider).trim();
  const maxCacheAgeMinutes = asNumber(record.maxCacheAgeMinutes);
  if (
    fiveHourStop === null ||
    weeklyStop === null ||
    monthlyStop === null ||
    fiveHourReserve === null ||
    weeklyReserve === null ||
    highFiveHour === null ||
    !reserveProvider ||
    maxCacheAgeMinutes === null
  ) {
    return null;
  }
  const poolsRecord = asRecord(record.antigravityPools) ?? {};
  const antigravityPools: Record<string, string> = {};
  for (const [pool, group] of Object.entries(poolsRecord)) {
    if (typeof group === 'string' && group.trim()) antigravityPools[pool] = group;
  }
  const thresholds: SundayThresholds & { gates: SundayThresholds['gates'] & { stop: { exhausted?: number } } } = {
    version: asNumber(record.version) ?? 1,
    reserveProvider,
    gates: {
      stop: { fiveHour: fiveHourStop, weekly: weeklyStop, monthly: monthlyStop },
      reserve: { fiveHour: fiveHourReserve, weekly: weeklyReserve },
      highFiveHour,
    },
    maxCacheAgeMinutes,
    antigravityPools,
    zeroPercentWithoutResetIsUnknown: record.zeroPercentWithoutResetIsUnknown !== false,
  };
  // `gates.stop.exhausted` is present in Sunday's real file; keep it when valid.
  const exhausted = asNumber(stop?.exhausted);
  if (exhausted !== null) {
    (thresholds.gates.stop as { exhausted?: number }).exhausted = exhausted;
  }
  return thresholds;
}

/**
 * Reads `settings.sundayThresholdsPath` through the allowed-root guard.
 * Returns null when the file is missing, unreadable or malformed — callers
 * must not substitute hardcoded fallback values.
 */
export function loadSundayThresholds(
  settings: Settings,
  pathValidator: (path: string) => string = defaultPathValidator,
): SundayThresholds | null {
  try {
    const file = pathValidator(settings.sundayThresholdsPath);
    return normalizeThresholds(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}


function toWindow(value: unknown): QuotaWindowReading | null {
  const record = asRecord(value);
  if (!record) return null;
  const usedPercent = asNumber(record.usedPercent);
  if (usedPercent === null) return null;
  const resetsAt = asNumber(record.resetsAt);
  return {
    usedPercent,
    resetsAt: resetsAt !== null && resetsAt > 0 ? resetsAt : null,
    windowMinutes: asNumber(record.windowMinutes) ?? 0,
  };
}

interface RawUnit {
  provider: QuotaProvider;
  pool: string | null;
  fiveHour: QuotaWindowReading | null;
  weekly: QuotaWindowReading | null;
  monthly: QuotaWindowReading | null;
  error: string | null;
}

function exhaustedValue(thresholds: SundayThresholds): number {
  const value = asNumber((thresholds.gates.stop as { exhausted?: number }).exhausted);
  return value === null ? EXHAUSTED_PERCENT : Math.min(value, EXHAUSTED_PERCENT);
}

/**
 * Classifies one unit exactly per the design: stop for any provider,
 * reserve only for the reserve provider, high/ready otherwise, unreadable
 * when the reading is missing or a 0% window has no reset time.
 */
export function evaluateQuotaUnit(unit: RawUnit, thresholds: SundayThresholds): QuotaUnitSnapshot {
  const windows = [unit.fiveHour, unit.weekly, unit.monthly].filter(
    (window): window is QuotaWindowReading => window !== null,
  );
  const base = {
    provider: unit.provider,
    pool: unit.pool,
    fiveHour: unit.fiveHour,
    weekly: unit.weekly,
    monthly: unit.monthly,
  };
  if (unit.error || windows.length === 0) {
    return { ...base, status: 'unreadable', critical: false, workerBlockedByReserve: false };
  }
  // The mandatory stop gate runs on every usable window first: a known
  // exhausted window must stop all use even if another window looks unknown.
  const stop = thresholds.gates.stop;
  const exhausted = exhaustedValue(thresholds);
  const atStop =
    (unit.fiveHour !== null && unit.fiveHour.usedPercent >= stop.fiveHour) ||
    (unit.weekly !== null && unit.weekly.usedPercent >= stop.weekly) ||
    (unit.monthly !== null && unit.monthly.usedPercent >= stop.monthly) ||
    windows.some((window) => window.usedPercent >= exhausted) ||
    windows.some((window) => window.usedPercent >= EXHAUSTED_PERCENT);
  if (atStop) {
    return { ...base, status: 'stop', critical: true, workerBlockedByReserve: false };
  }
  // Only after the stop gate: a 0% window without a reset time is an unknown
  // reading, not a real 0%.
  const suspiciousZero =
    thresholds.zeroPercentWithoutResetIsUnknown &&
    windows.some((window) => window.usedPercent === 0 && window.resetsAt === null);
  if (suspiciousZero) {
    return { ...base, status: 'unreadable', critical: false, workerBlockedByReserve: false };
  }
  const reserve = thresholds.gates.reserve;
  const atReserve =
    unit.provider === thresholds.reserveProvider &&
    ((unit.fiveHour !== null && unit.fiveHour.usedPercent >= reserve.fiveHour) ||
      (unit.weekly !== null && unit.weekly.usedPercent >= reserve.weekly));
  if (atReserve) {
    return { ...base, status: 'reserve', critical: false, workerBlockedByReserve: true };
  }
  const high = unit.fiveHour !== null && unit.fiveHour.usedPercent >= thresholds.gates.highFiveHour;
  return { ...base, status: high ? 'high' : 'ready', critical: false, workerBlockedByReserve: false };
}

function supportedProvider(value: unknown): QuotaProvider | null {
  const key = asString(value);
  if (key === 'opencodeGo' || key === 'opencode-go') return 'opencodeGo';
  return key === 'claude' || key === 'codex' || key === 'antigravity' ? key : null;
}

interface LatestFile {
  units: RawUnit[];
  runAt: number | null;
}

function parseLatestFile(payload: unknown, thresholds: SundayThresholds): LatestFile | null {
  const record = asRecord(payload);
  if (!record) return null;
  const providers = Array.isArray(record.providers) ? record.providers : [];
  const units: RawUnit[] = [];
  for (const rawProvider of providers) {
    const provider = asRecord(rawProvider);
    if (!provider) continue;
    const providerId = supportedProvider(provider.key ?? provider.provider);
    if (!providerId) continue;
    const errorText = asString(provider.errorRaw);
    if (providerId === 'antigravity') {
      const rawUnits = Array.isArray(provider.units) ? provider.units : [];
      const named = rawUnits
        .map((rawUnit) => asRecord(rawUnit))
        .filter((unit): unit is Record<string, unknown> => unit !== null);
      if (named.length > 0) {
        for (const unit of named) {
          const windows = asRecord(unit.windows) ?? {};
          units.push({
            provider: providerId,
            pool: asString(unit.pool) || null,
            fiveHour: toWindow(windows.fiveHour),
            weekly: toWindow(windows.weekly),
            monthly: toWindow(windows.monthly),
            error: errorText || null,
          });
        }
      } else {
        // Older readings only carry `buckets`; group them by the pool mapping.
        const buckets = Array.isArray(provider.buckets) ? provider.buckets : [];
        for (const [pool, groupName] of Object.entries(thresholds?.antigravityPools ?? {})) {
          let fiveHour: QuotaWindowReading | null = null;
          let weekly: QuotaWindowReading | null = null;
          for (const rawBucket of buckets) {
            const bucket = asRecord(rawBucket);
            if (!bucket || asString(bucket.group) !== groupName) continue;
            const window = toWindow(bucket);
            if (!window) continue;
            if (window.windowMinutes >= 28 * 24 * 60) continue;
            if (window.windowMinutes >= 24 * 60) weekly = weekly ?? window;
            else fiveHour = fiveHour ?? window;
          }
          units.push({ provider: providerId, pool, fiveHour, weekly, monthly: null, error: errorText || null });
        }
      }
      continue;
    }
    const rawUnits = Array.isArray(provider.units) ? provider.units : [];
    const firstUnit = rawUnits.length > 0 ? asRecord(rawUnits[0]) : null;
    const windows = asRecord(firstUnit?.windows) ?? asRecord(provider.windows) ?? {};
    units.push({
      provider: providerId,
      pool: null,
      fiveHour: toWindow(windows.fiveHour),
      weekly: toWindow(windows.weekly),
      monthly: toWindow(windows.monthly),
      error: errorText || null,
    });
  }
  const runAtRaw = asString(record.runAtUtc);
  const runAt = runAtRaw ? Date.parse(runAtRaw) : NaN;
  return { units, runAt: Number.isFinite(runAt) ? runAt : null };
}

function isStale(runAt: number | null, thresholds: SundayThresholds, nowMs: number): boolean {
  if (runAt === null) return true;
  const ageMinutes = (nowMs - runAt) / 60_000;
  return !Number.isFinite(ageMinutes) || ageMinutes < 0 || ageMinutes > thresholds.maxCacheAgeMinutes;
}

async function readLatestFile(
  settings: Settings,
  pathValidator: (path: string) => string,
  thresholds: SundayThresholds,
): Promise<LatestFile | null> {
  try {
    const file = pathValidator(settings.sundayLatestReadingPath);
    return parseLatestFile(JSON.parse(await fs.readFile(file, 'utf8')), thresholds);
  } catch {
    return null;
  }
}

async function readCliUnits(
  options: QuotaOptions,
  thresholds: SundayThresholds,
  nowMs: number,
): Promise<CliQuotaUnit[] | null> {
  if (!options.forceRefresh && cliQuotaCache && nowMs - cliQuotaCache.at < CLI_QUOTA_CACHE_MS) {
    return cliQuotaCache.units;
  }
  try {
    const runner = options.cliRunner ?? defaultCliRunner;
    const units = await listAccountQuota(runner, { antigravityPools: thresholds.antigravityPools });
    cliQuotaCache = { at: nowMs, units };
    return units;
  } catch {
    return null;
  }
}

function cliUnitsToRaw(units: CliQuotaUnit[]): RawUnit[] {
  const result: RawUnit[] = [];
  for (const unit of units) {
    const provider = supportedProvider(unit.provider);
    if (!provider) continue;
    result.push({
      provider,
      pool: unit.pool,
      fiveHour: unit.fiveHour,
      weekly: unit.weekly,
      monthly: unit.monthly,
      error: unit.error,
    });
  }
  return result;
}

function sortUnits(units: RawUnit[]): RawUnit[] {
  const order: QuotaProvider[] = ['claude', 'codex', 'opencodeGo', 'antigravity'];
  return units.slice().sort((a, b) => {
    const providerDelta = order.indexOf(a.provider) - order.indexOf(b.provider);
    if (providerDelta !== 0) return providerDelta;
    return (a.pool ?? '').localeCompare(b.pool ?? '');
  });
}

/**
 * Returns the quota snapshot for the UI and Auto-pick. Reads Sunday's files
 * first; falls back to `orca account list --json` when the reading is stale
 * or missing; never invents threshold numbers.
 */
export async function getQuotaSnapshot(settings: Settings, options: QuotaOptions = {}): Promise<QuotaSnapshot> {
  const nowMs = Date.now();
  const fetchedAt = new Date(nowMs).toISOString();
  const pathValidator = options.pathValidator ?? defaultPathValidator;
  // Thresholds must come from the standalone Sunday file; the embedded copy
  // inside latest.json is not used (see docs/design 03 §3.5 W2 step 4).
  const thresholds = loadSundayThresholds(settings, pathValidator);

  if (!thresholds) {
    return {
      source: 'unavailable',
      fetchedAt,
      stale: false,
      thresholdsLoaded: false,
      thresholds: null,
      error: 'อ่านไฟล์เกณฑ์โควตาของซันเดย์ไม่ได้ — Auto-pick จะคงลำดับที่ตั้งไว้เดิม',
      units: [],
    };
  }

  const latest = await readLatestFile(settings, pathValidator, thresholds);
  const stale = latest === null || isStale(latest.runAt, thresholds, nowMs);
  if (latest && !stale && latest.units.length > 0) {
    return {
      source: 'sunday-file',
      fetchedAt,
      stale: false,
      thresholdsLoaded: true,
      thresholds,
      units: sortUnits(latest.units).map((unit) => evaluateQuotaUnit(unit, thresholds)),
    };
  }

  const cliUnits = await readCliUnits(options, thresholds, nowMs);
  if (cliUnits && cliUnits.length > 0) {
    return {
      source: 'orca-cli',
      fetchedAt,
      stale: false,
      thresholdsLoaded: true,
      thresholds,
      units: sortUnits(cliUnitsToRaw(cliUnits)).map((unit) => evaluateQuotaUnit(unit, thresholds)),
    };
  }

  // A stale reading that the CLI cannot replace is not usable: report
  // `unavailable` so Auto-pick keeps the owner's order.
  return {
    source: 'unavailable',
    fetchedAt,
    stale: true,
    thresholdsLoaded: true,
    thresholds,
    error: 'ผลอ่านโควตาของซันเดย์เก่าเกินกำหนด และเรียก orca account list ไม่สำเร็จ — Auto-pick จะคงลำดับเดิม',
    units: [],
  };
}

