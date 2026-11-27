// W2 · Remote access doors (4 modes).
// Controls Tailscale Funnel / Tailscale Serve / Cloudflare Named Tunnel / off
// through `execFile` only (no shell strings). The old door is always torn down
// and confirmed closed before a new one opens; switches are serialized so two
// requests can never open two doors; the Quick Tunnel (`trycloudflare.com`) is
// refused outright.

import type { RemoteAccessMode, RemoteAccessSettings, Settings } from '../types';
import { CLI_TIMEOUT_MS, defaultCliRunner, parseCliJson, type CliRunner, type CliRunResult } from './orca-cli';

export interface RemoteAccessOptionState {
  mode: RemoteAccessMode;
  available: boolean;
  active: boolean;
  url: string | null;
  reason?: string;
  setupSteps?: string[];
}

export interface RemoteAccessStatus {
  mode: RemoteAccessMode;
  preferredMode: Exclude<RemoteAccessMode, 'off'>;
  bindHost: string;
  port: number;
  activeUrl: string | null;
  /**
   * Thai warning when an open door disagrees with the saved mode (for example
   * the config says `off` while a Funnel is still serving). Additive to the
   * §3.4.2 contract so the UI can surface the mismatch instead of hiding it.
   */
  mismatch?: string;
  tailscale: {
    installed: boolean;
    version: string | null;
    loggedIn: boolean;
    funnelEnabled: boolean;
    serveEnabled: boolean;
    dnsName: string | null;
  };
  cloudflare: {
    installed: boolean;
    configured: boolean;
    hostname: string;
    tunnelName: string;
    accessConfigured: boolean;
    running: boolean;
  };
  options: RemoteAccessOptionState[];
}

export interface ApplyRemoteAccessResult {
  ok: boolean;
  status: RemoteAccessStatus;
  updatedRemoteAccess: RemoteAccessSettings;
  error?: string;
}

/** The app always listens on loopback, in every remote mode. */
export const LOOPBACK_BIND_HOST = '127.0.0.1';
export const TAILSCALE_INSTALL_URL = 'https://tailscale.com/download/windows';
export const TAILSCALE_ACL_URL = 'https://login.tailscale.com/admin/acls';
export const CLOUDFLARE_QUICK_TUNNEL_HOST = 'trycloudflare.com';
/** How long a stopped cloudflared process may take to exit before teardown fails. */
export const STOP_CONFIRM_TIMEOUT_MS = 3_000;
/**
 * Evidence that `cloudflared tunnel run` actually connected the Named Tunnel.
 * The process is only reported as a working door after one of these lines,
 * never merely because it stayed alive for a grace period.
 */
export const CLOUDFLARE_READY_PATTERN = /registered tunnel connection|tunnel connection .*registered/i;
/** Readiness deadline for a Cloudflare Named Tunnel (bounded startup window). */
export const CLOUDFLARE_STARTUP_TIMEOUT_MS = 20_000;

const MODES: RemoteAccessMode[] = ['tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel', 'off'];

const TAILSCALE_LOGGED_OUT_MESSAGE =
  'Tailscale ติดตั้งแล้วแต่ยังไม่ได้ล็อกอิน กรุณากดเปิด Tailscale ที่ System Tray เพื่อล็อกอิน ' +
  'จากนั้นเปิด MagicDNS, HTTPS Certificates และ Funnel ใน Tailscale Admin Console แล้วกดตรวจสถานะอีกครั้ง';

const CLOUDFLARE_SETUP_MESSAGE =
  'ต้องมีโดเมนส่วนตัว (~$11/ปี), ติดตั้ง cloudflared, สร้าง Named Tunnel และตั้ง Cloudflare Access Policy ' +
  'บนคอมก่อนเปิดใช้งาน (ไม่ใช้ Quick Tunnel ลิงก์สุ่ม)';

const CLOUDFLARE_ACCESS_MESSAGE =
  'ยังไม่ได้ตั้ง Cloudflare Access Policy — ต้องตั้ง Access ก่อนเปิด Cloudflare Tunnel เพื่อไม่ให้ลิงก์เปิดสาธารณะ';

const CLOUDFLARE_SETUP_STEPS = [
  'ซื้อโดเมนส่วนตัวและย้าย nameserver ไปที่ Cloudflare (~$11/ปี)',
  'ติดตั้ง cloudflared สำหรับ Windows จาก https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
  'สร้าง Named Tunnel ด้วยคำสั่ง cloudflared tunnel create แล้วผูกโดเมนกับ Tunnel',
  'สร้าง Cloudflare Access Policy เพื่อจำกัดผู้ที่เปิดลิงก์ได้ (ไม่ใช้ Quick Tunnel)',
  'กรอกชื่อโดเมนและชื่อ Tunnel ในหน้าตั้งค่า แล้วกลับมากด "ตรวจสถานะอีกครั้ง"',
];

interface ManagedTunnel {
  stop: () => void;
  waitExit?: () => Promise<void>;
  running: boolean;
}

/** The `cloudflared` process this app started and controls, if any. */
let managedTunnel: ManagedTunnel | null = null;

/** Tail of the switch queue; serializes applyRemoteAccessMode calls. */
let switchQueue: Promise<void> = Promise.resolve();

/** Clears the in-memory door state (tests / graceful shutdown). */
export function resetRemoteAccessState(): void {
  managedTunnel = null;
  switchQueue = Promise.resolve();
}

function cloneRemoteAccess(value: RemoteAccessSettings): RemoteAccessSettings {
  return {
    mode: value.mode,
    preferredMode: value.preferredMode,
    tailscaleFunnel: { url: value.tailscaleFunnel?.url ?? '' },
    tailscaleServe: { url: value.tailscaleServe?.url ?? '' },
    cloudflareTunnel: {
      configured: value.cloudflareTunnel?.configured === true,
      hostname: value.cloudflareTunnel?.hostname ?? '',
      tunnelName: value.cloudflareTunnel?.tunnelName ?? '',
      accessConfigured: value.cloudflareTunnel?.accessConfigured === true,
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function hasEntries(value: unknown): boolean {
  const record = asRecord(value);
  return record !== null && Object.keys(record).length > 0;
}

interface RunOutcome {
  ok: boolean;
  stdout: string;
  stderr: string;
}

async function tryRun(runner: CliRunner, file: string, args: string[]): Promise<RunOutcome> {
  try {
    const result = await runner(file, args, { timeoutMs: CLI_TIMEOUT_MS });
    return { ok: true, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch (error) {
    const record = asRecord(error);
    return { ok: false, stdout: String(record?.stdout ?? ''), stderr: String(record?.stderr ?? error ?? '') };
  }
}

function firstLine(text: string): string | null {
  const line = text.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry !== '');
  return line ?? null;
}

function stripTrailingDot(value: string): string {
  return value.replace(/\.+$/, '');
}

function urlForMode(mode: RemoteAccessMode, settings: RemoteAccessSettings, dnsName: string | null): string | null {
  if (mode === 'tailscale-funnel') return dnsName ? `https://${dnsName}` : settings.tailscaleFunnel.url || null;
  if (mode === 'tailscale-serve') return dnsName ? `https://${dnsName}` : settings.tailscaleServe.url || null;
  if (mode === 'cloudflare-tunnel') {
    return settings.cloudflareTunnel.hostname ? `https://${settings.cloudflareTunnel.hostname}` : null;
  }
  return null;
}

/**
 * Reports the state of all four doors. Read-only: it only asks the CLIs for
 * their status and never opens or closes a door.
 *
 * `mode`/`preferredMode` are the saved configuration; `active`, `activeUrl`
 * and `cloudflare.running` describe what is actually serving right now.
 */
export async function getRemoteAccessStatus(
  settings: Settings,
  cliRunner: CliRunner = defaultCliRunner,
): Promise<RemoteAccessStatus> {
  const remoteAccess = cloneRemoteAccess(settings.remoteAccess);
  const port = Number.isInteger(settings.server?.port) ? settings.server.port : 3000;

  const versionResult = await tryRun(cliRunner, 'tailscale', ['version']);
  const installed = versionResult.ok && versionResult.stdout.trim() !== '';
  const version = installed ? firstLine(versionResult.stdout) : null;

  let loggedIn = false;
  let dnsName: string | null = null;
  let serveEnabled = false;
  let funnelEnabled = false;
  if (installed) {
    const statusResult = await tryRun(cliRunner, 'tailscale', ['status', '--json']);
    if (statusResult.ok) {
      const payload = asRecord(parseCliJson(statusResult.stdout));
      const self = asRecord(payload?.Self);
      loggedIn = payload?.BackendState === 'Running';
      const rawDns = typeof self?.DNSName === 'string' ? self.DNSName : '';
      dnsName = rawDns ? stripTrailingDot(rawDns) : null;
    }
    const serveResult = await tryRun(cliRunner, 'tailscale', ['serve', 'status', '--json']);
    if (serveResult.ok) {
      const payload = asRecord(parseCliJson(serveResult.stdout));
      serveEnabled = hasEntries(payload?.Web) || hasEntries(payload?.TCP);
    }
    const funnelResult = await tryRun(cliRunner, 'tailscale', ['funnel', 'status', '--json']);
    if (funnelResult.ok) {
      const payload = asRecord(parseCliJson(funnelResult.stdout));
      const allowFunnel = asRecord(payload?.AllowFunnel);
      funnelEnabled =
        allowFunnel !== null &&
        Object.values(allowFunnel).some((value) => value === true) &&
        (hasEntries(payload?.Web) || hasEntries(payload?.TCP));
    }
  }

  const cloudflaredVersion = await tryRun(cliRunner, 'cloudflared', ['--version']);
  const cloudflareInstalled = cloudflaredVersion.ok && cloudflaredVersion.stdout.trim() !== '';
  const cloudflareTunnel = remoteAccess.cloudflareTunnel;
  const cloudflareHostname = cloudflareTunnel.hostname.trim();
  const cloudflareQuickTunnel = cloudflareHostname.toLocaleLowerCase().includes(CLOUDFLARE_QUICK_TUNNEL_HOST);
  const cloudflareConfigured =
    cloudflareTunnel.configured && cloudflareHostname !== '' && cloudflareTunnel.tunnelName.trim() !== '';
  const cloudflareAccessConfigured = cloudflareTunnel.accessConfigured;
  const cloudflareRunning = managedTunnel?.running === true;

  const tailscaleReady = installed && loggedIn;
  const cloudflareAvailable =
    cloudflareInstalled && cloudflareConfigured && cloudflareAccessConfigured && !cloudflareQuickTunnel;

  // What is actually serving now (not just what was selected). A live door is
  // reported as active even when the saved mode disagrees, so a stale or
  // queued Off can never masquerade as "closed".
  const funnelLive = installed && funnelEnabled;
  const serveLive = installed && serveEnabled;
  const cloudflareLive = cloudflareRunning && cloudflareHostname !== '' && !cloudflareQuickTunnel;
  const liveDoors: RemoteAccessMode[] = [];
  if (funnelLive) liveDoors.push('tailscale-funnel');
  if (serveLive) liveDoors.push('tailscale-serve');
  if (cloudflareLive) liveDoors.push('cloudflare-tunnel');
  const activeUrl = funnelLive
    ? urlForMode('tailscale-funnel', remoteAccess, dnsName)
    : serveLive
      ? urlForMode('tailscale-serve', remoteAccess, dnsName)
      : cloudflareLive
        ? refForCloudflare(remoteAccess)
        : null;

  const unexpectedDoors = liveDoors.filter((door) => door !== remoteAccess.mode);
  const mismatch = unexpectedDoors.length > 0
    ? `ตรวจพบประตูระยะไกลที่ยังเปิดอยู่ (${unexpectedDoors.map(remoteAccessModeLabel).join(', ')}) ` +
      `ไม่ตรงกับโหมดที่ตั้งไว้ (${remoteAccessModeLabel(remoteAccess.mode)}) — ต้องปิดประตูเดิมให้เรียบร้อยก่อน`
    : undefined;

  const tailscaleReason = installed
    ? TAILSCALE_LOGGED_OUT_MESSAGE
    : `ยังไม่ได้ติดตั้ง Tailscale บนเครื่องนี้ — ติดตั้งจาก ${TAILSCALE_INSTALL_URL} แล้วล็อกอิน`;
  let cloudflareReason: string | undefined;
  if (!cloudflareInstalled) cloudflareReason = `ยังไม่ได้ติดตั้ง cloudflared — ${CLOUDFLARE_SETUP_MESSAGE}`;
  else if (cloudflareQuickTunnel) cloudflareReason = 'ปฏิเสธลิงก์ Quick Tunnel — ต้องใช้ Named Tunnel ที่ผูกโดเมนส่วนตัวของเจ้าของ';
  else if (!cloudflareConfigured) cloudflareReason = CLOUDFLARE_SETUP_MESSAGE;
  else if (!cloudflareAccessConfigured) cloudflareReason = CLOUDFLARE_ACCESS_MESSAGE;

  const options: RemoteAccessOptionState[] = [
    {
      mode: 'tailscale-funnel',
      available: tailscaleReady,
      active: funnelLive,
      url: urlForMode('tailscale-funnel', remoteAccess, dnsName),
      ...(tailscaleReady ? {} : { reason: tailscaleReason, setupSteps: tailscaleSetupSteps(installed) }),
    },
    {
      mode: 'tailscale-serve',
      available: tailscaleReady,
      active: serveLive,
      url: urlForMode('tailscale-serve', remoteAccess, dnsName),
      ...(tailscaleReady ? {} : { reason: tailscaleReason, setupSteps: tailscaleSetupSteps(installed) }),
    },
    {
      mode: 'cloudflare-tunnel',
      available: cloudflareAvailable,
      active: cloudflareLive,
      url: cloudflareHostname && !cloudflareQuickTunnel ? `https://${cloudflareHostname}` : null,
      ...(cloudflareAvailable ? {} : { reason: cloudflareReason, setupSteps: CLOUDFLARE_SETUP_STEPS }),
    },
    {
      mode: 'off',
      available: true,
      active: liveDoors.length === 0,
      url: null,
    },
  ];

  return {
    mode: remoteAccess.mode,
    preferredMode: remoteAccess.preferredMode,
    bindHost: LOOPBACK_BIND_HOST,
    port,
    activeUrl,
    ...(mismatch ? { mismatch } : {}),
    tailscale: { installed, version, loggedIn, funnelEnabled, serveEnabled, dnsName },
    cloudflare: {
      installed: cloudflareInstalled,
      configured: cloudflareConfigured,
      hostname: cloudflareHostname,
      tunnelName: cloudflareTunnel.tunnelName,
      accessConfigured: cloudflareAccessConfigured,
      running: cloudflareRunning,
    },
    options,
  };
}

function refForCloudflare(settings: RemoteAccessSettings): string | null {
  const hostname = settings.cloudflareTunnel.hostname.trim();
  return hostname ? `https://${hostname}` : null;
}

function remoteAccessModeLabel(mode: RemoteAccessMode): string {
  if (mode === 'tailscale-funnel') return 'Tailscale Funnel';
  if (mode === 'tailscale-serve') return 'Tailscale Serve';
  if (mode === 'cloudflare-tunnel') return 'Cloudflare Tunnel';
  return 'ปิด';
}

/** Doors that are actually serving right now, observed from the status. */
function liveDoorModes(status: RemoteAccessStatus): RemoteAccessMode[] {
  const doors: RemoteAccessMode[] = [];
  // Closure is decided from the door config itself: a Funnel/Serve entry that
  // still exists must fail Off even if `tailscale status` could not be read.
  if (status.tailscale.installed && status.tailscale.funnelEnabled) doors.push('tailscale-funnel');
  if (status.tailscale.installed && status.tailscale.serveEnabled) doors.push('tailscale-serve');
  if (status.cloudflare.running && status.cloudflare.hostname.trim() !== '') doors.push('cloudflare-tunnel');
  return doors;
}

function tailscaleSetupSteps(installed: boolean): string[] {
  const steps: string[] = [];
  if (!installed) steps.push(`ดาวน์โหลดและติดตั้ง Tailscale สำหรับ Windows จาก ${TAILSCALE_INSTALL_URL}`);
  steps.push('เปิดโปรแกรม Tailscale ที่ System Tray แล้วล็อกอินด้วยบัญชีของเจ้าของ');
  steps.push('เปิด MagicDNS และ HTTPS Certificates ในหน้า Tailscale Admin Console');
  steps.push(`อนุญาต Funnel ใน ACL (nodeAttrs) ที่ ${TAILSCALE_ACL_URL}`);
  steps.push('กลับมากด "ตรวจสถานะอีกครั้ง" ในหน้าตั้งค่า');
  return steps;
}

/**
 * Extracts the activation URL Tailscale prints on an ACL failure (e.g. the
 * funnel enable link) so the owner can open the right page directly.
 */
export function tailscaleActivationUrl(text: string): string | null {
  const matches = text.match(/https:\/\/[^\s"'<>]+/g);
  if (!matches || matches.length === 0) return null;
  const cleaned = matches.map((url) => url.replace(/[),.;]+$/, ''));
  const preferred = cleaned.find((url) => /login\.tailscale\.com|tailscale\.com\/f\//i.test(url)) ?? cleaned[0];
  return preferred || null;
}

function cleanErrorText(value: string): string {
  return value
    .replace(/[A-Za-z]:\\[^\s"']*/g, '<path>')
    .replace(/\\\\[^\s"']+/g, '<path>')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 2)
    .join(' ')
    .slice(0, 300);
}

function waitWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(false);
    }, timeoutMs);
    promise.then(
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(false);
      },
    );
  });
}

/**
 * Closes every door the app may have opened and confirms it. Returns a Thai
 * error string when the old door could not be confirmed closed, in which case
 * the caller must not open a new one.
 */
async function teardownDoors(
  runner: CliRunner,
  status: RemoteAccessStatus,
  targetMode: RemoteAccessMode,
): Promise<string | null> {
  const errors: string[] = [];
  const targetIsTailscale = targetMode === 'tailscale-funnel' || targetMode === 'tailscale-serve';
  const configuredIsTailscale = status.mode === 'tailscale-funnel' || status.mode === 'tailscale-serve';
  // Fresh observed state wins over the (possibly stale) settings snapshot the
  // caller queued with: a live Funnel/Serve must always be reset.
  const observedTailscaleDoor = status.tailscale.funnelEnabled || status.tailscale.serveEnabled;
  const touchesTailscale = targetIsTailscale || configuredIsTailscale || observedTailscaleDoor;
  if (status.tailscale.installed && touchesTailscale) {
    // Both resets are idempotent; running both guarantees no leftover door
    // when switching between Funnel and Serve.
    const funnelReset = await tryRun(runner, 'tailscale', ['funnel', 'reset']);
    if (!funnelReset.ok) {
      errors.push(`ปิด Tailscale Funnel เดิมไม่สำเร็จ (${cleanErrorText(funnelReset.stderr || funnelReset.stdout) || 'ไม่ทราบสาเหตุ'})`);
    }
    const serveReset = await tryRun(runner, 'tailscale', ['serve', 'reset']);
    if (!serveReset.ok) {
      errors.push(`ปิด Tailscale Serve เดิมไม่สำเร็จ (${cleanErrorText(serveReset.stderr || serveReset.stdout) || 'ไม่ทราบสาเหตุ'})`);
    }
  }
  if (managedTunnel !== null) {
    const tunnel = managedTunnel;
    // Register the exit listener before stopping so a fast exit is observed.
    const exitPromise = tunnel.waitExit ? tunnel.waitExit() : null;
    let stopped = true;
    try {
      tunnel.stop();
    } catch (cause) {
      stopped = false;
      errors.push(`หยุด cloudflared ไม่สำเร็จ (${cleanErrorText(String(cause)) || 'ไม่ทราบสาเหตุ'})`);
    }
    if (stopped && exitPromise) {
      const exited = await waitWithTimeout(exitPromise, STOP_CONFIRM_TIMEOUT_MS);
      if (!exited) {
        stopped = false;
        errors.push('cloudflared ไม่ยอมหยุดภายในเวลาที่กำหนด');
      }
    }
    if (stopped) {
      tunnel.running = false;
      managedTunnel = null;
    }
  }
  return errors.length > 0 ? errors.join(' · ') : null;
}

async function openTailscaleDoor(
  runner: CliRunner,
  status: RemoteAccessStatus,
  port: number,
  mode: 'tailscale-funnel' | 'tailscale-serve',
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  if (!status.tailscale.installed) {
    return {
      ok: false,
      error: `ยังไม่ได้ติดตั้ง Tailscale บนเครื่องนี้ — ติดตั้งจาก ${TAILSCALE_INSTALL_URL} แล้วล็อกอิน ก่อนเปิดโหมดนี้`,
    };
  }
  if (!status.tailscale.loggedIn) {
    return { ok: false, error: TAILSCALE_LOGGED_OUT_MESSAGE };
  }
  const args =
    mode === 'tailscale-funnel' ? ['funnel', '--bg', `http://127.0.0.1:${port}`] : ['serve', '--bg', `http://127.0.0.1:${port}`];
  const result = await tryRun(runner, 'tailscale', args);
  if (!result.ok) {
    const raw = `${result.stderr}\n${result.stdout}`;
    const detail = cleanErrorText(raw);
    if (mode === 'tailscale-funnel') {
      const activation = tailscaleActivationUrl(raw) ?? TAILSCALE_ACL_URL;
      return {
        ok: false,
        error: `เปิด Tailscale Funnel ไม่สำเร็จ — ตรวจสิทธิ์ Funnel ที่ ${activation}${detail ? ` (${detail})` : ''}`,
      };
    }
    return { ok: false, error: `เปิด Tailscale Serve ไม่สำเร็จ${detail ? ` (${detail})` : ''}` };
  }
  return { ok: true, url: status.tailscale.dnsName ? `https://${status.tailscale.dnsName}` : '' };
}

function cloudflareBlocker(status: RemoteAccessStatus, settings: RemoteAccessSettings): string | null {
  const tunnel = settings.cloudflareTunnel;
  const hostname = tunnel.hostname.trim();
  if (hostname.toLocaleLowerCase().includes(CLOUDFLARE_QUICK_TUNNEL_HOST)) {
    return 'ปฏิเสธลิงก์ Quick Tunnel (trycloudflare.com) — ต้องใช้ Named Tunnel ที่ผูกโดเมนส่วนตัวของเจ้าของเท่านั้น';
  }
  if (!status.cloudflare.installed) {
    return `ยังไม่ได้ติดตั้ง cloudflared — ${CLOUDFLARE_SETUP_MESSAGE}`;
  }
  if (!tunnel.configured || hostname === '' || tunnel.tunnelName.trim() === '') {
    return CLOUDFLARE_SETUP_MESSAGE;
  }
  if (!tunnel.accessConfigured) {
    return CLOUDFLARE_ACCESS_MESSAGE;
  }
  return null;
}

/**
 * Starts the Named Tunnel and only reports success after cloudflared proves it
 * connected (`Registered tunnel connection`). A child that merely survives the
 * grace period — or exits before connecting — is a failed switch, not a door.
 */
async function openCloudflareDoor(
  runner: CliRunner,
  tunnelName: string,
): Promise<{ ok: true; tunnel: ManagedTunnel } | { ok: false; error: string }> {
  let started: CliRunResult;
  try {
    started = await runner('cloudflared', ['tunnel', 'run', tunnelName], {
      timeoutMs: CLI_TIMEOUT_MS,
      background: true,
      readyPattern: CLOUDFLARE_READY_PATTERN,
      startupTimeoutMs: CLOUDFLARE_STARTUP_TIMEOUT_MS,
    });
  } catch (cause) {
    const record = asRecord(cause);
    const detail = cleanErrorText(String(record?.stderr ?? cause));
    return {
      ok: false,
      error: `เริ่ม Cloudflare Tunnel ไม่สำเร็จ — ยังไม่มีการเชื่อมต่อ Tunnel ที่พร้อมใช้งาน${detail ? ` (${detail})` : ''}`,
    };
  }
  CLOUDFLARE_READY_PATTERN.lastIndex = 0;
  const sawReadyLine = CLOUDFLARE_READY_PATTERN.test(`${started.stdout}\n${started.stderr}`);
  if (started.ready !== true && !sawReadyLine) {
    // Never leave a half-started tunnel behind when the switch fails.
    try {
      started.stop?.();
    } catch {
      // The process may already be gone; the failure below still stands.
    }
    return {
      ok: false,
      error: 'เริ่ม Cloudflare Tunnel ไม่สำเร็จ — คำสั่งยังไม่รายงานการเชื่อมต่อ Tunnel จึงไม่ถือว่าประตูพร้อมใช้งาน',
    };
  }
  const tunnel: ManagedTunnel = {
    stop: started.stop ?? (() => undefined),
    waitExit: started.waitExit,
    running: true,
  };
  if (tunnel.waitExit) {
    void tunnel.waitExit().then(() => {
      tunnel.running = false;
      if (managedTunnel === tunnel) managedTunnel = null;
    });
  }
  return { ok: true, tunnel };
}

async function applyRemoteAccessModeUnlocked(
  targetMode: RemoteAccessMode,
  settings: Settings,
  cliRunner: CliRunner,
): Promise<ApplyRemoteAccessResult> {
  const updatedRemoteAccess = cloneRemoteAccess(settings.remoteAccess);
  const before = await getRemoteAccessStatus(settings, cliRunner);

  if (!MODES.includes(targetMode)) {
    return { ok: false, status: before, updatedRemoteAccess, error: 'โหมดการเข้าถึงระยะไกลไม่ถูกต้อง' };
  }

  const port = settings.server?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, status: before, updatedRemoteAccess, error: 'พอร์ตของเซิร์ฟเวอร์ไม่ถูกต้อง' };
  }

  const teardownError = await teardownDoors(cliRunner, before, targetMode);
  if (teardownError) {
    const status = await getRemoteAccessStatus(settings, cliRunner);
    return {
      ok: false,
      status,
      updatedRemoteAccess,
      error: `ปิดประตูเดิมไม่ครบถ้วน จึงยังไม่เปิดประตูใหม่: ${teardownError}`,
    };
  }

  let error: string | undefined;
  if (targetMode === 'off') {
    updatedRemoteAccess.mode = 'off';
  } else if (targetMode === 'tailscale-funnel' || targetMode === 'tailscale-serve') {
    const opened = await openTailscaleDoor(cliRunner, before, port, targetMode);
    if (opened.ok) {
      if (targetMode === 'tailscale-funnel') updatedRemoteAccess.tailscaleFunnel.url = opened.url;
      else updatedRemoteAccess.tailscaleServe.url = opened.url;
      updatedRemoteAccess.mode = targetMode;
    } else {
      // Teardown succeeded, so no door is open now.
      updatedRemoteAccess.mode = 'off';
      error = opened.error;
    }
  } else {
    const blocker = cloudflareBlocker(before, updatedRemoteAccess);
    if (blocker) {
      updatedRemoteAccess.mode = 'off';
      error = blocker;
    } else {
      const opened = await openCloudflareDoor(cliRunner, updatedRemoteAccess.cloudflareTunnel.tunnelName);
      if (opened.ok) {
        managedTunnel = opened.tunnel;
        updatedRemoteAccess.mode = 'cloudflare-tunnel';
      } else {
        updatedRemoteAccess.mode = 'off';
        error = opened.error;
      }
    }
  }

  let status = await getRemoteAccessStatus({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
  if (targetMode === 'cloudflare-tunnel' && error === undefined && !status.cloudflare.running) {
    // The readiness line arrived, but the process was already gone by the time
    // the status was read: a door that is not running is not a successful switch.
    error = 'เริ่ม Cloudflare Tunnel แล้วแต่โพรเซสหยุดทำงานก่อนยืนยันสถานะ — ยังไม่ถือว่าเปิดประตูสำเร็จ';
    updatedRemoteAccess.mode = 'off';
    status = await getRemoteAccessStatus({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
  }
  if (targetMode === 'off' && error === undefined) {
    // Off is only successful when the fresh status proves no door serves.
    const stillOpen = liveDoorModes(status);
    if (stillOpen.length > 0) {
      error =
        `สั่งปิดประตูแล้วแต่ยังตรวจพบประตูเปิดอยู่ (${stillOpen.map(remoteAccessModeLabel).join(', ')}) ` +
        '— สถานะจริงยังไม่ถูกปิด';
      updatedRemoteAccess.mode = stillOpen[0];
      status = await getRemoteAccessStatus({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
    }
  }
  return { ok: error === undefined, status, updatedRemoteAccess, ...(error ? { error } : {}) };
}

/**
 * Switches the active door. Requires the app to run on the main PC
 * (loopback-direct) — W3 enforces that before calling this function.
 * Calls are serialized: the next switch starts only after the previous one
 * has fully torn down and reopened its door.
 */
export async function applyRemoteAccessMode(
  targetMode: RemoteAccessMode,
  settings: Settings,
  cliRunner: CliRunner = defaultCliRunner,
): Promise<ApplyRemoteAccessResult> {
  const previous = switchQueue;
  let release!: () => void;
  switchQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await applyRemoteAccessModeUnlocked(targetMode, settings, cliRunner);
  } finally {
    release();
  }
}
