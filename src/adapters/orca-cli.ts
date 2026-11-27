// W2 · Orca CLI adapter.
// Read-only access to the Orca CLI through `execFile` only (never a shell
// string). Used by `departments.ts` (bot list) and `quota.ts` (account quota
// fallback). No machine-specific command path is embedded here: the CLI is
// resolved from PATH by the operating system.

import { execFile } from 'node:child_process';

export interface CliRunOptions {
  /** Hard timeout per command. */
  timeoutMs?: number;
  /**
   * Start a long-running command without waiting for it to finish.
   * The returned `pid` can be used to stop the process later.
   */
  background?: boolean;
}

export interface CliRunResult {
  stdout: string;
  stderr: string;
  /** Present only when `background: true`. */
  pid?: number;
  /** Stops a background command (present only when `background: true`). */
  stop?: () => void;
}

/** Every adapter accepts an injectable runner so tests never spawn processes. */
export type CliRunner = (file: string, args: string[], options?: CliRunOptions) => Promise<CliRunResult>;

export const CLI_TIMEOUT_MS = 10_000;
const CLI_MAX_BUFFER = 4 * 1024 * 1024;

export const defaultCliRunner: CliRunner = (file, args, options = {}) =>
  new Promise<CliRunResult>((resolve, reject) => {
    if (options.background) {
      const child = execFile(file, args, { windowsHide: true, encoding: 'utf8' });
      // A background door is allowed to fail later; never crash the server.
      child.on('error', () => undefined);
      child.unref();
      resolve({ stdout: '', stderr: '', pid: child.pid, stop: () => child.kill() });
      return;
    }
    execFile(
      file,
      args,
      { timeout: options.timeoutMs ?? CLI_TIMEOUT_MS, windowsHide: true, encoding: 'utf8', maxBuffer: CLI_MAX_BUFFER },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stdout: stdout ?? '', stderr: stderr ?? '' }));
          return;
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });

/** Strict JSON parse of CLI stdout; returns `null` instead of throwing. */
export function parseCliJson(stdout: string): unknown {
  const text = stdout.replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export interface DiscoveredBot {
  id: string;
  name: string;
  agent: string;
  paused: boolean;
  specialty?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Normalizes the payload of `orca bot list --json`.
 * The CLI wraps its result in `{ ok, result: { bots } }`; older/newer builds
 * may answer `{ bots: [...] }` or a bare array, so all three are accepted.
 */
export function parseBotList(payload: unknown): DiscoveredBot[] {
  const root = asRecord(payload);
  const result = root ? asRecord(root.result) : null;
  const raw = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.bots)
      ? (root?.bots as unknown[])
      : Array.isArray(result?.bots)
        ? (result?.bots as unknown[])
        : [];
  const bots: DiscoveredBot[] = [];
  for (const entry of raw) {
    const bot = asRecord(entry);
    const name = bot ? asString(bot.name).trim() : '';
    if (!bot || !name) continue;
    bots.push({
      id: asString(bot.id) || name.toLocaleLowerCase(),
      name,
      agent: asString(bot.agent),
      paused: bot.paused === true,
      ...(asString(bot.specialty) ? { specialty: asString(bot.specialty) } : {}),
    });
  }
  return bots;
}

/** Runs `orca bot list --json` and returns the normalized bot list. */
export async function listBots(runner: CliRunner = defaultCliRunner): Promise<DiscoveredBot[]> {
  const { stdout } = await runner('orca', ['bot', 'list', '--json'], { timeoutMs: CLI_TIMEOUT_MS });
  return parseBotList(parseCliJson(stdout));
}

export interface CliQuotaWindow {
  usedPercent: number;
  resetsAt: number | null;
  windowMinutes: number;
}

export interface CliQuotaUnit {
  provider: string;
  pool: string | null;
  fiveHour: CliQuotaWindow | null;
  weekly: CliQuotaWindow | null;
  monthly: CliQuotaWindow | null;
  /** Raw CLI status/error are surfaced so `quota.ts` can mark unreadable units. */
  error: string | null;
}

function toNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toWindow(value: unknown): CliQuotaWindow | null {
  const record = asRecord(value);
  if (!record) return null;
  const usedPercent = toNumberOrNull(record.usedPercent);
  if (usedPercent === null) return null;
  const resetsAt = toNumberOrNull(record.resetsAt);
  const windowMinutes = toNumberOrNull(record.windowMinutes) ?? 0;
  return { usedPercent, resetsAt: resetsAt && resetsAt > 0 ? resetsAt : null, windowMinutes };
}

/** Maps a bucket's window length onto fiveHour/weekly/monthly. */
function bucketKind(windowMinutes: number): 'monthly' | 'weekly' | 'fiveHour' {
  if (windowMinutes >= 28 * 24 * 60) return 'monthly';
  if (windowMinutes >= 24 * 60) return 'weekly';
  return 'fiveHour';
}

export interface ParseAccountQuotaOptions {
  /** pool id -> CLI bucket group name (from `thresholds.antigravityPools`). */
  antigravityPools?: Record<string, string>;
}

/**
 * Normalizes the `rateLimits` payload of `orca account list --json`.
 * Only the four providers the console supports are returned; account e-mails
 * and every other identity field are ignored on purpose.
 */
export function parseAccountQuota(payload: unknown, options: ParseAccountQuotaOptions = {}): CliQuotaUnit[] {
  const root = asRecord(payload);
  const result = asRecord(root?.result);
  const rateLimits = asRecord(result?.rateLimits);
  if (!rateLimits) return [];
  const units: CliQuotaUnit[] = [];
  const simple: Array<[string, string]> = [
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['opencodeGo', 'opencodeGo'],
  ];
  for (const [key, provider] of simple) {
    const entry = asRecord(rateLimits[key]);
    if (!entry) continue;
    const errorText =
      asString(entry.error) || (asString(entry.status) && asString(entry.status) !== 'ok' ? asString(entry.status) : '');
    units.push({
      provider,
      pool: null,
      fiveHour: toWindow(entry.session),
      weekly: toWindow(entry.weekly),
      monthly: toWindow(entry.monthly),
      error: errorText || null,
    });
  }
  const antigravity = asRecord(rateLimits.antigravity);
  if (antigravity) {
    const pools = options.antigravityPools ?? {};
    const buckets = Array.isArray(antigravity.buckets) ? antigravity.buckets : [];
    const errorText =
      asString(antigravity.error) || (asString(antigravity.status) && asString(antigravity.status) !== 'ok' ? asString(antigravity.status) : '');
    for (const [pool, groupName] of Object.entries(pools)) {
      let fiveHour: CliQuotaWindow | null = null;
      let weekly: CliQuotaWindow | null = null;
      let monthly: CliQuotaWindow | null = null;
      for (const rawBucket of buckets) {
        const bucket = asRecord(rawBucket);
        if (!bucket || asString(bucket.group) !== groupName) continue;
        const window = toWindow(bucket);
        if (!window) continue;
        const kind = bucketKind(window.windowMinutes);
        if (kind === 'monthly') monthly = monthly ?? window;
        else if (kind === 'weekly') weekly = weekly ?? window;
        else fiveHour = fiveHour ?? window;
      }
      units.push({ provider: 'antigravity', pool, fiveHour, weekly, monthly, error: errorText || null });
    }
  }
  return units;
}

/** Runs `orca account list --json` and returns normalized quota units. */
export async function listAccountQuota(
  runner: CliRunner = defaultCliRunner,
  options: ParseAccountQuotaOptions = {},
): Promise<CliQuotaUnit[]> {
  const { stdout } = await runner('orca', ['account', 'list', '--json'], { timeoutMs: CLI_TIMEOUT_MS });
  return parseAccountQuota(parseCliJson(stdout), options);
}
