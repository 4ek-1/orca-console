# 3. ขั้นตอนการสร้างและการแบ่งงาน (Implementation Plan & Parallel Workstreams)

เอกสารนี้ออกแบบมาให้ละเอียด ชัดเจน และแยกขอบเขตไฟล์ขาดจากกัน เพื่อให้โมเดลขนาดเล็ก/กลาง (**OpenCode `deepseek-v4.1-flash-low`**) ทำตามทีละขั้นได้โดยไม่ต้องเดา และแตกทำพร้อมกันใน **Swarm mode (≤ 5 ตัว)** โดยไม่แก้ไฟล์ชนกัน พร้อมผนวกคำตัดสิน 28 พ.ย. (จับคู่มือถือสไตล์ Orca, 4 โหมดการเข้าถึงระยะไกล, rate limiting + หน่วงเวลา/ล็อกชั่วคราว, ปิดทุก endpoint เมื่อยังไม่ล็อกอิน, เกณฑ์โควตาไดนามิกจากซันเดย์) และผลตรวจความปลอดภัยครบทุกข้อ

---

## 3.1 ลำดับงานหลังแบบผ่าน (Execution Sequence & Model Policy)

1. **คำตัดสินของเจ้าของครบทั้ง 12 ข้อ** ใน [07-owner-decisions.md](./07-owner-decisions.md) — เหลือยืนยันค่าเริ่มต้นย่อย 2 ข้อในส่วนที่ 2
2. **เฟส 1 — งานติดตั้งเครื่องมือบน Windows (แผนกระบบ: มันเดย์ / Monday)** — ส่วนใหญ่ติดตั้งแล้ว (VS2022 17.14, Rust 1.100, tauri-cli 2.12.6, Tailscale 1.104.7) เหลือยืนยัน ExecutionPolicy ทั้ง PS 5.1/PS 7, สร้าง Minisign keypair, โฟลเดอร์ `console-data` (และ `cloudflared` เฉพาะเมื่อเจ้าของเลือกใช้ Cloudflare)
   - **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5) — ทำตาม [05-monday-setup.md](./05-monday-setup.md)
   - **คนตรวจ:** Codex `gpt-6.2-sol` (`medium`) — รันสคริปต์ 5.4 ที่แก้แล้ว
3. **เฟส 2 — งานสร้างโปรแกรม Windows + ระบบจับคู่/4 โหมดระยะไกล/ความปลอดภัย (แผนกพัฒนา: ทิวส์เดย์ / Tuesday)**
   - **ขั้นที่ 0 (บังคับก่อนเริ่มแก้โค้ด):** ติด git tag `web-v1` ที่ `main` ปัจจุบัน (`e39f48e`)
   - **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5) — แบ่งทำพร้อมกัน **5 ชิ้นงานอิสระ** ตาม Section 3.3 (`git worktree` แยกผ่าน `orca orchestration worker-start --worktree new-child`)
   - **คนตรวจลงมือ (1:1 ต่อชิ้นงาน):** Antigravity `claude-opus-5-5-medium` (สูงสุด `high`, สำรอง Codex `gpt-6.2-sol` `medium`) — ตรวจลงมือตามส่วน A ของ [04-acceptance-criteria.md](./04-acceptance-criteria.md)
   - **รวมชิ้นงาน (Integration Merge):** Tuesday merge ตามลำดับ `W1 → W2 → W3 → W4 → W5` แล้วปิดงานเชื่อมสายไฟ + สร้าง `LICENSE` (MIT) + อัปเดต `.gitignore`/`README.md`/`package.json` + รันเทสต์รวม + สแกนความลับ/ข้อมูลส่วนตัว
   - **คนตรวจพิจารณา (ตัวเดียวตอนท้าย):** Claude Opus 5.5 `high` (สำรอง Antigravity `gemini-4-neon-high`) — ตรวจภาพรวมตามส่วน B ของ [04-acceptance-criteria.md](./04-acceptance-criteria.md)
4. **ก่อนเปิด Public และปล่อย Release แรก:** ตรวจความปลอดภัยซ้ำทุก ref (ไม่มี path/IP/อีเมลจริง), เซ็น artifact ด้วย Minisign private key นอก repo, และทดสอบปฏิเสธไฟล์ดัดแปลง/ลายเซ็นผิด

---

## 3.2 ขั้นที่ 0: ติด Tag `web-v1` และรักษาหน้าเว็บเดิม (ทำก่อนเริ่มทุกชิ้นงาน)

```powershell
git checkout main
git status
git rev-parse --short HEAD   # ต้องได้ e39f48e
git tag -a web-v1 -m "Orca Console web v1 baseline before Windows app upgrade"
git tag -l -n1 web-v1
npm.cmd test
```
*ยังไม่ต้อง `git push --tags` จนกว่าเจ้าของจะสั่งอนุญาต* — `npm start` / `npm test` และเทสต์เดิมใน `src/app.test.ts` ต้องยังผ่าน 100%

---

## 3.3 ตารางแบ่ง 5 ชิ้นงานอิสระ (Non-overlapping File Ownership — Parallel-Safe)

คงจำนวน **5 ชิ้นงาน** (≤ 5 ตามโควตา Swarm) โดย **ไม่มี 2 ชิ้นงานใดแก้ไฟล์เดียวกัน** ส่วนไฟล์กลาง (`package.json`, `tsconfig.json`, `.gitignore`, `LICENSE`, `README.md`, `src/app.ts`, `src/server.ts`) ทำใน **ขั้น Integration** หลัง merge ทั้ง 5 ชิ้น

| ชิ้นงาน | ชื่อโมดูล | ไฟล์ที่เป็นเจ้าของ (สร้าง/แก้ได้เฉพาะไฟล์นี้เท่านั้น) | ความรับผิดชอบหลัก (รวมรอบ 28 พ.ย.) |
|---|---|---|---|
| **W1** | Core Schema v2, Store, Pairing & Hashed Devices, Policy, Path Guard & Async Crypto | `src/types.ts`, `src/migration.ts`, `src/policy.ts`, `src/store.ts`, `src/store.test.ts` | Schema v2 + `remoteAccess` + `SundayThresholds` + `PairedDeviceRecord`; `devices.json` เก็บเฉพาะ SHA-256 hash; สร้าง/แลกรหัสจับคู่แบบ atomic single-use หมดอายุ 10 นาที; เพิกถอนรายเครื่อง; `validateAllowedReadPath` (ห้าม UNC/symlink escape); fail-closed settings; atomic setup; async `scrypt` |
| **W2** | Orca CLI, Remote Access Doors (4 Modes), Dynamic Departments, Dynamic Quota & Auto-pick | `src/adapters/orca-cli.ts`, `src/adapters/remote-access.ts`, `src/adapters/departments.ts`, `src/adapters/quota.ts`, `src/adapters/autopick.ts`, `src/adapters/adapters.test.ts` | `execFile` เท่านั้น; ตรวจสถานะ & สลับประตู 4 โหมด (`tailscale-funnel`, `tailscale-serve`, `cloudflare-tunnel`, `off`) พร้อมปิดประตูเก่าก่อนเปิดใหม่ (ห้าม Quick Tunnel); อ่าน `thresholds.json` + `latest.json` ของซันเดย์แบบไดนามิก **ไม่ hardcode ตัวเลข**; Auto-pick เคารพ `reserve` (ห้าม worker ใช้ค่ายผู้ประสาน) และ `stop` (5ชม./สัปดาห์/เดือน/100%) |
| **W3** | HTTP Server v2, Rate Limit & Lockout, Security Middleware, Pairing & Remote Access Routes | `src/rate-limit.ts`, `src/routes.ts`, `src/server-v2.ts`, `src/server-v2.test.ts` | Default `HOST=127.0.0.1`; **Zero unauthenticated endpoints** (แม้ `/api/health` เปิดเฉพาะ loopback-direct); **Rate limiting + progressive delay + temporary lockout + global remote bucket** บนทั้ง `/api/login` และ `/api/pairing/redeem`; **Loopback-direct only (`403`)** บน `/api/setup`, `/api/pairing/create`, `/api/pairing/pending`, `/api/remote-access/mode`, `/api/devices/revoke-all`; Cookie `Secure`/`HttpOnly`/`SameSite=Strict` + trusted proxy check; streaming body limit `16 KB`/`1 MB`; async scrypt semaphore max 2 |
| **W4** | Frontend UI/UX v2 (Desktop + Mobile, ภาษาไทย), 4 Remote Modes, Pairing Modal & Offline QR | `public/index.html`, `public/style.css`, `public/app.js`, `public/components/choice-list.js`, `public/components/department-card.js`, `public/components/blocked-panel.js`, `public/components/departments-panel.js`, `public/components/settings-panel.js`, `public/components/pairing-modal.js`, `public/components/quota-strip.js`, `public/components/qr-svg.js` | หน้าล็อกอินรองรับทั้ง **รับรหัสจับคู่** (`#pair=<code>` 1-tap ไม่มีพิมพ์รหัสผ่าน + วางรหัสเอง) และ **รหัสผ่านสำรอง (จำ 30 วัน)** + นับถอยหลังล็อก `429`; หน้าตั้งค่าเลือก **4 โหมดระยะไกล** (PC-only, Funnel ค่าเริ่มต้น, Cloudflare ปิดไว้พร้อมวิธีตั้งเมื่อยังไม่พร้อม) + ลิงก์/QR โหมดที่เลือก + ปุ่ม **"จับคู่มือถือ"** (PC-only, QR + รหัส 10 นาที) + **รายชื่ออุปกรณ์ที่จับคู่และปุ่มเพิกถอน**; Offline SVG QR & Zero CDN; แถบโควตาแสดง `reserve`/`stop`/`monthly` |
| **W5** | Windows Tauri v2 Shell (Node Check Dialog, Tray, Autostart, Updater) + Android Scaffold | `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/tray.rs`, `src-tauri/src/server_manager.rs`, `src-tauri/icons/*`, `android/README.md` | `HOST=127.0.0.1`, `DATA_DIR=%USERPROFILE%\.orca\console-data`; ตรวจ Node >= 22 + Dialog ภาษาไทยพร้อมลิงก์ถ้าไม่พบ; Tray แสดงโหมดระยะไกลที่เปิดอยู่ + คัดลอกลิงก์ที่ใช้งาน; Public Releases `4ek-1/orca-console` + Minisign pubkey; `android/README.md` รองรับ pairing QR/code + ทั้ง 3 โหมด HTTPS (Funnel ไม่ต้องลง VPN) |

---

## 3.4 สัญญา Interface ระหว่างชิ้นงาน (Interface Contracts)

ทุกชิ้นงานต้องยึดชื่อ type, ชื่อฟังก์ชัน และ JSON format ต่อไปนี้เป๊ะๆ ห้ามเปลี่ยนชื่อเองโดยพลการ

### 3.4.1 สัญญาของ W1 (`src/types.ts`, `src/store.ts`, `src/policy.ts`)
```ts
// ค่าคงที่สำคัญ
export const MAX_BACKUPS = 10;
export const DEFAULT_SLOTS = 3;
export const SWARM_MIN = 2;
export const SWARM_DEFAULT = 3;
export const SWARM_MAX = 5;
export const SWARM_QUOTA_GUARD_DEFAULT = 30;
export const PASSWORD_MIN_LEN = 8;
export const PASSWORD_MAX_LEN = 128;
export const SESSION_WEB_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;        // 10 นาที
export const DEVICE_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
export const DEVICE_LAST_USED_THROTTLE_MS = 5 * 60 * 1000; // อัปเดต lastUsedAt ไม่ถี่เกิน 5 นาที
export const DEFAULT_BIND_HOST = '127.0.0.1';

export class SettingsCorruptError extends Error { readonly code = 'SETTINGS_CORRUPT'; }
export class SetupConflictError extends Error { readonly code = 'SETUP_ALREADY_COMPLETED'; }

export type RemoteAccessMode = 'off' | 'tailscale-funnel' | 'tailscale-serve' | 'cloudflare-tunnel';

export interface RemoteAccessSettings {
  mode: RemoteAccessMode;                                // ค่าเริ่มต้นหลังติดตั้ง: 'off' (ไม่เปิด Funnel ตอนติดตั้ง)
  preferredMode: Exclude<RemoteAccessMode, 'off'>;       // ค่าเริ่มต้น: 'tailscale-funnel'
  tailscaleFunnel: { url: string };
  tailscaleServe: { url: string };
  cloudflareTunnel: {
    configured: boolean;
    hostname: string;
    tunnelName: string;
    accessConfigured: boolean;
  };
}

export interface PairedDeviceRecord {
  id: string;
  name: string;
  tokenHash: string;          // SHA-256 hex เท่านั้น ห้ามเก็บ raw token
  createdAt: string;
  lastUsedAt: string;
  userAgentSummary: string;
}

export interface PairedDevicePublic {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
  userAgentSummary: string;
  isCurrent?: boolean;
}

export interface PairingCreateResult {
  code: string;               // 24-char Crockford Base32 กลุ่ม XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
  expiresAt: string;          // ISO-8601 (~10 นาที)
}

export interface SundayThresholds {
  version: number;
  reserveProvider: string;
  gates: {
    stop: { fiveHour: number; weekly: number; monthly: number };
    reserve: { fiveHour: number; weekly: number };
    highFiveHour: number;
  };
  maxCacheAgeMinutes: number;
  antigravityPools: Record<string, string>;
  zeroPercentWithoutResetIsUnknown: boolean;
}

// คง Choice, BlockedRule, EscalationConfig, SwarmConfig, AutoPickConfig, DepartmentProfile, Profile ตามเดิม
export interface Settings {
  schemaVersion: 2;
  optionsPath: string;
  sundayThresholdsPath: string;
  sundayLatestReadingPath: string;
  coordinatorProvider: string;
  passwordHash?: string;
  passwordSalt?: string;
  server: { port: number; bindHost: string };
  remoteAccess: RemoteAccessSettings;
  desktop: { autoStart: boolean; minimizeToTray: boolean; autoCheckUpdates: boolean };
  globalBlocked: BlockedRule[];
}
```
เมธอดเพิ่มเติมที่ W1 `Store` ต้อง export (ต่อจากชุดเดิม):
- `createPairingCode(nowMs?: number): PairingCreateResult` — สร้างรหัสสุ่ม 120-bit Crockford Base32 (24 ตัวจัดกลุ่ม `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`), เก็บเฉพาะ `SHA-256(normalizeCode(code))` + `expiresAt = now + 10 นาที` ในหน่วยความจำ, แทนที่รหัสค้างเก่าทันที
- `cancelPendingPairing(): void` — ยกเลิกรหัสจับคู่ที่ค้างอยู่
- `redeemPairingCodeAtomic(code: string, deviceName: string, userAgentSummary: string, nowMs?: number): { ok: true; token: string; device: PairedDevicePublic } | { ok: false; reason: 'invalid_or_expired' }` — ตรวจแบบ synchronous/atomic: ถ้าตรง hash และยังไม่หมดอายุและยังไม่ถูกใช้ → ลบรหัสค้างทันที (single-use) → ออก 256-bit random token → บันทึกเฉพาะ `SHA-256(token)` ลง `devices.json` แบบ atomic → คืน `token` + `device`
- `verifyDeviceToken(rawToken: string, nowMs?: number): PairedDevicePublic | null` — เทียบ `SHA-256(rawToken)` ใน `devices.json` ด้วย `timingSafeEqual`; อัปเดต `lastUsedAt` (throttled ทุก ≥ 5 นาที)
- `listPairedDevices(currentDeviceId?: string): PairedDevicePublic[]` — คืนรายการอุปกรณ์ **โดยไม่คืน `tokenHash`**
- `revokePairedDevice(deviceId: string): boolean` — ลบออกจาก `devices.json` แบบ atomic ทันที
- `revokeAllPairedDevices(): number` — ลบอุปกรณ์ทั้งหมดออกจาก `devices.json`
- `exportBackup()` — **ไม่รวม `sessions.json` และไม่รวม `devices.json`**

### 3.4.2 สัญญาของ W2 (`src/adapters/*`)
```ts
export interface QuotaWindowReading {
  usedPercent: number;
  resetsAt: number | null;
  windowMinutes: number;
}

export interface QuotaUnitSnapshot {
  provider: string;            // 'claude' | 'codex' | 'opencodeGo' | 'antigravity'
  pool: string | null;         // null หรือ 'flash' | 'argon'
  status: 'ready' | 'high' | 'reserve' | 'stop' | 'unreadable';
  critical: boolean;
  workerBlockedByReserve: boolean; // true เมื่อค่ายผู้ประสานถึงเกณฑ์ reserve (ห้าม worker ใช้ แต่ผู้ประสานไปต่อได้)
  fiveHour: QuotaWindowReading | null;
  weekly: QuotaWindowReading | null;
  monthly: QuotaWindowReading | null; // null เมื่อค่ายไม่มีหน้าต่างเดือน (ไม่ใช่ 0%!)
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

export interface RemoteAccessOptionState {
  mode: RemoteAccessMode;
  available: boolean;          // false เมื่อยังไม่ได้ติดตั้ง/ตั้งค่า (เช่น Cloudflare ไม่มีโดเมน)
  active: boolean;
  url: string | null;
  reason?: string;             // ข้อความไทยอธิบายเหตุผลเมื่อยังไม่พร้อม
  setupSteps?: string[];       // ขั้นตอนภาษาไทยทีละข้อ (เช่น วิธีล็อกอิน Tailscale / เปิด Funnel / ตั้ง Cloudflare)
}

export interface RemoteAccessStatus {
  mode: RemoteAccessMode;
  preferredMode: Exclude<RemoteAccessMode, 'off'>;
  bindHost: string;            // '127.0.0.1' เสมอ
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

export interface AutoPickResult {
  ordered: Choice[];
  eligibleCount: number;
  ineligibleItems: Array<{ choice: Choice; status: 'reserve' | 'stop' | 'blocked'; reason: string }>;
  changed: boolean;
  reasons: string[];
}
```
ฟังก์ชันหลักที่ W2 ต้อง export:
- `syncDepartments(...)`, `saveDepartmentsConfig(...)` (คงเดิม)
- `loadSundayThresholds(settings: Settings, pathValidator: (p: string) => string): SundayThresholds | null` — อ่านจาก `settings.sundayThresholdsPath` (ผ่าน allowed-root guard, **ห้าม hardcode ค่า fallback**)
- `getQuotaSnapshot(settings: Settings, options?: { forceRefresh?: boolean; cliRunner?; pathValidator?: (p: string) => string }): Promise<QuotaSnapshot>`
- `reorderByQuota(choices: Choice[], quota: QuotaSnapshot, opts: { coordinatorProvider?: string; blockedRules: BlockedRule[] }): AutoPickResult` — ใช้ `quota.thresholds` ที่อ่านจากซันเดย์เท่านั้น (**ไม่มีตัวเลขเกณฑ์ hardcode ในฟังก์ชัน!**)
- `getRemoteAccessStatus(settings: Settings, cliRunner?): Promise<RemoteAccessStatus>` — ใช้ `execFile` เท่านั้น
- `applyRemoteAccessMode(targetMode: RemoteAccessMode, settings: Settings, cliRunner?): Promise<{ ok: boolean; status: RemoteAccessStatus; updatedRemoteAccess: RemoteAccessSettings; error?: string }>` — ปิดประตูเก่า (`tailscale funnel reset` / `tailscale serve reset` / หยุด `cloudflared`) ก่อนเปิดประตูใหม่, ปฏิเสธ `cloudflare-tunnel` ที่ยังไม่ตั้งค่าด้วย error ภาษาไทยชัดเจน, ไม่ใช้ Quick Tunnel

### 3.4.3 สัญญาของ W3 (`src/rate-limit.ts` & REST API)
```ts
export interface RateLimitCheck {
  allowed: boolean;
  delayMs: number;             // 0, 1000, 3000 (progressive delay)
  retryAfterSec: number;       // > 0 เมื่อถูกล็อกชั่วคราว (429)
  scope?: 'ip' | 'global-remote';
}

export interface AuthRateLimiter {
  check(clientKey: string, isRemote: boolean, nowMs?: number): RateLimitCheck;
  recordFailure(clientKey: string, isRemote: boolean, nowMs?: number): RateLimitCheck;
  recordSuccess(clientKey: string): void;
}
```

#### ตาราง REST API ทั้งหมด (W3 ↔ W4)
**กฎเหล็ก Public Funnel:** ไม่มี endpoint ใดใช้งานได้โดยไม่ล็อกอิน ยกเว้นหน้าล็อกอิน, `GET /api/auth-state` (ข้อมูลขั้นต่ำ), `POST /api/login`, และ `POST /api/pairing/redeem` (ส่วน `GET /api/health` และ `POST /api/setup` เปิดเฉพาะ **direct loopback** บนคอมหลักเท่านั้น)

| Method & Path | การเข้าถึง (Auth & Scope) | Request Body / Query | Response JSON (200) | หมายเหตุ & ความปลอดภัย |
|---|---|---|---|---|
| `GET /api/health` | **Loopback-direct เท่านั้น** (ถ้าผ่าน proxy และไม่ล็อกอิน → **`401`**) | - | `{ ok: true, version, mode, port, bindHost }` | สำหรับ Tauri บน PC; **ห้ามเปิดรับแบบไม่ล็อกอินผ่าน Funnel/Tunnel** |
| `GET /api/auth-state` | ไม่ต้องล็อกอิน (ข้อมูลขั้นต่ำเท่านั้น) | - | `{ authenticated, needsSetup, settingsError, isLoopbackDirect, setupRequiredOnPc?, authMethod?, expiresAt?, deviceId? }` | เมื่อไม่ล็อกอินจากภายนอก: ห้ามคืน version/host/profile; เมื่อ settings เสีย → `needsSetup: false, settingsError: true` |
| `POST /api/setup` | **Loopback-direct เท่านั้น** (`403` ถ้าผ่าน proxy) | `{ password }` (≤ 16 KB) | `{ ok: true, token?, expiresAt }` | Atomic (`409` ซ้ำ), settings เสีย `503` |
| `POST /api/login` | ไม่ต้องล็อกอิน (**Rate limit + delay + lockout**) | `{ password, rememberMe?, clientType? }` (≤ 16 KB) | `{ ok: true, token?, expiresAt }` | รหัสผ่านสำรอง (7d / 30d), ตรวจ rate limit + scrypt semaphore (max 2) ก่อน hash (`429` + `Retry-After`) |
| `POST /api/pairing/redeem` | ไม่ต้องล็อกอิน (**Rate limit + delay + lockout**) | `{ code, deviceName? }` (≤ 16 KB) | `{ ok: true, token, device }` | Single-use atomic + หมดอายุ 10 นาที; ตั้ง cookie `HttpOnly; SameSite=Strict` (+ `Secure` เมื่อ HTTPS); ผิด/ซ้ำ/หมดอายุตอบ `401` ข้อความรวม |
| `POST /api/pairing/create` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าจากมือถือ/proxy) | - | `{ code, pairPath, pairUrl, expiresAt }` | สร้างรหัสจับคู่ 10 นาที (เก็บเฉพาะ hash ใน RAM); `pairUrl` ใช้ `#pair=<code>` |
| `DELETE /api/pairing/pending` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าจากมือถือ/proxy) | - | `{ ok: true }` | ยกเลิกรหัสจับคู่ที่รออยู่ |
| `GET /api/devices` | Authenticated | - | `{ devices: PairedDevicePublic[] }` | ชื่อ, เวลาใช้งานล่าสุด, `isCurrent` — **ห้ามคืน `tokenHash`** |
| `DELETE /api/devices/:id` | Authenticated | - | `{ ok: true }` | เพิกถอนสิทธิ์อุปกรณ์นั้นทันที (ลบ hash ออกจาก `devices.json`) |
| `POST /api/devices/revoke-all` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าผ่าน proxy) | - | `{ ok: true, revokedCount }` | เพิกถอนอุปกรณ์ที่จับคู่ทั้งหมด |
| `GET /api/remote-access` | Authenticated | - | `{ status: RemoteAccessStatus, canManageRemoteAccess }` | สถานะทั้ง 4 โหมด, URL ที่ใช้งาน, คำแนะนำเมื่อ Tailscale ยังไม่ล็อกอินหรือ Cloudflare ยังไม่ตั้งค่า |
| `POST /api/remote-access/mode` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าจากมือถือ/proxy) | `{ mode, cloudflareTunnel? }` | `{ ok: true, status: RemoteAccessStatus }` | สลับประตู `off` / `tailscale-funnel` / `tailscale-serve` / `cloudflare-tunnel` โดยไม่แก้โปรแกรม |
| `POST /api/logout` | Authenticated | `{ allDevices?: boolean }` | `{ ok: true }` | ลบ session ปัจจุบัน (หรือถ้าเป็น per-device pass ให้ลบ cookie/หรือเพิกถอนตามตัวเลือก) |
| `POST /api/change-password` | Authenticated | `{ currentPassword, newPassword }` | `{ ok: true }` | async `scrypt` + ล้าง password sessions อื่น (`sessions.json`) |
| `GET /api/state` | Authenticated | - | `{ settings, profiles, active, options, optionsError, departments, warnings, quota, remoteAccess, devices, canManageRemoteAccess }` | โหลดสถานะเริ่มต้นทั้งหมดในครั้งเดียว |
| `POST /api/profiles/new`, `POST /api/profiles`, `DELETE /api/profiles/:id`, `POST /api/active`, `POST /api/warnings` | Authenticated | ตามเดิม | ตามเดิม | ซิงก์ `active-profile.json` แบบ atomic |
| `POST /api/settings` | Authenticated | `Partial<Settings>` (ห้ามแก้ `remoteAccess` จากระยะไกล → `403`) | `{ ok: true, settings }` | ตรวจ allowed read paths (`400` เมื่อ UNC/นอกขอบเขต) + ซิงก์ `active-profile.json` |
| `GET /api/departments`, `POST /api/departments/config` | Authenticated | ตามเดิม | ตามเดิม | รายชื่อแผนกอัตโนมัติ + จัดการเอง |
| `GET /api/quota`, `POST /api/autopick/preview` | Authenticated | ตามเดิม | `QuotaSnapshot` / `AutoPickResult` | ใช้เกณฑ์ไดนามิกจากซันเดย์ |
| `GET /api/backup/export`, `POST /api/backup/import` | Authenticated | ตามเดิม | ตามเดิม | ไม่รวม `sessions.json` และ `devices.json`; ตรวจ allowed paths ตอน import |

### 3.4.4 สัญญาของ W5 (Tauri v2 Shell) ↔ Node Backend
- ตรวจ `node.exe` >= 22 ก่อน spawn (ไม่พบ/เก่าเกินแสดง Native Windows Dialog ภาษาไทยพร้อม `https://nodejs.org/` **ห้ามปิดเงียบ**)
- ส่ง env `HOST=127.0.0.1`, `PORT`, `DATA_DIR=%USERPROFILE%\.orca\console-data`, `ORCA_CONSOLE_MODE=desktop`
- Polling `GET http://127.0.0.1:<port>/api/health` (direct loopback) ทุก 200ms (timeout 10 วิ) ก่อนเปิด WebView2
- ปิด child process ให้สะอาดเมื่อกด "ออกจากโปรแกรม" จาก System Tray

---

## 3.5 ขั้นตอนละเอียดรายชิ้นงาน (สำหรับโมเดลเล็ก/กลางทำตามทีละข้อ)

### ชิ้นงาน W1: Core Schema v2, Store, Pairing & Hashed Devices, Policy, Path Guard & Async Crypto
1. สร้าง `src/types.ts` ตามสัญญา Section 3.4.1 ครบทุก type และค่าคงที่ (`PAIRING_CODE_TTL_MS`, `RemoteAccessSettings`, `PairedDeviceRecord`, `SundayThresholds`, ฯลฯ)
2. สร้าง `src/migration.ts`: migrate โปรไฟล์ v1→v2 และ settings v1→v2 (เติม `server.bindHost: '127.0.0.1'`, `remoteAccess: { mode: 'off', preferredMode: 'tailscale-funnel', ... }`, `globalBlocked`) พร้อมสำรองลง `backups/` ก่อนเขียนทับ
3. สร้าง `src/policy.ts`: `getAllowedReadRoots`, `validateAllowedReadPath` (ปฏิเสธ `\0`, UNC `\\`/`//`, device paths `\\?\`/`\\.\`, นามสกุลที่ไม่ใช่ `.json`, symlink escape ผ่าน `realpathSync`), `sanitizeOptionsPayload`, `validateProfile`, `evaluateWarnings`
4. สร้าง `src/store.ts`:
   - `hashPasswordAsync` / `verifyPasswordAsync` (async `crypto.scrypt` + `timingSafeEqual`, bounds `8..128`)
   - Fail-closed `getSettings()` / `init()`, atomic `setupPasswordAtomic()` (mutex + lockfile `wx`)
   - **ระบบจับคู่มือถือ & `devices.json`:**
     - `createPairingCode()`: สุ่ม `crypto.randomBytes(15)` แปลงเป็น Crockford Base32 24 ตัว จัดกลุ่ม `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`; เก็บเฉพาะ `{ codeHash: sha256(normalized), expiresAt: now + 600_000, used: false }` ในหน่วยความจำ (เขียนทับรหัสเก่าทันที)
     - `redeemPairingCodeAtomic(code, deviceName, uaSummary)`: normalize (ตัด `-`/space, uppercase) → ตรวจ hash ด้วย `timingSafeEqual`, ตรวจ `!used && now < expiresAt` → **ตั้ง `used = true` และลบรหัสค้างแบบ synchronous ก่อนสร้าง token** (กัน concurrent double-redeem 100%) → สุ่ม 32-byte `base64url` per-device pass → เก็บเฉพาะ `SHA-256(rawToken)` ใน `devices.json` (atomic write)
     - `verifyDeviceToken(rawToken)`: เทียบ `SHA-256(rawToken)` ด้วย `timingSafeEqual`, อัปเดต `lastUsedAt` แบบ throttle ≥ 5 นาที
     - `listPairedDevices()`, `revokePairedDevice(id)`, `revokeAllPairedDevices()`
   - `exportBackup()` ไม่รวม `sessions.json` และ `devices.json`
5. สร้าง `src/store.test.ts`:
   - เทสต์เดิมทั้งหมด (migration, 11/12 ตัว, escalation/swarm/quotaGuard, active-profile, sessions 30d, warnings, fail-closed, atomic setup, UNC/symlink path guard, async scrypt)
   - **เทสต์จับคู่มือถือ (ใหม่):** single-use (เรียก `redeemPairingCodeAtomic` พร้อมกัน/ซ้ำด้วยรหัสเดิม → ผ่าน 1 ครั้ง, ครั้งที่ 2 ล้มเหลว), หมดอายุหลัง 10 นาที (ใช้ `nowMs` จำลอง `now + 10m + 1s` → ล้มเหลว), ตรวจไฟล์ `devices.json` บนดิสก์ต้อง **ไม่พบ** raw device token หรือ raw pairing code (เก็บเฉพาะ SHA-256 hash), `verifyDeviceToken` อัปเดต `lastUsedAt`, `revokePairedDevice` ทำให้ `verifyDeviceToken` คืน `null` ทันที, `exportBackup()` ไม่มี tokenHash

### ชิ้นงาน W2: Orca CLI, Remote Access Doors (4 Modes), Dynamic Departments, Dynamic Quota & Auto-pick
1. สร้าง `src/adapters/orca-cli.ts`: `execFile` เท่านั้น (`orca bot list --json`, `orca account list --json`)
2. สร้าง `src/adapters/remote-access.ts`:
   - ใช้ `execFile('tailscale', args, { timeout: 10000, windowsHide: true })` และ `execFile('cloudflared', args, { timeout: 10000, windowsHide: true })` เท่านั้น (**ห้ามใช้ shell string**)
   - `getRemoteAccessStatus(settings, cliRunner?)`:
     - เช็ก Tailscale (`tailscale version`, `tailscale status --json`, `tailscale serve status --json`, `tailscale funnel status --json`): ดึง `Self.DNSName`, สถานะ `BackendState === 'Running'` (logged in vs logged out)
     - เช็ก `cloudflared --version` และฟิลด์ `settings.remoteAccess.cloudflareTunnel` (`configured`, `hostname`, `tunnelName`, `accessConfigured`): ถ้าไม่ครบตั้ง `available: false` พร้อม `setupSteps` ภาษาไทย (ระบุชัดว่าต้องมีโดเมนส่วนตัว ~$11/ปี + Named Tunnel + Cloudflare Access, ไม่ใช้ Quick Tunnel)
     - คืนรายการครบทั้ง 4 โหมด (`tailscale-funnel`, `tailscale-serve`, `cloudflare-tunnel`, `off`) และ `activeUrl`
   - `applyRemoteAccessMode(targetMode, settings, cliRunner?)`:
     - **Teardown ประตูเดิมก่อนเสมอ:** รัน `tailscale funnel reset` และ `tailscale serve reset` (เมื่อเปลี่ยนออกจาก Tailscale) และหยุดโปรเซส `cloudflared` ที่แอปคุม (ถ้ามี)
     - เปิดโหมดเป้าหมาย:
       - `off`: จบหลัง teardown
       - `tailscale-funnel`: ตรวจว่า Tailscale ติดตั้งและล็อกอินแล้ว (ถ้ายังไม่ล็อกอินคืน `ok: false` พร้อมขั้นตอนภาษาไทย); รัน `tailscale funnel --bg http://127.0.0.1:<port>` (ถ้าติด Funnel ACL คืนข้อความไทย + ลิงก์เปิดสิทธิ์จาก stderr)
       - `tailscale-serve`: ตรวจล็อกอินแล้วรัน `tailscale serve --bg http://127.0.0.1:<port>`
       - `cloudflare-tunnel`: ตรวจว่า `cloudflared` ติดตั้งแล้ว และ `hostname`/`tunnelName` ตั้งค่าแล้ว (ปฏิเสธลิงก์ `trycloudflare.com` / Quick Tunnel เด็ดขาด!) → รัน Named Tunnel `cloudflared tunnel run <tunnelName>` (หรือยืนยัน Windows Service)
3. สร้าง `src/adapters/departments.ts`: รวมบอทจาก `orca bot list --json` + `departments.json` + custom/overrides/hidden
4. สร้าง `src/adapters/quota.ts`:
   - `loadSundayThresholds(settings, pathValidator)`: ตรวจ `settings.sundayThresholdsPath` ผ่าน `validateAllowedReadPath` แล้วอ่าน `thresholds.json` — **ห้ามมีตัวเลขเกณฑ์ hardcode (65/75/90/95/98) ในโค้ดเด็ดขาด**
   - อ่าน `latest.json` (ผ่าน `validateAllowedReadPath`) เก็บครบ `fiveHour`, `weekly`, **`monthly`** (`null` เมื่อไม่มีหน้าต่างเดือน) และ Antigravity 2 pools (`flash`/`argon`)
   - ประเมินสถานะทุกหน่วยตาม `thresholds`:
     - `stop` เมื่อ `fiveHour >= stop.fiveHour` || `weekly >= stop.weekly` || (`monthly !== null && monthly >= stop.monthly`) || หน้าต่างใดๆ `>= 100`
     - `reserve` (เฉพาะ `reserveProvider`) เมื่อไม่ถึง `stop` แต่ `fiveHour >= reserve.fiveHour` || `weekly >= reserve.weekly` → ตั้ง `workerBlockedByReserve: true`
     - `high` เมื่อ `fiveHour >= highFiveHour`, นอกนั้น `ready`
     - `0%` ที่ไร้ `resetsAt` → `unreadable`
   - ถ้า `latest.json` เก่าเกิน `thresholds.maxCacheAgeMinutes` หรือหาย → fallback เรียก `orca account list --json` (cache 60 วิ) แล้วประเมินด้วย `thresholds` ที่อ่านมาจากไฟล์; ถ้า `thresholds.json` อ่านไม่ได้ → คืน `source: 'unavailable', thresholdsLoaded: false`
5. สร้าง `src/adapters/autopick.ts`:
   - implement สูตร Section 1.4.2 แบบ pure function โดยอ่านเกณฑ์ทั้งหมดจาก `quota.thresholds` (ไม่มีตัวเลข hardcode)
   - ค่ายผู้ประสานที่สถานะ `reserve` → ถูกจัดไป Tier 4 (`ineligible`, ห้าม worker/reviewer ใช้, เหตุผลระบุชัดว่าผู้ประสานยังทำงานต่อได้)
   - ทุกค่ายที่สถานะ `stop` (รวม 5ชม./สัปดาห์/เดือน/100%) → ถูกจัดไป Tier 4 (`ineligible`)
   - เมื่อ `quota.thresholdsLoaded === false` หรือ `quota.source === 'unavailable'` → คืนลำดับเดิมโดยไม่สลับ
6. สร้าง `src/adapters/adapters.test.ts`:
   - เทสต์เดิมทั้งหมด (dynamic departments, Antigravity 2 pools, `0%` ไร้ `resetsAt`, fallback CLI, UNC path rejection)
   - **เทสต์เกณฑ์โควตาไดนามิก (ใหม่):**
     1. ใส่ `thresholds.json` จำลองที่เปลี่ยนเกณฑ์เป็น `reserve: 50/60`, `stop: 80/85/92` → ยืนยันว่า Auto-pick ตัดค่ายตามตัวเลขจากไฟล์ใหม่ทันที (พิสูจน์ว่าไม่มีการ hardcode!)
     2. ค่ายผู้ประสานที่ `fiveHour = 65` หรือ `weekly = 75` → ได้ `status: 'reserve'`, `workerBlockedByReserve: true` และถูกกันออกจาก workers (ดันไป `ineligibleItems`)
     3. ค่ายใดๆ ที่ `fiveHour = 90`, `weekly = 95`, `monthly = 98`, หรือหน้าต่างใด `= 100` → ได้ `status: 'stop'` และถูกกันออกทุกคน
     4. ค่ายที่ `monthly: null` → ไม่ติดเกณฑ์เดือนและไม่ถูกคำนวณเป็น 0%
     5. เมื่อ `thresholds.json` อ่านไม่ได้ → คงลำดับเดิมไม่สลับ
   - **เทสต์ Remote Access (ใหม่):** สลับ `off` → `tailscale-funnel` → `tailscale-serve` → `off` ยืนยันการเรียก teardown (`reset`) ก่อนเปิดใหม่; Tailscale logged-out คืนคำแนะนำภาษาไทย; Cloudflare ยังไม่ตั้งค่าหรือส่ง `trycloudflare.com` ถูกปฏิเสธ

### ชิ้นงาน W3: HTTP Server v2, Rate Limit & Lockout, Security Middleware, Pairing & Remote Access Routes
1. สร้าง `src/rate-limit.ts`:
   - Implement `AuthRateLimiter` ตาม Section 1.1.1 ข้อ 5:
     - ราย IP: ผิดครั้ง 1–2 delay `0ms`, ครั้ง 3 delay `1000ms`, ครั้ง 4 delay `3000ms`, ครั้ง 5 ล็อก `300s` (5 นาที), ล็อกซ้ำใน 30 นาที ล็อก `900s` (15 นาที)
     - Global remote bucket (เฉพาะ `isRemote === true`, **ไม่กระทบ `loopback-direct`**): ผิดรวม `15` ครั้งใน 10 นาที → ล็อกฝั่ง remote `600s` (10 นาที)
     - รองรับ inject `nowMs` / `delayFn` เพื่อเทสต์ได้เร็วและแม่นยำไม่ต้องรอเวลาจริง
2. สร้าง `src/routes.ts`: implement route handlers ครบตามตาราง Section 3.4.3 (รวม `/api/pairing/*`, `/api/devices*`, `/api/remote-access*`)
3. สร้าง `src/server-v2.ts`:
   - Default `HOST = '127.0.0.1'`
   - `hasProxyHeaders(req)` ตรวจ `x-forwarded-for`, `x-forwarded-proto`, `forwarded`, `tailscale-user-login`, `cf-connecting-ip`, `cf-ray`, `cf-access-jwt-assertion`
   - `isLoopbackDirect(req)` = `isLoopbackAddress(remoteAddress) && !hasProxyHeaders(req)`
   - **บังคับ Default-Deny:**
     - Static UI shell (`public/` ตรวจ canonical `realpathSync`), `GET /api/auth-state` (minimal), `POST /api/login`, `POST /api/pairing/redeem` เท่านั้นที่เข้าถึงจากภายนอกโดยยังไม่ล็อกอินได้
     - `GET /api/health` ตอบ `200` เฉพาะ `isLoopbackDirect` (หรือ authenticated); ถ้ามาจาก proxy/remote โดยไม่ล็อกอิน → **`401 Unauthorized`**
     - `POST /api/setup`, `POST /api/pairing/create`, `DELETE /api/pairing/pending`, `POST /api/remote-access/mode`, `POST /api/devices/revoke-all` (และ `remoteAccess` ใน `POST /api/settings`) บังคับ `isLoopbackDirect(req)` → ถ้าไม่ผ่านตอบ **`403 Forbidden`** ทันที
   - Auth middleware ตรวจทั้ง `store.verifySession(token)` (รหัสผ่านสำรอง) **และ** `store.verifyDeviceToken(token)` (per-device pass) จาก Cookie `orca_session` หรือ Header `Authorization: Bearer <token>`
   - ทั้ง `POST /api/login` และ `POST /api/pairing/redeem` ผ่าน `readJsonBody(req, 16 * 1024)` (`413`) + `rateLimiter` (`429` + `Retry-After` + progressive delay) ก่อนตรวจรหัส/hash; login ผ่าน async scrypt semaphore (max 2 → `429`)
   - Cookie `orca_session`: `HttpOnly; SameSite=Strict; Path=/` เสมอ + `Secure` เมื่อ `isRequestHttps(req)` เป็นจริง (เชื่อ `X-Forwarded-Proto: https` เฉพาะเมื่อ socket เป็น loopback)
4. สร้าง `src/server-v2.test.ts`:
   - เทสต์เดิมทั้งหมด (bind `127.0.0.1`, 30d session, Bearer, trusted proxy `Secure` cookie, loopback-only atomic setup `403`/`409`, fail-closed `503`, body `413`, scrypt semaphore `429`, UNC `400`, path traversal `404`)
   - **เทสต์ความปลอดภัยรอบ 28 พ.ย. (ใหม่):**
     1. **Rate limiting + progressive delay + lockout บน `/api/login` และ `/api/pairing/redeem`:** ผิด 3/4 มี delay เพิ่มขึ้น, ผิดครั้งที่ 5 ได้ `429` + `Retry-After`, ทำผิดรวม 15 ครั้งจากหลาย `X-Forwarded-For` ได้ `429` ฝั่ง remote แต่คำขอ `loopback-direct` บนคอมยังล็อกอินผ่านได้
     2. **Pairing E2E:** `POST /api/pairing/create` จาก proxy ได้ `403`; จาก loopback ได้รหัส + `expiresAt`; `POST /api/pairing/redeem` ผ่าน proxy ได้ `200` + cookie `Secure; HttpOnly; SameSite=Strict`; ยิง redeem รหัสเดิมซ้ำได้ `401`; ใช้ token ใหม่เรียก `GET /api/state` ได้ `200`; `GET /api/devices` เห็นชื่อและ `lastUsedAt` (ไม่มี `tokenHash`); `DELETE /api/devices/:id` แล้วเรียก `GET /api/state` ด้วย token เดิมได้ `401` ทันที
     3. **Zero unauthenticated endpoints over proxy/Funnel:** จำลองคำขอมี `X-Forwarded-Proto: https` + `X-Forwarded-For: 198.51.100.10` ยิงทุก endpoint (`/api/health`, `/api/state`, `/api/devices`, `/api/quota`, `/api/departments`, `/api/remote-access`, `/api/backup/export`) โดยไม่ล็อกอิน → ต้องได้ **`401`** ทุกตัว; `GET /api/auth-state` คืนเฉพาะฟิลด์ขั้นต่ำไม่รั่วข้อมูล
     4. **Loopback-only Remote Access Mode Switching:** `POST /api/remote-access/mode` จาก proxy ได้ `403`; จาก loopback สลับ `off` ↔ `tailscale-funnel` ↔ `tailscale-serve` สำเร็จ; สลับไป `cloudflare-tunnel` ที่ยังไม่ตั้งค่าได้ `400` พร้อมข้อความไทย

### ชิ้นงาน W4: Frontend UI/UX v2 (Desktop + Mobile, ภาษาไทย), 4 Remote Modes, Pairing Modal & Offline QR
ทำตาม wireframe และข้อความไทยใน [06-ux-ui.md](./06-ux-ui.md) ทุกประการ:
1. `public/index.html` + `public/style.css`: ห้าม CDN/Google Fonts, system font stack, responsive ≥1024px & ≤700px (ปุ่ม ≥44px + safe-area)
2. `public/components/qr-svg.js`: สร้าง SVG QR Code แบบ Offline 100% ในเครื่อง รองรับ URL ยาว (รวม `https://<node>.<tailnet>.ts.net/#pair=XXXX-...`) — ห้ามเรียก API/CDN ภายนอก
3. `public/components/pairing-modal.js`: หน้าต่างแสดง QR จับคู่มือถือ + รหัสจับคู่ + ปุ่มคัดลอกรหัส + ปุ่มคัดลอกลิงก์จับคู่ + นับถอยหลัง 10 นาที + ปุ่มสร้างรหัสใหม่ / ยกเลิก
4. `public/components/settings-panel.js`:
   - ส่วนที่ 1: แหล่งข้อมูลซันเดย์ & ค่ายผู้ประสาน
   - ส่วนที่ 2: **ช่องทางเข้าถึงระยะไกล (4 โหมด — แก้ได้เฉพาะบนคอมหลัก):**
     - การ์ด/ปุ่มเลือก: `Tailscale Funnel (ค่าเริ่มต้น)`, `Tailscale ส่วนตัว (Serve)`, `Cloudflare Tunnel (Named + Access)` *(แสดง disabled + ปุ่มดูคำแนะนำตั้งค่าเมื่อยังไม่พร้อม)*, `ปิด (เฉพาะคอมหลัก)`
     - ถ้าเปิดจากมือถือ (`!canManageRemoteAccess`): แสดงสถานะแบบอ่านอย่างเดียว + ข้อความ `"เปิด/ปิดหรือเปลี่ยนโหมดการเข้าถึงระยะไกลได้เฉพาะบนเครื่องคอมหลักเท่านั้น"`
     - แสดงลิงก์ + ปุ่มคัดลอก + SVG QR Code ของโหมดที่เปิดอยู่ และแสดงขั้นตอนล็อกอิน/เปิด Funnel ภาษาไทยเมื่อ Tailscale ยังไม่ล็อกอิน
   - ส่วนที่ 3: **การจับคู่มือถือ & อุปกรณ์ที่จับคู่แล้ว:**
     - ปุ่ม **`[+ จับคู่มือถือ]`** (แสดง/เปิดใช้งานเฉพาะเมื่อ `canManageRemoteAccess === true` บนคอมหลัก) เปิด `pairing-modal.js`
     - รายชื่ออุปกรณ์ที่จับคู่: ชื่ออุปกรณ์, เวลาใช้งานล่าสุด, ป้าย `(เครื่องนี้)` ถ้าตรงกับเครื่องปัจจุบัน, และปุ่ม **`[เพิกถอนสิทธิ์]`** แยกแต่ละเครื่อง (+ ปุ่มเพิกถอนทั้งหมดบนคอมหลัก)
   - ส่วนที่ 4–5: โปรแกรม Windows (เวอร์ชัน, autostart, `console-data`, อัปเดต) & ความปลอดภัย/สำรองข้อมูล
5. `public/components/quota-strip.js`: แสดงสถานะ `ready` / `high` / `reserve` (ผู้ประสานสำรอง — ห้าม worker) / `stop` (หยุดรอรีเซ็ต) และแสดงหน้าต่างเดือน (`monthly`) สำหรับค่ายที่มี (เช่น OpenCode Go)
6. `public/components/choice-list.js`, `department-card.js`, `blocked-panel.js`, `departments-panel.js`: คงสเปกครบ (1+2..10, Auto-pick ป้ายเต็ม, Swarm guard 30%/0=ปิด, ห้ามใช้ส่วนกลาง+เฉพาะแผนก)
7. `public/app.js`:
   - หน้าล็อกอินรองรับ 2 แท็บ: **"จับคู่มือถือด้วยรหัส (ไม่ต้องพิมพ์รหัสผ่าน)"** และ **"เข้าสู่ระบบด้วยรหัสผ่าน (จำ 30 วัน)"**
   - เมื่อเปิดลิงก์ที่มี `#pair=<code>`: อ่านรหัส, ล้าง hash ทันทีด้วย `history.replaceState`, เติมรหัส + ชื่อเครื่องอัตโนมัติ (แก้ได้) พร้อมปุ่ม 1-tap **"ยืนยันจับคู่อุปกรณ์นี้"**
   - เมื่อได้ `429` + `retryAfterSec`: แสดงตัวนับถอยหลังเวลาปลดล็อกภาษาไทยชัดเจน; เมื่อได้ `401` (เช่นถูกเพิกถอนสิทธิ์): พากลับหน้าล็อกอินพร้อมข้อความชัดเจน

### ชิ้นงาน W5: Windows Tauri v2 Shell & Android Scaffold
1. `src-tauri/Cargo.toml`, `tauri.conf.json`, `capabilities/default.json`, `server_manager.rs`, `lib.rs`, `main.rs`: คงสเปกเดิม (ตรวจ Node >= 22 + Dialog ภาษาไทยห้ามปิดเงียบ, `HOST=127.0.0.1`, `DATA_DIR=%USERPROFILE%\.orca\console-data`, healthcheck loopback, Public Releases `4ek-1/orca-console` + Minisign pubkey)
2. `src-tauri/src/tray.rs`: อัปเดตเมนู Tray ให้แสดงโหมดระยะไกลที่เปิดอยู่ (เช่น `127.0.0.1:3000 · Tailscale Funnel` / `Tailscale ส่วนตัว` / `Cloudflare Tunnel` / `เฉพาะเครื่องนี้`) และคัดลอกลิงก์ของโหมดที่ใช้งานอยู่
3. `android/README.md`: อัปเดตสเปกให้รองรับ **จับคู่มือถือด้วย QR/รหัส** (`POST /api/pairing/redeem` → เก็บ per-device pass ใน `EncryptedSharedPreferences`), รหัสผ่าน 30 วันสำรอง, และทั้ง **3 โหมด HTTPS** (Tailscale Funnel ค่าเริ่มต้นโดยไม่ต้องลง VPN, Tailscale Serve, Cloudflare Access Service Tokens)

---

## 3.6 ขั้นตอน Integration หลัง Merge 5 ชิ้น (ทำโดย Tuesday 1 รอบก่อนส่งตรวจพิจารณา)

1. Merge worktree branches ตามลำดับ: `W1 → W2 → W3 → W4 → W5`
2. อัปเดตไฟล์กลางครั้งเดียว:
   - **`LICENSE`:** MIT License ฉบับเต็ม
   - **`.gitignore`:** ครอบคลุม `node_modules/`, `dist/`, `data/`, `src-tauri/target/`, `.env`, `.env.*`, `.npmrc`, `*.key`, `*.pem`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `keystore.properties`
   - **`src/app.ts` & `src/server.ts`:** re-export ให้ `src/app.test.ts` เดิมผ่าน 100% และเชื่อม `server-v2` + adapters (`HOST='127.0.0.1'`)
   - **`package.json`:** `"engines": { "node": ">=22.0.0" }`, `"license": "MIT"`, scripts `tauri:dev`, `tauri:build`, `test:all`
   - **`README.md`:** เอกสาร Public สะอาด (ไม่มี path/IP/อีเมลจริง) ระบุ Node.js >= 22 LTS + `https://nodejs.org/`, วิธีรัน Web/Windows, 4 โหมดการเข้าถึงระยะไกล (Funnel ค่าเริ่มต้น, Serve, Cloudflare Named Tunnel, Off) + ระบบจับคู่มือถือ, `%USERPROFILE%\.orca\console-data\`, และ MIT License
3. รันเทสต์รวม + ตรวจความปลอดภัย:
   ```powershell
   npm.cmd run build
   node --test dist/app.test.js dist/store.test.js dist/adapters/adapters.test.js dist/server-v2.test.js
   cargo check --manifest-path src-tauri/Cargo.toml
   git check-ignore -v .env .env.local .npmrc test.key test.jks data/settings.json data/devices.json
   ```
4. รัน secret scan + grep ตรวจข้อมูลส่วนตัว/path เครื่องจริง/IP จริง/อีเมลจริง (ต้องได้ 0 รายการ) แล้วส่งให้ **คนตรวจพิจารณา** (Claude Opus 5.5 `high`)
