import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BlockedRule, Choice, RemoteAccessSettings, Settings } from '../types';
import { parseBotList, type CliRunOptions, type CliRunner, type CliRunResult } from './orca-cli';
import {
  emptyDepartmentsConfig,
  loadDepartmentsConfig,
  saveDepartmentsConfig,
  syncDepartments,
  type SundayDepartmentsFile,
} from './departments';
import { getQuotaSnapshot, loadSundayThresholds, resetQuotaCliCache, type QuotaSnapshot } from './quota';
import { reorderByQuota } from './autopick';
import { applyRemoteAccessMode, getRemoteAccessStatus, resetRemoteAccessState } from './remote-access';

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

type Handler = (file: string, args: string[], options?: CliRunOptions) => CliRunResult;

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
  const thresholds = loadSundayThresholds(settings);
  assert.equal(thresholds?.gates.reserve.fiveHour, 50);
  assert.equal(thresholds?.gates.stop.fiveHour, 80);

  const snapshot = await getQuotaSnapshot(settings);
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
  const withDefaultFile = await getQuotaSnapshot(settings);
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
  const withNewFile = await getQuotaSnapshot(settings, { forceRefresh: true });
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
    const snapshot = await getQuotaSnapshot(settingsFor(dir));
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
    const snapshot = await getQuotaSnapshot(settingsFor(dir));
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
  const snapshot = await getQuotaSnapshot(settingsFor(dir));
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
  const snapshot = await getQuotaSnapshot(settingsFor(dir));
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
  const first = await getQuotaSnapshot(settings, { cliRunner: runner });
  assert.equal(first.source, 'orca-cli');
  assert.equal(calls.length, 1);
  assert.equal(unitOf(first, 'claude').status, 'ready');

  const second = await getQuotaSnapshot(settings, { cliRunner: runner });
  assert.equal(calls.length, 1, 'ต้องใช้แคช 60 วิ');
  assert.equal(second.source, 'orca-cli');

  await getQuotaSnapshot(settings, { cliRunner: runner, forceRefresh: true });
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
  const snapshot = await getQuotaSnapshot(settingsFor(dir));
  assert.equal(snapshot.thresholdsLoaded, false);
  const choices = [choice('codex'), choice('claude')];
  const result = reorderByQuota(choices, snapshot, { coordinatorProvider: 'claude', blockedRules: [] });
  assert.deepEqual(result.ordered, choices);
  assert.equal(result.changed, false);
  assert.equal(result.eligibleCount, 2);
  assert.equal(result.ineligibleItems.length, 0);
});

test('Auto-pick เคารพ globalBlocked และไม่เพิ่มโมเดลนอกรายการ', async () => {
  const dir = await tempDir();
  await writeThresholds(dir);
  await writeLatest(dir, [
    providerOf('claude', { fiveHour: { usedPercent: 10 } }),
    providerOf('codex', { fiveHour: { usedPercent: 10 } }),
    providerOf('opencodeGo', { fiveHour: { usedPercent: 10 } }),
  ]);
  const snapshot = await getQuotaSnapshot(settingsFor(dir));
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

function remoteAccessRunner(options: { loggedIn?: boolean; cloudflared?: boolean } = {}) {
  const loggedIn = options.loggedIn !== false;
  return mockRunner((file, args, runOptions) => {
    const key = `${file} ${args.join(' ')}`;
    if (key === 'tailscale version') return ok('1.104.7\n  tailscale commit: abcdef');
    if (key === 'tailscale status --json') {
      return ok(JSON.stringify({ BackendState: loggedIn ? 'Running' : 'NeedsLogin', Self: { DNSName: 'node.tailnet.ts.net.' } }));
    }
    if (key === 'tailscale serve status --json') return ok('{}');
    if (key === 'tailscale funnel status --json') {
      return ok(
        JSON.stringify({
          AllowFunnel: { 'node.tailnet.ts.net:443': true },
          TCP: { '443': { HTTPS: true } },
          Web: { 'node.tailnet.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
        }),
      );
    }
    if (key === 'tailscale funnel reset' || key === 'tailscale serve reset') return ok();
    if (key === 'tailscale funnel --bg http://127.0.0.1:3000' || key === 'tailscale serve --bg http://127.0.0.1:3000') {
      return ok();
    }
    if (key === 'cloudflared --version') {
      return options.cloudflared === false ? fail('ไม่พบ cloudflared') : ok('cloudflared version 2026.1.0 (built 2026-01-01)');
    }
    if (key.startsWith('cloudflared tunnel run ')) {
      assert.equal(runOptions?.background, true);
      return { stdout: '', stderr: '', pid: 999_999, stop: () => undefined };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${key}`);
  });
}

test('ตรวจสถานะ 4 โหมดพร้อมคำแนะนำภาษาไทยเมื่อยังไม่ตั้งค่า Cloudflare', async () => {
  const dir = await tempDir();
  const { runner } = remoteAccessRunner();
  const status = await getRemoteAccessStatus(settingsFor(dir), runner);
  assert.equal(status.bindHost, '127.0.0.1');
  assert.equal(status.port, 3000);
  assert.equal(status.mode, 'off');
  assert.equal(status.tailscale.installed, true);
  assert.equal(status.tailscale.loggedIn, true);
  assert.equal(status.tailscale.dnsName, 'node.tailnet.ts.net');
  assert.equal(status.tailscale.funnelEnabled, true);
  assert.deepEqual(
    status.options.map((option) => option.mode),
    ['tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel', 'off'],
  );
  const cloudflare = status.options.find((option) => option.mode === 'cloudflare-tunnel');
  assert.equal(cloudflare?.available, false);
  assert.match(cloudflare?.reason ?? '', /โดเมนส่วนตัว/);
  assert.ok((cloudflare?.setupSteps ?? []).length > 0);
  assert.equal(status.options.find((option) => option.mode === 'off')?.active, true);
});

test('สลับ off → tailscale-funnel → tailscale-serve → off พร้อม teardown ก่อนเปิดใหม่', async () => {
  const dir = await tempDir();
  const settings = settingsFor(dir);

  const first = remoteAccessRunner();
  const funnel = await applyRemoteAccessMode('tailscale-funnel', settings, first.runner);
  assert.equal(funnel.ok, true);
  assert.equal(funnel.updatedRemoteAccess.mode, 'tailscale-funnel');
  assert.equal(funnel.updatedRemoteAccess.tailscaleFunnel.url, 'https://node.tailnet.ts.net');
  const funnelStart = first.calls.findIndex((call) => call.args[0] === 'funnel' && call.args.includes('--bg'));
  const resetBeforeFunnel = first.calls.findIndex(
    (call) => call.file === 'tailscale' && call.args.join(' ') === 'serve reset',
  );
  assert.ok(resetBeforeFunnel >= 0 && resetBeforeFunnel < funnelStart, 'ต้อง reset ก่อนเปิด Funnel');
  const funnelArgs = first.calls[funnelStart].args;
  assert.deepEqual(funnelArgs, ['funnel', '--bg', 'http://127.0.0.1:3000']);

  const settingsWithFunnel: Settings = { ...settings, remoteAccess: funnel.updatedRemoteAccess };
  const second = remoteAccessRunner();
  const serve = await applyRemoteAccessMode('tailscale-serve', settingsWithFunnel, second.runner);
  assert.equal(serve.ok, true);
  assert.equal(serve.updatedRemoteAccess.mode, 'tailscale-serve');
  const serveStart = second.calls.findIndex((call) => call.args[0] === 'serve' && call.args.includes('--bg'));
  const funnelReset = second.calls.findIndex((call) => call.args.join(' ') === 'funnel reset');
  const serveReset = second.calls.findIndex((call) => call.args.join(' ') === 'serve reset');
  assert.ok(funnelReset >= 0 && funnelReset < serveStart, 'ต้องปิด Funnel เดิมก่อนเปิด Serve');
  assert.ok(serveReset >= 0 && serveReset < serveStart, 'ต้อง reset Serve เดิมก่อนเปิดใหม่');
  assert.deepEqual(second.calls[serveStart].args, ['serve', '--bg', 'http://127.0.0.1:3000']);

  const settingsWithServe: Settings = { ...settings, remoteAccess: serve.updatedRemoteAccess };
  const third = remoteAccessRunner();
  const off = await applyRemoteAccessMode('off', settingsWithServe, third.runner);
  assert.equal(off.ok, true);
  assert.equal(off.updatedRemoteAccess.mode, 'off');
  assert.equal(off.status.activeUrl, null);
  assert.ok(third.calls.some((call) => call.args.join(' ') === 'funnel reset'));
  assert.ok(third.calls.some((call) => call.args.join(' ') === 'serve reset'));
  assert.ok(!third.calls.some((call) => call.args.includes('--bg')), 'โหมด off ต้องไม่เปิดประตูใหม่');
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
      cloudflareTunnel: { configured: true, hostname: 'random-name.trycloudflare.com', tunnelName: 'quick', accessConfigured: false },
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
      return { stdout: '', stderr: '', pid: 999_998, stop: () => { stopped += 1; } };
    }
    return fail(`ไม่คาดคิดคำสั่ง: ${file} ${args.join(' ')}`);
  });

  const opened = await applyRemoteAccessMode('cloudflare-tunnel', settings, runner);
  assert.equal(opened.ok, true);
  assert.equal(opened.updatedRemoteAccess.mode, 'cloudflare-tunnel');
  assert.equal(opened.status.cloudflare.running, true);

  const settingsWithTunnel: Settings = { ...settings, remoteAccess: opened.updatedRemoteAccess };
  const closed = await applyRemoteAccessMode('off', settingsWithTunnel, runner);
  assert.equal(closed.ok, true);
  assert.equal(closed.updatedRemoteAccess.mode, 'off');
  assert.equal(closed.status.cloudflare.running, false);
  assert.equal(stopped, 1, 'ต้องหยุด cloudflared ที่แอปคุม');
});
