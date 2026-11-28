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

/**
 * What a status probe actually proved. `unknown` means the CLI failed or
 * answered with something unusable: that is *not* evidence that the door is
 * closed, so a switch must never treat it as one.
 */
export type DoorObservation = 'open' | 'closed' | 'unknown';
/** Whether the Tailscale CLI was found and answered. */
export type TailscaleInstallation = 'installed' | 'not-installed' | 'unknown';

export interface RemoteAccessStatus {
  mode: RemoteAccessMode;
  preferredMode: Exclude<RemoteAccessMode, 'off'>;
  bindHost: string;
  port: number;
  activeUrl: string | null;
  /**
   * Thai warning when an open door disagrees with the saved mode (for example
   * the config says `off` while a Funnel is still serving) or when a probe
   * could not confirm a door's state. Additive to the §3.4.2 contract so the UI
   * can surface the mismatch instead of hiding it.
   */
  mismatch?: string;
  /**
   * Doors whose state could not be observed. Additive to the §3.4.2 contract:
   * these doors count as *unverified*, never as closed.
   */
  unverifiedDoors?: RemoteAccessMode[];
  tailscale: {
    installed: boolean;
    /** Additive: distinguishes a missing CLI from a failed probe. */
    installation?: TailscaleInstallation;
    version: string | null;
    loggedIn: boolean;
    funnelEnabled: boolean;
    serveEnabled: boolean;
    /** Additive: `unknown` when the Funnel probe failed (not proof of closure). */
    funnelState?: DoorObservation;
    /** Additive: `unknown` when the Serve probe failed (not proof of closure). */
    serveState?: DoorObservation;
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
  /** The executable could not be spawned at all (ENOENT), so it is absent. */
  notFound: boolean;
}

async function tryRun(runner: CliRunner, file: string, args: string[]): Promise<RunOutcome> {
  try {
    const result = await runner(file, args, { timeoutMs: CLI_TIMEOUT_MS });
    return { ok: true, stdout: result.stdout ?? '', stderr: result.stderr ?? '', notFound: false };
  } catch (error) {
    const record = asRecord(error);
    return {
      ok: false,
      stdout: String(record?.stdout ?? ''),
      stderr: String(record?.stderr ?? error ?? ''),
      notFound: record?.code === 'ENOENT',
    };
  }
}

/**
 * Tailscale exits non-zero when there is nothing to serve. That phrase is
 * evidence of a closed door; any other failed or unparsable answer is
 * `unknown` and must not be treated as proof of closure.
 */
const NO_CONFIG_PATTERN = /\bno (?:serve|funnel)[^\n]{0,40}config|nothing (?:is )?configured|not configured/i;

function probeSaysNothingConfigured(outcome: RunOutcome): boolean {
  return NO_CONFIG_PATTERN.test(`${outcome.stderr}\n${outcome.stdout}`);
}

function serveObservation(outcome: RunOutcome): DoorObservation {
  if (!outcome.ok) return probeSaysNothingConfigured(outcome) ? 'closed' : 'unknown';
  const payload = asRecord(parseCliJson(outcome.stdout));
  if (payload === null) return probeSaysNothingConfigured(outcome) ? 'closed' : 'unknown';
  return hasEntries(payload.Web) || hasEntries(payload.TCP) ? 'open' : 'closed';
}

function funnelObservation(outcome: RunOutcome): DoorObservation {
  if (!outcome.ok) return probeSaysNothingConfigured(outcome) ? 'closed' : 'unknown';
  const payload = asRecord(parseCliJson(outcome.stdout));
  if (payload === null) return probeSaysNothingConfigured(outcome) ? 'closed' : 'unknown';
  const allowFunnel = asRecord(payload.AllowFunnel);
  const allowed = allowFunnel !== null && Object.values(allowFunnel).some((value) => value === true);
  return allowed && (hasEntries(payload.Web) || hasEntries(payload.TCP)) ? 'open' : 'closed';
}

/**
 * One full observation of every door plus the raw probe outcomes the public
 * status cannot express. All switch decisions use this; the public
 * `getRemoteAccessStatus` only exposes the status part.
 */
interface DoorObservations {
  status: RemoteAccessStatus;
  installation: TailscaleInstallation;
  funnel: DoorObservation;
  serve: DoorObservation;
  cloudflare: DoorObservation;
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
async function observeDoors(settings: Settings, cliRunner: CliRunner): Promise<DoorObservations> {
  const remoteAccess = cloneRemoteAccess(settings.remoteAccess);
  const port = Number.isInteger(settings.server?.port) ? settings.server.port : 3000;

  const versionResult = await tryRun(cliRunner, 'tailscale', ['version']);
  let installation: TailscaleInstallation = 'unknown';
  if (versionResult.ok && versionResult.stdout.trim() !== '') installation = 'installed';
  else if (versionResult.notFound) installation = 'not-installed';
  const installed = installation === 'installed';
  const version = installed ? firstLine(versionResult.stdout) : null;

  let loggedIn = false;
  let dnsName: string | null = null;
  // A missing CLI proves there are no Tailscale doors. A failed probe proves
  // nothing, so the door state stays `unknown` instead of defaulting to closed.
  let serve: DoorObservation = installation === 'not-installed' ? 'closed' : 'unknown';
  let funnel: DoorObservation = installation === 'not-installed' ? 'closed' : 'unknown';
  if (installed) {
    const statusResult = await tryRun(cliRunner, 'tailscale', ['status', '--json']);
    if (statusResult.ok) {
      const payload = asRecord(parseCliJson(statusResult.stdout));
      const self = asRecord(payload?.Self);
      loggedIn = payload?.BackendState === 'Running';
      const rawDns = typeof self?.DNSName === 'string' ? self.DNSName : '';
      dnsName = rawDns ? stripTrailingDot(rawDns) : null;
    }
    serve = serveObservation(await tryRun(cliRunner, 'tailscale', ['serve', 'status', '--json']));
    funnel = funnelObservation(await tryRun(cliRunner, 'tailscale', ['funnel', 'status', '--json']));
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
  // The Named Tunnel is the process this app started and controls, so its
  // lifetime is known locally: no external probe is involved.
  const cloudflare: DoorObservation = cloudflareRunning ? 'open' : 'closed';

  const tailscaleReady = installed && loggedIn;
  const cloudflareAvailable =
    cloudflareInstalled && cloudflareConfigured && cloudflareAccessConfigured && !cloudflareQuickTunnel;

  // What is actually serving now (not just what was selected). A live door is
  // reported as active even when the saved mode disagrees, so a stale or
  // queued Off can never masquerade as "closed".
  const funnelLive = funnel === 'open';
  const serveLive = serve === 'open';
  const cloudflareLive = cloudflare === 'open' && cloudflareHostname !== '' && !cloudflareQuickTunnel;
  const liveDoors: RemoteAccessMode[] = [];
  if (funnelLive) liveDoors.push('tailscale-funnel');
  if (serveLive) liveDoors.push('tailscale-serve');
  if (cloudflareLive) liveDoors.push('cloudflare-tunnel');
  const unverifiedDoors: RemoteAccessMode[] = [];
  if (funnel === 'unknown') unverifiedDoors.push('tailscale-funnel');
  if (serve === 'unknown') unverifiedDoors.push('tailscale-serve');
  const activeUrl = funnelLive
    ? urlForMode('tailscale-funnel', remoteAccess, dnsName)
    : serveLive
      ? urlForMode('tailscale-serve', remoteAccess, dnsName)
      : cloudflareLive
        ? refForCloudflare(remoteAccess)
        : null;

  const mismatchParts: string[] = [];
  const unexpectedDoors = liveDoors.filter((door) => door !== remoteAccess.mode);
  if (unexpectedDoors.length > 0) {
    mismatchParts.push(
      `ตรวจพบประตูระยะไกลที่ยังเปิดอยู่ (${unexpectedDoors.map(remoteAccessModeLabel).join(', ')}) ` +
        `ไม่ตรงกับโหมดที่ตั้งไว้ (${remoteAccessModeLabel(remoteAccess.mode)}) — ต้องปิดประตูเดิมให้เรียบร้อยก่อน`,
    );
  }
  if (unverifiedDoors.length > 0) {
    mismatchParts.push(
      `ตรวจสอบสถานะประตูไม่ได้ (${unverifiedDoors.map(remoteAccessModeLabel).join(', ')}) — ` +
        'ยืนยันไม่ได้ว่าประตูปิดอยู่',
    );
  }
  const mismatch = mismatchParts.length > 0 ? mismatchParts.join(' · ') : undefined;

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
      // Off is only "active" when every door is proven closed, not merely
      // because its boolean flags defaulted to false after a failed probe.
      active: liveDoors.length === 0 && unverifiedDoors.length === 0,
      url: null,
    },
  ];

  const status: RemoteAccessStatus = {
    mode: remoteAccess.mode,
    preferredMode: remoteAccess.preferredMode,
    bindHost: LOOPBACK_BIND_HOST,
    port,
    activeUrl,
    ...(mismatch ? { mismatch } : {}),
    unverifiedDoors,
    tailscale: {
      installed,
      installation,
      version,
      loggedIn,
      funnelEnabled: funnelLive,
      serveEnabled: serveLive,
      funnelState: funnel,
      serveState: serve,
      dnsName,
    },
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
  return { status, installation, funnel, serve, cloudflare };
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
  return (await observeDoors(settings, cliRunner)).status;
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

/** Doors proven open by the latest observation. */
function openDoorModes(observed: DoorObservations): RemoteAccessMode[] {
  const doors: RemoteAccessMode[] = [];
  if (observed.funnel === 'open') doors.push('tailscale-funnel');
  if (observed.serve === 'open') doors.push('tailscale-serve');
  if (observed.cloudflare === 'open') doors.push('cloudflare-tunnel');
  return doors;
}

/** Doors whose state the latest observation could not prove. */
function unknownDoorModes(observed: DoorObservations): RemoteAccessMode[] {
  const doors: RemoteAccessMode[] = [];
  if (observed.funnel === 'unknown') doors.push('tailscale-funnel');
  if (observed.serve === 'unknown') doors.push('tailscale-serve');
  if (observed.cloudflare === 'unknown') doors.push('cloudflare-tunnel');
  return doors;
}

/**
 * Why the latest observation does not prove that every door is closed. Both an
 * open door and an unreadable probe block the switch: neither is proof.
 */
function closureProblem(observed: DoorObservations): string | null {
  const open = openDoorModes(observed);
  const unknown = unknownDoorModes(observed);
  const parts: string[] = [];
  if (open.length > 0) parts.push(`ยังตรวจพบประตูเปิดอยู่ (${open.map(remoteAccessModeLabel).join(', ')})`);
  if (unknown.length > 0) {
    parts.push(`ตรวจสอบสถานะประตูไม่ได้ (${unknown.map(remoteAccessModeLabel).join(', ')}) จึงยืนยันการปิดไม่ได้`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** The observed state of the door named by `mode`. */
function doorState(observed: DoorObservations, mode: RemoteAccessMode): DoorObservation {
  if (mode === 'tailscale-funnel') return observed.funnel;
  if (mode === 'tailscale-serve') return observed.serve;
  if (mode === 'cloudflare-tunnel') return observed.cloudflare;
  return 'closed';
}

/**
 * Why the latest observation does not prove the state the caller is about to
 * report as the new mode. Every reported transition must pass this check.
 */
function claimedStateProblem(observed: DoorObservations, mode: RemoteAccessMode): string | null {
  if (mode === 'off') {
    const open = openDoorModes(observed);
    if (open.length > 0) {
      return `สั่งปิดประตูแล้วแต่ยังตรวจพบประตูเปิดอยู่ (${open.map(remoteAccessModeLabel).join(', ')}) — สถานะจริงยังไม่ถูกปิด`;
    }
    const unknown = unknownDoorModes(observed);
    if (unknown.length > 0) {
      return `สั่งปิดประตูแล้วแต่ตรวจสถานะสดไม่ได้ (${unknown.map(remoteAccessModeLabel).join(', ')}) — ยืนยันการปิดไม่ได้`;
    }
    return null;
  }
  const state = doorState(observed, mode);
  if (state === 'open') return null;
  const label = remoteAccessModeLabel(mode);
  return state === 'unknown'
    ? `เปิด ${label} แล้วแต่ตรวจสถานะสดไม่ได้ — ยังยืนยันไม่ได้ว่าประตูพร้อมใช้งาน`
    : `สั่งเปิด ${label} แล้วแต่ตรวจสถานะสดไม่พบประตูที่เปิดอยู่ — ยังไม่ถือว่าเปิดประตูสำเร็จ`;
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
  observed: DoorObservations,
  targetMode: RemoteAccessMode,
): Promise<string | null> {
  const errors: string[] = [];
  const targetIsTailscale = targetMode === 'tailscale-funnel' || targetMode === 'tailscale-serve';
  const configuredIsTailscale = observed.status.mode === 'tailscale-funnel' || observed.status.mode === 'tailscale-serve';
  // Fresh observed state wins over the (possibly stale) settings snapshot the
  // caller queued with: a live Funnel/Serve must always be reset. An unreadable
  // probe also triggers a reset attempt — it is not evidence that nothing is open.
  const observedTailscaleDoor = observed.funnel !== 'closed' || observed.serve !== 'closed';
  const touchesTailscale = targetIsTailscale || configuredIsTailscale || observedTailscaleDoor;
  if (observed.installation === 'installed' && touchesTailscale) {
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
    let stopped = true;
    if (!tunnel.waitExit) {
      // Without an exit signal the stop cannot be observed, and an unobserved
      // stop is not proof of closure — refuse to call the door closed.
      stopped = false;
      errors.push('ยืนยันการหยุด cloudflared ไม่ได้ (ไม่มีสัญญาณแจ้งการจบโปรเซส)');
    }
    // Register the exit listener before stopping so a fast exit is observed.
    const exitPromise = stopped && tunnel.waitExit ? tunnel.waitExit() : null;
    if (stopped) {
      try {
        tunnel.stop();
      } catch (cause) {
        stopped = false;
        errors.push(`หยุด cloudflared ไม่สำเร็จ (${cleanErrorText(String(cause)) || 'ไม่ทราบสาเหตุ'})`);
      }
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
  const before = await observeDoors(settings, cliRunner);

  if (!MODES.includes(targetMode)) {
    return { ok: false, status: before.status, updatedRemoteAccess, error: 'โหมดการเข้าถึงระยะไกลไม่ถูกต้อง' };
  }

  const port = settings.server?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, status: before.status, updatedRemoteAccess, error: 'พอร์ตของเซิร์ฟเวอร์ไม่ถูกต้อง' };
  }

  const teardownError = await teardownDoors(cliRunner, before, targetMode);
  // The teardown verdict is never taken from command exit codes alone: a fresh
  // observation must prove every door closed. A failed probe is *not* proof.
  const afterTeardown = await observeDoors(settings, cliRunner);
  const closure = teardownError ?? closureProblem(afterTeardown);
  if (closure !== null) {
    const openDoors = openDoorModes(afterTeardown);
    // Report the door that is provably still serving. When the post-teardown
    // probe is merely unknown, never record `off`: fall back to the door that
    // was last observed open, because closure was not proven.
    if (openDoors.length > 0) {
      updatedRemoteAccess.mode = openDoors[0];
    } else if (unknownDoorModes(afterTeardown).length > 0) {
      const previouslyOpen = openDoorModes(before);
      if (previouslyOpen.length > 0) updatedRemoteAccess.mode = previouslyOpen[0];
    }
    return {
      ok: false,
      status: afterTeardown.status,
      updatedRemoteAccess,
      error: `ปิดประตูเดิมไม่ครบถ้วน จึงยังไม่เปิดประตูใหม่: ${closure}`,
    };
  }

  // Closure is proven above, so a replacement door may now be opened.
  let error: string | undefined;
  let observed = afterTeardown;

  if (targetMode === 'off') {
    updatedRemoteAccess.mode = 'off';
    observed = await observeDoors({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
  } else if (targetMode === 'tailscale-funnel' || targetMode === 'tailscale-serve') {
    const opened = await openTailscaleDoor(cliRunner, before.status, port, targetMode);
    if (opened.ok) {
      if (targetMode === 'tailscale-funnel') updatedRemoteAccess.tailscaleFunnel.url = opened.url;
      else updatedRemoteAccess.tailscaleServe.url = opened.url;
      updatedRemoteAccess.mode = targetMode;
    } else {
      // The open command failed. Report Off only if the fresh observation below
      // proves no door is serving; never assume it from the exit code.
      updatedRemoteAccess.mode = 'off';
      error = opened.error;
    }
    observed = await observeDoors({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
  } else {
    const blocker = cloudflareBlocker(afterTeardown.status, updatedRemoteAccess);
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
    observed = await observeDoors({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
    if (updatedRemoteAccess.mode === 'cloudflare-tunnel' && observed.cloudflare !== 'open') {
      // The readiness line arrived, but the process was already gone by the
      // time the status was read: a door that is not running is not a switch.
      error ??= 'เริ่ม Cloudflare Tunnel แล้วแต่โพรเซสหยุดทำงานก่อนยืนยันสถานะ — ยังไม่ถือว่าเปิดประตูสำเร็จ';
      updatedRemoteAccess.mode = 'off';
      observed = await observeDoors({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
    }
  }

  // Final gate: the state we are about to report must be proven by the latest
  // successful observation. If it is not, adjust the mode honestly and retry
  // the observation once so the returned status is fresh as well.
  let problem = claimedStateProblem(observed, updatedRemoteAccess.mode);
  if (problem !== null) {
    error ??= problem;
    if (updatedRemoteAccess.mode === 'off') {
      const openDoors = openDoorModes(observed);
      if (openDoors.length > 0) updatedRemoteAccess.mode = openDoors[0];
    } else if (doorState(observed, updatedRemoteAccess.mode) === 'closed') {
      updatedRemoteAccess.mode = 'off';
    }
    observed = await observeDoors({ ...settings, remoteAccess: updatedRemoteAccess }, cliRunner);
    problem = claimedStateProblem(observed, updatedRemoteAccess.mode);
    if (problem !== null) error ??= problem;
  }

  return { ok: error === undefined, status: observed.status, updatedRemoteAccess, ...(error ? { error } : {}) };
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
