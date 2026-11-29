import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  Store,
  defaultDataDir,
  defaultProfile,
  hashPasswordAsync,
  normalizePairingCode,
  sha256Hex,
  verifyPasswordAsync,
} from './store';
import { evaluateWarnings, validateAllowedReadPath, validateProfile } from './policy';
import { migrateProfile, migrateSettings } from './migration';
import {
  PAIRING_CODE_TTL_MS,
  RESET_COOLDOWN_MS,
  SECURITY_AUDIT_MAX_ENTRIES,
  SESSION_REMEMBER_MS,
  SettingsCorruptError,
  SetupConflictError,
  type Choice,
  type Profile,
  type Settings,
} from './types';

const execFileAsync = promisify(execFile);

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'orca-w1-'));
  dirs.push(dir);
  return dir;
}

async function newStore(): Promise<{ dir: string; store: Store }> {
  const dir = await tempDir();
  const store = new Store(dir);
  await store.init();
  return { dir, store };
}

const IDS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
];

const CLAUDE: Choice = { provider: 'claude', agent: 'claude', model: 'opus', effort: 'high' };

function choice(model: string, provider = 'claude', agent = 'claude'): Choice {
  return { provider, agent, model, effort: 'high' };
}

function baseProfile(index = 0, name = 'ทดสอบ'): Profile {
  const profile = defaultProfile(name, ['dev']);
  profile.id = IDS[index % IDS.length];
  return profile;
}

const OPTIONS = {
  optionsByProvider: {
    claude: { label: 'Claude', agentIds: ['claude'], models: [{ id: 'opus', efforts: ['high'] }] },
    codex: { label: 'Codex', agentIds: ['codex'], models: [{ id: 'gpt', efforts: ['low'], slugPattern: 'gpt-{effort}' }] },
  },
  departments: {
    dev: { label: 'แผนกพัฒนา', bot: 'Tuesday', selected: { agent: 'claude', model: 'opus', effort: 'high' }, notes: '' },
  },
};

// H1-1: migration v1→v2 + backups/pre-v2-* ก่อนเขียนทับ และไม่เสียข้อมูลเดิม
test('migration v1→v2 สำรองข้อมูลและเติมฟิลด์ความปลอดภัยครบ', async () => {
  const dir = await tempDir();
  await mkdir(path.join(dir, 'profiles'), { recursive: true });
  const v1Settings = {
    schemaVersion: 1,
    optionsPath: path.join(dir, 'options.json'),
    coordinatorProvider: 'claude',
    passwordHash: 'aa'.repeat(64),
    passwordSalt: 'bb'.repeat(16),
    server: { port: 3100, tailscaleUrl: 'https://demo-node.tailnet.invalid' },
    desktop: { autoStart: false, minimizeToTray: true, autoCheckUpdates: false },
    globalBlocked: [{ id: 'blk-1', provider: 'codex', model: '*', effort: 'ultra', reason: 'ห้ามใช้ ultra' }],
  };
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify(v1Settings));
  const v1Profile = {
    id: IDS[0],
    name: 'โปรไฟล์เดิม',
    departments: {
      dev: {
        workers: [CLAUDE],
        reviewersEnabled: true,
        reviewers: [choice('opus')],
      },
    },
  };
  await writeFile(path.join(dir, 'profiles', 'legacy.json'), JSON.stringify(v1Profile));

  const store = new Store(dir);
  await store.init();

  const settings = await store.getSettings();
  assert.equal(settings.schemaVersion, 2);
  assert.equal(settings.server.bindHost, '127.0.0.1');
  assert.equal(settings.server.port, 3100);
  assert.equal(settings.remoteAccess.mode, 'off');
  assert.equal(settings.remoteAccess.preferredMode, 'tailscale-funnel');
  assert.equal(settings.remoteAccess.tailscaleFunnel.url, 'https://demo-node.tailnet.invalid');
  assert.ok(settings.sundayThresholdsPath.endsWith('thresholds.json'));
  assert.ok(settings.sundayLatestReadingPath.endsWith(path.join('readings', 'latest.json')));
  assert.equal(settings.desktop.autoStart, false);
  assert.equal(settings.desktop.autoCheckUpdates, false);
  assert.equal(settings.globalBlocked[0].id, 'blk-1');
  assert.equal(settings.passwordHash, v1Settings.passwordHash);

  const backups = await readdir(path.join(dir, 'backups'));
  const backupName = backups.find((name) => name.startsWith('pre-v2-'));
  assert.ok(backupName, 'ต้องมี backups/pre-v2-*');
  const backupSettings = JSON.parse(await readFile(path.join(dir, 'backups', backupName, 'settings.json'), 'utf8'));
  assert.equal(backupSettings.schemaVersion, 1, 'ไฟล์สำรองต้องเป็นของเดิมก่อน migrate');
  const backupProfile = JSON.parse(await readFile(path.join(dir, 'backups', backupName, 'profiles', 'legacy.json'), 'utf8'));
  assert.equal(backupProfile.schemaVersion, undefined);

  const profiles = await store.listProfiles();
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].schemaVersion, 2);
  assert.equal(profiles[0].departments.dev.escalation.failThreshold, 2);
  assert.equal(profiles[0].departments.dev.escalation.enabled, true);
  assert.equal(profiles[0].departments.dev.swarm.quotaGuardMinRemainingPercent, 30);
  assert.equal(profiles[0].departments.dev.autoPick.enabled, false);
  assert.deepEqual(profiles[0].departments.dev.blocked, []);
  assert.deepEqual(profiles[0].departments.dev.workers, [CLAUDE]);

  await store.init();
  const backupsAfter = await readdir(path.join(dir, 'backups'));
  assert.equal(backupsAfter.length, backups.length, 'init ซ้ำไม่ควรสำรองใหม่');
});

// H1-2: 11 ตัวผ่าน, 12 ตัวและตัวซ้ำปฏิเสธ (workers / reviewers / escalationWorkers)
test('รับได้สูงสุด 11 ตัวและห้ามตัวเลือกซ้ำทุกรายการ', async () => {
  const { store } = await newStore();
  const eleven = Array.from({ length: 11 }, (_, index) => choice(`m${index}`));
  const twelve = [...eleven, choice('m11')];

  const ok = baseProfile(0, 'สิบเอ็ด');
  ok.departments.dev.workers = eleven;
  await store.saveProfile(ok);

  const tooMany = baseProfile(1, 'สิบสอง');
  tooMany.departments.dev.workers = twelve;
  await assert.rejects(store.saveProfile(tooMany), /11 รายการ/);

  const duplicateWorkers = baseProfile(2, 'ซ้ำคนทำ');
  duplicateWorkers.departments.dev.workers = [CLAUDE, { ...CLAUDE }];
  await assert.rejects(store.saveProfile(duplicateWorkers), /ซ้ำ/);

  const duplicateReviewers = baseProfile(3, 'ซ้ำคนตรวจ');
  duplicateReviewers.departments.dev.reviewers = [choice('opus'), choice('opus')];
  await assert.rejects(store.saveProfile(duplicateReviewers), /ซ้ำ/);

  const duplicateEscalation = baseProfile(4, 'ซ้ำยกระดับ');
  duplicateEscalation.departments.dev.escalation.escalationWorkers = [choice('opus'), choice('opus')];
  await assert.rejects(store.saveProfile(duplicateEscalation), /ซ้ำ/);
});

// H1-3: bounds ของ escalation / swarm / quotaGuard
test('ตรวจขอบเขต escalation, swarm และ quota guard', async () => {
  const { store } = await newStore();

  for (const failThreshold of [0, 11]) {
    const profile = baseProfile(0, 'ช่วงยกระดับ');
    profile.departments.dev.escalation.failThreshold = failThreshold;
    await assert.rejects(store.saveProfile(profile), /1\.\.10/);
  }
  for (const maxWorkers of [1, 6]) {
    const profile = baseProfile(0, 'ช่วงswarm');
    profile.departments.dev.swarm.maxWorkers = maxWorkers;
    await assert.rejects(store.saveProfile(profile), /2\.\.5/);
  }
  for (const guard of [-1, 91]) {
    const profile = baseProfile(0, 'ช่วงโควตา');
    profile.departments.dev.swarm.quotaGuardMinRemainingPercent = guard;
    await assert.rejects(store.saveProfile(profile), /0\.\.90/);
  }
  for (const guard of [0, 30]) {
    const profile = baseProfile(0, 'โควตาผ่าน');
    profile.departments.dev.swarm.quotaGuardMinRemainingPercent = guard;
    await store.saveProfile(profile);
  }
  for (const maxWorkers of [2, 5]) {
    const profile = baseProfile(0, 'swarm ผ่าน');
    profile.departments.dev.swarm.maxWorkers = maxWorkers;
    await store.saveProfile(profile);
  }
  assert.throws(() => validateProfile({ ...baseProfile(), name: '   ' } as Profile), /ชื่อโปรไฟล์/);
});

// H1-4: active-profile.json ครบทุกฟิลด์ที่บอทอ่าน
test('setActive เขียน active-profile.json พร้อม resolvedSlug และ effectiveStrategy', async () => {
  const { dir, store } = await newStore();
  const optionsPath = path.join(dir, 'options.json');
  await writeFile(optionsPath, JSON.stringify(OPTIONS));
  await store.saveSettings({
    optionsPath,
    sundayThresholdsPath: path.join(dir, 'thresholds.json'),
    sundayLatestReadingPath: path.join(dir, 'latest.json'),
  });
  const profile = baseProfile(0, 'โปรไฟล์ใช้งาน');
  profile.departments.dev.workers = [{ provider: 'codex', agent: 'codex', model: 'gpt', effort: 'low' }];
  profile.departments.dev.reviewersEnabled = true;
  profile.departments.dev.reviewers = [CLAUDE];
  profile.departments.dev.escalation.strategy = 'fallback_list';
  profile.departments.dev.escalation.escalationWorkers = [{ provider: 'claude', agent: 'claude', model: 'opus', effort: 'high' }];

  await store.setActive(profile, {
    departments: [{ key: 'dev', label: 'แผนกพัฒนา', botId: null, botName: 'Tuesday' }],
  });

  const active = JSON.parse(await readFile(path.join(dir, 'active-profile.json'), 'utf8'));
  assert.equal(active.schemaVersion, 2);
  assert.equal(active.coordinatorProvider, 'claude');
  assert.ok(Array.isArray(active.globalBlocked));
  assert.ok(Array.isArray(active.departments.dev.blocked));
  assert.equal(active.departments.dev.label, 'แผนกพัฒนา');
  assert.equal(active.departments.dev.botName, 'Tuesday');
  assert.equal(typeof active.departments.dev.workers[0].resolvedSlug, 'string');
  assert.equal(active.departments.dev.escalation.effectiveStrategy, 'fallback_list');
  assert.equal(active.departments.dev.swarm.reviewerRatio, '1:1');
  assert.equal(active.departments.dev.swarm.quotaGuardMinRemainingPercent, 30);
  assert.equal(active.departments.dev.escalation.escalationWorkers[0].resolvedSlug, 'opus-high');
});

// H1-5: session จำ 30 วันอยู่ข้ามการสร้าง Store ใหม่ และเก็บเฉพาะ hash
test('persistent session 30 วันเก็บเฉพาะ SHA-256 และตรวจได้หลังรีสตาร์ท', async () => {
  const { dir, store } = await newStore();
  await store.setupPasswordAtomic('password-1234');
  const created = await store.createSession(true, 'mobile-web', 'มือถือ');
  const age = created.expiresAtMs - Date.now();
  assert.ok(Math.abs(age - SESSION_REMEMBER_MS) < 60_000, 'อายุควรใกล้ 30 วัน');

  const fresh = new Store(dir);
  await fresh.init();
  assert.equal(await fresh.verifySession(created.token), true);

  const sessions = JSON.parse(await readFile(path.join(dir, 'sessions.json'), 'utf8'));
  assert.equal(sessions.schemaVersion, 1);
  assert.equal(sessions.sessions.length, 1);
  assert.match(sessions.sessions[0].tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(sessions).includes(created.token), false, 'ห้ามเก็บ raw token');
  assert.equal(await fresh.verifySession('not-a-real-token'), false);
  assert.equal(await fresh.revokeSession(created.token), true);
  assert.equal(await fresh.verifySession(created.token), false);
});

// H1-6: คำเตือน 5 กรณี แต่ saveProfile ยังผ่าน
test('evaluateWarnings ครบ 5 กรณี และ saveProfile ไม่บล็อกจากคำเตือน', async () => {
  const { store } = await newStore();
  const settings = await store.getSettings();
  settings.globalBlocked = [{ id: 'blk', provider: 'codex', model: 'gone', effort: '*', reason: 'ห้ามใช้' }];

  const profile = baseProfile(0, 'คำเตือน');
  profile.departments = {
    dev: {
      ...profile.departments.dev,
      workers: [CLAUDE],
      reviewersEnabled: true,
      reviewers: [CLAUDE],
    },
    qa: {
      ...migrateProfile(baseProfile()).departments.dev,
      workers: [{ provider: 'codex', agent: 'codex', model: 'gone', effort: 'low' }],
    },
    ops: {
      ...migrateProfile(baseProfile()).departments.dev,
      swarm: { enabled: true, maxWorkers: 3, reviewerRatio: '1:1', quotaGuardMinRemainingPercent: 30 },
      reviewersEnabled: false,
    },
  };

  const warnings = evaluateWarnings(profile, settings, OPTIONS);
  const codes = new Set(warnings.map((warning) => warning.code));
  assert.ok(codes.has('coordinator-provider'));
  assert.ok(codes.has('reviewer-same-provider'));
  assert.ok(codes.has('missing-model'));
  assert.ok(codes.has('blocked'));
  assert.ok(codes.has('swarm-without-reviewers'));
  assert.ok(warnings.every((warning) => typeof warning.message === 'string' && warning.message.length > 0));

  await store.saveProfile(profile);
  const unreadable = evaluateWarnings(profile, settings, null);
  assert.equal(unreadable[0].code, 'options-unreadable');
});

// H1-7: fail-closed settings + atomic setup
test('settings เสียหายต้อง fail-closed และ setup พร้อมกันสำเร็จเดียว', async () => {
  const brokenDir = await tempDir();
  const brokenFile = path.join(brokenDir, 'settings.json');
  await writeFile(brokenFile, '{broken');
  const broken = new Store(brokenDir);
  await assert.rejects(broken.init(), SettingsCorruptError);
  await assert.rejects(broken.getSettings(), SettingsCorruptError);
  assert.equal(broken.hasCorruptSettings(), true);
  assert.equal(await readFile(brokenFile, 'utf8'), '{broken', 'ห้ามเขียนทับ settings ที่เสีย');

  const emptyDir = await tempDir();
  const store = new Store(emptyDir);
  await store.init();
  const results = await Promise.allSettled([
    store.setupPasswordAtomic('password-one'),
    store.setupPasswordAtomic('password-two'),
  ]);
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok((rejected[0] as PromiseRejectedResult).reason instanceof SetupConflictError);
  const settings = await store.getSettings();
  assert.match(settings.passwordHash || '', /^[a-f0-9]{128}$/);

  // สอง Store instance บนโฟลเดอร์เดียวกัน (จำลองสองโปรเซส) ต้องสำเร็จเดียวเช่นกัน
  const sharedDir = await tempDir();
  const storeA = new Store(sharedDir);
  const storeB = new Store(sharedDir);
  await Promise.all([storeA.init(), storeB.init()]);
  const crossResults = await Promise.allSettled([
    storeA.setupPasswordAtomic('password-a'),
    storeB.setupPasswordAtomic('password-b'),
  ]);
  assert.equal(crossResults.filter((result) => result.status === 'fulfilled').length, 1);
  const crossRejected = crossResults.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
  assert.equal(crossRejected.length, 1);
  assert.ok(crossRejected[0].reason instanceof SetupConflictError);
});

// H1-8: path guard (UNC/device/non-json/นอก root/symlink escape) + async scrypt
test('path guard ปฏิเสธ UNC, device path, นอก root และ symlink escape', async () => {
  const root = await tempDir();
  const outside = await tempDir();
  const valid = path.join(root, 'allowed.json');
  await writeFile(valid, '{}');
  await writeFile(path.join(outside, 'secret.json'), '{}');

  assert.equal(validateAllowedReadPath(valid, [root]), fs.realpathSync(valid));
  assert.throws(() => validateAllowedReadPath('\\\\fileserver\\share\\a.json', [root]), /UNC|เครือข่าย/);
  assert.throws(() => validateAllowedReadPath('\\\\?\\C:\\a.json', [root]), /UNC|เครือข่าย|device/);
  assert.throws(() => validateAllowedReadPath(path.join(root, 'a.txt'), [root]), /\.json/);
  assert.throws(() => validateAllowedReadPath(path.join(root, 'a\0.json'), [root]), /ไม่ถูกต้อง/);
  assert.throws(() => validateAllowedReadPath(path.join(outside, 'secret.json'), [root]), /นอกโฟลเดอร์/);
  assert.throws(() => validateAllowedReadPath(path.join(root, 'missing.json'), [root], { mustExist: true }), /ไม่พบไฟล์/);

  const link = path.join(root, 'link');
  try {
    await symlink(outside, link, 'junction');
    assert.throws(() => validateAllowedReadPath(path.join(link, 'secret.json'), [root]), /นอกโฟลเดอร์/);
  } finally {
    await rm(link, { force: true, recursive: false }).catch(() => undefined);
  }
});

test('scrypt ทำงานแบบ async และบังคับความยาวรหัสผ่าน 8..128', async () => {
  const promise = hashPasswordAsync('password-16chars');
  assert.ok(promise instanceof Promise);
  const record = await promise;
  assert.match(record.hash, /^[a-f0-9]{128}$/);
  assert.match(record.salt, /^[a-f0-9]{32}$/);
  assert.notEqual(record.hash, 'password-16chars');
  assert.equal(await verifyPasswordAsync('password-16chars', record.hash, record.salt), true);
  assert.equal(await verifyPasswordAsync('wrong-password', record.hash, record.salt), false);
  // ตรวจความยาวก่อน scrypt เสมอ: รหัส 7/129 ตัวต้องไม่ถูกตรวจแบบหลุด bounds
  assert.equal(await verifyPasswordAsync('1234567', record.hash, record.salt), false);
  assert.equal(await verifyPasswordAsync('x'.repeat(129), record.hash, record.salt), false);
  await assert.rejects(hashPasswordAsync('1234567'), /8\.\.128/);
  await assert.rejects(hashPasswordAsync('x'.repeat(129)), /8\.\.128/);
});

// H1-9: pairing single-use (ทั้งแบบลำดับและเรียกซ้อนในจังหวะเดียว)
test('รหัสจับคู่ใช้ได้ครั้งเดียวและออก device token 256-bit', async () => {
  const { store } = await newStore();
  const created = store.createPairingCode(1_000);
  assert.match(created.code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
  assert.equal(new Date(created.expiresAt).getTime(), 1_000 + PAIRING_CODE_TTL_MS);

  const first = store.redeemPairingCodeAtomic(created.code, 'มือถือ', 'Android · Chrome', 2_000);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.ok(first.token.length >= 43, 'token ควรมีอย่างน้อย 256-bit base64url');
  assert.equal(first.device.name, 'มือถือ');
  const second = store.redeemPairingCodeAtomic(created.code, 'มือถือสอง', 'iOS · Safari', 2_001);
  assert.deepEqual(second, { ok: false, reason: 'invalid_or_expired' });

  const next = store.createPairingCode(3_000);
  const results = [
    store.redeemPairingCodeAtomic(next.code, 'A', 'UA', 3_100),
    store.redeemPairingCodeAtomic(next.code, 'B', 'UA', 3_100),
  ];
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.filter((result) => !result.ok).length, 1);
  assert.equal(store.listPairedDevices().length, 2);
});

// H1-10: หมดอายุหลัง 10 นาที
test('รหัสจับคู่หมดอายุที่ 10 นาที', async () => {
  const { store } = await newStore();
  const created = store.createPairingCode(10_000);
  const expired = store.redeemPairingCodeAtomic(created.code, 'มือถือ', 'UA', 10_000 + PAIRING_CODE_TTL_MS + 1);
  assert.deepEqual(expired, { ok: false, reason: 'invalid_or_expired' });
  const later = store.createPairingCode(20_000);
  assert.equal(store.redeemPairingCodeAtomic(later.code, 'มือถือ', 'UA', 20_000 + PAIRING_CODE_TTL_MS - 1).ok, true);
});

// H1-11: devices.json hash-only, lastUsedAt, revoke, backup ไม่มี devices/sessions
test('devices.json เก็บเฉพาะ hash, revoke มีผลทันที และ backup ไม่มี devices/sessions', async () => {
  const { dir, store } = await newStore();
  const created = store.createPairingCode(5_000);
  const redeemed = store.redeemPairingCodeAtomic(created.code, 'มือถือหลัก', 'Android · Chrome', 5_000);
  assert.equal(redeemed.ok, true);
  if (!redeemed.ok) return;

  const devicesText = await readFile(path.join(dir, 'devices.json'), 'utf8');
  assert.equal(devicesText.includes(redeemed.token), false, 'ห้ามเก็บ raw device token');
  assert.equal(devicesText.includes(normalizePairingCode(created.code)), false, 'ห้ามเก็บ raw pairing code');
  const devicesFile = JSON.parse(devicesText);
  assert.match(devicesFile.devices[0].tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(devicesFile.devices[0].tokenHash, sha256Hex(redeemed.token));

  const listed = store.listPairedDevices(redeemed.device.id);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].isCurrent, true);
  assert.equal('tokenHash' in listed[0], false);

  const firstLastUsed = devicesFile.devices[0].lastUsedAt;
  const verified = store.verifyDeviceToken(redeemed.token, 5_000 + 6 * 60 * 1000);
  assert.ok(verified);
  assert.equal(verified?.id, redeemed.device.id);
  const updated = JSON.parse(await readFile(path.join(dir, 'devices.json'), 'utf8'));
  assert.notEqual(updated.devices[0].lastUsedAt, firstLastUsed);
  assert.equal(updated.devices[0].createdAt, devicesFile.devices[0].createdAt);
  assert.equal(store.verifyDeviceToken('wrong-token'), null);

  assert.equal(store.revokePairedDevice(redeemed.device.id), true);
  assert.equal(store.verifyDeviceToken(redeemed.token), null);

  const other = store.createPairingCode(7_000);
  const otherRedeem = store.redeemPairingCodeAtomic(other.code, 'มือถือสอง', 'iOS · Safari', 7_000);
  assert.equal(otherRedeem.ok, true);
  const backup = await store.exportBackup();
  const backupText = JSON.stringify(backup);
  assert.equal('devices' in backup, false);
  assert.equal('sessions' in backup, false);
  assert.equal('passwordHash' in (backup.settings || {}), false, 'ห้ามส่ง passwordHash ใน backup');
  assert.equal('passwordSalt' in (backup.settings || {}), false, 'ห้ามส่ง passwordSalt ใน backup');
  assert.equal(backupText.includes(normalizePairingCode(other.code)), false);
  if (otherRedeem.ok) assert.equal(backupText.includes(otherRedeem.token), false);
  assert.ok(Array.isArray(backup.profiles));
  assert.equal(backup.schemaVersion, 2);
});

// เมธอดเสริมของ pairing: สร้างใหม่แทนรหัสเก่า, ยกเลิก, revoke-all
test('รหัสจับคู่ใหม่แทนรหัสเก่า, ยกเลิกได้ และเพิกถอนทั้งหมดได้', async () => {
  const { store } = await newStore();
  const first = store.createPairingCode(1_000);
  const second = store.createPairingCode(2_000);
  assert.equal(store.redeemPairingCodeAtomic(first.code, 'A', 'UA', 2_100).ok, false);
  const redeemed = store.redeemPairingCodeAtomic(second.code, 'B', 'UA', 2_100);
  assert.equal(redeemed.ok, true);

  const third = store.createPairingCode(3_000);
  store.cancelPendingPairing();
  assert.equal(store.redeemPairingCodeAtomic(third.code, 'C', 'UA', 3_100).ok, false);

  assert.equal(store.revokeAllPairedDevices(), 1);
  assert.deepEqual(store.listPairedDevices(), []);
});

// R1-#1: credential ที่เสียต้อง fail-closed ไม่ใช่ "ยังไม่ตั้งรหัสผ่าน"
test('settings ที่มี credential คู่ไม่ครบหรือรูปแบบผิดต้องเป็น SettingsCorruptError', async () => {
  const cases = [
    { passwordHash: 'aa'.repeat(64) },
    { passwordSalt: 'bb'.repeat(16) },
    { passwordHash: 'a'.repeat(129), passwordSalt: 'bb'.repeat(16) },
    { passwordHash: 'aa'.repeat(64), passwordSalt: 'not-hex' },
    { passwordHash: '', passwordSalt: 'bb'.repeat(16) },
    { passwordHash: null, passwordSalt: null },
  ];
  for (const credentials of cases) {
    const dir = await tempDir();
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ ...migrateSettings({}), ...credentials }));
    const store = new Store(dir);
    await assert.rejects(store.init(), SettingsCorruptError);
    assert.equal(store.hasCorruptSettings(), true);
    const probe = new Store(dir);
    await assert.rejects(probe.getSettings(), SettingsCorruptError);
    assert.equal(probe.hasCorruptSettings(), true);
  }
  // pure migration ต้องไม่กลืน credential ที่ผิดเช่นกัน
  assert.throws(() => migrateSettings({ passwordHash: 'aa'.repeat(64) }), SettingsCorruptError);
});

test('อ่าน settings ไม่ได้ต้องตั้ง hasCorruptSettings และไม่คืนค่าเริ่มต้น', async () => {
  const dir = await tempDir();
  const store = new Store(dir);
  await store.init();
  const original = fs.promises.readFile;
  (fs.promises as any).readFile = async (file: unknown, ...args: any[]) => {
    if (String(file).endsWith('settings.json')) {
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    return (original as any)(file, ...args);
  };
  try {
    await assert.rejects(store.getSettings(), SettingsCorruptError);
    assert.equal(store.hasCorruptSettings(), true);
  } finally {
    (fs.promises as any).readFile = original;
  }
});

// R1-#2: canonicalize spelling ก่อนจำแนกชนิด path (leading space UNC/device ต้องไม่แตะ filesystem)
test('path ที่มีช่องว่างนำหน้าถูกปฏิเสธก่อนเรียก realpath', async () => {
  const root = await tempDir();
  const original = fs.realpathSync;
  let lookups = 0;
  (fs as any).realpathSync = (...args: any[]) => {
    lookups += 1;
    return (original as any)(...args);
  };
  try {
    assert.throws(() => validateAllowedReadPath('  \\\\fileserver\\share\\a.json', [root]), /UNC|เครือข่าย/);
    assert.throws(() => validateAllowedReadPath(' \\\\?\\C:\\a.json', [root]), /UNC|เครือข่าย|device/);
    assert.throws(() => validateAllowedReadPath('\t//fileserver/share/a.json', [root]), /UNC|เครือข่าย/);
    assert.equal(lookups, 0, 'ต้องไม่มีการเรียก realpath ก่อนปฏิเสธ');
  } finally {
    (fs as any).realpathSync = original;
  }
});

// R1-#3: backup ล้มเหลวต้อง abort ก่อน migrate (ไม่เขียนทับข้อมูลเดิม)
test('ถ้าสำรองก่อน migrate ไม่ได้ ต้องไม่เขียน settings ทับ', async () => {
  const dir = await tempDir();
  await mkdir(path.join(dir, 'profiles'), { recursive: true });
  const v1 = { schemaVersion: 1, optionsPath: path.join(dir, 'options.json'), coordinatorProvider: 'claude' };
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify(v1));
  // ขวางการสร้างโฟลเดอร์ backups ด้วยไฟล์ชื่อเดียวกัน
  await writeFile(path.join(dir, 'backups'), 'not a directory');
  const store = new Store(dir);
  await assert.rejects(store.init());
  const after = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal(after.schemaVersion, 1);
  assert.equal(after.remoteAccess, undefined);
});

// R1-#4: สร้าง session พร้อมกันหลายตัวต้องสำเร็จทั้งหมดและตรวจได้ทุก token
test('สร้าง session พร้อมกัน 8 ตัวต้องไม่สูญหาย', async () => {
  const { dir, store } = await newStore();
  const created = await Promise.all(Array.from({ length: 8 }, (_, index) =>
    store.createSession(true, 'web', `session-${index}`)));
  assert.equal(created.length, 8);
  const fresh = new Store(dir);
  await fresh.init();
  for (const session of created) {
    assert.equal(await fresh.verifySession(session.token), true);
  }
  const saved = JSON.parse(await readFile(path.join(dir, 'sessions.json'), 'utf8'));
  assert.equal(saved.sessions.length, 8);
});

// R1-#5: ค่าเกินขอบเขตที่ระบุชัดเจนต้องถูกปฏิเสธก่อน migrate/default (แม้ payload ขาดฟิลด์อื่น)
test('saveProfile/setActive/importBackup ปฏิเสธค่าเกินขอบเขตก่อนเติม default', async () => {
  const { store } = await newStore();
  const invalidWorkerCount = () => {
    const profile = baseProfile(0, 'strict-swarm');
    profile.departments.dev.swarm.maxWorkers = 6;
    delete (profile.departments.dev as any).autoPick;
    return profile;
  };
  await assert.rejects(store.saveProfile(invalidWorkerCount()), /2\.\.5/);
  await assert.rejects(store.setActive(invalidWorkerCount()), /2\.\.5/);
  await assert.rejects(store.importBackup({ schemaVersion: 2, profiles: [invalidWorkerCount()] }), /2\.\.5/);

  const invalidGuard = () => {
    const profile = baseProfile(1, 'strict-guard');
    profile.departments.dev.swarm.quotaGuardMinRemainingPercent = 91;
    delete (profile.departments.dev as any).autoPick;
    return profile;
  };
  await assert.rejects(store.saveProfile(invalidGuard()), /0\.\.90/);

  const invalidThreshold = () => {
    const profile = baseProfile(2, 'strict-threshold');
    profile.departments.dev.escalation.failThreshold = 11;
    delete (profile.departments.dev as any).autoPick;
    return profile;
  };
  await assert.rejects(store.saveProfile(invalidThreshold()), /1\.\.10/);
  assert.equal((await store.listProfiles()).length, 0);
});

// R1-#7: resync จาก settings/profile ต้องไม่ทำ label/botName ของ active หาย
test('saveSettings และ saveProfile คง metadata แผนกใน active-profile', async () => {
  const { dir, store } = await newStore();
  const profile = baseProfile(0, 'metadata');
  await store.setActive(profile, {
    departments: [{ key: 'dev', label: 'แผนกพัฒนา', botId: null, botName: 'Tuesday' }],
  });

  await store.saveSettings({ coordinatorProvider: 'codex' });
  let active = JSON.parse(await readFile(path.join(dir, 'active-profile.json'), 'utf8'));
  assert.equal(active.departments.dev.botName, 'Tuesday');
  assert.equal(active.departments.dev.label, 'แผนกพัฒนา');
  assert.equal(active.coordinatorProvider, 'codex');

  await store.saveProfile({ ...profile, name: 'metadata-2' });
  active = JSON.parse(await readFile(path.join(dir, 'active-profile.json'), 'utf8'));
  assert.equal(active.name, 'metadata-2');
  assert.equal(active.departments.dev.botName, 'Tuesday');
  assert.equal(active.departments.dev.label, 'แผนกพัฒนา');
});

// R1-#8: ตัวเลือก "ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย" และการคงเซสชันผู้เรียก
test('changePassword คงเซสชันผู้เรียก และเพิกถอนอุปกรณ์ตามตัวเลือก', async () => {
  const { store } = await newStore();
  await store.setupPasswordAtomic('old-password-1');
  const caller = await store.createSession(true, 'web', 'caller');
  const other = await store.createSession(true, 'web', 'other');

  const pairing = store.createPairingCode(1_000);
  const redeemed = store.redeemPairingCodeAtomic(pairing.code, 'มือถือ', 'Android · Chrome', 1_000);
  assert.equal(redeemed.ok, true);
  const phoneToken = redeemed.ok ? redeemed.token : '';

  const first = await store.changePassword('old-password-1', 'new-password-2', {
    keepSessionToken: caller.token,
  });
  assert.equal(first.ok, true);
  assert.equal(await store.verifySession(caller.token), true);
  assert.equal(await store.verifySession(other.token), false);
  assert.notEqual(store.verifyDeviceToken(phoneToken), null, 'ไม่ติ๊ก = มือถือที่จับคู่ยังใช้ได้');

  const second = await store.changePassword('new-password-2', 'new-password-3', {
    keepSessionToken: caller.token,
    revokeDevices: true,
  });
  assert.equal(second.ok, true);
  assert.equal(second.ok ? second.revokedDeviceCount : -1, 1);
  assert.equal(await store.verifySession(caller.token), true);
  assert.equal(store.verifyDeviceToken(phoneToken), null, 'ติ๊ก = เพิกถอนอุปกรณ์ที่จับคู่ทั้งหมด');
});

test('migrateSettings/migrateProfile เป็น pure function และเติมค่าเริ่มต้นที่ปลอดภัย', () => {
  const settings = migrateSettings({ optionsPath: path.join(os.tmpdir(), 'x.json') });
  assert.equal(settings.server.bindHost, '127.0.0.1');
  assert.equal(settings.remoteAccess.mode, 'off');
  assert.equal(settings.remoteAccess.preferredMode, 'tailscale-funnel');
  assert.equal(settings.desktop.autoStart, true);
  assert.deepEqual(settings.globalBlocked, []);
  const profile = migrateProfile({ name: 'x', departments: { dev: {} } });
  assert.equal(profile.schemaVersion, 2);
  assert.equal(profile.departments.dev.swarm.maxWorkers, 3);
  assert.equal(profile.departments.dev.escalation.failThreshold, 2);
  assert.deepEqual(profile.departments.dev.workers, []);
  const settingsWithV1Bind = migrateSettings({ server: { bindHost: '0.0.0.0', port: 4000 } });
  assert.equal(settingsWithV1Bind.server.bindHost, '127.0.0.1');
  assert.equal(settingsWithV1Bind.server.port, 4000);
  // doc example types are compatible with Settings
  const typed: Settings = settings;
  assert.equal(typed.schemaVersion, 2);
});

// R2-#1: setup บน settings ที่ credential เสียต้องตั้ง flag และ fail-closed เหมือน getSettings()
test('setup บน settings ที่ credential เสียต้องตั้ง hasCorruptSettings และไม่เขียนทับ', async () => {
  const cases = [
    JSON.stringify({ ...migrateSettings({}), passwordHash: 'aa'.repeat(64) }),
    JSON.stringify({ ...migrateSettings({}), passwordHash: 'aa'.repeat(64), passwordSalt: 'not-hex' }),
    '[]',
  ];
  for (const content of cases) {
    const dir = await tempDir();
    const file = path.join(dir, 'settings.json');
    await writeFile(file, content);
    const store = new Store(dir);
    await assert.rejects(store.setupPasswordAtomic('password-1234'), SettingsCorruptError);
    assert.equal(store.hasCorruptSettings(), true, 'setup ต้องตั้ง flag เพื่อให้ API รายงาน settingsError');
    assert.equal(await readFile(file, 'utf8'), content, 'ห้ามเขียนทับ settings ที่เสีย');
  }
});

// R2-#2: `\/` และ `/\` ที่ Windows normalize เป็น UNC/device ต้องถูกปฏิเสธก่อนแตะ filesystem
test('path ที่ผสมตัวคั่นและ Windows มองเป็น UNC/device ถูกปฏิเสธก่อนเรียก realpath', async () => {
  const root = await tempDir();
  const original = fs.realpathSync;
  let lookups = 0;
  (fs as any).realpathSync = (...args: any[]) => {
    lookups += 1;
    return (original as any)(...args);
  };
  try {
    if (process.platform === 'win32') {
      const variants = [
        '\\/fileserver/share/a.json',
        '/\\fileserver\\share\\a.json',
        '//fileserver\\share\\a.json',
        '/\\/fileserver/share/a.json',
        '//?/C:/a.json',
        '/\\?\\C:\\a.json',
        '\\/\\.\\C:\\a.json',
      ];
      for (const variant of variants) {
        assert.throws(() => validateAllowedReadPath(variant, [root]), /UNC|เครือข่าย/);
      }
    }
    assert.equal(lookups, 0, 'ต้องไม่มีการเรียก realpath ก่อนปฏิเสธ');
    assert.ok(validateAllowedReadPath(path.join(root, 'ok.json'), [root]));
  } finally {
    (fs as any).realpathSync = original;
  }
});

// R2-#4: สอง Store instance ชี้โฟลเดอร์เดียวกันต้องใช้คิว session ร่วมกัน (ไม่ทำ token หาย)
test('สอง Store บนโฟลเดอร์เดียวกันสร้าง session พร้อมกันต้องสำเร็จครบทุก token', async () => {
  const dir = await tempDir();
  const storeA = new Store(dir);
  const storeB = new Store(dir);
  await Promise.all([storeA.init(), storeB.init()]);
  const created = await Promise.all(Array.from({ length: 8 }, (_, index) =>
    (index % 2 === 0 ? storeA : storeB).createSession(true, 'web', `shared-${index}`)));
  assert.equal(created.length, 8);
  const fresh = new Store(dir);
  await fresh.init();
  for (const session of created) {
    assert.equal(await fresh.verifySession(session.token), true);
  }
  const saved = JSON.parse(await readFile(path.join(dir, 'sessions.json'), 'utf8'));
  assert.equal(saved.sessions.length, 8);
});

// R2-#5: backup ที่มีเฉพาะ activeProfile ต้องตรวจ bounds ก่อน migrate และคง activation metadata
test('importBackup ตรวจ bounds ของ activeProfile ก่อน migrate และคง metadata ไว้', async () => {
  const { dir, store } = await newStore();
  const optionsPath = path.join(dir, 'options.json');
  const latestPath = path.join(dir, 'latest.json');
  await writeFile(optionsPath, JSON.stringify(OPTIONS));
  await writeFile(latestPath, '{}');
  const profile = baseProfile(0, 'active-only');
  await store.setActive(profile, {
    departments: [{ key: 'dev', label: 'แผนกพัฒนา', botId: null, botName: 'Tuesday' }],
    sources: { optionsPath, sundayLatestReadingPath: latestPath },
  });
  const backup = await store.exportBackup();
  assert.ok(backup.activeProfile);

  const target = await newStore();
  await target.store.importBackup({ schemaVersion: 2, activeProfile: backup.activeProfile });
  const restored = JSON.parse(await readFile(path.join(target.dir, 'active-profile.json'), 'utf8'));
  assert.equal(restored.departments.dev.label, 'แผนกพัฒนา');
  assert.equal(restored.departments.dev.botName, 'Tuesday');
  assert.equal(restored.sources.optionsPath, optionsPath);
  assert.equal(restored.sources.sundayLatestReadingPath, latestPath);

  const bad = JSON.parse(JSON.stringify(backup.activeProfile));
  bad.departments.dev.swarm.maxWorkers = 6;
  const other = await newStore();
  await assert.rejects(other.store.importBackup({ schemaVersion: 2, activeProfile: bad }), /2\.\.5/);
  assert.equal(fs.existsSync(path.join(other.dir, 'active-profile.json')), false, 'ต้องไม่เขียน active ที่ไม่ผ่าน bounds');
});

// Part B r2 Fix #1: exportBackup ตัด credential แล้ว importBackup ต้องคงรหัสผ่านของเครื่องนี้เสมอ
test('exportBackup → importBackup คงรหัสผ่านเดิม: login ยังใช้ได้และไม่กลับไป needsSetup', async () => {
  const { store } = await newStore();
  await store.setupPasswordAtomic('password-16chars');
  const before = await store.getSettings();
  const backup = JSON.parse(JSON.stringify(await store.exportBackup()));
  assert.equal('passwordHash' in (backup.settings || {}), false);
  assert.equal('passwordSalt' in (backup.settings || {}), false);

  const restored = await store.importBackup(backup);
  assert.ok(restored >= 1);

  const after = await store.getSettings();
  assert.equal(after.passwordHash, before.passwordHash, 'import ต้องไม่ลบ passwordHash');
  assert.equal(after.passwordSalt, before.passwordSalt, 'import ต้องไม่ลบ passwordSalt');
  assert.equal(await verifyPasswordAsync('password-16chars', after.passwordHash || '', after.passwordSalt || ''), true);
  // needsSetup ของ /api/auth-state คือ "ไม่มี passwordHash" — ต้องยังเป็น false
  assert.equal(Boolean(after.passwordHash && after.passwordSalt), true);
});

// Part B r2 Fix #1: credential ที่ติดมากับไฟล์สำรอง (ของเครื่องอื่น) ต้องถูกเมินทั้งคู่
test('backup ที่แนบ passwordHash/passwordSalt ต่างเครื่องต้องไม่ทับ credential ปัจจุบัน', async () => {
  const { dir, store } = await newStore();
  await store.setupPasswordAtomic('password-16chars');
  const before = await store.getSettings();
  const foreign = await hashPasswordAsync('foreign-password-1');
  const backup = JSON.parse(JSON.stringify(await store.exportBackup()));
  backup.settings.passwordHash = foreign.hash;
  backup.settings.passwordSalt = foreign.salt;

  await store.importBackup(backup);
  const after = await store.getSettings();
  assert.equal(after.passwordHash, before.passwordHash);
  assert.equal(after.passwordSalt, before.passwordSalt);
  assert.equal(await verifyPasswordAsync('password-16chars', after.passwordHash || '', after.passwordSalt || ''), true);
  assert.equal(await verifyPasswordAsync('foreign-password-1', after.passwordHash || '', after.passwordSalt || ''), false);
  const persisted = await readFile(path.join(dir, 'settings.json'), 'utf8');
  assert.equal(persisted.includes(foreign.hash), false, 'ต้องไม่เขียน hash จากไฟล์สำรองลง settings.json');
  assert.equal(persisted.includes(foreign.salt), false, 'ต้องไม่เขียน salt จากไฟล์สำรองลง settings.json');

  // เครื่องที่ยังไม่ตั้งรหัสผ่านก็ห้ามรับ credential จากไฟล์สำรอง (ไม่ใช่ช่องทางตั้งรหัสผ่าน)
  const fresh = await newStore();
  await fresh.store.importBackup(backup);
  const freshSettings = await fresh.store.getSettings();
  assert.equal(freshSettings.passwordHash, undefined);
  assert.equal(freshSettings.passwordSalt, undefined);
});

// Part B r2 Fix: importBackup ต้องไม่รับโหมดประตูระยะไกลจากไฟล์สำรอง — คงโหมดจริงของเครื่อง
test('importBackup คง remoteAccess.mode จริงของเครื่อง ไม่รับโหมดจากไฟล์สำรอง', async () => {
  const { dir, store } = await newStore();
  await store.setupPasswordAtomic('password-16chars');
  await store.saveSettings({ remoteAccess: { ...(await store.getSettings()).remoteAccess, mode: 'tailscale-funnel' } });

  const backup = {
    schemaVersion: 2,
    settings: { remoteAccess: { mode: 'cloudflare-tunnel' } },
  };
  await store.importBackup(backup);

  const persisted = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal(persisted.remoteAccess.mode, 'tailscale-funnel', 'ต้องคงโหมด Funnel จริง ไม่รับ cloudflare-tunnel จาก backup');
  assert.equal((await store.getSettings()).remoteAccess.mode, 'tailscale-funnel');
});

// Regression: importBackup เดิมอ่านโหมดไว้ตอนต้นแล้วเขียนทีหลัง จึงอาจเขียนโหมดเก่าทับโหมด
// ที่สลับระหว่างทาง — ต้อง serialize read+write ของ settings.json กับ saveSettings
// (อ่านโหมด ณ ขณะเขียน ภายใน critical section เดียวกัน)
test('importBackup ที่แข่งกับสลับโหมดต้อง serialize และไม่ทับโหมดใหม่', async () => {
  const { dir, store } = await newStore();
  await store.setupPasswordAtomic('password-16chars');
  const baseRemote = (await store.getSettings()).remoteAccess;
  await store.saveSettings({ remoteAccess: { ...baseRemote, mode: 'tailscale-funnel' } });

  const backup = { schemaVersion: 2, settings: { remoteAccess: { mode: 'cloudflare-tunnel' } } };

  // นับการเรียก getSettings เพื่อยืนยันว่า competing write ไม่แทรกอ่านกลาง import
  let getSettingsCalls = 0;
  const originalGetSettings = store.getSettings.bind(store);
  store.getSettings = function () {
    getSettingsCalls += 1;
    return originalGetSettings();
  };

  // Gate การ commit (rename) ของ settings.json ทุกครั้ง: import จะค้างที่ขั้นนี้
  // และ competing write ที่ไม่มีคิวก็จะถึงขั้นนี้ทันทีแม้ import ยังค้าง
  let releaseRename!: () => void;
  const renameGate = new Promise<void>((resolve) => { releaseRename = resolve; });
  let renameReachedCount = 0;
  let signalFirstRename!: () => void;
  let signalSecondRename!: () => void;
  const importAtCommit = new Promise<void>((resolve) => { signalFirstRename = resolve; });
  const competingCommitted = new Promise<void>((resolve) => { signalSecondRename = resolve; });
  const originalRename = fsp.rename;
  (fsp as any).rename = async (from: any, to: any) => {
    if (typeof to === 'string' && to.endsWith('settings.json')) {
      renameReachedCount += 1;
      if (renameReachedCount === 1) signalFirstRename();
      else signalSecondRename();
      await renameGate;
    }
    return originalRename(from, to);
  };

  // จุดซิงก์ deterministic: canonicalRootKey เป็นขั้น async สุดท้ายก่อน competing write
  // จะลงคิว (และ fsp.realpath ถูกเรียกเฉพาะจาก canonicalRootKey ในโค้ดนี้) — รอสัญญาณนี้
  // แทนการนับ setImmediate/setTimeout ที่ไม่การันตีว่า fs เสร็จจริง
  let signalQueued!: () => void;
  const competingQueued = new Promise<void>((resolve) => { signalQueued = resolve; });
  let watchForCompeting = false;
  const originalRealpath = fsp.realpath;
  (fsp as any).realpath = async (p: any, opts?: any) => {
    const result = await originalRealpath(p, opts);
    if (watchForCompeting) {
      watchForCompeting = false;
      // fs (realpath) เสร็จแล้ว ณ จุดนี้ — setImmediate รอให้หาง synchronous ของ
      // serializeSettingsMutation (ลงคิวหลัง `await canonicalRootKey`) ทำงานครบ
      // ไม่ใช่การเดาเวลารอ fs
      setImmediate(signalQueued);
    }
    return result;
  };

  let importPromise!: Promise<number>;
  let switchPromise!: Promise<Settings>;
  try {
    importPromise = store.importBackup(backup);
    await importAtCommit; // import อ่านโหมด (funnel) แล้ว ถึงขั้น commit settings.json (ค้าง)

    // สลับโหมดระหว่างที่ import ยังค้าง — ต้องถูกคิวต่อท้าย ไม่แทรกอ่าน/เขียนกลางทาง
    watchForCompeting = true;
    switchPromise = store.saveSettings({ remoteAccess: { ...baseRemote, mode: 'tailscale-serve' } });

    // รอจน competing write ลงคิวแล้ว (โค้ดถูก) หรือถึงขั้น commit แล้ว (โค้ดพัง)
    await Promise.race([competingQueued, competingCommitted]);

    assert.equal(renameReachedCount, 1, 'competing write ต้องไม่ถึง commit settings.json ขณะ import ยังค้าง');
    assert.equal(getSettingsCalls, 1, 'competing write ต้องไม่แทรกอ่าน settings กลางทาง import');
  } finally {
    releaseRename();
    store.getSettings = originalGetSettings;
    (fsp as any).rename = originalRename;
    (fsp as any).realpath = originalRealpath;
  }
  await Promise.all([importPromise, switchPromise]);

  const persisted = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal(persisted.remoteAccess.mode, 'tailscale-serve', 'โหมดสุดท้ายต้องเป็นโหมดที่สลับ ไม่ใช่โหมดเก่าที่ import เขียนทับ');
});

// R2-#7: เปลี่ยน settings path แล้ว source provenance ของ active ต้องตาม settings ใหม่
test('เปลี่ยน optionsPath แล้ว active-profile อัปเดต sources แต่คง metadata แผนก', async () => {
  const { dir, store } = await newStore();
  const firstPath = path.join(dir, 'options-a.json');
  const secondPath = path.join(dir, 'options-b.json');
  await writeFile(firstPath, JSON.stringify(OPTIONS));
  await writeFile(secondPath, JSON.stringify(OPTIONS));
  await store.saveSettings({ optionsPath: firstPath });
  const profile = baseProfile(0, 'sources');
  await store.setActive(profile, {
    departments: [{ key: 'dev', label: 'แผนกพัฒนา', botId: null, botName: 'Tuesday' }],
  });
  let active = JSON.parse(await readFile(path.join(dir, 'active-profile.json'), 'utf8'));
  assert.equal(active.sources.optionsPath, firstPath);

  await store.saveSettings({ optionsPath: secondPath });
  const settings = await store.getSettings();
  active = JSON.parse(await readFile(path.join(dir, 'active-profile.json'), 'utf8'));
  assert.equal(active.sources.optionsPath, secondPath, 'sources ต้องตาม settings ใหม่');
  assert.equal(active.sources.sundayLatestReadingPath, settings.sundayLatestReadingPath);
  assert.equal(active.departments.dev.label, 'แผนกพัฒนา');
  assert.equal(active.departments.dev.botName, 'Tuesday');
});

// R2-#8: ติ๊กเพิกถอนอุปกรณ์แล้ว devices.json อ่านไม่ได้ ต้องไม่รายงานการเปลี่ยนรหัสสำเร็จ
test('changePassword ที่ติ๊กเพิกถอนอุปกรณ์ต้องไม่สำเร็จเมื่ออ่าน devices.json ไม่ได้', async () => {
  const { store } = await newStore();
  await store.setupPasswordAtomic('old-password-1');
  const caller = await store.createSession(true, 'web', 'caller');
  const pairing = store.createPairingCode(1_000);
  const redeemed = store.redeemPairingCodeAtomic(pairing.code, 'มือถือ', 'Android · Chrome', 1_000);
  assert.equal(redeemed.ok, true);
  const phoneToken = redeemed.ok ? redeemed.token : '';

  const original = fs.readFileSync;
  (fs as any).readFileSync = (file: any, ...args: any[]) => {
    if (String(file).includes('devices.json')) {
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    return (original as any)(file, ...args);
  };
  try {
    assert.throws(() => store.revokeAllPairedDevices(), /devices\.json/);
    const rejected = await store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: caller.token,
      revokeDevices: true,
    });
    assert.equal(rejected.ok, false, 'ต้องไม่รายงานว่าสำเร็จเมื่อเพิกถอนมือถือไม่ได้');
    assert.equal(rejected.ok ? '' : rejected.code, 'DEVICES_READ_FAILED');
  } finally {
    (fs as any).readFileSync = original;
  }

  // รหัสเดิมยังใช้ได้ = การเปลี่ยนรหัสไม่ถูกบันทึก และมือถือยังจับคู่อยู่
  const withoutRevoke = await store.changePassword('old-password-1', 'new-password-3', {
    keepSessionToken: caller.token,
  });
  assert.equal(withoutRevoke.ok, true);
  assert.equal(await store.verifySession(caller.token), true);
  assert.notEqual(store.verifyDeviceToken(phoneToken), null, 'การเปลี่ยนที่ไม่สมบูรณ์ต้องไม่เพิกถอนมือถือ');
  const revoked = await store.changePassword('new-password-3', 'new-password-4', {
    keepSessionToken: caller.token,
    revokeDevices: true,
  });
  assert.equal(revoked.ok, true);
  assert.equal(store.verifyDeviceToken(phoneToken), null);
});

// R3-#1: changePassword ต้องตรวจ settings (allowed read paths) ก่อนเพิกถอนมือถือใด ๆ
test('changePassword ที่ติ๊กเพิกถอนมือถือแต่ settings path หลุด allowed roots ต้องถูกปฏิเสธก่อนเพิกถอน', async () => {
  const { dir, store } = await newStore();
  await store.setupPasswordAtomic('old-password-1');
  const caller = await store.createSession(true, 'web', 'caller');
  const pairing = store.createPairingCode(1_000);
  const redeemed = store.redeemPairingCodeAtomic(pairing.code, 'มือถือ', 'Android · Chrome', 1_000);
  assert.equal(redeemed.ok, true);
  const phoneToken = redeemed.ok ? redeemed.token : '';

  // settings ที่เคยใช้งานได้ (migrate จาก web-v1) แต่ optionsPath อยู่นอก allowed roots แล้ว
  const outside = await tempDir();
  const settingsFile = path.join(dir, 'settings.json');
  const before = JSON.parse(await readFile(settingsFile, 'utf8'));
  await writeFile(settingsFile, JSON.stringify({ ...before, optionsPath: path.join(outside, 'options.json') }, null, 2));
  const bytesBefore = await readFile(settingsFile, 'utf8');

  const rejected = await store.changePassword('old-password-1', 'new-password-2', {
    keepSessionToken: caller.token,
    revokeDevices: true,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.ok ? '' : rejected.code, 'SETTINGS_INVALID_PATH');

  assert.equal(await readFile(settingsFile, 'utf8'), bytesBefore, 'คำขอที่ถูกปฏิเสธต้องไม่เขียน settings');
  assert.notEqual(store.verifyDeviceToken(phoneToken), null, 'ห้ามเพิกถอนมือถือก่อน validation ผ่าน');
  assert.equal(await store.verifySession(caller.token), true, 'เซสชันผู้เรียกต้องยังใช้ได้');

  // รหัสเดิมต้องยังใช้ได้จริงหลังคำขอที่ถูกปฏิเสธ
  await store.saveSettings({ optionsPath: path.join(dir, 'options.json') });
  const changed = await store.changePassword('old-password-1', 'new-password-2', {
    keepSessionToken: caller.token,
    revokeDevices: true,
  });
  assert.equal(changed.ok, true);
  assert.equal(store.verifyDeviceToken(phoneToken), null);
});

// R3-#1: ถ้าเพิกถอนอุปกรณ์ล้มเหลวหลังเขียนรหัสใหม่ ต้องย้อนรหัสเดิม (ไม่เหลือสถานะครึ่งเดียว)
test('changePassword ที่เขียน devices.json ไม่ได้ต้องย้อนรหัสเดิมและคงมือถือไว้', async () => {
  const { store } = await newStore();
  await store.setupPasswordAtomic('old-password-1');
  const caller = await store.createSession(true, 'web', 'caller');
  const pairing = store.createPairingCode(1_000);
  const redeemed = store.redeemPairingCodeAtomic(pairing.code, 'มือถือ', 'Android · Chrome', 1_000);
  assert.equal(redeemed.ok, true);
  const phoneToken = redeemed.ok ? redeemed.token : '';

  const original = fs.writeFileSync;
  (fs as any).writeFileSync = (file: any, ...args: any[]) => {
    if (String(file).includes('devices.json')) {
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    return (original as any)(file, ...args);
  };
  try {
    const failed = await store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: caller.token,
      revokeDevices: true,
    });
    assert.equal(failed.ok, false, 'ต้องไม่รายงานสำเร็จเมื่อเพิกถอนมือถือไม่ได้');
    assert.equal(failed.ok ? '' : failed.code, 'DEVICES_REVOKE_FAILED');
    assert.equal(failed.ok ? undefined : failed.rollback?.passwordRestored, true);
  } finally {
    (fs as any).writeFileSync = original;
  }

  // ต้องไม่เหลือรหัสใหม่ค้างอยู่ และไม่มีอะไรถูกเพิกถอน
  const settings = await store.getSettings();
  assert.equal(await verifyPasswordAsync('old-password-1', settings.passwordHash || '', settings.passwordSalt || ''), true);
  assert.equal(await verifyPasswordAsync('new-password-2', settings.passwordHash || '', settings.passwordSalt || ''), false);
  assert.notEqual(store.verifyDeviceToken(phoneToken), null, 'การเปลี่ยนที่ไม่สมบูรณ์ต้องไม่เพิกถอนมือถือ');
  assert.equal(await store.verifySession(caller.token), true);

  const retried = await store.changePassword('old-password-1', 'new-password-2', {
    keepSessionToken: caller.token,
    revokeDevices: true,
  });
  assert.equal(retried.ok, true);
  assert.equal(store.verifyDeviceToken(phoneToken), null);
});

// H1-12: changePassword all-or-nothing + rollback safety ครบ 6 กรณี (03 §3.4.1 / §3.5)
interface PasswordChangeFixture {
  store: Store;
  dir: string;
  caller: string;
  other: string;
  devA: string;
  devB: string;
  devAId: string;
  devBId: string;
}

async function passwordChangeFixture(): Promise<PasswordChangeFixture> {
  const { dir, store } = await newStore();
  await store.setupPasswordAtomic('old-password-1');
  const caller = await store.createSession(true, 'web', 'caller');
  const other = await store.createSession(true, 'web', 'other');
  const pair = (name: string): { token: string; id: string } => {
    const created = store.createPairingCode(1_000);
    const redeemed = store.redeemPairingCodeAtomic(created.code, name, 'test-agent', 1_000);
    assert.equal(redeemed.ok, true);
    return redeemed.ok ? { token: redeemed.token, id: redeemed.device.id } : { token: '', id: '' };
  };
  const a = pair('devA');
  const b = pair('devB');
  return {
    store,
    dir,
    caller: caller.token,
    other: other.token,
    devA: a.token,
    devB: b.token,
    devAId: a.id,
    devBId: b.id,
  };
}

function denySessionsWrites(onDeny?: () => void): () => void {
  const original = (fsp as any).writeFile;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('sessions.json')) {
      onDeny?.();
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    return original(file, ...args);
  };
  return () => {
    (fsp as any).writeFile = original;
  };
}

test('H1-12 (ก) เปลี่ยนรหัสสำเร็จ: รหัสใหม่ใช้ได้ อุปกรณ์/เซสชันอื่นถูกเพิกถอน และคงเซสชันผู้เรียก', async () => {
  const f = await passwordChangeFixture();
  const result = await f.store.changePassword('old-password-1', 'new-password-2', {
    keepSessionToken: f.caller,
    revokeDevices: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.revokedDeviceCount : -1, 2);
  assert.equal(f.store.verifyDeviceToken(f.devA), null);
  assert.equal(f.store.verifyDeviceToken(f.devB), null);
  assert.equal(await f.store.verifySession(f.caller), true);
  assert.equal(await f.store.verifySession(f.other), false);
  const settings = await f.store.getSettings();
  assert.equal(await verifyPasswordAsync('new-password-2', settings.passwordHash || '', settings.passwordSalt || ''), true);
});

test('H1-12 (ข) settings path หลุด allowed roots: SETTINGS_INVALID_PATH และไม่มีอะไรถูกแตะ', async () => {
  const f = await passwordChangeFixture();
  const settingsFile = path.join(f.dir, 'settings.json');
  const before = JSON.parse(await readFile(settingsFile, 'utf8'));
  const outside = await tempDir();
  await writeFile(settingsFile, JSON.stringify({ ...before, optionsPath: path.join(outside, 'options.json') }, null, 2));
  const bytesBefore = await readFile(settingsFile, 'utf8');

  const result = await f.store.changePassword('old-password-1', 'new-password-2', {
    keepSessionToken: f.caller,
    revokeDevices: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'SETTINGS_INVALID_PATH');
  assert.equal(await readFile(settingsFile, 'utf8'), bytesBefore);
  assert.notEqual(f.store.verifyDeviceToken(f.devA), null);
  assert.notEqual(f.store.verifyDeviceToken(f.devB), null);
  assert.equal(await f.store.verifySession(f.caller), true);
  assert.equal(await f.store.verifySession(f.other), true);
});

test('H1-12 (ค) devices.json เสียหายตอน preflight: DEVICES_READ_FAILED และรหัสเดิมยังอยู่', async () => {
  const f = await passwordChangeFixture();
  const original = fs.readFileSync;
  (fs as any).readFileSync = (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('devices.json')) {
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    return (original as any)(file, ...args);
  };
  try {
    const result = await f.store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: f.caller,
      revokeDevices: true,
    });
    assert.equal(result.ok, false);
    assert.equal(result.ok ? '' : result.code, 'DEVICES_READ_FAILED');
  } finally {
    (fs as any).readFileSync = original;
  }
  const settings = await f.store.getSettings();
  assert.equal(await verifyPasswordAsync('old-password-1', settings.passwordHash || '', settings.passwordSalt || ''), true);
  assert.notEqual(f.store.verifyDeviceToken(f.devA), null);
  assert.equal(await f.store.verifySession(f.other), true);
});

test('H1-12 (ง) sessions.json เขียนล้มเหลว: SESSIONS_REVOKE_FAILED + กู้รหัสเดิม/อุปกรณ์ครบ', async () => {
  const f = await passwordChangeFixture();
  const restore = denySessionsWrites();
  let result;
  try {
    result = await f.store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: f.caller,
      revokeDevices: true,
    });
  } finally {
    restore();
  }
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'SESSIONS_REVOKE_FAILED');
  assert.deepEqual(result.ok ? undefined : result.rollback, {
    passwordRestored: true,
    devicesRestored: 'restored',
    preservedConcurrentRevocations: 0,
  });
  const settings = await f.store.getSettings();
  assert.equal(await verifyPasswordAsync('old-password-1', settings.passwordHash || '', settings.passwordSalt || ''), true);
  assert.equal(await verifyPasswordAsync('new-password-2', settings.passwordHash || '', settings.passwordSalt || ''), false);
  assert.notEqual(f.store.verifyDeviceToken(f.devA), null);
  assert.notEqual(f.store.verifyDeviceToken(f.devB), null);
});

test('H1-12 (จ) revoke รายเครื่องแทรกระหว่างเขียน settings: devA ไม่ถูกคืนชีพ', async () => {
  const f = await passwordChangeFixture();
  const originalFspWrite = (fsp as any).writeFile;
  let injected = false;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (!injected && String(file).includes('settings.json')) {
      injected = true;
      assert.equal(f.store.revokePairedDevice(f.devAId), true);
    }
    if (String(file).includes('sessions.json')) {
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    return originalFspWrite(file, ...args);
  };
  let result;
  try {
    result = await f.store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: f.caller,
      revokeDevices: true,
    });
  } finally {
    (fsp as any).writeFile = originalFspWrite;
  }
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'SESSIONS_REVOKE_FAILED');
  assert.equal(f.store.verifyDeviceToken(f.devA), null, 'devA ต้องไม่ถูก rollback คืนชีพ');
  assert.notEqual(f.store.verifyDeviceToken(f.devB), null);
  const settings = await f.store.getSettings();
  assert.equal(await verifyPasswordAsync('old-password-1', settings.passwordHash || '', settings.passwordSalt || ''), true);
});

test('H1-12 (จ) revoke รายเครื่องแทรกระหว่างล้าง sessions: preservedConcurrentRevocations = 1', async () => {
  const f = await passwordChangeFixture();
  const restore = denySessionsWrites(() => {
    assert.equal(f.store.revokePairedDevice(f.devAId), true);
  });
  let result;
  try {
    result = await f.store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: f.caller,
      revokeDevices: true,
    });
  } finally {
    restore();
  }
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'SESSIONS_REVOKE_FAILED');
  assert.equal(result.ok ? -1 : result.rollback?.preservedConcurrentRevocations, 1);
  assert.equal(f.store.verifyDeviceToken(f.devA), null, 'devA ต้องไม่ถูกคืนชีพ');
  assert.notEqual(f.store.verifyDeviceToken(f.devB), null);
});

test('H1-12 (ฉ) sessions ล้มเหลว + กู้ devices ไม่ได้ แต่กู้รหัสเดิมสำเร็จ: ROLLBACK_PARTIAL', async () => {
  const f = await passwordChangeFixture();
  const restoreSessions = denySessionsWrites();
  const originalSyncWrite = fs.writeFileSync;
  let devicesWrites = 0;
  (fs as any).writeFileSync = (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('devices.json')) {
      devicesWrites += 1;
      if (devicesWrites > 1) {
        const error: NodeJS.ErrnoException = new Error('denied');
        error.code = 'EACCES';
        throw error;
      }
    }
    return (originalSyncWrite as any)(file, ...args);
  };
  let result;
  try {
    result = await f.store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: f.caller,
      revokeDevices: true,
    });
  } finally {
    restoreSessions();
    (fs as any).writeFileSync = originalSyncWrite;
  }
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'ROLLBACK_PARTIAL');
  assert.equal(result.ok ? '' : result.causeCode, 'SESSIONS_REVOKE_FAILED');
  assert.equal(result.ok ? undefined : result.rollback?.passwordRestored, true);
  assert.equal(result.ok ? undefined : result.rollback?.devicesRestored, 'failed');
  const settings = await f.store.getSettings();
  assert.equal(await verifyPasswordAsync('old-password-1', settings.passwordHash || '', settings.passwordSalt || ''), true);
  assert.equal(await verifyPasswordAsync('new-password-2', settings.passwordHash || '', settings.passwordSalt || ''), false);
});

test('H1-12 (ฉ) sessions ล้มเหลว + กู้รหัสเดิมไม่ได้: ROLLBACK_FAILED', async () => {
  const f = await passwordChangeFixture();
  const originalFspWrite = (fsp as any).writeFile;
  let settingsWrites = 0;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('sessions.json')) {
      const error: NodeJS.ErrnoException = new Error('denied');
      error.code = 'EACCES';
      throw error;
    }
    if (String(file).includes('settings.json')) {
      settingsWrites += 1;
      if (settingsWrites > 1) {
        const error: NodeJS.ErrnoException = new Error('denied');
        error.code = 'EACCES';
        throw error;
      }
    }
    return originalFspWrite(file, ...args);
  };
  let result;
  try {
    result = await f.store.changePassword('old-password-1', 'new-password-2', {
      keepSessionToken: f.caller,
      revokeDevices: true,
    });
  } finally {
    (fsp as any).writeFile = originalFspWrite;
  }
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.code, 'ROLLBACK_FAILED');
  assert.equal(result.ok ? '' : result.causeCode, 'SESSIONS_REVOKE_FAILED');
  assert.equal(result.ok ? undefined : result.rollback?.passwordRestored, false);
});

// R3-#2: Store ที่ชี้ DATA_DIR ผ่าน Windows junction alias ต้องใช้คิว session เดียวกับโฟลเดอร์จริง
test('Store ผ่าน junction alias ของ DATA_DIR ต้องไม่ทำ session ที่สำเร็จหาย', async () => {
  const realDir = await tempDir();
  const aliasParent = await tempDir();
  const alias = path.join(aliasParent, 'alias');
  try {
    await symlink(realDir, alias, 'junction');
  } catch {
    return; // แพลตฟอร์ม/สิทธิ์ที่ไม่รองรับ junction — ไม่มีอะไรให้ทดสอบ
  }
  try {
    const storeA = new Store(realDir);
    const storeB = new Store(alias);
    await Promise.all([storeA.init(), storeB.init()]);
    const created = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      (index % 2 === 0 ? storeA : storeB).createSession(true, 'web', `alias-${index}`)));
    assert.equal(created.length, 12);

    const fresh = new Store(realDir);
    await fresh.init();
    for (const session of created) {
      assert.equal(await fresh.verifySession(session.token), true, 'ทุก token ที่ตอบสำเร็จต้องยังตรวจได้');
    }
    const saved = JSON.parse(await readFile(path.join(realDir, 'sessions.json'), 'utf8'));
    assert.equal(saved.sessions.length, 12);
  } finally {
    await rm(alias, { force: true, recursive: false }).catch(() => undefined);
  }
});

// ---------------------------------------------------------------------------
// H1-13 · Optional PC Password schema, policy & backup preservation
// ---------------------------------------------------------------------------

test('H1-13 default/migrated auth.requirePasswordOnPc is true, policy change checks password, backup preserves local policy', async () => {
  const { dir, store } = await newStore();
  // (ก) Fresh store defaults to true, and legacy v2 settings without `auth` migrate to true
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, true);
  const migrated = migrateSettings({ schemaVersion: 2, coordinatorProvider: 'claude' });
  assert.equal(migrated.auth.requirePasswordOnPc, true);

  // (ค) Turning ON or OFF without a password fails with PASSWORD_NOT_SET inside settings critical section
  const noPassOn = await store.setRequirePasswordOnPc(true);
  assert.equal(noPassOn.ok, false);
  assert.equal(noPassOn.ok ? '' : noPassOn.code, 'PASSWORD_NOT_SET');
  const noPassOff = await store.setRequirePasswordOnPc(false, { currentPassword: 'any-password-1' });
  assert.equal(noPassOff.ok, false);
  assert.equal(noPassOff.ok ? '' : noPassOff.code, 'PASSWORD_NOT_SET');
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, true);

  await store.setupPasswordAtomic('my-secret-pass-1');

  // (ข) Turning OFF requires currentPassword; wrong password rejected without changing file
  const wrong = await store.setRequirePasswordOnPc(false, { currentPassword: 'wrong-password-1', nowMs: 1_000_000 });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.ok ? '' : wrong.code, 'INVALID_CURRENT_PASSWORD');
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, true);

  const turnedOff = await store.setRequirePasswordOnPc(false, { currentPassword: 'my-secret-pass-1', nowMs: 1_000_000 });
  assert.equal(turnedOff.ok, true);
  assert.equal(turnedOff.ok ? turnedOff.changed : false, true);
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, false);

  const auditText = await readFile(path.join(dir, 'security-audit.jsonl'), 'utf8');
  assert.match(auditText, /"event":"pc_password_policy_changed"/);
  assert.equal(auditText.includes('my-secret-pass-1'), false, 'audit must never contain password');

  // (ค) Turning ON with password succeeds without needing currentPassword
  const turnedOn = await store.setRequirePasswordOnPc(true, { nowMs: 1_005_000 });
  assert.equal(turnedOn.ok, true);
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, true);

  // (ง) importBackup preserves local auth.requirePasswordOnPc === true; exportBackup omits security-audit.jsonl
  const exported = await store.exportBackup();
  assert.equal('securityAudit' in (exported as Record<string, unknown>), false);
  await store.importBackup({
    schemaVersion: 2,
    settings: { auth: { requirePasswordOnPc: false }, coordinatorProvider: 'codex' },
  });
  const afterImport = await store.getSettings();
  assert.equal(afterImport.auth.requirePasswordOnPc, true, 'importBackup must preserve local requirePasswordOnPc');
  assert.equal(afterImport.coordinatorProvider, 'codex');
});

// ---------------------------------------------------------------------------
// H1-14 · In-App Password Reset all-or-nothing, paired phones preserved (D5), serialization
// ---------------------------------------------------------------------------

test('H1-14 resetPassword removes password, restores requirePasswordOnPc=true, clears sessions, keeps paired devices, handles rollback & races', async () => {
  // (ก) Normal reset preserves paired phones (owner D5) and revokes password sessions
  const { dir, store } = await newStore();
  await store.setupPasswordAtomic('initial-password-1', { requirePasswordOnPc: false });
  assert.equal((await store.getSettings()).auth.requirePasswordOnPc, false);
  const sess1 = await store.createSession(true, 'web', 'pc');
  const sess2 = await store.createSession(false, 'web', 'phone-pass');
  const pair = store.createPairingCode(1_000);
  const redeemed = store.redeemPairingCodeAtomic(pair.code, 'มือถือหลัก', 'Android', 1_000);
  assert.equal(redeemed.ok, true);
  const deviceToken = redeemed.ok ? redeemed.token : '';
  const pending = store.createPairingCode(2_000);

  const okReset = await store.resetPassword({ trigger: 'tray-dialog', nowMs: 100_000 });
  assert.equal(okReset.ok, true);
  if (okReset.ok) {
    assert.equal(okReset.revokedSessionCount, 2);
    assert.equal(okReset.pairedDevicesUntouched, true);
    assert.equal(okReset.previousRequirePasswordOnPc, false);
    assert.equal(okReset.auditWritten, true);
  }
  const afterSettings = await store.getSettings();
  assert.equal(afterSettings.passwordHash, undefined);
  assert.equal(afterSettings.passwordSalt, undefined);
  assert.equal(afterSettings.auth.requirePasswordOnPc, true);
  assert.equal(await store.verifySession(sess1.token), false);
  assert.equal(await store.verifySession(sess2.token), false);
  assert.notEqual(store.verifyDeviceToken(deviceToken), null, 'owner D5: paired device must remain valid after reset');
  assert.equal(store.redeemPairingCodeAtomic(pending.code, 'late', 'ua', 2_100).ok, false, 'pending pairing cleared');

  // (ข) Corrupt settings.json fails closed with SettingsCorruptError
  const corrupt = await newStore();
  await writeFile(path.join(corrupt.dir, 'settings.json'), '{broken', 'utf8');
  await assert.rejects(() => corrupt.store.resetPassword({ trigger: 'tray-dialog', nowMs: 100_000 }), SettingsCorruptError);
  assert.equal(await readFile(path.join(corrupt.dir, 'settings.json'), 'utf8'), '{broken');

  // (ค) sessions.json write failure rolls back passwordHash, passwordSalt AND requirePasswordOnPc
  const rb1 = await newStore();
  await rb1.store.setupPasswordAtomic('rollback-pass-1', { requirePasswordOnPc: false });
  await rb1.store.createSession(true, 'web', 'keep');
  const restoreSessionsDeny = denySessionsWrites();
  let failedReset;
  try {
    failedReset = await rb1.store.resetPassword({ trigger: 'tray-dialog', nowMs: 200_000 });
  } finally {
    restoreSessionsDeny();
  }
  assert.equal(failedReset.ok, false);
  if (!failedReset.ok) {
    assert.equal(failedReset.code, 'SESSIONS_REVOKE_FAILED');
    assert.equal(failedReset.rollback?.passwordRestored, true);
    assert.equal(failedReset.rollback?.devicesRestored, 'not_needed');
  }
  const restoredSettings = await rb1.store.getSettings();
  assert.equal(restoredSettings.auth.requirePasswordOnPc, false);
  assert.equal(
    await verifyPasswordAsync('rollback-pass-1', restoredSettings.passwordHash || '', restoredSettings.passwordSalt || ''),
    true,
  );

  // (ง) sessions.json write failure + settings.json rollback write failure -> ROLLBACK_FAILED
  const rb2 = await newStore();
  await rb2.store.setupPasswordAtomic('rollback-pass-2', { requirePasswordOnPc: false });
  await rb2.store.createSession(true, 'web', 'keep');
  const originalWriteFile = (fsp as any).writeFile;
  let settingsWriteCount = 0;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('sessions.json')) {
      const err: NodeJS.ErrnoException = new Error('denied');
      err.code = 'EACCES';
      throw err;
    }
    if (String(file).includes('settings.json')) {
      settingsWriteCount += 1;
      if (settingsWriteCount > 1) {
        const err: NodeJS.ErrnoException = new Error('denied');
        err.code = 'EACCES';
        throw err;
      }
    }
    return originalWriteFile(file, ...args);
  };
  let doubleFail;
  try {
    doubleFail = await rb2.store.resetPassword({ trigger: 'local-cli', nowMs: 300_000 });
  } finally {
    (fsp as any).writeFile = originalWriteFile;
  }
  assert.equal(doubleFail.ok, false);
  if (!doubleFail.ok) {
    assert.equal(doubleFail.code, 'ROLLBACK_FAILED');
    assert.equal(doubleFail.rollback?.passwordRestored, false);
  }

  // (จ) resetPassword serialized with createVerifiedSession: no session minted from old creds survives reset
  const race = await newStore();
  const creds = await race.store.setupPasswordAtomic('race-password-1');
  const [resetRes, sessionRes] = await Promise.all([
    race.store.resetPassword({ trigger: 'tray-dialog', nowMs: 400_000 }),
    race.store.createVerifiedSession(creds, false, 'web', 'stale', 400_001),
  ]);
  assert.equal(resetRes.ok, true);
  if (sessionRes !== null) {
    assert.equal(await race.store.verifySession(sessionRes.token), false, 'any session minted before reset must be revoked by reset');
  }
  assert.equal(await race.store.createVerifiedSession(creds, false, 'web', 'after-reset', 400_002), null);
  assert.equal(fs.existsSync(path.join(dir, 'settings.lock')), false, 'settings.lock cleaned up');
});

// ---------------------------------------------------------------------------
// H1-15 · Reset rate limit, audit hygiene & CLI exit codes (0/2/3/4/5)
// ---------------------------------------------------------------------------

test('H1-15 resetPassword enforces cooldown (60s), 3-in-15m window, audit cap/hygiene, and CLI exit codes', async () => {
  const { dir, store } = await newStore();
  const t0 = 1_700_000_000_000;

  // (ก) Cooldown 60s
  await store.setupPasswordAtomic('pass-rate-1');
  const r1 = await store.resetPassword({ trigger: 'local-cli', nowMs: t0 });
  assert.equal(r1.ok, true);
  await store.setupPasswordAtomic('pass-rate-2');
  const rCooldown = await store.resetPassword({ trigger: 'local-cli', nowMs: t0 + 30_000 });
  assert.equal(rCooldown.ok, false);
  assert.equal(rCooldown.ok ? '' : rCooldown.code, 'RESET_RATE_LIMITED');
  assert.ok(!rCooldown.ok && (rCooldown.retryAfterSec ?? 0) >= 30);
  assert.ok((await store.getSettings()).passwordHash, 'rate-limited reset must not modify settings');

  // (ข) 3 resets >= 60s apart, 4th within 15 minutes is blocked
  const r2 = await store.resetPassword({ trigger: 'local-cli', nowMs: t0 + RESET_COOLDOWN_MS + 1_000 });
  assert.equal(r2.ok, true);
  await store.setupPasswordAtomic('pass-rate-3');
  const r3 = await store.resetPassword({ trigger: 'local-cli', nowMs: t0 + 2 * (RESET_COOLDOWN_MS + 1_000) });
  assert.equal(r3.ok, true);
  await store.setupPasswordAtomic('pass-rate-4');
  const r4 = await store.resetPassword({ trigger: 'local-cli', nowMs: t0 + 3 * (RESET_COOLDOWN_MS + 1_000) });
  assert.equal(r4.ok, false);
  assert.equal(r4.ok ? '' : r4.code, 'RESET_RATE_LIMITED');
  assert.ok(!r4.ok && (r4.retryAfterSec ?? 0) > 0);

  // (ค) Audit hygiene & 500-entry cap
  const auditPath = path.join(dir, 'security-audit.jsonl');
  const auditRaw = await readFile(auditPath, 'utf8');
  assert.equal(auditRaw.includes('pass-rate-'), false);
  assert.equal(auditRaw.includes(dir), false);
  const existingLines = auditRaw.trim().split('\n');
  const filler = Array.from({ length: SECURITY_AUDIT_MAX_ENTRIES + 25 }, (_, i) =>
    JSON.stringify({ ts: new Date(t0 - 86_400_000 - i * 1000).toISOString(), event: 'pc_password_policy_changed', trigger: 'pc-http-policy', outcome: 'succeeded' }));
  await writeFile(auditPath, [...filler, ...existingLines].join('\n') + '\n', 'utf8');
  await store.setRequirePasswordOnPc(false, { currentPassword: 'pass-rate-4', nowMs: t0 + 4 * RESET_COOLDOWN_MS });
  const cappedLines = (await readFile(auditPath, 'utf8')).trim().split('\n');
  assert.equal(cappedLines.length, SECURITY_AUDIT_MAX_ENTRIES);

  // (ง) CLI exit codes: 2 (no TTY / no confirm), 5 (not set), 0 (success), 4 (rate limited), 3 (corrupt)
  const cliPath = path.resolve('dist/reset-password-cli.js');
  const runCli = async (dataDir: string, args: string[]) => {
    try {
      const out = await execFileAsync(process.execPath, [cliPath, ...args], {
        env: { ...process.env, DATA_DIR: dataDir, ORCA_CONSOLE_DATA_DIR: dataDir },
      });
      return { code: 0, stdout: out.stdout, stderr: out.stderr };
    } catch (error: any) {
      return { code: typeof error.code === 'number' ? error.code : 1, stdout: String(error.stdout || ''), stderr: String(error.stderr || '') };
    }
  };

  const cliDir = await tempDir();
  const noConfirm = await runCli(cliDir, ['--json']);
  assert.equal(noConfirm.code, 2, 'non-TTY without --yes-physical-confirm must exit 2');

  const notSet = await runCli(cliDir, ['--yes-physical-confirm', '--json']);
  assert.equal(notSet.code, 5, 'password not set must exit 5');

  const cliStore = new Store(cliDir);
  await cliStore.init();
  await cliStore.setupPasswordAtomic('cli-test-pass-1');
  const okCli = await runCli(cliDir, ['--yes-physical-confirm', '--json']);
  assert.equal(okCli.code, 0, `expected exit 0, got ${okCli.code}: ${okCli.stdout} ${okCli.stderr}`);
  assert.equal(JSON.parse(okCli.stdout).pairedDevicesUntouched, true);

  await cliStore.setupPasswordAtomic('cli-test-pass-2');
  const limitedCli = await runCli(cliDir, ['--yes-physical-confirm', '--json']);
  assert.equal(limitedCli.code, 4, 'immediate repeat reset must exit 4');

  const corruptDir = await tempDir();
  await writeFile(path.join(corruptDir, 'settings.json'), '{broken', 'utf8');
  const corruptCli = await runCli(corruptDir, ['--yes-physical-confirm', '--json']);
  assert.equal(corruptCli.code, 3, 'corrupt settings.json must exit 3');
});

test('Blocker 5: reset CLI and web entrypoint use the same DATA_DIR > ORCA_CONSOLE_DATA_DIR precedence', async () => {
  const webDir = await tempDir();
  const otherDir = await tempDir();
  assert.equal(defaultDataDir({ DATA_DIR: webDir, ORCA_CONSOLE_DATA_DIR: otherDir }), webDir);
  assert.equal(defaultDataDir({ DATA_DIR: '', ORCA_CONSOLE_DATA_DIR: otherDir }), otherDir);

  const webStore = new Store(webDir);
  await webStore.init();
  await webStore.setupPasswordAtomic('web-dir-password-1');

  const cliPath = path.resolve('dist/reset-password-cli.js');
  const out = await execFileAsync(process.execPath, [cliPath, '--yes-physical-confirm', '--json'], {
    env: { ...process.env, DATA_DIR: webDir, ORCA_CONSOLE_DATA_DIR: otherDir },
  });
  const parsed = JSON.parse(out.stdout);
  assert.equal(parsed.ok, true);
  assert.equal((await webStore.getSettings()).passwordHash, undefined, 'DATA_DIR credentials must be cleared');
  assert.equal(fs.existsSync(path.join(otherDir, 'settings.json')), false, 'ORCA_CONSOLE_DATA_DIR must remain untouched');
});

test('Blocker 4: reset audit fails safe on read/write I/O errors and rotation preserves in-window successes under 500-line cap', async () => {
  // (1) Audit read failure (EACCES) refuses reset without touching settings or sessions
  const readFail = await newStore();
  await readFail.store.setupPasswordAtomic('audit-read-pass-1');
  const sessionReadFail = await readFail.store.createSession(false, 'web', 'pc');
  const origReadFile = (fsp as any).readFile;
  (fsp as any).readFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('security-audit.jsonl')) {
      const err: NodeJS.ErrnoException = new Error('denied');
      err.code = 'EACCES';
      throw err;
    }
    return origReadFile(file, ...args);
  };
  let readErrRes;
  try {
    readErrRes = await readFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_000_000_000 });
  } finally {
    (fsp as any).readFile = origReadFile;
  }
  assert.equal(readErrRes.ok, false);
  assert.equal(readErrRes.ok ? '' : readErrRes.code, 'AUDIT_UNAVAILABLE');
  assert.ok((await readFail.store.getSettings()).passwordHash, 'settings must remain untouched on audit read error');
  assert.equal(await readFail.store.verifySession(sessionReadFail.token), true);

  // (2) Corrupt audit line AND malformed valid-JSON reset records fail safe as AUDIT_UNAVAILABLE
  const auditFile = path.join(readFail.dir, 'security-audit.jsonl');
  for (const badLine of [
    '{corrupt-line',
    JSON.stringify({ ts: 'not-a-valid-date', event: 'password_reset', trigger: 'local-cli', outcome: 'succeeded' }),
    JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', event: 'password_reset', trigger: 'local-cli' }),
    JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', event: 'password_reset', trigger: 'local-cli', outcome: 'bogus' }),
  ]) {
    await writeFile(auditFile, `${badLine}\n`, 'utf8');
    const badAuditRes = await readFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_000_000_000 });
    assert.equal(badAuditRes.ok, false, `must fail closed for malformed audit record: ${badLine}`);
    assert.equal(badAuditRes.ok ? '' : badAuditRes.code, 'AUDIT_UNAVAILABLE');
  }

  // (2b) Policy audit writer must preserve unreadable/malformed audit contents instead of skipping/rewriting them
  const badRecordPayload = JSON.stringify({ ts: 'not-a-date', event: 'password_reset', trigger: 'local-cli', outcome: 'succeeded' }) + '\n';
  await writeFile(auditFile, badRecordPayload, 'utf8');
  const policyWhileCorrupt = await readFail.store.setRequirePasswordOnPc(false, {
    currentPassword: 'audit-read-pass-1',
    nowMs: 1_700_000_000_000,
  });
  assert.equal(policyWhileCorrupt.ok, true);
  assert.equal(await readFile(auditFile, 'utf8'), badRecordPayload, 'audit writer must not rewrite or erase malformed lines');
  const stillBlocked = await readFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_000_000_000 });
  assert.equal(stillBlocked.ok, false);
  assert.equal(stillBlocked.ok ? '' : stillBlocked.code, 'AUDIT_UNAVAILABLE');

  // (3) Audit write failure rolls back settings + sessions and returns AUDIT_WRITE_FAILED (never ok: true)
  const writeFail = await newStore();
  await writeFail.store.setupPasswordAtomic('audit-write-pass-1', { requirePasswordOnPc: false });
  const sessionWriteFail = await writeFail.store.createSession(false, 'web', 'pc');
  const origWriteFile = (fsp as any).writeFile;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('security-audit.jsonl')) {
      const err: NodeJS.ErrnoException = new Error('disk full');
      err.code = 'ENOSPC';
      throw err;
    }
    return origWriteFile(file, ...args);
  };
  let writeErrRes;
  try {
    writeErrRes = await writeFail.store.resetPassword({ trigger: 'tray-dialog', nowMs: 1_700_000_000_000 });
  } finally {
    (fsp as any).writeFile = origWriteFile;
  }
  assert.equal(writeErrRes.ok, false);
  if (!writeErrRes.ok) {
    assert.equal(writeErrRes.code, 'AUDIT_WRITE_FAILED');
    assert.equal(writeErrRes.auditWritten, false);
    assert.equal(writeErrRes.rollback?.passwordRestored, true);
    assert.equal(writeErrRes.rollback?.sessionsRestored, 'restored');
  }
  const restored = await writeFail.store.getSettings();
  assert.equal(restored.auth.requirePasswordOnPc, false);
  assert.equal(await verifyPasswordAsync('audit-write-pass-1', restored.passwordHash || '', restored.passwordSalt || ''), true);
  assert.equal(await writeFail.store.verifySession(sessionWriteFail.token), true);

  // (3b) Double-failure branch: audit write fails AND session restoration fails -> ROLLBACK_PARTIAL
  const partialFail = await newStore();
  await partialFail.store.setupPasswordAtomic('audit-partial-pass-1');
  const lostSession = await partialFail.store.createSession(false, 'web', 'pc');
  let sessionWriteCount = 0;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    const p = String(file);
    if (p.includes('security-audit.jsonl')) {
      const err: NodeJS.ErrnoException = new Error('disk full');
      err.code = 'ENOSPC';
      throw err;
    }
    if (p.includes('sessions.json')) {
      sessionWriteCount += 1;
      if (sessionWriteCount >= 2) {
        const err: NodeJS.ErrnoException = new Error('session restore failed');
        err.code = 'EIO';
        throw err;
      }
    }
    return origWriteFile(file, ...args);
  };
  let partialRes;
  try {
    partialRes = await partialFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_000_000_000 });
  } finally {
    (fsp as any).writeFile = origWriteFile;
  }
  assert.equal(partialRes.ok, false);
  if (!partialRes.ok) {
    assert.equal(partialRes.code, 'ROLLBACK_PARTIAL');
    assert.equal(partialRes.causeCode, 'AUDIT_WRITE_FAILED');
    assert.equal(partialRes.rollback?.passwordRestored, true);
    assert.equal(partialRes.rollback?.sessionsRestored, 'failed');
    assert.ok(partialRes.rollback?.details?.some((d) => d.includes('sessions.json')));
    assert.match(partialRes.message, /sessions\.json/);
  }
  assert.equal(await partialFail.store.verifySession(lostSession.token), false, 'sessions were lost during failed rollback');
  const partialSettings = await partialFail.store.getSettings();
  assert.equal(await verifyPasswordAsync('audit-partial-pass-1', partialSettings.passwordHash || '', partialSettings.passwordSalt || ''), true);

  // (3c) Triple-failure branch: audit write fails AND both settings restore and session restore fail -> ROLLBACK_FAILED
  const totalFail = await newStore();
  await totalFail.store.setupPasswordAtomic('audit-total-pass-1');
  await totalFail.store.createSession(false, 'web', 'pc');
  let totalSettingsWrites = 0;
  let totalSessionWrites = 0;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    const p = String(file);
    if (p.includes('security-audit.jsonl')) throw Object.assign(new Error('audit io'), { code: 'EIO' });
    if (p.includes('settings.json')) {
      totalSettingsWrites += 1;
      if (totalSettingsWrites >= 2) throw Object.assign(new Error('settings restore io'), { code: 'EIO' });
    }
    if (p.includes('sessions.json')) {
      totalSessionWrites += 1;
      if (totalSessionWrites >= 2) throw Object.assign(new Error('session restore io'), { code: 'EIO' });
    }
    return origWriteFile(file, ...args);
  };
  let totalRes;
  try {
    totalRes = await totalFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_000_000_000 });
  } finally {
    (fsp as any).writeFile = origWriteFile;
  }
  assert.equal(totalRes.ok, false);
  if (!totalRes.ok) {
    assert.equal(totalRes.code, 'ROLLBACK_FAILED');
    assert.equal(totalRes.causeCode, 'AUDIT_WRITE_FAILED');
    assert.equal(totalRes.rollback?.passwordRestored, false);
    assert.equal(totalRes.rollback?.sessionsRestored, 'failed');
  }

  // (4) Rotation preserves in-window succeeded resets even after 500+ policy/rate-limited events
  const rot = await newStore();
  const t0 = 1_700_100_000_000;
  for (let i = 0; i < 3; i += 1) {
    await rot.store.setupPasswordAtomic(`rot-pass-${i}-1234`);
    const res = await rot.store.resetPassword({ trigger: 'local-cli', nowMs: t0 + i * (RESET_COOLDOWN_MS + 1_000) });
    assert.equal(res.ok, true);
  }
  await rot.store.setupPasswordAtomic('rot-pass-final-1');
  // Flood 520 non-reset entries within the same 15-minute window
  const floodTime = t0 + 3 * (RESET_COOLDOWN_MS + 1_000);
  const existingLines = (await readFile(path.join(rot.dir, 'security-audit.jsonl'), 'utf8')).trim().split('\n');
  const floodLines = Array.from({ length: 520 }, (_, i) =>
    JSON.stringify({
      ts: new Date(floodTime + i).toISOString(),
      event: 'pc_password_policy_changed',
      trigger: 'pc-http-policy',
      outcome: 'succeeded',
    }));
  await writeFile(path.join(rot.dir, 'security-audit.jsonl'), [...existingLines, ...floodLines].join('\n') + '\n', 'utf8');

  // Trigger a rotation via policy change right after flood
  const policyRes = await rot.store.setRequirePasswordOnPc(false, {
    currentPassword: 'rot-pass-final-1',
    nowMs: floodTime + 1_000,
  });
  assert.equal(policyRes.ok, true);
  const rotatedLines = (await readFile(path.join(rot.dir, 'security-audit.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(rotatedLines.length, SECURITY_AUDIT_MAX_ENTRIES, 'must enforce 500-line cap');
  assert.equal(rotatedLines.join('\n').includes('rot-pass-'), false, 'metadata-only rule preserved');

  // 4th reset within the 15-minute window MUST still be rate-limited!
  const blocked = await rot.store.resetPassword({ trigger: 'local-cli', nowMs: floodTime + 2_000 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.ok ? '' : blocked.code, 'RESET_RATE_LIMITED');

  // (5) CLI exit code 1 when audit fails (corrupt security-audit.jsonl -> AUDIT_UNAVAILABLE -> exit 1)
  const cliPath = path.resolve('dist/reset-password-cli.js');
  let exit1Code = 0;
  try {
    await execFileAsync(process.execPath, [cliPath, '--yes-physical-confirm', '--json'], {
      env: { ...process.env, DATA_DIR: readFail.dir, ORCA_CONSOLE_DATA_DIR: readFail.dir },
    });
  } catch (error: any) {
    exit1Code = typeof error.code === 'number' ? error.code : -1;
  }
  assert.equal(exit1Code, 1, 'AUDIT_UNAVAILABLE in CLI must return exit code 1');
});

test('Blocker 3: settings.lock recovers from a killed owner while respecting a live lock owner', async () => {
  // (1) Killed owner leaves stranded settings.lock -> resetPassword recovers and succeeds
  const killedDir = await tempDir();
  const killedStore = new Store(killedDir);
  await killedStore.init();
  await killedStore.setupPasswordAtomic('stale-lock-pass-1');

  const doomed = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const deadPid = doomed.pid!;
  await writeFile(
    path.join(killedDir, 'settings.lock'),
    JSON.stringify({ pid: deadPid, token: 'killed-owner', createdAt: Date.now() }),
    'utf8',
  );
  await new Promise<void>((resolve) => {
    doomed.once('exit', () => resolve());
    doomed.kill('SIGKILL');
  });

  const recovered = await killedStore.resetPassword({ trigger: 'tray-dialog', nowMs: 1_700_200_000_000 });
  assert.equal(recovered.ok, true, 'reset must recover stale lock from dead process');
  assert.equal(fs.existsSync(path.join(killedDir, 'settings.lock')), false);

  // (2) Live owner holds settings.lock briefly -> resetPassword waits and succeeds once released
  const liveDir = await tempDir();
  const liveStore = new Store(liveDir);
  await liveStore.init();
  await liveStore.setupPasswordAtomic('live-lock-pass-1');

  const holderScript =
    'const fs=require("fs"),p=process.argv[1];' +
    'fs.writeFileSync(p,JSON.stringify({pid:process.pid,token:"live-owner",createdAt:Date.now()}),{flag:"wx"});' +
    'process.stdout.write("LOCKED\\n");' +
    'setTimeout(()=>{try{fs.rmSync(p,{force:true});}catch{}process.exit(0);},180);';
  const holder = spawn(process.execPath, ['-e', holderScript, path.join(liveDir, 'settings.lock')], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let holderStderr = '';
  holder.stderr.on('data', (chunk) => { holderStderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`holder timed out: ${holderStderr}`)), 5000);
    holder.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`holder exited early (${code}): ${holderStderr}`));
    });
    holder.stdout.on('data', (chunk) => {
      if (String(chunk).includes('LOCKED')) {
        clearTimeout(timer);
        holder.removeAllListeners('exit');
        resolve();
      }
    });
  });

  const startedAt = Date.now();
  const afterRelease = await liveStore.resetPassword({ trigger: 'tray-dialog', nowMs: 1_700_200_000_000 });
  const elapsedMs = Date.now() - startedAt;
  assert.equal(afterRelease.ok, true, 'reset must succeed after live owner releases lock');
  assert.ok(elapsedMs >= 100, `expected reset to wait for live holder, elapsed=${elapsedMs}ms`);
  if (holder.exitCode === null) {
    await new Promise<void>((resolve) => holder.once('exit', () => resolve()));
  }

  // (3) Simultaneous stale-lock recovery contention across 6 processes on server.lock:
  //     strictly ONE contender wins and its lock is NOT stolen while held
  const srvContendDir = await tempDir();
  const doomedSrv = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const deadSrvPid = doomedSrv.pid!;
  await writeFile(
    path.join(srvContendDir, 'server.lock'),
    JSON.stringify({ pid: deadSrvPid, token: 'dead-srv', owner: 'server', startedAt: Date.now() }),
    'utf8',
  );
  await new Promise<void>((resolve) => {
    doomedSrv.once('exit', () => resolve());
    doomedSrv.kill('SIGKILL');
  });

  const storeModulePath = path.resolve('dist/store.js');
  const runSynchronizedServerLockContention = async (
    targetDir: string,
    count: number,
    strategy: 'auto' | 'directory',
  ): Promise<string[]> => {
    const barrierDir = await tempDir();
    const script = [
      'const fs = require("fs"), path = require("path");',
      'const { Store } = require(process.argv[1]);',
      'const dir = process.argv[2];',
      'const barrier = process.argv[3];',
      'const idx = process.argv[4];',
      'const strategy = process.argv[5];',
      'async function waitForFile(p, ms) {',
      '  const end = Date.now() + ms;',
      '  while (!fs.existsSync(p)) {',
      '    if (Date.now() >= end) throw new Error("timeout waiting for " + path.basename(p));',
      '    await new Promise((r) => setTimeout(r, 10));',
      '  }',
      '}',
      '(async () => {',
      '  fs.writeFileSync(path.join(barrier, "ready-" + idx), "1");',
      '  await waitForFile(path.join(barrier, "go"), 5000);',
      '  const s = new Store(dir, { lockGuardStrategy: strategy });',
      '  const release = await s.acquireServerOwnership();',
      '  if (!release) {',
      '    fs.writeFileSync(path.join(barrier, "done-" + idx), "1");',
      '    process.stdout.write("LOST\\n");',
      '    return;',
      '  }',
      '  const lockPath = path.join(dir, "server.lock");',
      '  const before = fs.readFileSync(lockPath, "utf8");',
      '  fs.writeFileSync(path.join(barrier, "acquired-" + idx), "1");',
      '  await waitForFile(path.join(barrier, "release"), 5000);',
      '  const after = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf8") : "MISSING";',
      '  await release();',
      '  process.stdout.write(before === after ? "WON_INTACT\\n" : "STOLEN\\n");',
      '})().catch((e) => { console.error(e); process.exit(1); });',
    ].join('\n');

    const children = Array.from({ length: count }, (_, idx) =>
      execFileAsync(process.execPath, ['-e', script, storeModulePath, targetDir, barrierDir, String(idx), strategy])
        .then((o) => o.stdout.trim()),
    );

    const waitForCount = async (prefix: string[], expected: number, label: string) => {
      const end = Date.now() + 5_000;
      while (true) {
        const names = await fsp.readdir(barrierDir);
        const matched = names.filter((n) => prefix.some((p) => n.startsWith(p))).length;
        if (matched >= expected) return;
        if (Date.now() >= end) throw new Error(`Timed out waiting for ${label} (${matched}/${expected})`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    try {
      await waitForCount(['ready-'], count, 'all contenders ready');
      await writeFile(path.join(barrierDir, 'go'), '1', 'utf8');
      await waitForCount(['acquired-', 'done-'], count, 'all contenders settled');
      await writeFile(path.join(barrierDir, 'release'), '1', 'utf8');
    } catch (err) {
      await writeFile(path.join(barrierDir, 'go'), '1', 'utf8').catch(() => undefined);
      await writeFile(path.join(barrierDir, 'release'), '1', 'utf8').catch(() => undefined);
      await Promise.allSettled(children);
      throw err;
    }
    return Promise.all(children);
  };

  const srvOutcomes = await runSynchronizedServerLockContention(srvContendDir, 6, 'auto');
  assert.equal(srvOutcomes.filter((o) => o === 'WON_INTACT').length, 1, `expected exactly 1 intact winner, got ${JSON.stringify(srvOutcomes)}`);
  assert.equal(srvOutcomes.filter((o) => o === 'LOST').length, 5, `expected exactly 5 losers, got ${JSON.stringify(srvOutcomes)}`);
  assert.equal(srvOutcomes.includes('STOLEN'), false, 'no contender may steal a newly acquired server.lock');
  assert.equal(fs.existsSync(path.join(srvContendDir, 'server.lock')), false, 'server.lock cleaned up after winner release');

  // (4) Simultaneous stale-lock recovery contention across 5 processes on settings.lock:
  //     all contenders serialize recovery + setupPasswordAtomic -> strictly 1 succeeds, 4 get SETUP_ALREADY_COMPLETED
  const setContendDir = await tempDir();
  const doomedSet = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const deadSetPid = doomedSet.pid!;
  await writeFile(
    path.join(setContendDir, 'settings.lock'),
    JSON.stringify({ pid: deadSetPid, token: 'dead-set', createdAt: Date.now() }),
    'utf8',
  );
  await new Promise<void>((resolve) => {
    doomedSet.once('exit', () => resolve());
    doomedSet.kill('SIGKILL');
  });

  const setContenderScript = [
    'const { Store } = require(process.argv[1]);',
    'const dir = process.argv[2];',
    'const idx = process.argv[3];',
    '(async () => {',
    '  const s = new Store(dir);',
    '  try {',
    '    await s.setupPasswordAtomic("contend-pass-" + idx + "-1234");',
    '    process.stdout.write("SETUP_OK\\n");',
    '  } catch (e) {',
    '    process.stdout.write((e && e.code ? e.code : String(e)) + "\\n");',
    '  }',
    '})().catch((e) => { console.error(e); process.exit(1); });',
  ].join('\n');

  const setOutcomes = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      execFileAsync(process.execPath, ['-e', setContenderScript, storeModulePath, setContendDir, String(idx)])
        .then((o) => o.stdout.trim()),
    ),
  );
  assert.equal(setOutcomes.filter((o) => o === 'SETUP_OK').length, 1, `expected strictly 1 setup winner, got ${JSON.stringify(setOutcomes)}`);
  assert.equal(setOutcomes.filter((o) => o === 'SETUP_ALREADY_COMPLETED').length, 4, `expected 4 conflict losers, got ${JSON.stringify(setOutcomes)}`);
  assert.equal(fs.existsSync(path.join(setContendDir, 'settings.lock')), false, 'settings.lock cleaned up after contention');
});

test('Blocker 3 fallback: non-Windows directory guard preserves slow live owner and prevents concurrent reapers from removing a fresh guard', async () => {
  const waitBounded = async <T>(promise: Promise<T>, label: string, ms = 5_000): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms waiting for ${label}`)), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  // Exercise BOTH server.lock and settings.lock through the forced fallback directory guard on Windows CI
  for (const lockName of ['server.lock', 'settings.lock'] as const) {
    // (1) Slow live holder whose guard directory is backdated 60s (far past UNREADABLE_LOCK_STALE_MS)
    //     MUST NOT lose its guard to a contender checking age/mtime
    const liveDir = await tempDir();
    const guardDir = path.join(liveDir, `${lockName}.guard`);
    const ownerPath = path.join(guardDir, 'owner.json');
    const liveHolder = new Store(liveDir, { lockGuardStrategy: 'directory', lockGuardTimeoutMs: 2_000 });
    const contender = new Store(liveDir, { lockGuardStrategy: 'directory', lockGuardTimeoutMs: 180 });

    let holderReady!: () => void;
    const holderEntered = new Promise<void>((resolve) => { holderReady = resolve; });
    let releaseHolder!: () => void;
    const holderCanExit = new Promise<void>((resolve) => { releaseHolder = resolve; });

    let recordedOwnerBefore = '';
    let recordedOwnerAfter = '';
    const holderPromise = liveHolder.withLockGuardForTest(lockName, async () => {
      recordedOwnerBefore = await readFile(ownerPath, 'utf8');
      const oldDate = new Date(Date.now() - 60_000);
      await fsp.utimes(ownerPath, oldDate, oldDate);
      await fsp.utimes(guardDir, oldDate, oldDate);
      holderReady();
      await holderCanExit;
      recordedOwnerAfter = await readFile(ownerPath, 'utf8');
    });

    await waitBounded(holderEntered, `${lockName} slow live holder entry`);
    await assert.rejects(
      contender.withLockGuardForTest(lockName, async () => 'stolen'),
      (err: any) => err && err.name === 'SettingsLockTimeoutError',
      `contender must not steal 60s-old live ${lockName} directory guard`,
    );
    assert.equal(await readFile(ownerPath, 'utf8'), recordedOwnerBefore, `live ${lockName} owner.json must remain intact`);
    releaseHolder();
    await holderPromise;
    assert.equal(recordedOwnerAfter, recordedOwnerBefore);
    assert.equal(fs.existsSync(guardDir), false, `${lockName}.guard must be removed cleanly on release`);

    // Contender succeeds immediately once live holder released
    const afterRelease = await contender.withLockGuardForTest(lockName, async () => 'acquired-after-release');
    assert.equal(afterRelease, 'acquired-after-release');

    // (2) Deterministic concurrent-reaper race:
    //     Reaper B reads dead owner "dead-guard-1", confirms dead PID, and pauses right before claim/reap.
    //     Meanwhile Reaper A reaps "dead-guard-1" and Fresh Owner C acquires a brand-new guard.
    //     When Reaper B resumes while Fresh Owner C still holds the guard, Reaper B MUST NOT remove C's guard!
    const raceDir = await tempDir();
    const raceGuardDir = path.join(raceDir, `${lockName}.guard`);
    const raceOwnerPath = path.join(raceGuardDir, 'owner.json');
    const doomed = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const deadPid = doomed.pid!;
    await fsp.mkdir(raceGuardDir, { recursive: true });
    await writeFile(
      raceOwnerPath,
      JSON.stringify({ pid: deadPid, instanceId: 'dead-guard-1', createdAt: 1_000 }),
      'utf8',
    );
    await new Promise<void>((resolve) => {
      doomed.once('exit', () => resolve());
      doomed.kill('SIGKILL');
    });

    let reaperBPausedResolve!: () => void;
    const reaperBPaused = new Promise<void>((resolve) => { reaperBPausedResolve = resolve; });
    let resumeReaperB!: () => void;
    const reaperBGate = new Promise<void>((resolve) => { resumeReaperB = resolve; });
    let hookInvocations = 0;

    const reaperB = new Store(raceDir, {
      lockGuardStrategy: 'directory',
      lockGuardTimeoutMs: 250,
      beforeFallbackGuardReapClaim: async () => {
        hookInvocations += 1;
        if (hookInvocations === 1) {
          reaperBPausedResolve();
          await reaperBGate;
        }
      },
    });
    const reaperAAndOwnerC = new Store(raceDir, { lockGuardStrategy: 'directory', lockGuardTimeoutMs: 2_000 });

    const reaperBPromise = reaperB.withLockGuardForTest(lockName, async () => 'reaper-b-stole-it');
    await waitBounded(reaperBPaused, `${lockName} dead-owner Reaper B pause`);

    // Reaper A recovers dead-guard-1 and Fresh Owner C acquires and holds guardDir
    let ownerCReady!: () => void;
    const ownerCHolding = new Promise<void>((resolve) => { ownerCReady = resolve; });
    let releaseOwnerC!: () => void;
    const ownerCGate = new Promise<void>((resolve) => { releaseOwnerC = resolve; });
    let freshOwnerJson = '';
    const ownerCPromise = reaperAAndOwnerC.withLockGuardForTest(lockName, async () => {
      freshOwnerJson = await readFile(raceOwnerPath, 'utf8');
      assert.notEqual(JSON.parse(freshOwnerJson).instanceId, 'dead-guard-1');
      ownerCReady();
      await ownerCGate;
      assert.equal(await readFile(raceOwnerPath, 'utf8'), freshOwnerJson, `Fresh Owner C ${lockName}.guard must stay intact`);
      const entries = await fsp.readdir(raceGuardDir);
      assert.deepEqual(entries, ['owner.json'], `no stray reap claim file may remain inside Fresh Owner C ${lockName}.guard`);
    });

    await waitBounded(ownerCHolding, `${lockName} Fresh Owner C acquire`);
    // Now let paused Reaper B run its reap attempt while Fresh Owner C still holds guardDir
    resumeReaperB();
    await assert.rejects(
      reaperBPromise,
      (err: any) => err && err.name === 'SettingsLockTimeoutError',
      `paused Reaper B must not remove Fresh Owner C's ${lockName}.guard`,
    );

    releaseOwnerC();
    await ownerCPromise;
    assert.equal(fs.existsSync(raceGuardDir), false);

    // (2b) Process exit before owner.json publication (aged legacy empty guardDir) recovers cleanly
    //      for ordinary acquisition, AND non-empty unreadable legacy guardDir exercises reaping on ALL platforms (POSIX + Windows)
    const emptyDir = await tempDir();
    const emptyGuardDir = path.join(emptyDir, `${lockName}.guard`);
    await fsp.mkdir(emptyGuardDir, { recursive: true });
    const agedDate = new Date(Date.now() - 10_000);
    await fsp.utimes(emptyGuardDir, agedDate, agedDate);

    const recoverStore = new Store(emptyDir, { lockGuardStrategy: 'directory', lockGuardTimeoutMs: 1_000 });
    const recoveredVal = await recoverStore.withLockGuardForTest(lockName, async () => {
      const published = JSON.parse(await readFile(path.join(emptyGuardDir, 'owner.json'), 'utf8'));
      assert.equal(published.pid, process.pid);
      assert.equal(typeof published.instanceId, 'string');
      return 'recovered-empty';
    });
    assert.equal(recoveredVal, 'recovered-empty');
    assert.equal(fs.existsSync(emptyGuardDir), false, `aged empty ${lockName}.guard must be removed after recovery`);
    const leftoversAfterEmpty = await fsp.readdir(emptyDir);
    assert.deepEqual(
      leftoversAfterEmpty.filter((name) => name.includes('.guard')),
      [],
      `no stray guard/claim/init files may remain after recovering empty ${lockName}.guard`,
    );

    // Also verify end-to-end Store lock API recovers from an aged empty guardDir for BOTH lock names
    const e2eEmptyDir = await tempDir();
    const e2eEmptyGuard = path.join(e2eEmptyDir, `${lockName}.guard`);
    await fsp.mkdir(e2eEmptyGuard, { recursive: true });
    await fsp.utimes(e2eEmptyGuard, agedDate, agedDate);
    const e2eStore = new Store(e2eEmptyDir, { lockGuardStrategy: 'directory', lockGuardTimeoutMs: 1_000 });
    if (lockName === 'server.lock') {
      const rel = await e2eStore.acquireServerOwnership();
      assert.ok(rel, 'acquireServerOwnership must recover aged empty server.lock.guard');
      await rel!();
      assert.equal(fs.existsSync(path.join(e2eEmptyDir, 'server.lock')), false);
    } else {
      await e2eStore.setupPasswordAtomic('empty-guard-pass-1');
      assert.ok((await e2eStore.getSettings()).passwordHash, 'settings.lock must recover aged empty settings.lock.guard');
    }

    // Concurrent reaper race on NON-empty legacy guard with unreadable owner.json:
    // non-empty destination guarantees rename() fails on POSIX (ENOTEMPTY/EEXIST) as well as Windows (EPERM),
    // so every platform MUST exercise tryReapStaleGuardDir + external claim, and paused Reaper B must NOT remove Fresh Owner C's guard
    const emptyRaceDir = await tempDir();
    const emptyRaceGuard = path.join(emptyRaceDir, `${lockName}.guard`);
    const emptyRaceOwnerPath = path.join(emptyRaceGuard, 'owner.json');
    await fsp.mkdir(emptyRaceGuard, { recursive: true });
    await writeFile(emptyRaceOwnerPath, '{corrupt-unreadable-owner', 'utf8');
    await fsp.utimes(emptyRaceOwnerPath, agedDate, agedDate);
    await fsp.utimes(emptyRaceGuard, agedDate, agedDate);

    let emptyReaperBPausedResolve!: () => void;
    const emptyReaperBPaused = new Promise<void>((resolve) => { emptyReaperBPausedResolve = resolve; });
    let resumeEmptyReaperB!: () => void;
    const emptyReaperBGate = new Promise<void>((resolve) => { resumeEmptyReaperB = resolve; });
    let emptyHookCalls = 0;

    const emptyReaperB = new Store(emptyRaceDir, {
      lockGuardStrategy: 'directory',
      lockGuardTimeoutMs: 250,
      beforeFallbackGuardReapClaim: async () => {
        emptyHookCalls += 1;
        if (emptyHookCalls === 1) {
          emptyReaperBPausedResolve();
          await emptyReaperBGate;
        }
      },
    });
    const emptyOwnerC = new Store(emptyRaceDir, { lockGuardStrategy: 'directory', lockGuardTimeoutMs: 2_000 });

    const emptyReaperBPromise = emptyReaperB.withLockGuardForTest(lockName, async () => 'stole-fresh-after-uninit');
    await waitBounded(emptyReaperBPaused, `${lockName} unreadable-legacy Reaper B pause`);

    let emptyOwnerCReady!: () => void;
    const emptyOwnerCHolding = new Promise<void>((resolve) => { emptyOwnerCReady = resolve; });
    let releaseEmptyOwnerC!: () => void;
    const emptyOwnerCGate = new Promise<void>((resolve) => { releaseEmptyOwnerC = resolve; });
    let emptyFreshOwner = '';
    const emptyOwnerCPromise = emptyOwnerC.withLockGuardForTest(lockName, async () => {
      emptyFreshOwner = await readFile(emptyRaceOwnerPath, 'utf8');
      emptyOwnerCReady();
      await emptyOwnerCGate;
      assert.equal(await readFile(emptyRaceOwnerPath, 'utf8'), emptyFreshOwner);
    });

    await waitBounded(emptyOwnerCHolding, `${lockName} Fresh Owner C acquire after unreadable legacy guard`);
    resumeEmptyReaperB();
    await assert.rejects(
      emptyReaperBPromise,
      (err: any) => err && err.name === 'SettingsLockTimeoutError',
      `paused unreadable-legacy reaper must not remove Fresh Owner C's ${lockName}.guard`,
    );
    releaseEmptyOwnerC();
    await emptyOwnerCPromise;
    const raceLeftovers = await fsp.readdir(emptyRaceDir);
    assert.deepEqual(
      raceLeftovers.filter((name) => name.includes('.guard')),
      [],
      `no stray external claim/init files may remain after unreadable-legacy race on ${lockName}`,
    );
  }

  // (3) Multi-process simultaneous stale-lock contention using the forced fallback directory guard
  //     Uses a synchronized start/release barrier so all 5 contenders compete simultaneously while server.lock is held
  const storeModulePath = path.resolve('dist/store.js');
  const dirSrv = await tempDir();
  const doomedSrv = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const deadSrvPid = doomedSrv.pid!;
  await writeFile(
    path.join(dirSrv, 'server.lock'),
    JSON.stringify({ pid: deadSrvPid, token: 'dead-dir-srv', owner: 'server', startedAt: Date.now() }),
    'utf8',
  );
  await new Promise<void>((resolve) => {
    doomedSrv.once('exit', () => resolve());
    doomedSrv.kill('SIGKILL');
  });

  const dirBarrier = await tempDir();
  const dirSrvScript = [
    'const fs = require("fs"), path = require("path");',
    'const { Store } = require(process.argv[1]);',
    'const dir = process.argv[2];',
    'const barrier = process.argv[3];',
    'const idx = process.argv[4];',
    'async function waitForFile(p, ms) {',
    '  const end = Date.now() + ms;',
    '  while (!fs.existsSync(p)) {',
    '    if (Date.now() >= end) throw new Error("timeout waiting for " + path.basename(p));',
    '    await new Promise((r) => setTimeout(r, 10));',
    '  }',
    '}',
    '(async () => {',
    '  fs.writeFileSync(path.join(barrier, "ready-" + idx), "1");',
    '  await waitForFile(path.join(barrier, "go"), 5000);',
    '  const s = new Store(dir, { lockGuardStrategy: "directory" });',
    '  const release = await s.acquireServerOwnership();',
    '  if (!release) {',
    '    fs.writeFileSync(path.join(barrier, "done-" + idx), "1");',
    '    process.stdout.write("LOST\\n");',
    '    return;',
    '  }',
    '  const lockPath = path.join(dir, "server.lock");',
    '  const before = fs.readFileSync(lockPath, "utf8");',
    '  fs.writeFileSync(path.join(barrier, "acquired-" + idx), "1");',
    '  await waitForFile(path.join(barrier, "release"), 5000);',
    '  const after = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf8") : "MISSING";',
    '  await release();',
    '  process.stdout.write(before === after ? "WON_INTACT\\n" : "STOLEN\\n");',
    '})().catch((e) => { console.error(e); process.exit(1); });',
  ].join('\n');

  const dirSrvChildren = Array.from({ length: 5 }, (_, idx) =>
    execFileAsync(process.execPath, ['-e', dirSrvScript, storeModulePath, dirSrv, dirBarrier, String(idx)])
      .then((o) => o.stdout.trim()),
  );
  const waitBarrierCount = async (prefixes: string[], expected: number, label: string) => {
    const end = Date.now() + 5_000;
    while (true) {
      const names = await fsp.readdir(dirBarrier);
      const count = names.filter((n) => prefixes.some((p) => n.startsWith(p))).length;
      if (count >= expected) return;
      if (Date.now() >= end) throw new Error(`Timed out waiting for ${label} (${count}/${expected})`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  let dirSrvOutcomes: string[];
  try {
    await waitBarrierCount(['ready-'], 5, 'directory server.lock contenders ready');
    await writeFile(path.join(dirBarrier, 'go'), '1', 'utf8');
    await waitBarrierCount(['acquired-', 'done-'], 5, 'directory server.lock contenders settled');
    await writeFile(path.join(dirBarrier, 'release'), '1', 'utf8');
    dirSrvOutcomes = await Promise.all(dirSrvChildren);
  } catch (err) {
    await writeFile(path.join(dirBarrier, 'go'), '1', 'utf8').catch(() => undefined);
    await writeFile(path.join(dirBarrier, 'release'), '1', 'utf8').catch(() => undefined);
    await Promise.allSettled(dirSrvChildren);
    throw err;
  }
  assert.equal(dirSrvOutcomes.filter((o) => o === 'WON_INTACT').length, 1, `directory guard server.lock expected 1 winner, got ${JSON.stringify(dirSrvOutcomes)}`);
  assert.equal(dirSrvOutcomes.filter((o) => o === 'LOST').length, 4);
  assert.equal(fs.existsSync(path.join(dirSrv, 'server.lock')), false);

  const dirSet = await tempDir();
  const doomedSet = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const deadSetPid = doomedSet.pid!;
  await writeFile(
    path.join(dirSet, 'settings.lock'),
    JSON.stringify({ pid: deadSetPid, token: 'dead-dir-set', createdAt: Date.now() }),
    'utf8',
  );
  await new Promise<void>((resolve) => {
    doomedSet.once('exit', () => resolve());
    doomedSet.kill('SIGKILL');
  });

  const dirSetScript = [
    'const { Store } = require(process.argv[1]);',
    'const dir = process.argv[2];',
    'const idx = process.argv[3];',
    '(async () => {',
    '  const s = new Store(dir, { lockGuardStrategy: "directory" });',
    '  try {',
    '    await s.setupPasswordAtomic("dir-contend-pass-" + idx + "-1234");',
    '    process.stdout.write("SETUP_OK\\n");',
    '  } catch (e) {',
    '    process.stdout.write((e && e.code ? e.code : String(e)) + "\\n");',
    '  }',
    '})().catch((e) => { console.error(e); process.exit(1); });',
  ].join('\n');

  const dirSetOutcomes = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      execFileAsync(process.execPath, ['-e', dirSetScript, storeModulePath, dirSet, String(idx)])
        .then((o) => o.stdout.trim()),
    ),
  );
  assert.equal(dirSetOutcomes.filter((o) => o === 'SETUP_OK').length, 1, `directory guard settings.lock expected 1 setup winner, got ${JSON.stringify(dirSetOutcomes)}`);
  assert.equal(dirSetOutcomes.filter((o) => o === 'SETUP_ALREADY_COMPLETED').length, 4);
  assert.equal(fs.existsSync(path.join(dirSet, 'settings.lock')), false);
});

test('Blocker 2: cross-process reset enforces offline ownership (exit 6), invalidates persisted pairing codes, revokes old sessions, preserves devices, and serializes with changePassword', async () => {
  // (1) Persisted pending-pairing.json stores only SHA-256 hash and is invalidated across Store instances on reset
  const { dir, store: storeA } = await newStore();
  await storeA.setupPasswordAtomic('cross-proc-pass-1');
  const oldSession = await storeA.createSession(true, 'web', 'old-browser');
  const pair1 = storeA.createPairingCode(1_000);
  const redeemed = storeA.redeemPairingCodeAtomic(pair1.code, 'มือถือเดิม', 'Android', 1_000);
  assert.equal(redeemed.ok, true);
  const pairedDeviceToken = redeemed.ok ? redeemed.token : '';

  const pending = storeA.createPairingCode(2_000);
  const pendingFile = path.join(dir, 'pending-pairing.json');
  const pendingRaw = await readFile(pendingFile, 'utf8');
  assert.equal(pendingRaw.includes(pending.code), false, 'pending-pairing.json must store only hash, never raw code');
  assert.equal(pendingRaw.includes(normalizePairingCode(pending.code)), false);

  // (2) While backend holds server.lock, reset CLI refuses to run with exit code 6 (BACKEND_RUNNING)
  const releaseServer = await storeA.acquireServerOwnership();
  assert.ok(releaseServer, 'server ownership acquired');
  const cliPath = path.resolve('dist/reset-password-cli.js');
  const runCli = async (args: string[]) => {
    try {
      const out = await execFileAsync(process.execPath, [cliPath, ...args], {
        env: { ...process.env, DATA_DIR: dir, ORCA_CONSOLE_DATA_DIR: dir },
      });
      return { code: 0, stdout: out.stdout, stderr: out.stderr };
    } catch (error: any) {
      return { code: typeof error.code === 'number' ? error.code : 1, stdout: String(error.stdout || ''), stderr: String(error.stderr || '') };
    }
  };
  let whileRunning;
  try {
    whileRunning = await runCli(['--yes-physical-confirm', '--json']);
  } finally {
    await releaseServer();
  }
  assert.equal(whileRunning.code, 6, 'CLI must refuse with exit 6 while backend is running');
  assert.equal(JSON.parse(whileRunning.stdout).code, 'BACKEND_RUNNING');
  assert.ok((await storeA.getSettings()).passwordHash, 'password untouched while backend running');
  assert.equal(await storeA.verifySession(oldSession.token), true, 'old session untouched while refused');

  // (3) After backend stops, CLI acquires offline ownership, exits 0, clears sessions & pending pairing, keeps paired devices
  const afterStop = await runCli(['--yes-physical-confirm', '--json']);
  assert.equal(afterStop.code, 0, `expected exit 0 after server stop, got ${afterStop.code}: ${afterStop.stdout} ${afterStop.stderr}`);
  assert.equal(JSON.parse(afterStop.stdout).pairedDevicesUntouched, true);
  assert.equal(fs.existsSync(pendingFile), false, 'pending-pairing.json must be removed by reset');
  assert.equal(storeA.redeemPairingCodeAtomic(pending.code, 'late-phone', 'Android', 2_500).ok, false, 'old pairing code must be invalid across processes after reset');
  assert.equal(await storeA.verifySession(oldSession.token), false, 'old password session revoked after reset');
  assert.notEqual(storeA.verifyDeviceToken(pairedDeviceToken), null, 'paired device preserved after reset per owner D5');

  // (4) Concurrent resetPassword vs changePassword are serialized cleanly via settings.lock
  const race = await newStore();
  await race.store.setupPasswordAtomic('race-initial-pass-1');
  const [resetRes, changeRes] = await Promise.all([
    race.store.resetPassword({ trigger: 'tray-dialog', nowMs: 1_700_300_000_000 }),
    race.store.changePassword('race-initial-pass-1', 'race-changed-pass-2', { revokeDevices: false }),
  ]);
  assert.equal(resetRes.ok, true);
  if (!changeRes.ok) {
    assert.equal(changeRes.code, 'PASSWORD_NOT_SET');
  }
  assert.equal((await race.store.getSettings()).passwordHash, undefined, 'reset leaves no active password regardless of queue order');
  const afterChange = await race.store.changePassword('race-initial-pass-1', 'race-changed-pass-3', { revokeDevices: false });
  assert.equal(afterChange.ok, false);
  assert.equal(afterChange.ok ? '' : afterChange.code, 'PASSWORD_NOT_SET');
});

test('Blocker 2 I/O: pairing invalidation and strict session revocation fail closed with rollback', async () => {
  // (1) cancelPendingPairing throws on deletion failure and redeemPairingCodeAtomic issues no pass
  const pairFail = await newStore();
  const created = pairFail.store.createPairingCode(1_000);
  const origUnlinkSync = (fs as any).unlinkSync;
  (fs as any).unlinkSync = (file: unknown) => {
    if (String(file).includes('pending-pairing.json')) {
      throw Object.assign(new Error('locked'), { code: 'EACCES' });
    }
    return origUnlinkSync(file);
  };
  try {
    assert.throws(() => pairFail.store.cancelPendingPairing(), /locked/);
    assert.throws(() => pairFail.store.redeemPairingCodeAtomic(created.code, 'มือถือ', 'Android', 1_100), /locked/);
    assert.equal(pairFail.store.listPairedDevices().length, 0, 'no device pass may be issued when invalidation fails');
  } finally {
    (fs as any).unlinkSync = origUnlinkSync;
  }

  // (2) resetPassword fails closed if pending-pairing deletion fails and rolls back settings + sessions
  const resetPairFail = await newStore();
  await resetPairFail.store.setupPasswordAtomic('pair-fail-pass-1', { requirePasswordOnPc: false });
  const activeSession = await resetPairFail.store.createSession(false, 'web', 'pc');
  const pendingCode = resetPairFail.store.createPairingCode(2_000);
  (fs as any).unlinkSync = (file: unknown) => {
    if (String(file).includes('pending-pairing.json')) {
      throw Object.assign(new Error('cannot delete pairing'), { code: 'EACCES' });
    }
    return origUnlinkSync(file);
  };
  let pairFailRes;
  try {
    pairFailRes = await resetPairFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_400_000_000 });
  } finally {
    (fs as any).unlinkSync = origUnlinkSync;
  }
  assert.equal(pairFailRes.ok, false);
  if (!pairFailRes.ok) {
    assert.equal(pairFailRes.code, 'PAIRING_REVOKE_FAILED');
    assert.equal(pairFailRes.rollback?.passwordRestored, true);
    assert.equal(pairFailRes.rollback?.sessionsRestored, 'restored');
  }
  const restoredPairSettings = await resetPairFail.store.getSettings();
  assert.equal(restoredPairSettings.auth.requirePasswordOnPc, false);
  assert.equal(await verifyPasswordAsync('pair-fail-pass-1', restoredPairSettings.passwordHash || '', restoredPairSettings.passwordSalt || ''), true);
  assert.equal(await resetPairFail.store.verifySession(activeSession.token), true);
  assert.equal(resetPairFail.store.redeemPairingCodeAtomic(pendingCode.code, 'มือถือ', 'Android', 2_100).ok, true);

  // (3) When Commit 4 (audit write) fails after invalidating pending pairing, rollback restores pending-pairing.json
  const auditPairRollback = await newStore();
  await auditPairRollback.store.setupPasswordAtomic('pair-audit-pass-1');
  const pendingRollback = auditPairRollback.store.createPairingCode(3_000);
  const origWriteFile = (fsp as any).writeFile;
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('security-audit.jsonl')) {
      throw Object.assign(new Error('audit full'), { code: 'ENOSPC' });
    }
    return origWriteFile(file, ...args);
  };
  let auditRollbackRes;
  try {
    auditRollbackRes = await auditPairRollback.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_410_000_000 });
  } finally {
    (fsp as any).writeFile = origWriteFile;
  }
  assert.equal(auditRollbackRes.ok, false);
  if (!auditRollbackRes.ok) {
    assert.equal(auditRollbackRes.code, 'AUDIT_WRITE_FAILED');
    assert.equal(auditRollbackRes.rollback?.pairingRestored, 'restored');
  }
  assert.equal(auditPairRollback.store.redeemPairingCodeAtomic(pendingRollback.code, 'มือถือ', 'Android', 3_100).ok, true);

  // (4) Strict session read in resetPassword: read error or corrupt sessions.json fails closed without touching settings
  const sessReadFail = await newStore();
  await sessReadFail.store.setupPasswordAtomic('sess-read-pass-1');
  await writeFile(path.join(sessReadFail.dir, 'sessions.json'), '{broken-sessions', 'utf8');
  const corruptSessRes = await sessReadFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_420_000_000 });
  assert.equal(corruptSessRes.ok, false);
  assert.equal(corruptSessRes.ok ? '' : corruptSessRes.code, 'SESSIONS_REVOKE_FAILED');
  assert.ok((await sessReadFail.store.getSettings()).passwordHash, 'settings untouched on corrupt sessions.json');

  await writeFile(path.join(sessReadFail.dir, 'sessions.json'), JSON.stringify({ schemaVersion: 1, sessions: [] }), 'utf8');
  const origReadFile = (fsp as any).readFile;
  (fsp as any).readFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('sessions.json')) {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    }
    return origReadFile(file, ...args);
  };
  let readErrSessRes;
  try {
    readErrSessRes = await sessReadFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_430_000_000 });
  } finally {
    (fsp as any).readFile = origReadFile;
  }
  assert.equal(readErrSessRes.ok, false);
  assert.equal(readErrSessRes.ok ? '' : readErrSessRes.code, 'SESSIONS_REVOKE_FAILED');
  assert.ok((await sessReadFail.store.getSettings()).passwordHash, 'settings untouched on sessions.json read error');

  // (5) Existing empty sessions.json that fails to write must NOT be skipped on zero count -> fails & rolls back settings
  (fsp as any).writeFile = async (file: unknown, ...args: unknown[]) => {
    if (String(file).includes('sessions.json')) {
      throw Object.assign(new Error('readonly sessions'), { code: 'EACCES' });
    }
    return origWriteFile(file, ...args);
  };
  let zeroWriteErrRes;
  try {
    zeroWriteErrRes = await sessReadFail.store.resetPassword({ trigger: 'local-cli', nowMs: 1_700_440_000_000 });
  } finally {
    (fsp as any).writeFile = origWriteFile;
  }
  assert.equal(zeroWriteErrRes.ok, false);
  assert.equal(zeroWriteErrRes.ok ? '' : zeroWriteErrRes.code, 'SESSIONS_REVOKE_FAILED');
  assert.equal(zeroWriteErrRes.ok ? false : zeroWriteErrRes.rollback?.passwordRestored, true);
  assert.ok((await sessReadFail.store.getSettings()).passwordHash, 'settings rolled back when confirming empty sessions.json write fails');
});
