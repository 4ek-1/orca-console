import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BlockedRule, Choice, RemoteAccessSettings, Settings } from '../types';
import { defaultCliRunner, parseBotList, type CliRunOptions, type CliRunner, type CliRunResult } from './orca-cli';
import {
  emptyDepartmentsConfig,
  loadDepartmentsConfig,
  saveDepartmentsConfig,
  syncDepartments,
  type SundayDepartmentsFile,
} from './departments';
import { getQuotaSnapshot, loadSundayThresholds, resetQuotaCliCache, type QuotaSnapshot } from './quota';
import { reorderByQuota } from './autopick';
import {
  applyRemoteAccessMode,
  CLOUDFLARE_READY_PATTERN,
  getRemoteAccessStatus,
  parseTailscaleServeConfig,
  resetRemoteAccessState,
  type DoorObservation,
  type RunOutcome,
} from './remote-access';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
beforeEach(() => {
  resetQuotaCliCache();
  resetRemoteAccessState();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'orca-console-w2-'));
  dirs.push(dir);
  return dir;
}

function remoteAccess(overrides: Partial<RemoteAccessSettings> = {}): RemoteAccessSettings {
  return {
    mode: 'off',
    preferredMode: 'tailscale-funnel',
    tailscaleFunnel: { url: '' },
    tailscaleServe: { url: '' },
    cloudflareTunnel: { configured: false, hostname: '', tunnelName: '', accessConfigured: false },
    ...overrides,
  };
}

function settingsFor(dir: string, overrides: Partial<Settings> = {}): Settings {
  return {
    schemaVersion: 2,
    optionsPath: path.join(dir, 'sunday', 'departments.json'),
    sundayThresholdsPath: path.join(dir, 'sunday', 'thresholds.json'),
    sundayLatestReadingPath: path.join(dir, 'sunday', 'readings', 'latest.json'),
    coordinatorProvider: 'claude',
    auth: { requirePasswordOnPc: true },
    server: { port: 3000, bindHost: '127.0.0.1' },
    remoteAccess: remoteAccess(),
    desktop: { autoStart: true, minimizeToTray: true, autoCheckUpdates: true },
    globalBlocked: [],
    ...overrides,
  };
}

interface ThresholdsOverride {
  reserveFiveHour?: number;
  reserveWeekly?: number;
  stopFiveHour?: number;
  stopWeekly?: number;
  stopMonthly?: number;
  highFiveHour?: number;
  maxCacheAgeMinutes?: number;
  reserveProvider?: string;
}

function thresholdsPayload(overrides: ThresholdsOverride = {}) {
  return {
    version: 2,
    reserveProvider: overrides.reserveProvider ?? 'claude',
    gates: {
      stop: {
        fiveHour: overrides.stopFiveHour ?? 90,
        weekly: overrides.stopWeekly ?? 95,
        monthly: overrides.stopMonthly ?? 98,
        exhausted: 100,
      },
      reserve: { fiveHour: overrides.reserveFiveHour ?? 65, weekly: overrides.reserveWeekly ?? 75 },
      highFiveHour: overrides.highFiveHour ?? 50,
    },
    maxCacheAgeMinutes: overrides.maxCacheAgeMinutes ?? 15,
    antigravityPools: { flash: 'Gemini Models', argon: 'Claude and GPT models' },
    zeroPercentWithoutResetIsUnknown: true,
  };
}

async function writeThresholds(dir: string, overrides: ThresholdsOverride = {}) {
  await mkdir(path.join(dir, 'sunday'), { recursive: true });
  await writeFile(path.join(dir, 'sunday', 'thresholds.json'), JSON.stringify(thresholdsPayload(overrides), null, 2));
}

interface WindowFixture {
  usedPercent: number;
  windowMinutes?: number;
  /** Minutes until reset; `null` means "no reset time known". */
  resetsInMinutes?: number | null;
}

function windowOf(fixture: WindowFixture | null) {
  if (fixture === null) return null;
  const resetsInMinutes = fixture.resetsInMinutes === undefined ? 120 : fixture.resetsInMinutes;
  return {
    usedPercent: fixture.usedPercent,
    windowMinutes: fixture.windowMinutes ?? 300,
    resetsAt: resetsInMinutes === null ? null : Date.now() + resetsInMinutes * 60_000,
  };
}

interface WindowsFixture {
  fiveHour?: WindowFixture | null;
  weekly?: WindowFixture | null;
  monthly?: WindowFixture | null;
}

function windowsOf(fixture: WindowsFixture) {
  return {
    fiveHour: windowOf(fixture.fiveHour ?? null),
    weekly: windowOf(fixture.weekly ?? null),
    monthly: windowOf(fixture.monthly ?? null),
  };
}

function providerOf(key: string, windows: WindowsFixture, extra: Record<string, unknown> = {}) {
  return { key, windows: windowsOf(windows), ...extra };
}

function antigravityOf(pools: Record<string, WindowsFixture>, extra: Record<string, unknown> = {}) {
  return {
    key: 'antigravity',
    units: Object.entries(pools).map(([pool, windows]) => ({ pool, windows: windowsOf(windows) })),
    ...extra,
  };
}

async function writeLatest(dir: string, providers: unknown[], runAt = new Date().toISOString()) {
  await mkdir(path.join(dir, 'sunday', 'readings'), { recursive: true });
  await writeFile(
    path.join(dir, 'sunday', 'readings', 'latest.json'),
    JSON.stringify({ schema: 'quota-check/1', runAtUtc: runAt, providers }, null, 2),
  );
}

function unitOf(snapshot: QuotaSnapshot, provider: string, pool: string | null = null) {
  const unit = snapshot.units.find((entry) => entry.provider === provider && entry.pool === pool);
  assert.ok(unit, `ไม่พบหน่วยโควตา ${provider}/${pool ?? '-'}`);
  return unit;
}

interface Call {
  file: string;
  args: string[];
  options?: CliRunOptions;
}

type Handler = (file: string, args: string[], options?: CliRunOptions) => CliRunResult | Promise<CliRunResult>;

function mockRunner(handler: Handler): { runner: CliRunner; calls: Call[] } {
  const calls: Call[] = [];
  const runner: CliRunner = async (file, args, options) => {
    calls.push({ file, args, options });
    return handler(file, args, options);
  };
  return { runner, calls };
}

function ok(stdout = ''): CliRunResult {
  return { stdout, stderr: '' };
}

function fail(stderr: string): CliRunResult {
  throw Object.assign(new Error(stderr), { stdout: '', stderr });
}

const choice = (provider: string, model = 'model-a'): Choice => ({ provider, agent: provider, model, effort: 'high' });

/**
 * Tests read quota fixtures from a temp directory, so they inject the allowed
 * path validator explicitly (W3 does the same with W1's guard).
 */
const PASS_THROUGH = (value: string): string => value;

// ---------------------------------------------------------------- departments

test('แผนกใหม่จาก orca bot list ขึ้นเอง และ Tuesday จับคู่ development', () => {
  const payload = {
    id: 'run-1',
    ok: true,
    result: {
      bots: [
        { id: 'bot-1', name: 'Tuesday', agent: 'claude', paused: false },
        { id: 'bot-2', name: 'Thursday', agent: 'codex', paused: false },
      ],
    },
  };
  const bots = parseBotList(payload);
  assert.deepEqual(
    bots.map((bot) => bot.name),
    ['Tuesday', 'Thursday'],
  );
  const sunday: SundayDepartmentsFile = {
    departments: {
      development: {
        label: 'แผนกพัฒนา',
        bot: 'Tuesday',
        selected: { agent: 'claude', model: 'opus', effort: 'high' },
      },
    },
  };
  const first = syncDepartments({ bots, sunday, config: emptyDepartmentsConfig() });
  assert.deepEqual(
    first.departments.map((entry) => entry.key),
    ['development', 'thursday'],
  );
  const development = first.departments[0];
  assert.equal(development.bot, 'Tuesday');
  assert.equal(development.label, 'แผนกพัฒนา');
  assert.equal(development.available, true);
  assert.equal(development.agent, 'claude');
  assert.equal(development.selected?.model, 'opus');
  assert.equal(first.departments[1].source, 'discovered');
  assert.equal(first.departments[1].available, true);
});

test('ค่าซ่อนและแผนกที่เพิ่มเองคงอยู่หลังซิงก์ซ้ำ', () => {
  const bots = parseBotList({
    result: { bots: [{ name: 'Tuesday', agent: 'claude' }, { name: 'Thursday', agent: 'codex' }] },
  });
  const sunday: SundayDepartmentsFile = { departments: { development: { label: 'แผนกพัฒนา', bot: 'Tuesday' } } };
  const config = {
    ...emptyDepartmentsConfig(),
    hidden: ['thursday'],
    overrides: { development: { label: 'แผนกพัฒนาและออกแบบ' } },
    custom: [{ key: 'qa-custom', label: 'แผนกทดสอบพิเศษ' }],
  };
  const first = syncDepartments({ bots, sunday, config });
  const second = syncDepartments({ bots, sunday, config });
  for (const result of [first, second]) {
    assert.deepEqual(
      result.departments.map((entry) => entry.key),
      ['development', 'thursday', 'qa-custom'],
    );
    assert.equal(result.departments[0].label, 'แผนกพัฒนาและออกแบบ');
    assert.equal(result.departments[1].hidden, true);
    assert.equal(result.departments[2].source, 'custom');
    assert.equal(result.departments[2].available, true);
  }
});

test('CLI ล่มแล้วใช้รายชื่อบอทจากแคชพร้อมคำเตือนภาษาไทย', () => {
  const config = {
    ...emptyDepartmentsConfig(),
    discoveredBotsCache: {
      fetchedAt: new Date().toISOString(),
      bots: [{ id: 'bot-9', name: 'Thursday', agent: 'codex', paused: false }],
    },
  };
  const result = syncDepartments({ bots: [], sunday: null, config, botListError: 'timeout' });
  assert.equal(result.usedCache, true);
  assert.deepEqual(
    result.departments.map((entry) => entry.key),
    ['thursday'],
  );
  assert.match(result.warnings.join(' '), /แคช/);
});

test('saveDepartmentsConfig เขียนแบบ atomic และ loadDepartmentsConfig ทนไฟล์เสีย', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'departments-config.json');
  assert.deepEqual(await loadDepartmentsConfig(file), emptyDepartmentsConfig());
  const saved = await saveDepartmentsConfig(file, {
    version: 1,
    hidden: ['friday'],
    overrides: { research: { label: 'ค้นคว้า' } },
    custom: [{ key: '', label: 'แผนกทดสอบ' }],
    discoveredBotsCache: null,
  });
  assert.equal(saved.custom[0].key, 'แผนกทดสอบ');
  const loaded = await loadDepartmentsConfig(file);
  assert.deepEqual(loaded.hidden, ['friday']);
  assert.equal(loaded.overrides.research.label, 'ค้นคว้า');
  await writeFile(file, '{broken');
  assert.deepEqual(await loadDepartmentsConfig(file), emptyDepartmentsConfig());
});

// --------------------------------------------------------------------- quota

test('เกณฑ์โควตาอ่านจาก thresholds.json แบบไดนามิก (ไม่ hardcode)', async () => {
  const dir = await tempDir();
  await writeThresholds(dir, {
    reserveFiveHour: 50,
    reserveWeekly: 60,
    stopFiveHour: 80,
    stopWeekly: 85,
    stopMonthly: 92,
    highFiveHour: 40,
  });
  await writeLatest(dir, [
    providerOf('claude', { fiveHour: { usedPercent: 52 }, weekly: { usedPercent: 58, windowMinutes: 10080 } }),
    providerOf('codex', { fiveHour: { usedPercent: 82 }, weekly: { usedPercent: 10, windowMinutes: 10080 } }),
    providerOf('opencodeGo', { fiveHour: { usedPercent: 10 }, monthly: { usedPercent: 93, windowMinutes: 43200 } }),
    antigravityOf({ flash: { fiveHour: { usedPercent: 10 } } }),
  ]);
  const settings = settingsFor(dir);
  const thresholds = loadSundayThresholds(settings, PASS_THROUGH);
  assert.equal(thresholds?.gates.reserve.fiveHour, 50);
  assert.equal(thresholds?.gates.stop.fiveHour, 80);

  const snapshot = await getQuotaSnapshot(settings, { pathValidator: PASS_THROUGH });
  assert.equal(snapshot.source, 'sunday-file');
  assert.equal(snapshot.thresholdsLoaded, true);
  assert.equal(unitOf(snapshot, 'claude').status, 'reserve');
  assert.equal(unitOf(snapshot, 'codex').status, 'stop');
  assert.equal(unitOf(snapshot, 'opencodeGo').status, 'stop');
  assert.equal(unitOf(snapshot, 'antigravity', 'flash').status, 'ready');

  const choices = [choice('codex'), choice('claude'), choice('antigravity', 'gemini-3-pro')];
  const result = reorderByQuota(choices, snapshot, { coordinatorProvider: 'claude', blockedRules: [] });
  assert.equal(result.ordered[0].provider, 'antigravity');
  assert.equal(result.eligibleCount, 1);
  assert.deepEqual(
    result.ineligibleItems.map((item) => `${item.choice.provider}:${item.status}`).sort(),
    ['claude:reserve', 'codex:stop'],
  );
});

test('ตัวเลขเกณฑ์เดิมไม่ถูกใช้เมื่อไฟล์กำหนดใหม่ (พิสูจน์ว่าไม่ hardcode)', async () => {
  const dir = await tempDir();
  const providers = [
    providerOf('claude', { fiveHour: { usedPercent: 52 }, weekly: { usedPercent: 58, windowMinutes: 10080 } }),
    providerOf('codex', { fiveHour: { usedPercent: 82 } }),
  ];
  await writeThresholds(dir);
  await writeLatest(dir, providers);
  const settings = settingsFor(dir);
  const withDefaultFile = await getQuotaSnapshot(settings, { pathValidator: PASS_THROUGH });
  assert.equal(unitOf(withDefaultFile, 'claude').status, 'high');
  assert.equal(unitOf(withDefaultFile, 'codex').status, 'high');

  await writeThresholds(dir, {
    reserveFiveHour: 50,
    reserveWeekly: 60,
    stopFiveHour: 80,
    stopWeekly: 85,
    stopMonthly: 92,
    highFiveHour: 40,
  });
  const withNewFile = await getQuotaSnapshot(settings, { forceRefresh: true, pathValidator: PASS_THROUGH });
  assert.equal(unitOf(withNewFile, 'claude').status, 'reserve');
  assert.equal(unitOf(withNewFile, 'codex').status, 'stop');

  const result = reorderByQuota([choice('claude'), choice('codex')], withNewFile, {
    coordinatorProvider: 'claude',
    blockedRules: [],
  });
  assert.equal(result.ineligibleItems.length, 2);
});

test('ค่ายผู้ประสานถึงเกณฑ์ reserve ถูกกันออกจาก workers แต่ผู้ประสานทำงานต่อได้', async () => {
  for (const fixtures of [
    { fiveHour: { usedPercent: 65 }, weekly: { usedPercent: 10, windowMinutes: 10080 } },
    { fiveHour: { usedPercent: 6 }, weekly: { usedPercent: 78, windowMinutes: 10080 } },
  ]) {
    resetQuotaCliCache();
    const dir = await tempDir();
    await writeThresholds(dir);
    await writeLatest(dir, [
      providerOf('claude', fixtures),
      providerOf('codex', { fiveHour: { usedPercent: 10 } }),
    ]);
    const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
    const claude = unitOf(snapshot, 'claude');
    assert.equal(claude.status, 'reserve');
    assert.equal(claude.workerBlockedByReserve, true);
    assert.equal(claude.critical, false);

    const result = reorderByQuota([choice('claude'), choice('codex')], snapshot, {
      coordinatorProvider: 'claude',
      blockedRules: [],
    });
    assert.equal(result.ordered[0].provider, 'codex');
    const ineligible = result.ineligibleItems.find((item) => item.choice.provider === 'claude');
    assert.ok(ineligible);
    assert.equal(ineligible.status, 'reserve');
    assert.match(ineligible.reason, /ผู้ประสานยังทำงานต่อได้/);
  }
});

test('ทุกเงื่อนไขหยุด (5 ชม./สัปดาห์/เดือน/100%) ถูกกันออกทุกคน', async () => {
  const cases: Array<{ providers: unknown[]; label: string }> = [
    {
      label: 'fiveHour = 90',
      providers: [providerOf('claude', { fiveHour: { usedPercent: 90 }, weekly: { usedPercent: 1, windowMinutes: 10080 } })],
    },
    {
      label: 'weekly = 95',
      providers: [providerOf('codex', { fiveHour: { usedPercent: 1 }, weekly: { usedPercent: 95, windowMinutes: 10080 } })],
    },
    {
      label: 'monthly = 98',
      providers: [providerOf('opencodeGo', { fiveHour: { usedPercent: 1 }, monthly: { usedPercent: 98, windowMinutes: 43200 } })],
    },
    {
      label: 'window = 100',
      providers: [providerOf('codex', { fiveHour: { usedPercent: 1 }, weekly: { usedPercent: 100, windowMinutes: 10080 } })],
    },
  ];
  for (const testCase of cases) {
    resetQuotaCliCache();
    const dir = await tempDir();
    await writeThresholds(dir);
    await writeLatest(dir, testCase.providers);
    const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
    const unit = snapshot.units.find((entry) => entry.status === 'stop');
    assert.ok(unit, `${testCase.label} ต้องได้สถานะ stop`);
    assert.equal(unit.critical, true);
    const stopChoice = choice(unit.provider);
    const otherChoice = unit.provider === 'claude' ? choice('codex') : choice('claude');
    const result = reorderByQuota([stopChoice, otherChoice], snapshot, {
      coordinatorProvider: 'claude',
      blockedRules: [],
    });
    assert.ok(result.ineligibleItems.some((item) => item.status === 'stop'), `${testCase.label} ต้องถูกกันออก`);
    assert.equal(result.ordered[result.ordered.length - 1].provider, unit.provider);
  }
});

test('monthly: null ไม่ถูกคิดเป็น 0% และไม่ติดเกณฑ์เดือน', async () => {
  const dir = await tempDir();
  await writeThresholds(dir, { stopMonthly: 1 });
  await writeLatest(dir, [
    providerOf('codex', { fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 10, windowMinutes: 10080 }, monthly: null }),
    providerOf('opencodeGo', { fiveHour: { usedPercent: 10 }, monthly: { usedPercent: 5, windowMinutes: 43200 } }),
  ]);
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
  const codex = unitOf(snapshot, 'codex');
  assert.equal(codex.monthly, null);
  assert.equal(codex.status, 'ready');
  assert.equal(unitOf(snapshot, 'opencodeGo').status, 'stop');
});

test('Antigravity แยก 2 pools และ 0% ไร้ resetsAt เป็น unreadable', async () => {
  const dir = await tempDir();
  await writeThresholds(dir);
  await writeLatest(dir, [
    antigravityOf({
      flash: { fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 10, windowMinutes: 10080 } },
      argon: { fiveHour: { usedPercent: 1 }, weekly: { usedPercent: 96, windowMinutes: 10080 } },
    }),
    providerOf('codex', {
      fiveHour: { usedPercent: 0, resetsInMinutes: null },
      weekly: { usedPercent: 10, windowMinutes: 10080 },
    }),
  ]);
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
  assert.equal(unitOf(snapshot, 'antigravity', 'flash').status, 'ready');
  assert.equal(unitOf(snapshot, 'antigravity', 'argon').status, 'stop');
  assert.equal(unitOf(snapshot, 'codex').status, 'unreadable');
});

test('ผลอ่านเก่าเกินกำหนดจะ fallback ไป orca account list พร้อมแคช 60 วิ', async () => {
  const dir = await tempDir();
  await writeThresholds(dir);
  const staleRunAt = new Date(Date.now() - 60 * 60_000).toISOString();
  await writeLatest(
    dir,
    [providerOf('claude', { fiveHour: { usedPercent: 1 } })],
    staleRunAt,
  );
  const { runner, calls } = mockRunner((file, args) => {
    assert.equal(file, 'orca');
    assert.deepEqual(args, ['account', 'list', '--json']);
    return ok(
      JSON.stringify({
        ok: true,
        result: {
          rateLimits: {
            claude: {
              session: { usedPercent: 10, windowMinutes: 300, resetsAt: Date.now() + 60_000 },
              weekly: { usedPercent: 20, windowMinutes: 10080, resetsAt: Date.now() + 60_000 },
              monthly: null,
              status: 'ok',
              error: null,
            },
          },
        },
      }),
    );
  });
  const settings = settingsFor(dir);
  const first = await getQuotaSnapshot(settings, { cliRunner: runner, pathValidator: PASS_THROUGH });
  assert.equal(first.source, 'orca-cli');
  assert.equal(calls.length, 1);
  assert.equal(unitOf(first, 'claude').status, 'ready');

  const second = await getQuotaSnapshot(settings, { cliRunner: runner, pathValidator: PASS_THROUGH });
  assert.equal(calls.length, 1, 'ต้องใช้แคช 60 วิ');
  assert.equal(second.source, 'orca-cli');

  await getQuotaSnapshot(settings, { cliRunner: runner, forceRefresh: true, pathValidator: PASS_THROUGH });
  assert.equal(calls.length, 2, 'forceRefresh ต้องเรียก CLI ใหม่');
});

test('UNC path ถูกปฏิเสธก่อนแตะเครือข่าย และไม่ใช้ตัวเลข hardcode แทน', async () => {
  const dir = await tempDir();
  const { runner, calls } = mockRunner(() => fail('ไม่ควรถูกเรียก'));
  const settings = settingsFor(dir, { sundayThresholdsPath: '\\\\server\\share\\thresholds.json' });
  const validator = (value: string): string => {
    if (value.startsWith('\\\\') || value.startsWith('//')) throw new Error('UNC ไม่ได้รับอนุญาต');
    return value;
  };
  const snapshot = await getQuotaSnapshot(settings, { cliRunner: runner, pathValidator: validator });
  assert.equal(calls.length, 0);
  assert.equal(snapshot.source, 'unavailable');
  assert.equal(snapshot.thresholdsLoaded, false);
  assert.equal(snapshot.thresholds, null);
  assert.deepEqual(snapshot.units, []);
});

test('อ่านไฟล์เกณฑ์ไม่ได้แล้ว Auto-pick คงลำดับเดิม', async () => {
  const dir = await tempDir();
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
  assert.equal(snapshot.thresholdsLoaded, false);
  const choices = [choice('codex'), choice('claude')];
  const result = reorderByQuota(choices, snapshot, { coordinatorProvider: 'claude', blockedRules: [] });
  assert.deepEqual(result.ordered, choices);
  assert.equal(result.changed, false);
  assert.equal(result.eligibleCount, 2);
  assert.equal(result.ineligibleItems.length, 0);
  assert.equal(result.thresholdsUsed, null);
});

test('ไม่ใช้เกณฑ์ฝังใน latest.json เมื่อไม่มีไฟล์ thresholds.json (ตาม §3.5 W2)', async () => {
  const dir = await tempDir();
  // latest.json carries a perfectly valid embedded thresholds copy.
  await mkdir(path.join(dir, 'sunday', 'readings'), { recursive: true });
  await writeFile(
    path.join(dir, 'sunday', 'readings', 'latest.json'),
    JSON.stringify({
      runAtUtc: new Date().toISOString(),
      thresholds: {
        version: 2,
        reserveProvider: 'claude',
        stop: { fiveHour: 90, weekly: 95, monthly: 98, exhausted: 100 },
        reserve: { fiveHour: 65, weekly: 75 },
        highFiveHour: 50,
        maxCacheAgeMinutes: 15,
        antigravityPools: {},
        zeroPercentWithoutResetIsUnknown: true,
      },
      providers: [{ key: 'claude', windows: { fiveHour: { usedPercent: 90, windowMinutes: 300 }, weekly: null, monthly: null } }],
    }),
  );
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
  assert.equal(snapshot.source, 'unavailable');
  assert.equal(snapshot.thresholdsLoaded, false);
  assert.equal(snapshot.thresholds, null);
  const choices = [choice('claude')];
  const result = reorderByQuota(choices, snapshot, { coordinatorProvider: 'claude', blockedRules: [] });
  assert.deepEqual(result.ordered, choices);
  assert.equal(result.changed, false);
});

test('ผลอ่านเก่าและ CLI ใช้ไม่ได้ต้องคืน unavailable ไม่ใช่ข้อมูลเก่า', async () => {
  const dir = await tempDir();
  await writeThresholds(dir);
  await writeLatest(
    dir,
    [providerOf('claude', { fiveHour: { usedPercent: 99 } })],
    new Date(Date.now() - 60 * 60_000).toISOString(),
  );
  const { runner, calls } = mockRunner(() => fail('orca CLI ใช้ไม่ได้'));
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { cliRunner: runner, pathValidator: PASS_THROUGH });
  assert.equal(calls.length, 1);
  assert.equal(snapshot.source, 'unavailable');
  assert.equal(snapshot.stale, true);
  assert.equal(snapshot.thresholdsLoaded, true);
  assert.deepEqual(snapshot.units, []);
  const choices = [choice('claude')];
  const result = reorderByQuota(choices, snapshot, { coordinatorProvider: 'claude', blockedRules: [] });
  assert.deepEqual(result.ordered, choices);
  assert.equal(result.changed, false);
});

test('หน้าต่างที่ถึง 100% ต้อง stop แม้อีกหน้าต่างจะเป็น 0% ไร้ resetsAt', async () => {
  const dir = await tempDir();
  await writeThresholds(dir);
  await writeLatest(dir, [
    providerOf('codex', {
      fiveHour: { usedPercent: 0, resetsInMinutes: null },
      weekly: { usedPercent: 100, windowMinutes: 10080 },
    }),
  ]);
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
  const codex = unitOf(snapshot, 'codex');
  assert.equal(codex.status, 'stop');
  assert.equal(codex.critical, true);
  const result = reorderByQuota([choice('codex')], snapshot, { coordinatorProvider: 'claude', blockedRules: [] });
  assert.equal(result.ineligibleItems[0].status, 'stop');
  assert.equal(result.eligibleCount, 0);
});

test('เส้นทางเริ่มต้นใช้ allowed-root guard (fail closed) เมื่อไม่ส่ง validator', async () => {
  const dir = await tempDir();
  await writeThresholds(dir);
  await writeLatest(dir, [providerOf('claude', { fiveHour: { usedPercent: 10 } })]);
  const { runner, calls } = mockRunner(() => fail('ไม่ควรถูกเรียก'));
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { cliRunner: runner });
  // Temp dirs are outside ~/.orca and DATA_DIR, so the default guard rejects them.
  assert.equal(snapshot.source, 'unavailable');
  assert.equal(snapshot.thresholdsLoaded, false);
  assert.equal(calls.length, 0);
});

test('Auto-pick คืน thresholdsUsed ตามที่ใช้จริง', async () => {
  const dir = await tempDir();
  await writeThresholds(dir, { reserveFiveHour: 50, reserveWeekly: 60 });
  await writeLatest(dir, [providerOf('claude', { fiveHour: { usedPercent: 10 } })]);
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
  const result = reorderByQuota([choice('claude')], snapshot, { coordinatorProvider: 'claude', blockedRules: [] });
  assert.ok(result.thresholdsUsed);
  assert.equal(result.thresholdsUsed?.gates.reserve.fiveHour, 50);
  assert.equal(result.thresholdsUsed, snapshot.thresholds);
});


test('Auto-pick เคารพ globalBlocked และไม่เพิ่มโมเดลนอกรายการ', async () => {
  const dir = await tempDir();
  await writeThresholds(dir);
  await writeLatest(dir, [
    providerOf('claude', { fiveHour: { usedPercent: 10 } }),
    providerOf('codex', { fiveHour: { usedPercent: 10 } }),
    providerOf('opencodeGo', { fiveHour: { usedPercent: 10 } }),
  ]);
  const snapshot = await getQuotaSnapshot(settingsFor(dir), { pathValidator: PASS_THROUGH });
  const blocked: BlockedRule[] = [
    { id: 'blk-1', provider: 'codex', model: '*', effort: '*', reason: 'AI Harness ห้ามใช้' },
  ];
  const choices = [choice('codex', 'gpt-6'), choice('claude', 'opus'), choice('opencodeGo', 'flash')];
  const result = reorderByQuota(choices, snapshot, { coordinatorProvider: 'claude', blockedRules: blocked });
  assert.equal(result.ordered.length, 3);
  assert.deepEqual(
    result.ordered.map((item) => item.provider).sort(),
    ['claude', 'codex', 'opencodeGo'],
  );
  assert.equal(result.ordered[result.ordered.length - 1].provider, 'codex');
  const ineligible = result.ineligibleItems.find((item) => item.choice.provider === 'codex');
  assert.equal(ineligible?.status, 'blocked');
  assert.match(ineligible?.reason ?? '', /ห้ามใช้/);
});

// -------------------------------------------------------------- remote access

interface RemoteAccessMockOptions {
  loggedIn?: boolean;
  cloudflared?: boolean;
  funnelOn?: boolean;
  serveOn?: boolean;
  resetFailure?: 'funnel' | 'serve';
  funnelStartStderr?: string;
  cloudflareStop?: () => void;
}

function remoteAccessRunner(options: RemoteAccessMockOptions = {}) {
  const loggedIn = options.loggedIn !== false;
  const state = { funnel: options.funnelOn !== false, serve: options.serveOn === true };
  const mock = mockRunner((file, args, runOptions) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7\n  tailscale commit: abcdef');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: loggedIn ? 'Running' : 'NeedsLogin', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') {
      return ok(state.serve ? JSON.stringify({ Web: { 'node.tailnet.ts.net:443': { Handlers: {} } } }) : '{}');
    }
    if (key === 'tailscale funnel status --json') {
      if (!state.funnel) return ok('{}');
      return ok(
        JSON.stringify({
          AllowFunnel: { 'node.tailnet.ts.net:443': true },
          TCP: { '443': { HTTPS: true } },
          Web: { 'node.tailnet.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
        }),
      );
    }
    if (key === 'tailscale funnel reset') {
      if (options.resetFailure === 'funnel') return fail('cannot reset funnel');
      state.funnel = false;
      return ok();
    }
    if (key === 'tailscale serve reset') {
      if (options.resetFailure === 'serve') return fail('cannot reset serve');
      state.serve = false;
      return ok();
    }
    if (key === 'tailscale funnel --bg http://127.0.0.1:3000') {
      if (options.funnelStartStderr) return fail(options.funnelStartStderr);
      state.funnel = true;
      state.serve = false;
      return ok();
    }
    if (key === 'tailscale serve --bg http://127.0.0.1:3000') {
      state.serve = true;
      state.funnel = false;
      return ok();
    }
    if (key === 'cloudflared --version') {
      return options.cloudflared === false ? fail('ไม่พบ cloudflared') : ok('cloudflared version 2026.1.0 (built 2026-01-01)');
    }
    if (key.startsWith('cloudflared tunnel run ')) {
      assert.equal(runOptions?.background, true);
      return { stdout: '', stderr: '', pid: 999_999, ready: true, stop: options.cloudflareStop ?? (() => undefined) };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  return { ...mock, state };
}

test('ตรวจสถานะ 4 โหมดพร้อมคำแนะนำภาษาไทยเมื่อยังไม่ตั้งค่า Cloudflare', async () => {
  const dir = await tempDir();
  const { runner } = remoteAccessRunner({ funnelOn: false });
  const status = await getRemoteAccessStatus(settingsFor(dir), runner);
  assert.equal(status.bindHost, '127.0.0.1');
  assert.equal(status.port, 3000);
  assert.equal(status.mode, 'off');
  assert.equal(status.tailscale.installed, true);
  assert.equal(status.tailscale.loggedIn, true);
  assert.equal(status.tailscale.dnsName, 'node.tailnet.ts.net');
  assert.equal(status.tailscale.funnelEnabled, false);
  assert.deepEqual(
    status.options.map((option) => option.mode),
    ['tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel', 'off'],
  );
  const cloudflare = status.options.find((option) => option.mode === 'cloudflare-tunnel');
  assert.equal(cloudflare?.available, false);
  assert.match(cloudflare?.reason ?? '', /โดเมนส่วนตัว/);
  assert.ok((cloudflare?.setupSteps ?? []).length > 0);
  assert.equal(status.options.find((option) => option.mode === 'off')?.active, true);
  assert.equal(status.mismatch, undefined);
});

test('สถานะที่ตั้งค่า off แต่ Funnel ยังเปิดอยู่ต้องไม่ซ่อนความจริงไว้หลัง Off', async () => {
  const dir = await tempDir();
  const status = await getRemoteAccessStatus(settingsFor(dir), remoteAccessRunner({ funnelOn: true }).runner);
  assert.equal(status.mode, 'off', 'โหมดที่ตั้งไว้ยังเป็น off');
  assert.equal(status.tailscale.funnelEnabled, true, 'ต้องรายงานประตูที่เปิดจริง');
  assert.equal(status.activeUrl, 'https://node.tailnet.ts.net', 'ต้องคืน URL ของประตูที่เปิดจริง');
  assert.equal(status.options.find((option) => option.mode === 'tailscale-funnel')?.active, true);
  assert.equal(status.options.find((option) => option.mode === 'off')?.active, false, 'Off ต้องไม่ถูกฟันธงว่าปิดแล้ว');
  assert.match(status.mismatch ?? '', /ไม่ตรงกับโหมดที่ตั้งไว้/);
});

test('สลับ off → tailscale-funnel → tailscale-serve → off พร้อม teardown ก่อนเปิดใหม่', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir);

  const first = remoteAccessRunner();
  const funnel = await applyRemoteAccessMode('tailscale-funnel', settings, first.runner);
  assert.equal(funnel.ok, true);
  assert.equal(funnel.updatedRemoteAccess.mode, 'tailscale-funnel');
  assert.equal(funnel.updatedRemoteAccess.tailscaleFunnel.url, 'https://node.tailnet.ts.net');
  assert.equal(funnel.status.activeUrl, 'https://node.tailnet.ts.net');
  assert.equal(funnel.status.options.find((option) => option.mode === 'tailscale-funnel')?.active, true);
  const funnelStart = first.calls.findIndex((call) => call.args[0] === 'funnel' && call.args.includes('--bg'));
  const resetBeforeFunnel = first.calls.findIndex(
    (call) => call.file === 'tailscale' && call.args.join(' ') === 'serve reset',
  );
  assert.ok(resetBeforeFunnel >= 0 && resetBeforeFunnel < funnelStart, 'ต้อง reset ก่อนเปิด Funnel');
  assert.deepEqual(first.calls[funnelStart].args, ['funnel', '--bg', 'http://127.0.0.1:3000']);

  const settingsWithFunnel: Settings = { ...settings, remoteAccess: funnel.updatedRemoteAccess };
  const second = remoteAccessRunner({ funnelOn: true });
  const serve = await applyRemoteAccessMode('tailscale-serve', settingsWithFunnel, second.runner);
  assert.equal(serve.ok, true);
  assert.equal(serve.updatedRemoteAccess.mode, 'tailscale-serve');
  assert.equal(serve.status.activeUrl, 'https://node.tailnet.ts.net');
  assert.equal(serve.status.options.find((option) => option.mode === 'tailscale-serve')?.active, true);
  const serveStart = second.calls.findIndex((call) => call.args[0] === 'serve' && call.args.includes('--bg'));
  const funnelReset = second.calls.findIndex((call) => call.args.join(' ') === 'funnel reset');
  const serveReset = second.calls.findIndex((call) => call.args.join(' ') === 'serve reset');
  assert.ok(funnelReset >= 0 && funnelReset < serveStart, 'ต้องปิด Funnel เดิมก่อนเปิด Serve');
  assert.ok(serveReset >= 0 && serveReset < serveStart, 'ต้อง reset Serve เดิมก่อนเปิดใหม่');
  assert.deepEqual(second.calls[serveStart].args, ['serve', '--bg', 'http://127.0.0.1:3000']);

  const settingsWithServe: Settings = { ...settings, remoteAccess: serve.updatedRemoteAccess };
  const third = remoteAccessRunner({ funnelOn: true, serveOn: true });
  const off = await applyRemoteAccessMode('off', settingsWithServe, third.runner);
  assert.equal(off.ok, true);
  assert.equal(off.updatedRemoteAccess.mode, 'off');
  assert.equal(off.status.activeUrl, null);
  assert.equal(off.status.tailscale.funnelEnabled, false);
  assert.equal(off.status.tailscale.serveEnabled, false);
  assert.ok(third.calls.some((call) => call.args.join(' ') === 'funnel reset'));
  assert.ok(third.calls.some((call) => call.args.join(' ') === 'serve reset'));
  assert.ok(!third.calls.some((call) => call.args.includes('--bg')), 'โหมด off ต้องไม่เปิดประตูใหม่');
});

test('bindHost ตรึงที่ 127.0.0.1 และแยกโหมดที่ตั้งไว้ออกจากประตูที่ทำงานจริง', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    server: { port: 3100, bindHost: '0.0.0.0' },
    remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }),
  });
  const down = await getRemoteAccessStatus(settings, remoteAccessRunner({ funnelOn: false }).runner);
  assert.equal(down.bindHost, '127.0.0.1', 'ห้ามรายงาน bind host ที่ไม่ใช่ loopback');
  assert.equal(down.port, 3100);
  assert.equal(down.mode, 'tailscale-funnel');
  assert.equal(down.tailscale.funnelEnabled, false);
  assert.equal(down.activeUrl, null, 'โหมดที่ตั้งไว้แต่ประตูปิดต้องไม่มี activeUrl');
  assert.equal(down.options.find((option) => option.mode === 'tailscale-funnel')?.active, false);

  const up = await getRemoteAccessStatus(settings, remoteAccessRunner({ funnelOn: true }).runner);
  assert.equal(up.activeUrl, 'https://node.tailnet.ts.net');
  assert.equal(up.options.find((option) => option.mode === 'tailscale-funnel')?.active, true);
});

test('Tailscale ยังไม่ล็อกอินคืนคำแนะนำภาษาไทยและไม่เปิด Funnel', async () => {
  const dir = await tempDir();
  const { runner, calls } = remoteAccessRunner({ loggedIn: false });
  const status = await getRemoteAccessStatus(settingsFor(dir), runner);
  const funnelOption = status.options.find((option) => option.mode === 'tailscale-funnel');
  assert.equal(funnelOption?.available, false);
  assert.match(funnelOption?.reason ?? '', /ยังไม่ได้ล็อกอิน/);

  const result = await applyRemoteAccessMode('tailscale-funnel', settingsFor(dir), runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /ยังไม่ได้ล็อกอิน/);
  assert.equal(result.updatedRemoteAccess.mode, 'off');
  assert.ok(!calls.some((call) => call.args[0] === 'funnel' && call.args.includes('--bg')));
});

test('teardown ล้มเหลวต้องไม่เปิดประตูใหม่และรายงานข้อผิดพลาด', async () => {
  const dir = await tempDir();
  const { runner, calls } = remoteAccessRunner({ resetFailure: 'funnel', funnelOn: true });
  const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }) });
  const result = await applyRemoteAccessMode('tailscale-funnel', settings, runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /ปิดประตูเดิมไม่ครบถ้วน/);
  assert.ok(!calls.some((call) => call.args[0] === 'funnel' && call.args.includes('--bg')), 'ห้ามเปิดประตูใหม่');
  assert.equal(result.updatedRemoteAccess.mode, 'tailscale-funnel', 'ยังคงโหมดเดิมเมื่อปิดประตูเดิมไม่สำเร็จ');
});

test('การสลับโหมดถูกจัดคิว ทับซ้อนกันไม่ได้', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir);
  let active = 0;
  let maxActive = 0;
  const state = { funnel: false, serve: false };
  const funnelJson = JSON.stringify({
    AllowFunnel: { 'node.tailnet.ts.net:443': true },
    Web: { 'node.tailnet.ts.net:443': { Handlers: {} } },
  });
  const serveJson = JSON.stringify({ Web: { 'node.tailnet.ts.net:443': { Handlers: {} } } });
  const { runner } = mockRunner(async (file, args) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale funnel status --json') return ok(state.funnel ? funnelJson : '{}');
    if (key === 'tailscale serve status --json') return ok(state.serve ? serveJson : '{}');
    if (key === 'tailscale funnel reset') {
      state.funnel = false;
      return ok();
    }
    if (key === 'tailscale serve reset') {
      state.serve = false;
      return ok();
    }
    if (args[0] === 'funnel' && args.includes('--bg')) {
      state.funnel = true;
      state.serve = false;
      return ok();
    }
    if (args[0] === 'serve' && args.includes('--bg')) {
      state.serve = true;
      state.funnel = false;
      return ok();
    }
    if (key === 'cloudflared --version') return fail('ไม่ติดตั้ง');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const [funnel, serve] = await Promise.all([
    applyRemoteAccessMode('tailscale-funnel', settings, runner),
    applyRemoteAccessMode('tailscale-serve', settings, runner),
  ]);
  assert.equal(funnel.ok, true);
  assert.equal(serve.ok, true);
  assert.equal(maxActive, 1, 'ต้องไม่มีการเรียก CLI พร้อมกันระหว่างการสลับสองครั้ง');
});

test('คำขอ off ที่เข้าคิวต้องปิดประตูที่รอบก่อนเพิ่งเปิด แม้ settings เดิมยังบอก off', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir); // snapshot เดียวกันถูกส่งเข้าคิวทั้งสองคำขอ
  const { runner, calls } = remoteAccessRunner({ funnelOn: false });

  const [opened, closed] = await Promise.all([
    applyRemoteAccessMode('tailscale-funnel', settings, runner),
    applyRemoteAccessMode('off', settings, runner),
  ]);

  assert.equal(opened.ok, true);
  assert.equal(opened.updatedRemoteAccess.mode, 'tailscale-funnel');
  assert.equal(closed.ok, true, 'Off ต้องสำเร็จหลังปิด Funnel จริง');
  assert.equal(closed.updatedRemoteAccess.mode, 'off');
  assert.equal(closed.status.tailscale.funnelEnabled, false, 'ต้องไม่เหลือ Funnel เปิดอยู่');
  assert.equal(closed.status.tailscale.serveEnabled, false);
  assert.equal(closed.status.activeUrl, null);
  assert.equal(closed.status.options.find((option) => option.mode === 'off')?.active, true);
  assert.equal(closed.status.options.find((option) => option.mode === 'tailscale-funnel')?.active, false);

  const openIndex = calls.findIndex(
    (call) => call.file === 'tailscale' && call.args.join(' ') === 'funnel --bg http://127.0.0.1:3000',
  );
  const resetIndex = calls.findIndex(
    (call, index) => index > openIndex && call.file === 'tailscale' && call.args.join(' ') === 'funnel reset',
  );
  assert.ok(openIndex >= 0, 'คำขอแรกต้องเปิด Funnel');
  assert.ok(resetIndex > openIndex, 'คำขอ Off ต้อง reset Funnel ที่รอบก่อนเปิดไว้ก่อนรายงานสำเร็จ');
});

test('Off ต้องล้มเหลวและไม่รายงานว่าปิดแล้วเมื่อยังตรวจพบประตูเปิดอยู่', async () => {
  const dir = await tempDir();
  const funnelStatus = JSON.stringify({
    AllowFunnel: { 'node.tailnet.ts.net:443': true },
    TCP: { '443': { HTTPS: true } },
    Web: { 'node.tailnet.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
  });
  const { runner } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return ok('{}');
    // reset "สำเร็จ" แต่ไม่ปิดจริง — ต้องตรวจจับจากสถานะสด ไม่ใช่เชื่อ exit code
    if (key === 'tailscale funnel status --json') return ok(funnelStatus);
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') return ok();
    if (key === 'cloudflared --version') return fail('ไม่ติดตั้ง');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });

  const result = await applyRemoteAccessMode('off', settingsFor(dir), runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /ยังตรวจพบประตูเปิดอยู่/);
  assert.equal(result.status.tailscale.funnelEnabled, true);
  assert.equal(result.status.activeUrl, 'https://node.tailnet.ts.net');
  assert.equal(result.status.options.find((option) => option.mode === 'tailscale-funnel')?.active, true);
  assert.equal(result.status.options.find((option) => option.mode === 'off')?.active, false);
  assert.equal(result.updatedRemoteAccess.mode, 'tailscale-funnel', 'ต้องรายงานโหมดที่ยังเปิดจริง');
});

test('Off ต้องไม่รายงานสำเร็จเมื่อตรวจสอบสถานะหลัง reset ล้มเหลว', async () => {
  const dir = await tempDir();
  const funnelJson = JSON.stringify({
    AllowFunnel: { 'node.tailnet.ts.net:443': true },
    TCP: { '443': { HTTPS: true } },
    Web: { 'node.tailnet.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
  });
  let resetDone = false;
  const { runner } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return ok('{}');
    if (key === 'tailscale funnel status --json') {
      // ก่อน reset เห็น Funnel จริง หลัง reset คำสั่งตรวจสถานะล้มเหลว
      return resetDone ? fail('ตรวจสถานะ Funnel ไม่สำเร็จ') : ok(funnelJson);
    }
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') {
      resetDone = true;
      return ok();
    }
    if (key === 'cloudflared --version') return fail('ไม่ติดตั้ง');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });

  const result = await applyRemoteAccessMode('off', settingsFor(dir), runner);
  assert.equal(result.ok, false, 'ตรวจสถานะไม่สำเร็จต้องไม่ถูกตีความว่าปิดประตูแล้ว');
  assert.match(result.error ?? '', /ปิดประตูเดิมไม่ครบถ้วน/);
  assert.match(result.error ?? '', /ตรวจสอบสถานะประตูไม่ได้/);
  assert.equal(
    result.updatedRemoteAccess.mode,
    'tailscale-funnel',
    'ยืนยันการปิดไม่ได้ ต้องไม่บันทึกว่าปิด (off) — คงประตูที่เคยเห็นเปิดไว้',
  );
  assert.equal(result.status.tailscale.funnelState, 'unknown', 'ต้องเก็บผลการตรวจที่ไม่รู้สถานะไว้');
  assert.deepEqual(result.status.unverifiedDoors, ['tailscale-funnel']);
  assert.equal(result.status.options.find((option) => option.mode === 'off')?.active, false, 'Off ต้องไม่ active เมื่อยืนยันการปิดไม่ได้');
  assert.equal(result.status.activeUrl, null);
  assert.match(result.status.mismatch ?? '', /ตรวจสอบสถานะประตูไม่ได้/);
});

test('ต้องไม่เปิดประตูใหม่เมื่อตรวจสอบการปิดประตูเดิมไม่ได้', async () => {
  const dir = await tempDir();
  const funnelJson = JSON.stringify({
    AllowFunnel: { 'node.tailnet.ts.net:443': true },
    Web: { 'node.tailnet.ts.net:443': { Handlers: {} } },
  });
  let resetDone = false;
  const { runner, calls } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return ok('{}');
    if (key === 'tailscale funnel status --json') {
      return resetDone ? fail('ตรวจสถานะ Funnel ไม่สำเร็จ') : ok(funnelJson);
    }
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') {
      resetDone = true;
      return ok();
    }
    if (args.includes('--bg')) return ok();
    if (key === 'cloudflared --version') return fail('ไม่ติดตั้ง');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }) });

  const result = await applyRemoteAccessMode('tailscale-serve', settings, runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /ปิดประตูเดิมไม่ครบถ้วน/);
  assert.equal(result.updatedRemoteAccess.mode, 'tailscale-funnel', 'ไม่มีการพิสูจน์ว่าประตูปิด จึงไม่เปลี่ยนโหมดที่บันทึก');
  assert.ok(
    !calls.some((call) => call.file === 'tailscale' && call.args[0] === 'serve' && call.args.includes('--bg')),
    'ห้ามเปิด Serve ก่อนยืนยันว่าปิดประตูเดิมแล้ว',
  );
});

test('ต้องไม่เปิด Serve ทับเมื่อ Funnel เดิมยังเปิดอยู่หลัง reset', async () => {
  const dir = await tempDir();
  const funnelJson = JSON.stringify({
    AllowFunnel: { 'node.tailnet.ts.net:443': true },
    Web: { 'node.tailnet.ts.net:443': { Handlers: {} } },
  });
  const { runner, calls } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return ok('{}');
    if (key === 'tailscale funnel status --json') return ok(funnelJson);
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') return ok();
    if (args.includes('--bg')) return ok();
    if (key === 'cloudflared --version') return fail('ไม่ติดตั้ง');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }) });

  const result = await applyRemoteAccessMode('tailscale-serve', settings, runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /ยังตรวจพบประตูเปิดอยู่/);
  assert.equal(result.updatedRemoteAccess.mode, 'tailscale-funnel', 'ต้องรายงานประตูที่ยังเปิดจริง');
  assert.equal(result.status.tailscale.funnelEnabled, true);
  assert.equal(result.status.options.find((option) => option.mode === 'off')?.active, false);
  assert.ok(
    !calls.some((call) => call.file === 'tailscale' && call.args[0] === 'serve' && call.args.includes('--bg')),
    'ห้ามเปิดประตูใหม่ก่อนปิดประตูเดิมสำเร็จ',
  );
});

test('สถานะที่อ่านไม่ได้ต้องไม่ถูกตีความว่าประตูปิด', async () => {
  const dir = await tempDir();
  const { runner } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return ok('{}');
    if (key === 'tailscale funnel status --json') return ok('ไม่ใช่ JSON');
    if (key === 'cloudflared --version') return fail('ไม่ติดตั้ง');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });

  const status = await getRemoteAccessStatus(settingsFor(dir), runner);
  assert.equal(status.tailscale.funnelState, 'unknown');
  assert.equal(status.tailscale.funnelEnabled, false);
  assert.equal(status.activeUrl, null);
  assert.deepEqual(status.unverifiedDoors, ['tailscale-funnel']);
  assert.equal(status.options.find((option) => option.mode === 'off')?.active, false);
  assert.match(status.mismatch ?? '', /ตรวจสอบสถานะประตูไม่ได้/);
});

test('ACL ล้มเหลวใช้ลิงก์เปิดสิทธิ์จาก stderr ของ Tailscale และมีลิงก์สำรอง', async () => {
  const dir = await tempDir();
  const activation = 'https://login.tailscale.com/f/funnel-enable?node=abc123';
  const withLink = remoteAccessRunner({ funnelStartStderr: `funnel not allowed by ACL. Enable at ${activation}` });
  const result = await applyRemoteAccessMode('tailscale-funnel', settingsFor(dir), withLink.runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /funnel-enable/);
  assert.ok((result.error ?? '').includes(activation));
  assert.equal(result.updatedRemoteAccess.mode, 'off', 'เปิดประตูใหม่ไม่สำเร็จต้องรายงานว่าไม่มีประตูเปิดอยู่');
  assert.equal(result.status.activeUrl, null);

  const withoutLink = remoteAccessRunner({ funnelStartStderr: 'funnel is not enabled for this node' });
  const fallback = await applyRemoteAccessMode('tailscale-funnel', settingsFor(dir), withoutLink.runner);
  assert.equal(fallback.ok, false);
  assert.match(fallback.error ?? '', /login\.tailscale\.com\/admin\/acls/);
});

test('Cloudflare ที่ยังไม่ตั้งค่า Access ต้องไม่พร้อมใช้และเปิดไม่ได้', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'console.example.com', tunnelName: 'home-tunnel', accessConfigured: false },
    }),
  });
  const { runner, calls } = remoteAccessRunner({ cloudflared: true });
  const status = await getRemoteAccessStatus(settings, runner);
  const option = status.options.find((entry) => entry.mode === 'cloudflare-tunnel');
  assert.equal(option?.available, false);
  assert.match(option?.reason ?? '', /Access/);

  const result = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Access/);
  assert.ok(!calls.some((call) => call.file === 'cloudflared' && call.args[0] === 'tunnel' && call.args[1] === 'run'));
});

test('Cloudflare ที่ยังไม่ตั้งค่าถูกปฏิเสธพร้อมคำแนะนำการตั้งค่า', async () => {
  const dir = await tempDir();
  const { runner, calls } = remoteAccessRunner({ cloudflared: true });
  const status = await getRemoteAccessStatus(settingsFor(dir), runner);
  const option = status.options.find((entry) => entry.mode === 'cloudflare-tunnel');
  assert.equal(option?.available, false);
  assert.match(option?.reason ?? '', /Named Tunnel/);

  const result = await applyRemoteAccessMode('cloudflare-tunnel', settingsFor(dir), runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /โดเมนส่วนตัว/);
  assert.ok(!calls.some((call) => call.file === 'cloudflared' && call.args[0] === 'tunnel' && call.args[1] === 'run'));
});

test('ปฏิเสธ Quick Tunnel (trycloudflare.com) เด็ดขาด', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'random-name.trycloudflare.com', tunnelName: 'quick', accessConfigured: true },
    }),
  });
  const { runner, calls } = remoteAccessRunner({ cloudflared: true });
  const status = await getRemoteAccessStatus(settings, runner);
  assert.equal(status.options.find((entry) => entry.mode === 'cloudflare-tunnel')?.available, false);

  const result = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Quick Tunnel/);
  assert.ok(!calls.some((call) => call.file === 'cloudflared' && call.args[0] === 'tunnel' && call.args[1] === 'run'));
});

test('Cloudflare Named Tunnel ที่ตั้งค่าแล้วเปิดได้ และถูกปิดเมื่อสลับเป็น off', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'console.example.com', tunnelName: 'home-tunnel', accessConfigured: true },
    }),
  });
  let stopped = 0;
  let exitSignal: (() => void) | null = null;
  const { runner } = mockRunner((file, args, options) => {
    if (file === 'tailscale') {
      if (args.join(' ') === 'version') return ok('1.104.7');
      if (args.join(' ') === 'status --json') return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
      if (args.join(' ') === 'serve status --json') return ok('{}');
      if (args.join(' ') === 'funnel status --json') return ok('{}');
      return ok();
    }
    if (file === 'cloudflared' && args.join(' ') === '--version') return ok('cloudflared version 2026.1.0');
    if (file === 'cloudflared' && args.join(' ') === 'tunnel run home-tunnel') {
      assert.equal(options?.background, true);
      return {
        stdout: '',
        stderr: '',
        pid: 999_998,
        ready: true,
        stop: () => {
          stopped += 1;
          exitSignal?.();
        },
        waitExit: () => new Promise<void>((resolve) => { exitSignal = resolve; }),
      };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${file} ${args.join(' ')}`);
  });

  const opened = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(opened.ok, true);
  assert.equal(opened.updatedRemoteAccess.mode, 'cloudflare-tunnel');
  assert.equal(opened.status.cloudflare.running, true);
  assert.equal(opened.status.activeUrl, 'https://console.example.com');

  const settingsWithTunnel: Settings = { ...settings, remoteAccess: opened.updatedRemoteAccess };
  const closed = await applyRemoteAccessMode('off', settingsWithTunnel, runner);
  assert.equal(closed.ok, true);
  assert.equal(closed.updatedRemoteAccess.mode, 'off');
  assert.equal(closed.status.cloudflare.running, false);
  assert.equal(closed.status.activeUrl, null);
  assert.equal(stopped, 1, 'ต้องหยุด cloudflared ที่แอปคุม');
});

test('Cloudflare ต้องไม่รายงานสำเร็จก่อนมีสัญญาณเชื่อมต่อ Tunnel', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'console.example.com', tunnelName: 'home-tunnel', accessConfigured: true },
    }),
  });
  let stopped = 0;
  const { runner } = mockRunner((file, args, options) => {
    if (file === 'tailscale') {
      if (args.join(' ') === 'version') return ok('1.104.7');
      if (args.join(' ') === 'status --json') return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
      if (args.join(' ') === 'serve status --json' || args.join(' ') === 'funnel status --json') return ok('{}');
      return ok();
    }
    if (file === 'cloudflared' && args.join(' ') === '--version') return ok('cloudflared version 2026.1.0');
    if (file === 'cloudflared' && args.join(' ') === 'tunnel run home-tunnel') {
      assert.equal(options?.background, true);
      assert.equal(options?.readyPattern, CLOUDFLARE_READY_PATTERN, 'ต้องกำหนดสัญญาณพร้อมให้ตัวรันตรวจ');
      // เบนินโพรเซสที่ยังไม่รายงานอะไร: ต้องไม่ถูกตีความเป็นประตูที่พร้อม
      return { stdout: '', stderr: '', pid: 999_996, stop: () => { stopped += 1; } };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${file} ${args.join(' ')}`);
  });

  const result = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /ยังไม่รายงานการเชื่อมต่อ Tunnel/);
  assert.equal(result.updatedRemoteAccess.mode, 'off');
  assert.equal(result.status.cloudflare.running, false);
  assert.equal(result.status.activeUrl, null);
  assert.equal(stopped, 1, 'ต้องหยุดโพรเซสที่ยังไม่พร้อมไม่ให้ค้าง');
});

test('Cloudflare พร้อมใช้เมื่อเห็นบรรทัด Registered tunnel connection จาก cloudflared', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'console.example.com', tunnelName: 'home-tunnel', accessConfigured: true },
    }),
  });
  let stopped = 0;
  const { runner } = mockRunner((file, args) => {
    if (file === 'tailscale') {
      if (args.join(' ') === 'version') return ok('1.104.7');
      if (args.join(' ') === 'status --json') return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
      return ok('{}');
    }
    if (file === 'cloudflared' && args.join(' ') === '--version') return ok('cloudflared version 2026.1.0');
    if (file === 'cloudflared' && args.join(' ') === 'tunnel run home-tunnel') {
      return {
        stdout: '',
        stderr: '2026-01-01T00:00:00Z INF Registered tunnel connection connIndex=0 event=0 protocol=quic\n',
        pid: 999_995,
        stop: () => { stopped += 1; },
      };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${file} ${args.join(' ')}`);
  });

  const result = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(result.ok, true);
  assert.equal(result.updatedRemoteAccess.mode, 'cloudflare-tunnel');
  assert.equal(result.status.cloudflare.running, true);
  assert.equal(result.status.activeUrl, 'https://console.example.com');
  assert.equal(stopped, 0);
});

test('Cloudflare ต้องล้มเหลวถ้าโพรเซสจบก่อนอ่านสถานะยืนยัน แม้เคยส่งสัญญาณพร้อม', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'console.example.com', tunnelName: 'home-tunnel', accessConfigured: true },
    }),
  });
  const { runner } = mockRunner((file, args) => {
    if (file === 'tailscale') {
      if (args.join(' ') === 'version') return ok('1.104.7');
      if (args.join(' ') === 'status --json') return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
      return ok('{}');
    }
    if (file === 'cloudflared' && args.join(' ') === '--version') return ok('cloudflared version 2026.1.0');
    if (file === 'cloudflared' && args.join(' ') === 'tunnel run home-tunnel') {
      return {
        stdout: '',
        stderr: 'INF Registered tunnel connection connIndex=0',
        pid: 999_994,
        ready: true,
        stop: () => undefined,
        waitExit: () => Promise.resolve(),
      };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${file} ${args.join(' ')}`);
  });

  const result = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /หยุดทำงานก่อนยืนยันสถานะ/);
  assert.equal(result.updatedRemoteAccess.mode, 'off');
  assert.equal(result.status.cloudflare.running, false);
  assert.equal(result.status.activeUrl, null);
});

test('หยุด cloudflared ไม่สำเร็จต้องไม่เคลียร์สถานะและไม่เปิดประตูใหม่', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'console.example.com', tunnelName: 'home-tunnel', accessConfigured: true },
    }),
  });
  const { runner, calls } = remoteAccessRunner({
    cloudflared: true,
    cloudflareStop: () => {
      throw new Error('kill ล้มเหลว');
    },
  });

  const opened = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(opened.ok, true);
  assert.equal(opened.status.cloudflare.running, true);

  const settingsWithTunnel: Settings = { ...settings, remoteAccess: opened.updatedRemoteAccess };
  const closed = await applyRemoteAccessMode('tailscale-funnel', settingsWithTunnel, runner);
  assert.equal(closed.ok, false);
  assert.match(closed.error ?? '', /ปิดประตูเดิมไม่ครบถ้วน/);
  assert.match(closed.error ?? '', /cloudflared/);
  assert.equal(closed.updatedRemoteAccess.mode, 'cloudflare-tunnel');
  assert.equal(closed.status.cloudflare.running, true, 'cloudflared ยังทำงานอยู่จริง');
  assert.ok(!calls.some((call) => call.args[0] === 'funnel' && call.args.includes('--bg')), 'ห้ามเปิดประตูใหม่');
});

test('หยุด cloudflared โดยไม่มีสัญญาณยืนยันการจบโปรเซสต้องไม่ถือว่าปิดแล้ว', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, {
    remoteAccess: remoteAccess({
      cloudflareTunnel: { configured: true, hostname: 'console.example.com', tunnelName: 'home-tunnel', accessConfigured: true },
    }),
  });
  const { runner, calls } = mockRunner((file, args, options) => {
    if (file === 'tailscale') {
      if (args.join(' ') === 'version') return ok('1.104.7');
      if (args.join(' ') === 'status --json') return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
      if (args.join(' ') === 'serve status --json' || args.join(' ') === 'funnel status --json') return ok('{}');
      return ok();
    }
    if (file === 'cloudflared' && args.join(' ') === '--version') return ok('cloudflared version 2026.1.0');
    if (file === 'cloudflared' && args.join(' ') === 'tunnel run home-tunnel') {
      assert.equal(options?.background, true);
      // ไม่มี waitExit: ตัวรันยืนยันการจบโปรเซสไม่ได้
      return { stdout: '', stderr: 'INF Registered tunnel connection connIndex=0', pid: 999_997, ready: true, stop: () => undefined };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${file} ${args.join(' ')}`);
  });

  const opened = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(opened.ok, true);

  const settingsWithTunnel: Settings = { ...settings, remoteAccess: opened.updatedRemoteAccess };
  const switched = await applyRemoteAccessMode('tailscale-funnel', settingsWithTunnel, runner);
  assert.equal(switched.ok, false);
  assert.match(switched.error ?? '', /ปิดประตูเดิมไม่ครบถ้วน/);
  assert.match(switched.error ?? '', /ยืนยันการหยุด cloudflared ไม่ได้/);
  assert.equal(switched.updatedRemoteAccess.mode, 'cloudflare-tunnel', 'ยังไม่มีหลักฐานว่าประตูปิด');
  assert.equal(switched.status.cloudflare.running, true);
  assert.ok(!calls.some((call) => call.args[0] === 'funnel' && call.args.includes('--bg')), 'ห้ามเปิดประตูใหม่');
});

// ------------------------------------------------------- background runner

test('defaultCliRunner ปฏิเสธคำสั่งพื้นหลังที่จบการทำงานทันที', async () => {
  await assert.rejects(
    defaultCliRunner(process.execPath, ['-e', 'process.exit(3)'], {
      background: true,
      startupGraceMs: 1000,
      timeoutMs: 4000,
    }),
    /จบการทำงานทันที/,
  );
});

test('defaultCliRunner ยืนยันการหยุดผ่าน stop + waitExit', async () => {
  const started = await defaultCliRunner(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
    background: true,
    startupGraceMs: 50,
    timeoutMs: 4000,
  });
  assert.ok(started.pid);
  assert.equal(typeof started.stop, 'function');
  assert.equal(typeof started.waitExit, 'function');
  const exited = started.waitExit!();
  started.stop!();
  await exited;
  await started.waitExit!();
});

test('defaultCliRunner ต้องรอสัญญาณพร้อมและปฏิเสธเมื่อโพรเซสจบก่อนพร้อม', async () => {
  await assert.rejects(
    defaultCliRunner(process.execPath, ['-e', 'setTimeout(() => process.exit(3), 900)'], {
      background: true,
      readyPattern: CLOUDFLARE_READY_PATTERN,
      startupTimeoutMs: 4000,
      timeoutMs: 4000,
    }),
    /ก่อนพร้อมใช้งาน/,
  );
});

test('defaultCliRunner ต้องปฏิเสธและฆ่าโพรเซสเมื่อไม่มีสัญญาณพร้อมภายใน deadline', async () => {
  await assert.rejects(
    defaultCliRunner(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
      background: true,
      readyPattern: CLOUDFLARE_READY_PATTERN,
      startupTimeoutMs: 250,
      timeoutMs: 4000,
    }),
    /ไม่รายงานว่าพร้อมใช้งานภายในเวลาที่กำหนด/,
  );
});

test('defaultCliRunner คืน ready=true หลังเห็นสัญญาณเชื่อมต่อจริงเท่านั้น', async () => {
  const script =
    "setTimeout(() => console.error('INF Registered tunnel connection connIndex=0 event=0 protocol=quic'), 100);" +
    ' setTimeout(() => {}, 5000)';
  const started = await defaultCliRunner(process.execPath, ['-e', script], {
    background: true,
    readyPattern: CLOUDFLARE_READY_PATTERN,
    startupTimeoutMs: 4000,
    timeoutMs: 4000,
  });
  assert.equal(started.ready, true);
  assert.match(started.stderr, /Registered tunnel connection/);
  const exited = started.waitExit!();
  started.stop!();
  await exited;
});

test('defaultCliRunner สแกนสัญญาณพร้อมต่อเนื่องแม้เอาต์พุตยาวเกินเพดาน diagnostics', async () => {
  const script =
    "process.stdout.write('x'.repeat(5000));" +
    "setTimeout(() => console.log('INF Registered tunnel connection connIndex=0 event=0 protocol=quic'), 120);" +
    ' setTimeout(() => {}, 5000)';
  const started = await defaultCliRunner(process.execPath, ['-e', script], {
    background: true,
    readyPattern: CLOUDFLARE_READY_PATTERN,
    startupTimeoutMs: 4000,
    timeoutMs: 4000,
  });
  assert.equal(started.ready, true, 'บรรทัดพร้อมที่มาหลังเอาต์พุต 5,000 ตัวอักษรต้องถูกตรวจพบ');
  assert.ok(started.stdout.length <= 4_000, 'diagnostics ต้องถูกจำกัดความยาว');
  assert.match(started.stdout, /Registered tunnel connection/);
  const exited = started.waitExit!();
  started.stop!();
  await exited;
});

test('defaultCliRunner ตรวจสัญญาณพร้อมที่ถูกแบ่งมาสอง chunk ได้', async () => {
  const script =
    "process.stdout.write('y'.repeat(5000));" +
    "setTimeout(() => process.stdout.write('INF Registered tunnel con'), 120);" +
    "setTimeout(() => process.stdout.write('nection connIndex=0 event=0'), 220);" +
    ' setTimeout(() => {}, 5000)';
  const started = await defaultCliRunner(process.execPath, ['-e', script], {
    background: true,
    readyPattern: CLOUDFLARE_READY_PATTERN,
    startupTimeoutMs: 4000,
    timeoutMs: 4000,
  });
  assert.equal(started.ready, true, 'บรรทัดพร้อมที่ถูกแบ่งระหว่าง chunk ต้องยังตรวจพบ');
  const exited = started.waitExit!();
  started.stop!();
  await exited;
});

// --------------------------------------- H2-8 Tailscale status fixtures F1-F19

function outcome(stdout: string, stderr = '', okFlag = true): RunOutcome {
  return { ok: okFlag, stdout, stderr, notFound: false };
}

function runOutcomeAsResult(result: RunOutcome): CliRunResult {
  if (result.ok) return { stdout: result.stdout, stderr: result.stderr };
  throw Object.assign(new Error(result.stderr || 'failed'), {
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.notFound ? { code: 'ENOENT' } : {}),
  });
}

/** Both status commands answer the given ServeConfig shape (upstream Tailscale shares it). */
function fixtureRunner(serve: RunOutcome, funnel: RunOutcome = serve) {
  return mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return runOutcomeAsResult(serve);
    if (key === 'tailscale funnel status --json') return runOutcomeAsResult(funnel);
    if (key === 'tailscale serve reset' || key === 'tailscale funnel reset') return ok();
    if (key === 'cloudflared --version') return fail('not installed');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
}

interface TailscaleFixtureRow {
  id: string;
  serve: RunOutcome;
  funnel?: RunOutcome;
  funnelState: DoorObservation;
  serveState: DoorObservation;
  offOK: boolean;
}

const loopback = 'http://127.0.0.1:3000';
const publicWeb = JSON.stringify({
  TCP: { '443': { HTTPS: true } },
  Web: { 'pc-home.tailnet.ts.net:443': { Handlers: { '/': { Proxy: loopback } } } },
});
const publicWebFunnel = JSON.stringify({
  TCP: { '443': { HTTPS: true } },
  Web: { 'pc-home.tailnet.ts.net:443': { Handlers: { '/': { Proxy: loopback } } } },
  AllowFunnel: { 'pc-home.tailnet.ts.net:443': true },
});

const TAILSCALE_FIXTURES: TailscaleFixtureRow[] = [
  { id: 'F2', serve: outcome('{}'), funnelState: 'closed', serveState: 'closed', offOK: true },
  { id: 'F3', serve: outcome('{"TCP":{},"Web":{},"AllowFunnel":{}}'), funnelState: 'closed', serveState: 'closed', offOK: true },
  { id: 'F4', serve: outcome('{"TCP":null,"Web":null,"AllowFunnel":null}'), funnelState: 'closed', serveState: 'closed', offOK: true },
  { id: 'F5', serve: outcome('{"AllowFunnel":{"pc-home.tailnet.ts.net:443":false}}'), funnelState: 'closed', serveState: 'closed', offOK: true },
  { id: 'F6', serve: outcome('', 'No serve config.', false), funnelState: 'closed', serveState: 'closed', offOK: true },
  { id: 'F7', serve: outcome(publicWebFunnel), funnelState: 'open', serveState: 'closed', offOK: false },
  { id: 'F8', serve: outcome(publicWeb), funnelState: 'closed', serveState: 'open', offOK: false },
  {
    id: 'F9',
    serve: outcome(JSON.stringify({
      TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
      Web: {
        'pc-home.tailnet.ts.net:443': { Handlers: { '/': { Proxy: loopback } } },
        'pc-home.tailnet.ts.net:8443': { Handlers: { '/': { Proxy: loopback } } },
      },
      AllowFunnel: { 'pc-home.tailnet.ts.net:443': true, 'pc-home.tailnet.ts.net:8443': false },
    })),
    funnelState: 'open',
    serveState: 'open',
    offOK: false,
  },
  {
    id: 'F10',
    serve: outcome('{"TCP":{"8443":{"TCPForward":"127.0.0.1:3000"}},"AllowFunnel":{"pc-home.tailnet.ts.net:8443":true}}'),
    funnelState: 'open',
    serveState: 'closed',
    offOK: false,
  },
  {
    id: 'F11',
    serve: outcome('{"TCP":{"8443":{"TCPForward":"127.0.0.1:3000"}}}'),
    funnelState: 'closed',
    serveState: 'open',
    offOK: false,
  },
  {
    id: 'F12',
    serve: outcome('{"AllowFunnel":{"pc-home.tailnet.ts.net:443":true}}'),
    funnelState: 'open',
    serveState: 'closed',
    offOK: false,
  },
  { id: 'F13', serve: outcome('{"Web":[],"TCP":"none","AllowFunnel":0}'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  {
    id: 'F14',
    serve: outcome('{"Web":{},"TCP":{},"AllowFunnel":{"pc-home.tailnet.ts.net:443":"true"}}'),
    funnelState: 'unknown',
    serveState: 'unknown',
    offOK: false,
  },
  { id: 'F15a', serve: outcome('{"TCP":{"not-a-port":{}}}'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  {
    id: 'F15b',
    serve: outcome('{"Web":{"pc-home.tailnet.ts.net:443":null}}'),
    funnelState: 'unknown',
    serveState: 'unknown',
    offOK: false,
  },
  { id: 'F16a', serve: outcome('{"error":"daemon unavailable"}'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  { id: 'F16b', serve: outcome('{"status":"ok"}'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  { id: 'F17a', serve: outcome(''), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  { id: 'F17b', serve: outcome('null'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  { id: 'F17c', serve: outcome('[]'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  { id: 'F17d', serve: outcome('"No serve config"'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  { id: 'F17e', serve: outcome('{"Web":'), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  { id: 'F18', serve: outcome('', 'Logged out.', false), funnelState: 'unknown', serveState: 'unknown', offOK: false },
  {
    id: 'F19',
    serve: outcome('{}'),
    funnel: outcome('{"Web":[]}'),
    funnelState: 'unknown',
    serveState: 'closed',
    offOK: false,
  },
];

for (const row of TAILSCALE_FIXTURES) {
  test(`H2-8 fixture ${row.id}: funnel=${row.funnelState} serve=${row.serveState} offOK=${row.offOK}`, async () => {
    const dir = await tempDir();
    const { runner } = fixtureRunner(row.serve, row.funnel);
    const status = await getRemoteAccessStatus(settingsFor(dir), runner);
    assert.equal(status.tailscale.funnelState, row.funnelState, `${row.id} funnelState`);
    assert.equal(status.tailscale.serveState, row.serveState, `${row.id} serveState`);
    assert.equal(status.tailscale.funnelEnabled, row.funnelState === 'open', `${row.id} funnelEnabled`);
    assert.equal(status.tailscale.serveEnabled, row.serveState === 'open', `${row.id} serveEnabled`);

    const unverified = status.unverifiedDoors ?? [];
    assert.equal(unverified.includes('tailscale-funnel'), row.funnelState === 'unknown', `${row.id} unverified funnel`);
    assert.equal(unverified.includes('tailscale-serve'), row.serveState === 'unknown', `${row.id} unverified serve`);
    if (row.funnelState === 'unknown' || row.serveState === 'unknown') {
      assert.match(status.mismatch ?? '', /ยืนยันไม่ได้ว่าประตูปิดอยู่/, `${row.id} mismatch`);
      assert.equal(status.options.find((option) => option.mode === 'off')?.active, false, `${row.id} off active`);
    }

    const off = await applyRemoteAccessMode('off', settingsFor(dir), runner);
    assert.equal(off.ok, row.offOK, `${row.id} offOK`);
    if (!row.offOK) {
      assert.ok((off.status.unverifiedDoors ?? []).length > 0 || off.status.tailscale.funnelEnabled || off.status.tailscale.serveEnabled);
      if (row.funnelState === 'open') assert.equal(off.updatedRemoteAccess.mode, 'tailscale-funnel');
      if (row.serveState === 'open' && row.funnelState !== 'open') assert.equal(off.updatedRemoteAccess.mode, 'tailscale-serve');
      if (row.funnelState === 'unknown' && row.serveState === 'closed') {
        assert.notEqual(off.updatedRemoteAccess.mode, 'tailscale-funnel');
      }
    }
  });
}

test('H2-8 fixture F1: version ENOENT = not-installed and both doors provably closed', async () => {
  const dir = await tempDir();
  const { runner } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') {
      throw Object.assign(new Error('not found'), { code: 'ENOENT', stdout: '', stderr: '' });
    }
    if (key === 'cloudflared --version') return fail('not installed');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const status = await getRemoteAccessStatus(settingsFor(dir), runner);
  assert.equal(status.tailscale.installation, 'not-installed');
  assert.equal(status.tailscale.installed, false);
  assert.equal(status.tailscale.funnelState, 'closed');
  assert.equal(status.tailscale.serveState, 'closed');
  assert.deepEqual(status.unverifiedDoors, []);
  assert.equal(status.options.find((option) => option.mode === 'off')?.active, true);

  const off = await applyRemoteAccessMode('off', settingsFor(dir), runner);
  assert.equal(off.ok, true);
  assert.equal(off.updatedRemoteAccess.mode, 'off');
});

test('H2-7 shared ServeConfig: 1 public listener = Funnel only, never counted as Serve', async () => {
  const dir = await tempDir();
  let state: 'off' | 'funnel' | 'serve' = 'off';
  const config = () => {
    if (state === 'off') return '{}';
    if (state === 'funnel') return publicWebFunnel;
    return publicWeb;
  };
  const { runner, calls } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    // Upstream Tailscale returns the same ServeConfig for both commands.
    if (key === 'tailscale serve status --json' || key === 'tailscale funnel status --json') return ok(config());
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') {
      state = 'off';
      return ok();
    }
    if (key === 'tailscale funnel --bg http://127.0.0.1:3000') {
      state = 'funnel';
      return ok();
    }
    if (key === 'tailscale serve --bg http://127.0.0.1:3000') {
      state = 'serve';
      return ok();
    }
    if (key === 'cloudflared --version') return fail('not installed');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });

  const settings = settingsFor(dir);
  const funnel = await applyRemoteAccessMode('tailscale-funnel', settings, runner);
  assert.equal(funnel.ok, true, funnel.error);
  assert.equal(funnel.status.tailscale.funnelState, 'open');
  assert.equal(funnel.status.tailscale.serveState, 'closed', 'ห้ามนับ 1 public listener เป็น Serve');
  assert.equal(funnel.status.mismatch, undefined);
  assert.equal(funnel.status.options.find((option) => option.mode === 'tailscale-funnel')?.active, true);
  assert.equal(funnel.status.options.find((option) => option.mode === 'tailscale-serve')?.active, false);

  const settingsWithFunnel: Settings = { ...settings, remoteAccess: funnel.updatedRemoteAccess };
  const serve = await applyRemoteAccessMode('tailscale-serve', settingsWithFunnel, runner);
  assert.equal(serve.ok, true, serve.error);
  assert.equal(serve.status.tailscale.serveState, 'open');
  assert.equal(serve.status.tailscale.funnelState, 'closed');
  assert.equal(serve.status.mismatch, undefined);
  const serveStart = calls.findIndex((call) => call.args[0] === 'serve' && call.args.includes('--bg'));
  const resetBefore = calls.findIndex((call) => call.args.join(' ') === 'funnel reset');
  assert.ok(resetBefore >= 0 && resetBefore < serveStart, 'ต้อง reset ก่อนเปิด Serve');

  const settingsWithServe: Settings = { ...settings, remoteAccess: serve.updatedRemoteAccess };
  const off = await applyRemoteAccessMode('off', settingsWithServe, runner);
  assert.equal(off.ok, true, off.error);
  assert.equal(off.updatedRemoteAccess.mode, 'off');
  assert.equal(off.status.tailscale.funnelState, 'closed');
  assert.equal(off.status.tailscale.serveState, 'closed');
  assert.equal(off.status.options.find((option) => option.mode === 'off')?.active, true);
});

test('H2-8 parseTailscaleServeConfig ปฏิเสธข้อมูลผิดรูปเสมอ (ไม่ถือว่าปิด)', () => {
  const malformed = [
    '',
    'null',
    '[]',
    '"No serve config"',
    '{"Web":',
    '{"Web":[],"TCP":"none","AllowFunnel":0}',
    '{"error":"daemon unavailable"}',
    '{"Web":{"pc-home.tailnet.ts.net:443":null}}',
    '{"TCP":{"not-a-port":{}}}',
    '{"AllowFunnel":{"pc-home.tailnet.ts.net:443":"true"}}',
  ];
  for (const stdout of malformed) {
    assert.deepEqual(
      parseTailscaleServeConfig(outcome(stdout)),
      { funnel: 'unknown', serve: 'unknown' },
      `stdout=${stdout}`,
    );
  }
  // Generic error text is not one of the anchored empty diagnostics.
  assert.deepEqual(
    parseTailscaleServeConfig(outcome('', 'Logged out.', false)),
    { funnel: 'unknown', serve: 'unknown' },
  );
});

test('H2-8 failed/timed-out probe with partial stdout is never closed, even with an empty diagnostic', () => {
  const unknown = { funnel: 'unknown', serve: 'unknown' };
  // Truncated JSON on stdout + a whitelisted diagnostic on stderr.
  assert.deepEqual(
    parseTailscaleServeConfig({ ok: false, stdout: '{"Web":', stderr: 'No serve config.', notFound: false }),
    unknown,
  );
  // Same partial output after a timeout: a killed probe proves nothing.
  assert.deepEqual(
    parseTailscaleServeConfig({
      ok: false,
      stdout: '{"Web":',
      stderr: 'No serve config.',
      notFound: false,
      timedOut: true,
    }),
    unknown,
  );
  assert.deepEqual(
    parseTailscaleServeConfig({
      ok: false,
      stdout: '',
      stderr: 'No serve config.',
      notFound: false,
      timedOut: true,
    }),
    unknown,
  );
  // Sanity: a clean non-zero exit with the anchored diagnostic is still closed.
  assert.deepEqual(
    parseTailscaleServeConfig({ ok: false, stdout: '', stderr: 'No serve config.', notFound: false }),
    { funnel: 'closed', serve: 'closed' },
  );
});

test('H2-8 truncated stdout with diagnostic blocks Off and never launches a replacement', async () => {
  const dir = await tempDir();
  const { runner, calls } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json' || key === 'tailscale funnel status --json') {
      throw Object.assign(new Error('timed out'), {
        stdout: '{"Web":',
        stderr: 'No serve config.',
        killed: true,
      });
    }
    if (key === 'tailscale serve reset' || key === 'tailscale funnel reset') return ok();
    if (key === 'cloudflared --version') return fail('not installed');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }) });

  const off = await applyRemoteAccessMode('off', settings, runner);
  assert.equal(off.ok, false);
  assert.notEqual(off.updatedRemoteAccess.mode, 'off');
  assert.deepEqual(off.status.unverifiedDoors, ['tailscale-funnel', 'tailscale-serve']);

  const open = await applyRemoteAccessMode('tailscale-serve', settings, runner);
  assert.equal(open.ok, false);
  assert.ok(!calls.some((call) => call.args.includes('--bg')), 'ห้ามเปิดประตูใหม่เมื่อตรวจสถานะไม่ได้');
});

test('H2-8 non-empty Foreground/Services are not a both-closed shape', () => {
  const cases = [
    '{"Foreground":{"session-a":{}}}',
    '{"Services":{"svc:a":{"TCP":{}}}}',
  ];
  for (const stdout of cases) {
    const parsed = parseTailscaleServeConfig(outcome(stdout));
    assert.notDeepEqual(parsed, { funnel: 'closed', serve: 'closed' }, stdout);
    assert.equal(parsed.serve, 'open', `${stdout} ต้องไม่ถูกนับว่าปิด`);
  }
  assert.deepEqual(
    parseTailscaleServeConfig(outcome('{"Foreground":{},"Services":{}}')),
    { funnel: 'closed', serve: 'closed' },
    'เฉพาะ Foreground/Services ว่าง/null/ไม่มีคีย์เท่านั้นที่นับว่าปิด',
  );
});

test('H2-8 non-empty Foreground/Services are refused by Off', async () => {
  for (const payload of ['{"Foreground":{"session-a":{}}}', '{"Services":{"svc:a":{"TCP":{}}}}']) {
    const dir = await tempDir();
    const { runner, calls } = fixtureRunner(outcome(payload));
    const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-serve' }) });
    const off = await applyRemoteAccessMode('off', settings, runner);
    assert.equal(off.ok, false, payload);
    assert.notEqual(off.updatedRemoteAccess.mode, 'off', payload);
    assert.ok(!calls.some((call) => call.args.includes('--bg')), 'ห้ามเปิดประตูใหม่');
  }
});

test('H2-7 unverified final probe after a clean teardown keeps the previous mode', async () => {
  const dir = await tempDir();
  let statusCalls = 0;
  const { runner } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json' || key === 'tailscale funnel status --json') {
      statusCalls += 1;
      // first observation + post-teardown observation are clean, then the
      // final verification probes are malformed/timed out.
      if (statusCalls <= 4) return ok('{}');
      throw Object.assign(new Error('timed out'), {
        stdout: '{"Web":',
        stderr: 'No serve config.',
        killed: true,
      });
    }
    if (key === 'tailscale serve reset' || key === 'tailscale funnel reset') return ok();
    if (key === 'cloudflared --version') return fail('not installed');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }) });

  const result = await applyRemoteAccessMode('off', settings, runner);
  assert.equal(result.ok, false);
  assert.equal(result.updatedRemoteAccess.mode, 'tailscale-funnel', 'ห้ามบันทึก off เมื่อตรวจสถานะสุดท้ายไม่ได้');
  assert.deepEqual(result.status.unverifiedDoors, ['tailscale-funnel', 'tailscale-serve']);
  assert.match(result.error ?? '', /ยืนยัน|ตรวจสอบสถานะ/);
});

test('H2-8 nested public listener under Foreground/Services is Funnel only (never counted twice)', async () => {
  const dir = await tempDir();
  const nestedFunnel = JSON.stringify({
    Foreground: {
      'session-a': {
        TCP: { '443': { HTTPS: true } },
        Web: { 'pc-home.tailnet.ts.net:443': { Handlers: { '/': { Proxy: loopback } } } },
        AllowFunnel: { 'pc-home.tailnet.ts.net:443': true },
      },
    },
  });
  const nestedServiceFunnel = JSON.stringify({
    Services: {
      'svc:a': {
        TCP: { '443': { HTTPS: true } },
        Web: { 'pc-home.tailnet.ts.net:443': { Handlers: { '/': { Proxy: loopback } } } },
        AllowFunnel: { 'pc-home.tailnet.ts.net:443': true },
      },
    },
  });

  for (const payload of [nestedFunnel, nestedServiceFunnel]) {
    // Endpoint-level classification: a single nested public listener is Funnel
    // open and Serve closed, never both (§3.4.2 (4)(5)).
    assert.deepEqual(parseTailscaleServeConfig(outcome(payload)), { funnel: 'open', serve: 'closed' });

    const { runner } = fixtureRunner(outcome(payload));
    const status = await getRemoteAccessStatus(settingsFor(dir), runner);
    assert.equal(status.tailscale.funnelState, 'open', payload);
    assert.equal(status.tailscale.serveState, 'closed', `${payload} ต้องไม่นับ 1 public listener เป็น Serve`);
    assert.equal(status.tailscale.funnelEnabled, true);
    assert.equal(status.tailscale.serveEnabled, false);
  }
});

test('H2-8 exit-zero diagnostic with a non-clean stderr is unknown, not closed', async () => {
  const dir = await tempDir();
  // stdout says "nothing configured" but stderr is a generic connection error:
  // the clean stdout diagnostic alone is not closure evidence (§3.4.2 (2c)(3)).
  assert.deepEqual(
    parseTailscaleServeConfig(outcome('No serve config.', 'failed to connect to local tailscaled', true)),
    { funnel: 'unknown', serve: 'unknown' },
  );

  const { runner } = fixtureRunner(outcome('No serve config.', 'failed to connect to local tailscaled', true));
  const status = await getRemoteAccessStatus(settingsFor(dir), runner);
  assert.equal(status.tailscale.funnelState, 'unknown');
  assert.equal(status.tailscale.serveState, 'unknown');
  assert.deepEqual(status.unverifiedDoors, ['tailscale-funnel', 'tailscale-serve']);
  assert.equal(status.options.find((option) => option.mode === 'off')?.active, false);
});

test('H2-7 Funnel→Serve with closed Serve and malformed Funnel keeps the previous Funnel mode', async () => {
  const dir = await tempDir();
  const funnelJson = JSON.stringify({
    TCP: { '443': { HTTPS: true } },
    Web: { 'node.tailnet.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
    AllowFunnel: { 'node.tailnet.ts.net:443': true },
  });
  let funnelStatusCalls = 0;
  const { runner } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return ok('{}'); // Serve never actually comes up
    if (key === 'tailscale funnel status --json') {
      funnelStatusCalls += 1;
      if (funnelStatusCalls === 1) return ok(funnelJson); // Funnel open before the switch
      if (funnelStatusCalls === 2) return ok('{}'); // clean after teardown (closure passes)
      return fail('ตรวจสถานะ Funnel ไม่สำเร็จ'); // malformed final probe → unverified
    }
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') return ok();
    if (key === 'tailscale serve --bg http://127.0.0.1:3000') return ok(); // "opens" but never reflects
    if (key === 'cloudflared --version') return fail('not installed');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }) });

  const result = await applyRemoteAccessMode('tailscale-serve', settings, runner);
  assert.equal(result.ok, false);
  assert.equal(
    result.updatedRemoteAccess.mode,
    'tailscale-funnel',
    'ห้ามบันทึก off เมื่อเหลือเพียงประตูที่ยืนยันสถานะไม่ได้ — คงโหมด Funnel เดิมไว้',
  );
  assert.deepEqual(result.status.unverifiedDoors, ['tailscale-funnel']);
});

test('H2-7 residual: Serve เปิดแล้วแต่ตรวจสถานะสุดท้ายผิดรูป ต้องคงโหมดเดิม ไม่ใช่ Serve ที่ยืนยันไม่ได้', async () => {
  const dir = await tempDir();
  const funnelJson = JSON.stringify({
    TCP: { '443': { HTTPS: true } },
    Web: { 'node.tailnet.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
    AllowFunnel: { 'node.tailnet.ts.net:443': true },
  });
  let serveStatusCalls = 0;
  let funnelStatusCalls = 0;
  const { runner } = mockRunner((file, args) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') {
      serveStatusCalls += 1;
      // Serve ปิดอยู่ก่อนสลับ (2 ครั้งแรก) แล้วโพรบหลังเปิดประตูผิดรูป (timeout)
      if (serveStatusCalls <= 2) return ok('{}');
      throw Object.assign(new Error('timed out'), {
        stdout: '{"Web":',
        stderr: 'No serve config.',
        killed: true,
      });
    }
    if (key === 'tailscale funnel status --json') {
      funnelStatusCalls += 1;
      if (funnelStatusCalls === 1) return ok(funnelJson); // Funnel เปิดอยู่ก่อนสลับ
      return ok('{}'); // ปิดแล้วหลัง teardown
    }
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') return ok();
    if (key === 'tailscale serve --bg http://127.0.0.1:3000') return ok(); // "เปิด" แต่ไม่สะท้อนสถานะจริง
    if (key === 'cloudflared --version') return fail('not installed');
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
  const settings = settingsFor(dir, { remoteAccess: remoteAccess({ mode: 'tailscale-funnel' }) });

  const result = await applyRemoteAccessMode('tailscale-serve', settings, runner);
  assert.equal(result.ok, false);
  assert.equal(
    result.updatedRemoteAccess.mode,
    'tailscale-funnel',
    'ห้ามบันทึก Serve ที่ยืนยันไม่ได้ — ต้องคงโหมดที่เปิดก่อน teardown (Funnel เดิม)',
  );
  assert.equal(result.status.mode, 'tailscale-funnel', 'status ที่คืนต้องสะท้อนโหมดเดิมที่คงไว้');
  assert.deepEqual(result.status.unverifiedDoors, ['tailscale-serve']);
  assert.match(result.error ?? '', /ยืนยันไม่ได้/);
});

test('H2-9 listenPort ใช้เปิดประตูที่พอร์ตจริง ไม่ใช่ settings.server.port', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir, { server: { port: 9999, bindHost: '127.0.0.1' } });

  const status = await getRemoteAccessStatus(settings, remoteAccessRunner({ funnelOn: false }).runner, 3000);
  assert.equal(status.port, 3000, 'status.port ต้องเป็น listenPort จริง ไม่ใช่ settings.server.port');

  const { runner: funnelRunner, calls: funnelCalls } = remoteAccessRunner({ funnelOn: false });
  const funnel = await applyRemoteAccessMode('tailscale-funnel', settings, funnelRunner, 3000);
  assert.equal(funnel.ok, true);
  assert.equal(funnel.status.port, 3000);
  const funnelStart = funnelCalls.find((call) => call.args[0] === 'funnel' && call.args.includes('--bg'));
  assert.deepEqual(funnelStart?.args, ['funnel', '--bg', 'http://127.0.0.1:3000']);

  const { runner: serveRunner, calls: serveCalls } = remoteAccessRunner({ funnelOn: false });
  const serve = await applyRemoteAccessMode('tailscale-serve', settings, serveRunner, 3000);
  assert.equal(serve.ok, true);
  assert.equal(serve.status.port, 3000);
  const serveStart = serveCalls.find((call) => call.args[0] === 'serve' && call.args.includes('--bg'));
  assert.deepEqual(serveStart?.args, ['serve', '--bg', 'http://127.0.0.1:3000']);

  const allCalls = [...funnelCalls, ...serveCalls];
  assert.ok(
    !allCalls.some((call) => call.args.join(' ').includes('127.0.0.1:9999')),
    'ห้ามใช้พอร์ตจาก settings.server.port ในการเปิดประตู',
  );
});
