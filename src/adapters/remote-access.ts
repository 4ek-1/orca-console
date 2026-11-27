// W2 · Remote access doors (4 modes).
// Controls Tailscale Funnel / Tailscale Serve / Cloudflare Named Tunnel / off
// through `execFile` only (no shell strings). The old door is always torn down
// before a new one opens, and the Quick Tunnel (`trycloudflare.com`) is
// refused outright.

import type { RemoteAccessMode, RemoteAccessSettings, Settings } from '../types';
import { CLI_TIMEOUT_MS, defaultCliRunner, parseCliJson, type CliRunner } from './orca-cli';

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

export const TAILSCALE_INSTALL_URL = 'https://tailscale.com/download/windows';
export const TAILSCALE_ACL_URL = 'https://login.tailscale.com/admin/acls';
export const CLOUDFLARE_QUICK_TUNNEL_HOST = 'trycloudflare.com';

const MODES: RemoteAccessMode[] = ['tailscale-funnel', 'tailscale-serve', 'cloudflare-tunnel', 'off'];

const TAILSCALE_LOGGED_OUT_MESSAGE =
  'Tailscale ติดตั้งแล้วแต่ยังไม่ได้ล็อกอิน กรุณากดเปิด Tailscale ที่ System Tray เพื่อล็อกอิน ' +
  'จากนั้นเปิด MagicDNS, HTTPS Certificates และ Funnel ใน Tailscale Admin Console แล้วกดตรวจสถานะอีกครั้ง';

const CLOUDFLARE_SETUP_MESSAGE =
  'ต้องมีโดเมนส่วนตัว (~$11/ปี), ติดตั้ง cloudflared, สร้าง Named Tunnel และตั้ง Cloudflare Access Policy ' +
  'บนคอมก่อนเปิดใช้งาน (ไม่ใช้ Quick Tunnel ลิงก์สุ่ม)';

const CLOUDFLARE_SETUP_STEPS = [
  'ซื้อโดเมนส่วนตัวและย้าย nameserver ไปที่ Cloudflare (~$11/ปี)',
  'ติดตั้ง cloudflared สำหรับ Windows จาก https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
  'สร้าง Named Tunnel ด้วยคำสั่ง cloudflared tunnel create แล้วผูกโดเมนกับ Tunnel',
  'สร้าง Cloudflare Access Policy เพื่อจำกัดผู้ที่เปิดลิงก์ได้ (ไม่ใช้ Quick Tunnel)',
  'กรอกชื่อโดเมนและชื่อ Tunnel ในหน้าตั้งค่า แล้วกลับมากด "ตรวจสถานะอีกครั้ง"',
];

/** Stops the `cloudflared` process this app started, if any. */
let managedCloudflareStop: (() => void) | null = null;

/** Clears the in-memory door state (tests / graceful shutdown). */
export function resetRemoteAccessState(): void {
  managedCloudflareStop = null;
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

async function tryRun(runner: CliRunner, file: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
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

function normalizeMode(value: unknown): RemoteAccessMode {
  return MODES.includes(value as RemoteAccessMode) ? (value as RemoteAccessMode) : 'off';
}

function urlForMode(mode: RemoteAccessMode, settings: RemoteAccessSettings): string | null {
  if (mode === 'tailscale-funnel') return settings.tailscaleFunnel.url || null;
  if (mode === 'tailscale-serve') return settings.tailscaleServe.url || null;
  if (mode === 'cloudflare-tunnel') return settings.cloudflareTunnel.hostname ? `https://${settings.cloudflareTunnel.hostname}` : null;
  return null;
}

/**
 * Reports the state of all four doors. Read-only: it only asks the CLIs for
 * their status and never opens or closes a door.
 */
export async function getRemoteAccessStatus(
  settings: Settings,
  cliRunner: CliRunner = defaultCliRunner,
): Promise<RemoteAccessStatus> {
  const remoteAccess = cloneRemoteAccess(settings.remoteAccess);
  const port = Number.isInteger(settings.server?.port) ? settings.server.port : 3000;
  const bindHost = settings.server?.bindHost || '127.0.0.1';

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
  const cloudflareConfigured =
    cloudflareTunnel.configured && cloudflareTunnel.hostname.trim() !== '' && cloudflareTunnel.tunnelName.trim() !== '';
  const cloudflareHostname = cloudflareTunnel.hostname.trim();

  const tailscaleReady = installed && loggedIn;
  const cloudflareAvailable =
    cloudflareInstalled && cloudflareConfigured && !cloudflareHostname.toLocaleLowerCase().includes(CLOUDFLARE_QUICK_TUNNEL_HOST);

  const options: RemoteAccessOptionState[] = [
    {
      mode: 'tailscale-funnel',
      available: tailscaleReady,
      active: remoteAccess.mode === 'tailscale-funnel',
      url: dnsName ? `https://${dnsName}` : urlForMode('tailscale-funnel', remoteAccess),
      ...(tailscaleReady
        ? {}
        : {
            reason: installed ? TAILSCALE_LOGGED_OUT_MESSAGE : `ยังไม่ได้ติดตั้ง Tailscale บนเครื่องนี้ — ติดตั้งจาก ${TAILSCALE_INSTALL_URL} แล้วล็อกอิน`,
            setupSteps: tailscaleSetupSteps(installed),
          }),
    },
    {
      mode: 'tailscale-serve',
      available: tailscaleReady,
      active: remoteAccess.mode === 'tailscale-serve',
      url: dnsName ? `https://${dnsName}` : urlForMode('tailscale-serve', remoteAccess),
      ...(tailscaleReady
        ? {}
        : {
            reason: installed ? TAILSCALE_LOGGED_OUT_MESSAGE : `ยังไม่ได้ติดตั้ง Tailscale บนเครื่องนี้ — ติดตั้งจาก ${TAILSCALE_INSTALL_URL} แล้วล็อกอิน`,
            setupSteps: tailscaleSetupSteps(installed),
          }),
    },
    {
      mode: 'cloudflare-tunnel',
      available: cloudflareAvailable,
      active: remoteAccess.mode === 'cloudflare-tunnel',
      url: cloudflareHostname ? `https://${cloudflareHostname}` : null,
      ...(cloudflareAvailable
        ? {}
        : {
            reason: cloudflareInstalled
              ? CLOUDFLARE_SETUP_MESSAGE
              : `ยังไม่ได้ติดตั้ง cloudflared — ${CLOUDFLARE_SETUP_MESSAGE}`,
            setupSteps: CLOUDFLARE_SETUP_STEPS,
          }),
    },
    { mode: 'off', available: true, active: remoteAccess.mode === 'off', url: null },
  ];

  return {
    mode: remoteAccess.mode,
    preferredMode: remoteAccess.preferredMode,
    bindHost,
    port,
    activeUrl: urlForMode(remoteAccess.mode, remoteAccess),
    tailscale: { installed, version, loggedIn, funnelEnabled, serveEnabled, dnsName },
    cloudflare: {
      installed: cloudflareInstalled,
      configured: cloudflareConfigured,
      hostname: cloudflareHostname,
      tunnelName: cloudflareTunnel.tunnelName,
      accessConfigured: cloudflareTunnel.accessConfigured,
      running: managedCloudflareStop !== null,
    },
    options,
  };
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

/** Closes every door the app may have opened (Tailscale resets + managed cloudflared). */
async function teardownDoors(
  runner: CliRunner,
  settings: Settings,
  status: RemoteAccessStatus,
  targetMode: RemoteAccessMode,
): Promise<void> {
  const touchesTailscale = targetMode === 'tailscale-funnel' || targetMode === 'tailscale-serve' ||
    settings.remoteAccess.mode === 'tailscale-funnel' || settings.remoteAccess.mode === 'tailscale-serve';
  if (status.tailscale.installed && touchesTailscale) {
    // Both resets are idempotent; running both guarantees no leftover door
    // when switching between Funnel and Serve.
    await tryRun(runner, 'tailscale', ['funnel', 'reset']);
    await tryRun(runner, 'tailscale', ['serve', 'reset']);
  }
  if (managedCloudflareStop !== null) {
    try {
      managedCloudflareStop();
    } catch {
      // Process already exited.
    }
    managedCloudflareStop = null;
  }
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

/**
 * Switches the active door. Requires the app to run on the main PC
 * (loopback-direct) — W3 enforces that before calling this function.
 */
export async function applyRemoteAccessMode(
  targetMode: RemoteAccessMode,
  settings: Settings,
  cliRunner: CliRunner = defaultCliRunner,
): Promise<ApplyRemoteAccessResult> {
  const updatedRemoteAccess = cloneRemoteAccess(settings.remoteAccess);
  const before = await getRemoteAccessStatus(settings, cliRunner);

  if (!MODES.includes(targetMode)) {
    return {
      ok: false,
      status: before,
      updatedRemoteAccess,
      error: 'โหมดการเข้าถึงระยะไกลไม่ถูกต้อง',
    };
  }

  const port = settings.server?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, status: before, updatedRemoteAccess, error: 'พอร์ตของเซิร์ฟเวอร์ไม่ถูกต้อง' };
  }

  await teardownDoors(cliRunner, settings, before, targetMode);

  let error: string | undefined;
  if (targetMode === 'off') {
    updatedRemoteAccess.mode = 'off';
  } else if (targetMode === 'tailscale-funnel' || targetMode === 'tailscale-serve') {
    if (!before.tailscale.installed) {
      error = `ยังไม่ได้ติดตั้ง Tailscale บนเครื่องนี้ — ติดตั้งจาก ${TAILSCALE_INSTALL_URL} แล้วล็อกอิน ก่อนเปิดโหมดนี้`;
    } else if (!before.tailscale.loggedIn) {
      error = TAILSCALE_LOGGED_OUT_MESSAGE;
    } else {
      const args =
        targetMode === 'tailscale-funnel'
          ? ['funnel', '--bg', `http://127.0.0.1:${port}`]
          : ['serve', '--bg', `http://127.0.0.1:${port}`];
      const result = await tryRun(cliRunner, 'tailscale', args);
      if (!result.ok) {
        const detail = cleanErrorText(`${result.stderr} ${result.stdout}`);
        const looksLikeAcl = /funnel|acl|nodeattr|permission|denied/i.test(detail);
        error =
          targetMode === 'tailscale-funnel'
            ? `เปิด Tailscale Funnel ไม่สำเร็จ${looksLikeAcl ? ` — ตรวจสิทธิ์ Funnel ACL ที่ ${TAILSCALE_ACL_URL}` : ''}` +
              `${detail ? ` (${detail})` : ''}`
            : `เปิด Tailscale Serve ไม่สำเร็จ${detail ? ` (${detail})` : ''}`;
      } else {
        const url = before.tailscale.dnsName ? `https://${before.tailscale.dnsName}` : '';
        if (targetMode === 'tailscale-funnel') updatedRemoteAccess.tailscaleFunnel.url = url;
        else updatedRemoteAccess.tailscaleServe.url = url;
        updatedRemoteAccess.mode = targetMode;
      }
    }
  } else {
    const tunnel = updatedRemoteAccess.cloudflareTunnel;
    const hostname = tunnel.hostname.trim();
    if (hostname.toLocaleLowerCase().includes(CLOUDFLARE_QUICK_TUNNEL_HOST)) {
      error = 'ปฏิเสธลิงก์ Quick Tunnel (trycloudflare.com) — ต้องใช้ Named Tunnel ที่ผูกโดเมนส่วนตัวของเจ้าของเท่านั้น';
    } else if (!before.cloudflare.installed) {
      error = `ยังไม่ได้ติดตั้ง cloudflared — ${CLOUDFLARE_SETUP_MESSAGE}`;
    } else if (!before.cloudflare.configured) {
      error = CLOUDFLARE_SETUP_MESSAGE;
    } else {
      try {
        const started = await cliRunner('cloudflared', ['tunnel', 'run', tunnel.tunnelName], {
          timeoutMs: CLI_TIMEOUT_MS,
          background: true,
        });
        managedCloudflareStop = started.stop ?? managedCloudflareStop;
        updatedRemoteAccess.mode = 'cloudflare-tunnel';
      } catch (cause) {
        error = `เริ่ม Cloudflare Tunnel ไม่สำเร็จ: ${cleanErrorText(String(cause))}`;
      }
    }
  }

  const statusSettings: Settings = { ...settings, remoteAccess: updatedRemoteAccess };
  const status = await getRemoteAccessStatus(statusSettings, cliRunner);
  return { ok: error === undefined, status, updatedRemoteAccess, ...(error ? { error } : {}) };
}
