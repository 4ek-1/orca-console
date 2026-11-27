// W2 · Auto-pick ordering.
// A pure function that orders the owner's choices by quota, using only the
// thresholds read from Sunday's file (`quota.thresholds`). No threshold number
// is hardcoded here: reserveProvider / reserve / stop / high all come from the
// snapshot. When thresholds or a fresh reading are unavailable the owner's
// order is returned untouched.

import type { BlockedRule, Choice, SundayThresholds } from '../types';
import type { QuotaProvider, QuotaSnapshot, QuotaUnitSnapshot } from './quota';

export interface AutoPickResult {
  ordered: Choice[];
  eligibleCount: number;
  ineligibleItems: Array<{ choice: Choice; status: 'reserve' | 'stop' | 'blocked'; reason: string }>;
  changed: boolean;
  reasons: string[];
  /**
   * Thresholds used for ordering (architecture §1.4.2 step 6). Added
   * additively: §3.4.2 lists five fields, this is a sixth read-only field.
   */
  thresholdsUsed: SundayThresholds | null;
}

export interface ReorderOptions {
  coordinatorProvider?: string;
  blockedRules: BlockedRule[];
}

type Tier = 1 | 2 | 3 | 4;

interface RankedChoice {
  choice: Choice;
  index: number;
  tier: Tier;
  urgency: number;
  ineligible?: { status: 'reserve' | 'stop' | 'blocked'; reason: string };
}

/** Windows with less remaining than this are not considered "close to reset". */
const MIN_BURN_REMAINING_PERCENT = 20;
/** Urgencies closer than this keep the owner's original order. */
const URGENCY_TOLERANCE = 1;
const MIN_HOURS_TO_RESET = 0.25;

function ruleMatches(rule: BlockedRule, choice: Choice): boolean {
  const wildcard = (value: string | undefined): boolean => !value || value === '*';
  if (!wildcard(rule.provider) && rule.provider !== choice.provider) return false;
  if (!wildcard(rule.model) && rule.model !== choice.model) return false;
  if (!wildcard(rule.effort) && rule.effort !== choice.effort) return false;
  return true;
}

function poolForChoice(choice: Choice): string | null {
  if (choice.provider !== 'antigravity') return null;
  const model = choice.model.toLocaleLowerCase();
  if (model.startsWith('gemini')) return 'flash';
  if (model.startsWith('claude') || model.startsWith('gpt')) return 'argon';
  return null;
}

function findUnit(quota: QuotaSnapshot, choice: Choice): QuotaUnitSnapshot | null {
  const providers: QuotaProvider[] = ['claude', 'codex', 'opencodeGo', 'antigravity'];
  if (!providers.includes(choice.provider as QuotaProvider)) return null;
  const pool = poolForChoice(choice);
  return (
    quota.units.find(
      (unit) => unit.provider === choice.provider && (unit.provider === 'antigravity' ? unit.pool === pool : true),
    ) ?? null
  );
}

function burnUrgency(unit: QuotaUnitSnapshot, nowMs: number): number {
  let best = 0;
  for (const window of [unit.fiveHour, unit.weekly, unit.monthly]) {
    if (!window || window.resetsAt === null || window.resetsAt <= nowMs) continue;
    const remaining = 100 - window.usedPercent;
    if (remaining < MIN_BURN_REMAINING_PERCENT) continue;
    const hoursToReset = Math.max(MIN_HOURS_TO_RESET, (window.resetsAt - nowMs) / 3_600_000);
    best = Math.max(best, remaining / hoursToReset);
  }
  return best;
}

function quotaReason(unit: QuotaUnitSnapshot, thresholds: NonNullable<QuotaSnapshot['thresholds']>): string {
  const label = unit.pool ? `${unit.provider} (${unit.pool})` : unit.provider;
  if (unit.status === 'stop') {
    return `ค่าย ${label} ถึงเกณฑ์หยุดแล้ว (รอรีเซ็ต) — ห้ามใช้ทุกคน`;
  }
  return (
    `ค่าย ${label} ถึงเกณฑ์สำรองผู้ประสาน ` +
    `(5 ชม. ${thresholds.gates.reserve.fiveHour}% / สัปดาห์ ${thresholds.gates.reserve.weekly}%) ` +
    '— คนทำและคนตรวจห้ามใช้ แต่ผู้ประสานยังทำงานต่อได้'
  );
}

/**
 * Orders choices by quota readiness. Tier order is fixed:
 * 1 ready/high non-coordinator providers, 2 coordinator provider below the
 * reserve gate, 3 unreadable readings (owner order), 4 ineligible.
 */
export function reorderByQuota(choices: Choice[], quota: QuotaSnapshot, opts: ReorderOptions): AutoPickResult {
  const unchanged = (reasons: string[]): AutoPickResult => ({
    ordered: choices.slice(),
    eligibleCount: choices.length,
    ineligibleItems: [],
    changed: false,
    reasons,
    thresholdsUsed: quota.thresholds ?? null,
  });

  if (!quota.thresholdsLoaded || quota.source === 'unavailable' || quota.thresholds === null) {
    return unchanged([quota.error ?? 'อ่านไฟล์เกณฑ์โควตาของซันเดย์ไม่ได้ — Auto-pick จะคงลำดับที่ตั้งไว้เดิม']);
  }
  if (quota.stale) {
    return unchanged(['ข้อมูลโควตาล่าสุดเก่าหรือใช้ไม่ได้ — Auto-pick จะคงลำดับที่ตั้งไว้เดิม']);
  }

  const thresholds = quota.thresholds;
  const reserveProvider = thresholds.reserveProvider || opts.coordinatorProvider || '';
  const nowMs = Date.now();
  const reasons: string[] = [];

  const ranked: RankedChoice[] = choices.map((choice, index) => {
    const blockedRule = opts.blockedRules.find((rule) => ruleMatches(rule, choice));
    if (blockedRule) {
      const reason = blockedRule.reason?.trim()
        ? `อยู่ในรายการห้ามใช้: ${blockedRule.reason.trim()}`
        : 'อยู่ในรายการห้ามใช้ของเจ้าของ';
      return { choice, index, tier: 4, urgency: 0, ineligible: { status: 'blocked', reason } };
    }
    const unit = findUnit(quota, choice);
    if (!unit || unit.status === 'unreadable') {
      return { choice, index, tier: 3, urgency: 0 };
    }
    if (unit.status === 'stop') {
      return { choice, index, tier: 4, urgency: 0, ineligible: { status: 'stop', reason: quotaReason(unit, thresholds) } };
    }
    if (unit.status === 'reserve' || (unit.workerBlockedByReserve && choice.provider === reserveProvider)) {
      return { choice, index, tier: 4, urgency: 0, ineligible: { status: 'reserve', reason: quotaReason(unit, thresholds) } };
    }
    const tier: Tier = choice.provider === reserveProvider ? 2 : 1;
    return { choice, index, tier, urgency: burnUrgency(unit, nowMs) };
  });

  const compare = (a: RankedChoice, b: RankedChoice): number => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier !== 1) return a.index - b.index;
    // Tier 1: "close to reset but plenty left" first; ties keep owner order.
    if (a.choice.provider === b.choice.provider) return a.index - b.index;
    if (Math.abs(a.urgency - b.urgency) < URGENCY_TOLERANCE) return a.index - b.index;
    return b.urgency - a.urgency;
  };

  const orderedRanked = ranked.slice().sort(compare);
  const ineligibleItems = orderedRanked
    .filter((entry) => entry.ineligible)
    .map((entry) => ({ choice: entry.choice, ...entry.ineligible! }));
  for (const item of ineligibleItems) {
    if (!reasons.includes(item.reason)) reasons.push(item.reason);
  }

  const ordered = orderedRanked.map((entry) => entry.choice);
  const changed = ordered.some((choice, index) => choice !== choices[index]);
  if (changed) {
    reasons.push('Auto-pick จัดลำดับใหม่ตามโควตาที่อ่านจากไฟล์ของซันเดย์');
  }
  return {
    ordered,
    eligibleCount: choices.length - ineligibleItems.length,
    ineligibleItems,
    changed,
    reasons,
    thresholdsUsed: thresholds,
  };
}
