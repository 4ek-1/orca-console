// W3 · Authentication rate limiting, progressive delay and temporary lockout.
//
// The owner decision (28 Nov) replaces the earlier lockout tiers: five failed
// attempts inside ten minutes lock that client key for fifteen minutes. The
// progressive delays on attempts 3 and 4 and the global remote bucket from
// docs/design/01-architecture.md §1.1.1 item 5 are kept as designed.

export interface RateLimitCheck {
  allowed: boolean;
  delayMs: number; // 0, 1000, 3000 (progressive delay)
  retryAfterSec: number; // > 0 when temporarily locked (429)
  scope?: 'ip' | 'global-remote';
}

export interface AuthRateLimiter {
  check(clientKey: string, isRemote: boolean, nowMs?: number): RateLimitCheck;
  recordFailure(clientKey: string, isRemote: boolean, nowMs?: number): RateLimitCheck;
  recordSuccess(clientKey: string): void;
}

/** Failures are counted inside this sliding window. */
export const RATE_LIMIT_FAILURE_WINDOW_MS = 10 * 60 * 1000;
/** The 5th failure inside the window triggers the lockout. */
export const RATE_LIMIT_MAX_FAILURES = 5;
/** Owner decision: a temporary lockout lasts 15 minutes. */
export const RATE_LIMIT_LOCKOUT_MS = 15 * 60 * 1000;
/** Progressive delay applied to the 3rd / 4th failed attempt. */
export const PROGRESSIVE_DELAY_MS = [0, 0, 0, 1000, 3000] as const;

/** All non-loopback failures share this bucket to blunt distributed guessing. */
export const GLOBAL_REMOTE_WINDOW_MS = 10 * 60 * 1000;
export const GLOBAL_REMOTE_MAX_FAILURES = 15;
export const GLOBAL_REMOTE_LOCKOUT_MS = 10 * 60 * 1000;

interface KeyState {
  failures: number[];
  lockedUntil: number;
}

const ALLOWED: RateLimitCheck = { allowed: true, delayMs: 0, retryAfterSec: 0 };

function retryAfterSeconds(untilMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
}

function prune(failures: number[], nowMs: number, windowMs: number): number[] {
  return failures.filter((at) => nowMs - at < windowMs && at <= nowMs);
}

function progressiveDelay(failureCount: number): number {
  return PROGRESSIVE_DELAY_MS[failureCount] ?? 0;
}

/**
 * In-memory limiter shared by `POST /api/login` and `POST /api/pairing/redeem`.
 * Every method accepts an injectable `nowMs` so tests never wait real time.
 */
export class InMemoryAuthRateLimiter implements AuthRateLimiter {
  private readonly keys = new Map<string, KeyState>();
  private globalRemoteFailures: number[] = [];
  private globalRemoteLockedUntil = 0;

  check(clientKey: string, isRemote: boolean, nowMs: number = Date.now()): RateLimitCheck {
    this.pruneKeys(nowMs);
    if (isRemote && this.globalRemoteLockedUntil > nowMs) {
      return {
        allowed: false,
        delayMs: 0,
        retryAfterSec: retryAfterSeconds(this.globalRemoteLockedUntil, nowMs),
        scope: 'global-remote',
      };
    }
    const state = this.keys.get(clientKey);
    if (state && state.lockedUntil > nowMs) {
      return {
        allowed: false,
        delayMs: 0,
        retryAfterSec: retryAfterSeconds(state.lockedUntil, nowMs),
        scope: 'ip',
      };
    }
    return { ...ALLOWED };
  }

  /** Drop keys whose lockout expired and whose failure window is empty. */
  private pruneKeys(nowMs: number): void {
    for (const [key, state] of this.keys) {
      state.failures = prune(state.failures, nowMs, RATE_LIMIT_FAILURE_WINDOW_MS);
      if (state.lockedUntil <= nowMs && state.failures.length === 0) {
        this.keys.delete(key);
      }
    }
  }

  recordFailure(clientKey: string, isRemote: boolean, nowMs: number = Date.now()): RateLimitCheck {
    this.pruneKeys(nowMs);
    const state = this.keys.get(clientKey) ?? { failures: [], lockedUntil: 0 };
    state.failures = prune(state.failures, nowMs, RATE_LIMIT_FAILURE_WINDOW_MS);
    state.failures.push(nowMs);

    let result: RateLimitCheck;
    if (state.failures.length >= RATE_LIMIT_MAX_FAILURES) {
      state.lockedUntil = nowMs + RATE_LIMIT_LOCKOUT_MS;
      state.failures = [];
      result = {
        allowed: false,
        delayMs: 0,
        retryAfterSec: retryAfterSeconds(state.lockedUntil, nowMs),
        scope: 'ip',
      };
    } else {
      result = {
        allowed: true,
        delayMs: progressiveDelay(state.failures.length),
        retryAfterSec: 0,
      };
    }
    this.keys.set(clientKey, state);

    if (isRemote) {
      this.globalRemoteFailures = prune(this.globalRemoteFailures, nowMs, GLOBAL_REMOTE_WINDOW_MS);
      this.globalRemoteFailures.push(nowMs);
      if (this.globalRemoteFailures.length >= GLOBAL_REMOTE_MAX_FAILURES) {
        this.globalRemoteFailures = [];
        this.globalRemoteLockedUntil = nowMs + GLOBAL_REMOTE_LOCKOUT_MS;
        if (result.allowed) {
          result = {
            allowed: false,
            delayMs: 0,
            retryAfterSec: retryAfterSeconds(this.globalRemoteLockedUntil, nowMs),
            scope: 'global-remote',
          };
        }
      }
    }
    return result;
  }

  recordSuccess(clientKey: string): void {
    this.keys.delete(clientKey);
  }
}
