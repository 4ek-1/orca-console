# 3. ขั้นตอนการสร้างและการแบ่งงาน (Implementation Plan & Parallel Workstreams)

เอกสารนี้ออกแบบมาให้ละเอียด ชัดเจน และแยกขอบเขตไฟล์ขาดจากกัน เพื่อให้โมเดลขนาดเล็ก/กลาง (**OpenCode `deepseek-v4.1-flash-low`**) ทำตามทีละขั้นได้โดยไม่ต้องเดา และแตกทำพร้อมกันใน **Swarm mode (≤ 5 ตัว)** โดยไม่แก้ไฟล์ชนกัน พร้อมผนวกคำตัดสิน 28 พ.ย. (จับคู่มือถือสไตล์ Orca, 4 โหมดการเข้าถึงระยะไกล, rate limiting + หน่วงเวลา/ล็อกชั่วคราว, ปิดทุก endpoint เมื่อยังไม่ล็อกอิน, เกณฑ์โควตาไดนามิกจากซันเดย์) และผลตรวจความปลอดภัยครบทุกข้อ

---

## 3.1 ลำดับงานหลังแบบผ่าน (Execution Sequence & Model Policy)

1. **คำตัดสินของเจ้าของครบทั้ง 12 ข้อ + ยืนยันค่าเริ่มต้นย่อยข้อ 4.1–4.3 ครบแล้ว** ใน [07-owner-decisions.md](./07-owner-decisions.md)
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
    stop: { fiveHour: number; weekly: number; monthly: number; exhausted?: number }; // `exhausted` เป็นฟิลด์ optional ที่ `src/adapters/quota.ts` คงค่าไว้เมื่อพบตัวเลขที่ใช้ได้ใน `thresholds.json`
    reserve: { fiveHour: number; weekly: number };
    highFiveHour: number;
  };
  maxCacheAgeMinutes: number;
  antigravityPools: Record<string, string>;
  zeroPercentWithoutResetIsUnknown: boolean;
}

export interface ChangePasswordOptions {
  keepSessionToken?: string;
  revokeDevices?: boolean;      // true เมื่อผู้ใช้ติ๊ก "ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย"
}

export type ChangePasswordErrorCode =
  | 'PASSWORD_NOT_SET'          // ยังไม่ได้ตั้งรหัสผ่านใน settings.json
  | 'INVALID_CURRENT_PASSWORD'  // รหัสผ่านปัจจุบันไม่ถูกต้อง
  | 'INVALID_NEW_PASSWORD'      // รหัสผ่านใหม่ความยาวไม่อยู่ในช่วง 8..128
  | 'SETTINGS_INVALID_PATH'     // settings.json มี path นอก allowed roots หรือ UNC (ปฏิเสธก่อนแตะดิสก์)
  | 'SETTINGS_WRITE_FAILED'     // เขียนรหัสผ่านใหม่ลง settings.json ไม่สำเร็จ (ยังไม่ได้แตะ devices/sessions)
  | 'DEVICES_READ_FAILED'       // อ่าน devices.json ไม่ได้ในช่วง preflight (ยังไม่ได้แตะไฟล์ใด)
  | 'DEVICES_REVOKE_FAILED'     // ลบรายการอุปกรณ์ใน devices.json ไม่สำเร็จ (กู้คืนรหัสเดิมแล้ว)
  | 'SESSIONS_REVOKE_FAILED'    // ล้าง sessions.json ไม่สำเร็จ (กู้คืนรหัสเดิม + อุปกรณ์ที่ยังไม่ถูกเพิกถอนแยกแล้ว)
  | 'ROLLBACK_PARTIAL'          // เปลี่ยนรหัสไม่สำเร็จ และกู้คืนได้เพียงบางส่วน (เช่น กู้คืนรหัสเดิมได้แต่ devices.json ไม่ได้)
  | 'ROLLBACK_FAILED';          // เปลี่ยนรหัสไม่สำเร็จ และกู้คืนรหัสเดิมลง settings.json ไม่สำเร็จ

export interface ChangePasswordRollbackStatus {
  /** true = กู้คืนรหัสผ่านเดิมลง settings.json สำเร็จ (หรือยังไม่เคยถูกเขียนทับ) */
  passwordRestored: boolean;
  /** 'not_needed' = ยังไม่เคยล้าง devices.json · 'restored' = กู้คืนรายการอุปกรณ์สำเร็จ · 'failed' = กู้คืน devices.json ไม่สำเร็จ */
  devicesRestored: 'not_needed' | 'restored' | 'failed';
  /** จำนวนอุปกรณ์ที่ถูกเพิกถอนรายเครื่องแทรกระหว่างทางและไม่ถูกคืนชีพตอน rollback */
  preservedConcurrentRevocations: number;
  /** รายละเอียดเพิ่มเติมเฉพาะข้อผิดพลาดตอน rollback (ไม่มี path ภายในเครื่องหรือ stack trace) */
  details?: string[];
}

export type ChangePasswordResult =
  | {
      ok: true;
      revokedDeviceCount: number;
    }
  | {
      ok: false;
      code: ChangePasswordErrorCode;
      /** ข้อความภาษาไทยสำหรับแสดงผลให้ผู้ใช้ (ไม่มี stack trace หรือ path ภายในเครื่อง) */
      message: string;
      /** สาเหตุตั้งต้นเมื่อ code เป็น ROLLBACK_PARTIAL หรือ ROLLBACK_FAILED */
      causeCode?: 'DEVICES_REVOKE_FAILED' | 'SESSIONS_REVOKE_FAILED';
      rollback?: ChangePasswordRollbackStatus;
    };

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
- `revokePairedDevice(deviceId: string): boolean` — ลบออกจาก `devices.json` แบบ atomic ทันที (และหากมีธุรกรรม `changePassword` กำลังทำงานอยู่ ต้องบันทึก `deviceId` ลงชุด tombstone เพื่อไม่ให้ rollback คืนชีพอุปกรณ์นั้น)
- `revokeAllPairedDevices(): number` — ลบอุปกรณ์ทั้งหมดออกจาก `devices.json` (และบันทึกทุก `id` ในธุรกรรม `changePassword` ที่ค้างอยู่ลง tombstone ด้วย)
- `changePassword(currentPassword: string, newPassword: string, options?: ChangePasswordOptions): Promise<ChangePasswordResult>` — เปลี่ยนรหัสผ่านแบบ all-or-nothing ตามข้อกำหนดด้านล่าง
- `exportBackup()` — **ไม่รวม `sessions.json`, `devices.json` และไม่รวม `passwordHash`/`passwordSalt`**
- `importBackup(payload: unknown): Promise<number>` — ตรวจความถูกต้องทุกส่วนก่อนเขียน (`profiles` และ `activeProfile` ตรวจ bounds ก่อน migrate; เส้นทางไฟล์ใน `settings` ตรวจผ่าน allowed-root guard); เมื่อ `payload.settings` เป็น object โค้ดจะอ่าน `settings.json` ปัจจุบันของเครื่อง, ตัดฟิลด์ `passwordHash`/`passwordSalt` ที่ติดมากับ `payload.settings` ทิ้ง, รัน `migrateSettings`, แล้วคัดลอก `passwordHash`/`passwordSalt` เดิมของเครื่องกลับใส่ `nextSettings` (หากเครื่องยังไม่มีทั้งสองฟิลด์ ค่าใน `nextSettings` จะยังคงเป็น `undefined` โดยไม่รับ credential จากไฟล์สำรอง) **และบังคับ `nextSettings.remoteAccess.mode = current.remoteAccess.mode` เสมอ** — ไฟล์สำรองห้ามเปลี่ยนโหมดประตูระยะไกลจริงของเครื่อง (เพื่อให้ `getClientKey` ใช้โหมดตรงกับประตูที่เปิดจริง; backup ที่ตั้ง `cloudflare-tunnel` ขณะเครื่องเปิด Funnel จะไม่ทำให้เชื่อ `CF-Connecting-IP` ปลอม); **การอ่านค่าปัจจุบัน + เขียน `settings.json` นี้รันภายใน `serializeSettingsMutation` (คิว settings.json ร่วมกับ `saveSettings`)** เพื่อให้โหมดที่เขียนเป็นค่าจริง ณ ขณะเขียนเสมอ — ไม่มี race กับการสลับโหมดระยะไกลระหว่างทาง จากนั้นเขียน `settings.json`, `profiles/*`, `departments-config.json`, และ `active-profile.json` แบบ atomic พร้อมคืนจำนวนรายการที่เขียน

#### สัญญา `changePassword` แบบ All-or-Nothing (เมื่อติ๊ก "ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย")
- **นิยาม All-or-Nothing:**
  - คำขอจะคืน `{ ok: true, revokedDeviceCount }` ก็ต่อเมื่อ **ทุกขั้นสำเร็จครบ**: (1) เขียนรหัสผ่านใหม่ลง `settings.json` (2) ถ้า `options.revokeDevices === true` ลบรายการอุปกรณ์ที่จับคู่ใน `devices.json` และ (3) ล้างเซสชันรหัสผ่านอื่นใน `sessions.json` (คง `options.keepSessionToken` ถ้าระบุ)
  - หากล้มเหลวในช่วง **Preflight** (ก่อนขั้นที่ 2): ห้ามแก้ไฟล์ใด (`settings.json`, `devices.json`, `sessions.json` ต้องไม่ถูกแตะเลย)
  - หากล้มเหลวในช่วง **Commit** (ขั้นที่ 3 หรือ 4): ต้องทำ **Rollback** คืนรหัสผ่านเดิมใน `settings.json` และ (ถ้าล้าง `devices.json` ไปแล้ว) คืนเฉพาะอุปกรณ์ที่ **ไม่ได้ถูกเพิกถอนรายเครื่องแทรกระหว่างทาง** ให้กลับสู่สถานะเดิม
  - หากการกู้คืนบางส่วนล้มเหลว: ห้ามหยุดก่อนกู้คืนรหัสผ่านเดิม และต้องคืน `ChangePasswordResult` ที่มี `code` (`ROLLBACK_PARTIAL` หรือ `ROLLBACK_FAILED`), `causeCode`, และ `rollback` ให้ W3 แทนการโยน `Error` เปล่า (ยกเว้น `SettingsCorruptError` ตอนอ่าน `settings.json` ซึ่งยังคงโยนต่อเพื่อรักษา fail-closed `503`)
- **ลำดับขั้นการทำงานแบบเป๊ะๆ (Exact Step Order — รันใต้ per-Store async mutex กัน 2 `changePassword` ซ้อนกัน):**
  1. **Preflight (ห้ามเขียนไฟล์ใด):**
     1. เรียก `getSettings()` (ถ้า `settings.json` เสียหาย → โยน `SettingsCorruptError`)
     2. ตรวจว่ามี `settings.passwordHash` และ `settings.passwordSalt` → ถ้าไม่มีคืน `{ ok: false, code: 'PASSWORD_NOT_SET', message }`
     3. ตรวจ `currentPassword` ด้วย `verifyPasswordAsync` → ถ้าไม่ตรงคืน `{ ok: false, code: 'INVALID_CURRENT_PASSWORD', message }`
     4. ตรวจความยาว `newPassword` (`8..128`) → ถ้านอกช่วงคืน `{ ok: false, code: 'INVALID_NEW_PASSWORD', message }`
     5. แฮชรหัสใหม่ด้วย `hashPasswordAsync(newPassword)`
     6. ประกอบ `nextSettings` (อัปเดตเฉพาะ `passwordHash`/`passwordSalt`) และตรวจทุก read path ด้วย `assertSettingsPathsAllowed(nextSettings)` → ถ้าไม่ผ่านคืน `{ ok: false, code: 'SETTINGS_INVALID_PATH', message }` (**ต้องไม่เพิกถอนอุปกรณ์ใด**)
     7. ถ้า `options.revokeDevices === true` → เรียก `readDevices()` เพื่อยืนยันว่า `devices.json` อ่านได้ไม่เสียหาย → ถ้าล้มเหลวคืน `{ ok: false, code: 'DEVICES_READ_FAILED', message }` (**ต้องไม่เปลี่ยนรหัสผ่าน**)
  2. **Commit 1 — เขียนรหัสผ่านใหม่ (`settings.json`):**
     - จำ `previousCreds = { passwordHash: settings.passwordHash, passwordSalt: settings.passwordSalt }`
     - เรียก `await writeSettingsAndSync(nextSettings)` → ถ้าล้มเหลว คืน `{ ok: false, code: 'SETTINGS_WRITE_FAILED', message }` (ยังไม่ได้แตะ `devices.json` หรือ `sessions.json`)
  3. **Commit 2 — เพิกถอนอุปกรณ์ที่จับคู่ (เฉพาะเมื่อ `options.revokeDevices === true`):**
     - **อ่าน `devices.json` ใหม่แบบ synchronous ทันทีหลัง `await writeSettingsAndSync` จบ** (ห้ามใช้ผลอ่านจากขั้นที่ 1! เพื่อไม่ให้ snapshot เก่าไปทับการเพิกถอนรายเครื่องที่เกิดแทรกระหว่างรอเขียน `settings.json`)
     - ตั้งสถานะธุรกรรมบน `Store`: `activePasswordChangeRevocation = { snapshot: freshDevices.slice(), tombstoneIds: new Set<string>() }`
     - ถ้า `freshDevices.length > 0` → เขียน `{ schemaVersion: 1, devices: [] }` ลง `devices.json` แบบ atomic sync แล้วตั้ง `devicesRevoked = true`, `revokedDeviceCount = freshDevices.length` (ถ้าว่างอยู่แล้วตั้ง `devicesRevoked = false`, `revokedDeviceCount = 0`)
     - ถ้าขั้นนี้อ่านหรือเขียน `devices.json` ล้มเหลว → ตั้ง `causeCode = 'DEVICES_REVOKE_FAILED'` แล้วไป **Rollback**
  4. **Commit 3 — ล้างเซสชันรหัสผ่านอื่น (`sessions.json`):**
     - เรียก `await revokeAllSessionsExcept(options.keepSessionToken)`
     - ถ้าล้มเหลว → ตั้ง `causeCode = 'SESSIONS_REVOKE_FAILED'` แล้วไป **Rollback**
  5. **สำเร็จ:** ล้าง `activePasswordChangeRevocation = null` ใน `finally` และคืน `{ ok: true, revokedDeviceCount }`
- **กฎไม่คืนชีพอุปกรณ์ที่ถูกเพิกถอนแทรกระหว่างทาง (Concurrent Revoke Preservation):**
  - **หน้าต่างที่ 1 (ระหว่าง `await writeSettingsAndSync` ในขั้นที่ 2):** ขั้นที่ 3 อ่าน `freshDevices` ใหม่แบบ synchronous หลัง `await` จบ อุปกรณ์ที่ถูก `revokePairedDevice(id)` ไปแล้วจึงไม่อยู่ใน `snapshot` ตั้งแต่ต้น
  - **หน้าต่างที่ 2 (ระหว่าง `await revokeAllSessionsExcept` ในขั้นที่ 4):**
    - เมื่อ `revokePairedDevice(id)` ถูกเรียกขณะ `activePasswordChangeRevocation !== null`: ให้ลบจาก `devices.json` (ถ้ามี) **และ** เพิ่ม `id` ลง `tombstoneIds`; หาก `id` ไม่อยู่บนดิสก์ (เพราะถูก bulk-clear ในขั้นที่ 3) แต่อยู่ใน `snapshot` ให้คืน `true` เพื่อยืนยันว่าการเพิกถอนสำเร็จและจะไม่ถูก rollback คืนชีพ
    - เมื่อ `revokeAllPairedDevices()` ถูกเรียกขณะ `activePasswordChangeRevocation !== null`: เพิ่มทุก `id` ใน `snapshot` ลง `tombstoneIds` เช่นกัน
- **ลำดับการ Rollback แบบเป๊ะๆ (Exact Rollback Order — แยก `try/catch` อิสระทั้ง 2 ขั้น):**
  ล้าง `activePasswordChangeRevocation = null` ในบล็อก `finally` เสมอ:
  1. **R1 — กู้คืนรหัสผ่านเดิมก่อนเสมอ (independent `try/catch`):** อ่าน `settings.json` ล่าสุดบนดิสก์ (เพื่อไม่ทับฟิลด์อื่นที่ถูกแก้คู่ขนาน), คืนเฉพาะ `passwordHash` และ `passwordSalt` เป็น `previousCreds`, เขียนแบบ atomic → บันทึก `passwordRestored: true | false` (**ห้าม `throw` ออกจาก R1 เพื่อไม่ให้ข้าม R2**)
  2. **R2 — กู้คืนรายการอุปกรณ์เฉพาะเมื่อ `devicesRevoked === true` (independent `try/catch`):**
     - กรอง `restorable = snapshot.filter((d) => !tombstoneIds.has(d.id))` และคำนวณ `preservedConcurrentRevocations = snapshot.length - restorable.length`
     - อ่าน `devices.json` ปัจจุบัน (ถ้าอ่านได้) แล้วรวมอุปกรณ์ใหม่ที่อาจจับคู่เพิ่มระหว่างทาง (ที่ไม่อยู่ใน `tombstoneIds` และไม่ซ้ำ `id`) เข้ากับ `restorable` แล้วเขียนแบบ atomic → บันทึก `devicesRestored: 'restored' | 'failed'` (ถ้า `devicesRevoked === false` ตั้ง `devicesRestored: 'not_needed'`, `preservedConcurrentRevocations: 0`)
     - **ข้อบังคับ:** ความล้มเหลวของ R2 (`devices.json` เขียนไม่ได้) **ห้าม** ทำให้ข้ามการกู้คืนรหัสผ่านเดิมใน R1 — รหัสผ่านเดิมต้องถูกกู้คืนและยังล็อกอินได้แม้ R2 ล้มเหลว
  3. **R3 — คืนผลลัพธ์ `ChangePasswordResult`:**
     - `passwordRestored === true && devicesRestored !== 'failed'` → คืน `{ ok: false, code: causeCode, message, rollback }`
     - `passwordRestored === true && devicesRestored === 'failed'` → คืน `{ ok: false, code: 'ROLLBACK_PARTIAL', causeCode, message, rollback }`
     - `passwordRestored === false` → คืน `{ ok: false, code: 'ROLLBACK_FAILED', causeCode, message, rollback }`

### 3.4.2 สัญญาของ W2 (`src/adapters/*`)
```ts
export interface QuotaWindowReading {
  usedPercent: number;
  resetsAt: number | null;
  windowMinutes: number;
}

export type QuotaProvider = 'claude' | 'codex' | 'opencodeGo' | 'antigravity';

export interface QuotaUnitSnapshot {
  provider: QuotaProvider;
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

export type DoorObservation = 'open' | 'closed' | 'unknown';
export type TailscaleInstallation = 'installed' | 'not-installed' | 'unknown';

export interface RemoteAccessOptionState {
  mode: RemoteAccessMode;
  available: boolean;          // false เมื่อยังไม่ได้ติดตั้ง/ตั้งค่า (เช่น Cloudflare ไม่มีโดเมน)
  active: boolean;             // สะท้อนสถานะประตูที่เปิดจริงขณะนี้ (สำหรับ 'off' เป็น true เมื่อทุกประตูเป็น 'closed' และ unverifiedDoors ว่างเท่านั้น)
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
  /** ข้อความเตือนภาษาไทยเมื่อประตูที่เปิดจริงไม่ตรงกับ mode ที่บันทึกไว้ และ/หรือเมื่อมีประตูที่ยืนยันสถานะไม่ได้ (เชื่อมหลายข้อความด้วย ' · '; ละฟิลด์/undefined เมื่อไม่มีปัญหา) */
  mismatch?: string;
  /** รายชื่อประตูที่ probe คืน 'unknown' (คืนเป็นอาเรย์เสมอ: [] เมื่อยืนยันครบ หรือสมาชิกจาก 'tailscale-funnel' / 'tailscale-serve'; ห้ามนับว่าปิดแล้วเด็ดขาด) */
  unverifiedDoors?: RemoteAccessMode[];
  tailscale: {
    installed: boolean;
    /** แยกกรณีพบ CLI ('installed'), ไม่พบไฟล์ CLI ('not-installed'), ออกจาก probe ล้มเหลว/timeout ('unknown') */
    installation?: TailscaleInstallation;
    version: string | null;
    loggedIn: boolean;
    funnelEnabled: boolean;    // true เฉพาะเมื่อ funnelState === 'open'
    serveEnabled: boolean;     // true เฉพาะเมื่อ serveState === 'open'
    /** สถานะจริงของประตู Funnel ('open' | 'closed' | 'unknown') */
    funnelState?: DoorObservation;
    /** สถานะจริงของประตู Serve ('open' | 'closed' | 'unknown') */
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

export interface AutoPickResult {
  ordered: Choice[];
  eligibleCount: number;
  ineligibleItems: Array<{ choice: Choice; status: 'reserve' | 'stop' | 'blocked'; reason: string }>;
  changed: boolean;
  reasons: string[];
  /** เกณฑ์โควตาจากซันเดย์ที่ใช้ในการจัดลำดับ (หรือ quota.thresholds ?? null เมื่อคงลำดับเดิมเพราะอ่านเกณฑ์/โควตาไม่ได้หรือข้อมูลเก่า) */
  thresholdsUsed: SundayThresholds | null;
}
```
ฟังก์ชันหลักที่ W2 ต้อง export:
- `syncDepartments(...)`, `saveDepartmentsConfig(...)` (คงเดิม)
- `loadSundayThresholds(settings: Settings, pathValidator?: (p: string) => string): SundayThresholds | null` — อ่าน **เฉพาะจากไฟล์แยก `settings.sundayThresholdsPath` (`thresholds.json`) เท่านั้น** ผ่าน allowed-root guard (**ไม่มี fallback ไปอ่านฟิลด์ `thresholds` ใน `latest.json` หรือแหล่งอื่น และห้าม hardcode ค่า fallback**)
- `getQuotaSnapshot(settings: Settings, options?: { forceRefresh?: boolean; cliRunner?; pathValidator?: (p: string) => string }): Promise<QuotaSnapshot>`
- `reorderByQuota(choices: Choice[], quota: QuotaSnapshot, opts: { coordinatorProvider?: string; blockedRules: BlockedRule[] }): AutoPickResult` — ใช้ `quota.thresholds` ที่อ่านจากซันเดย์เท่านั้น (**ไม่มีตัวเลขเกณฑ์ hardcode ในฟังก์ชัน!**)
- `getRemoteAccessStatus(settings: Settings, cliRunner?, listenPort?: number): Promise<RemoteAccessStatus>` — ใช้ `execFile` เท่านั้น; เมื่อส่ง `listenPort` มาให้ใช้เป็นพอร์ตจริงที่เซิร์ฟเวอร์กำลังฟัง (ค่าสำรองเมื่อไม่ส่งคือ `settings.server.port`)
- `applyRemoteAccessMode(targetMode: RemoteAccessMode, settings: Settings, cliRunner?, listenPort?: number): Promise<ApplyRemoteAccessResult>` — ปิดประตูเก่า (`tailscale funnel reset` / `tailscale serve reset` / หยุด `cloudflared`) **และยืนยันว่าทุกประตูปิดจริง** ก่อนเปิดประตูใหม่หรือยืนยัน `off`, ปฏิเสธ `cloudflare-tunnel` ที่ยังไม่ตั้งค่าด้วย error ภาษาไทยชัดเจน, ไม่ใช้ Quick Tunnel; **คำสั่งเปิดประตู `tailscale funnel/serve --bg http://127.0.0.1:<port>` ต้องใช้ `listenPort` จริงของโปรเซสที่กำลังรันอยู่ (ไม่ดึง `settings.server.port` ไปชี้บริการอื่นบนเครื่อง)**

#### กฎการอ่าน `tailscale status` เมื่อสลับหรือปิดประตู (Strict Validation & Funnel vs Serve Separation)

1. **ลำดับการอ่านสถานะประตู Tailscale (`observeDoors`):**
   - เรียก `tailscale version` ผ่าน `execFile`:
     - สำเร็จและ `stdout.trim() !== ''` → `installation = 'installed'`
     - ล้มเหลวด้วย `ENOENT` → `installation = 'not-installed'`, `funnelState = 'closed'`, `serveState = 'closed'` (ไม่มีไบนารี = ยืนยันได้ว่าไม่มีประตู Tailscale)
     - ล้มเหลวด้วยสาเหตุอื่น (timeout / exit code อื่น / `stdout` ว่าง) → `installation = 'unknown'`, `funnelState = 'unknown'`, `serveState = 'unknown'`
   - เมื่อ `installation === 'installed'`:
     - เรียก `tailscale status --json` เพื่ออ่าน `BackendState === 'Running'` (`loggedIn`) และ `Self.DNSName` (ตัด `.` ท้ายออกเป็น `dnsName`)
     - เรียก `tailscale serve status --json` (`serveOutcome`) และ `tailscale funnel status --json` (`funnelOutcome`) ผ่าน `execFile`
     - นำทั้งสองผลลัพธ์ผ่าน parser กลางตัวเดียวกัน `parseTailscaleServeConfig(outcome) -> { funnel: DoorObservation; serve: DoorObservation }` (รองรับทั้งกรณี upstream Tailscale ที่คืน `ipn.ServeConfig` JSON รูปทรงเดียวกันจากทั้งสองคำสั่ง และกรณี mock แยกคำสั่ง) แล้วรวมผลแบบ fail-safe:
       - `serveState = (serveProbe.serve === 'open' || funnelProbe.serve === 'open') ? 'open' : (serveProbe.serve === 'unknown' ? 'unknown' : 'closed')`
       - `funnelState = (funnelProbe.funnel === 'open' || serveProbe.funnel === 'open') ? 'open' : (funnelProbe.funnel === 'unknown' ? 'unknown' : 'closed')`

2. **รูปทรงข้อมูลที่นับเป็น `"closed"` ได้เท่านั้น (Exact Closed Shapes):**
   ห้ามนับรูปทรงอื่นนอกเหนือจาก 3 กรณีนี้ว่าปิดแล้ว:
   - **(ก)** `tailscale version` คืน `ENOENT` (`installation === 'not-installed'`)
   - **(ข)** คำสั่ง `status --json` จบด้วย exit `0` และ `stdout` เป็น plain JSON object ที่ผ่านการตรวจ schema ของ `ServeConfig` โดยมี **0 listener ที่เปิดอยู่**:
     - `{}` (อ็อบเจกต์ว่าง)
     - อ็อบเจกต์ที่มีเฉพาะคีย์ที่รู้จัก (`TCP`, `Web`, `AllowFunnel`, `Foreground`, `Services`, `ETag`) โดย `TCP`, `Web`, `Foreground`, `Services` แต่ละตัวเป็น `undefined` / `null` / `{}` และใน `AllowFunnel` ไม่มีค่าใดเป็น `true` (เช่น `{"TCP":{},"Web":{},"AllowFunnel":{}}`, `{"TCP":null,"Web":null,"AllowFunnel":null}`, `{"AllowFunnel":{"pc-home.tailnet.ts.net:443":false}}`)
   - **(ค)** คำสั่งจบด้วย non-zero (หรือ exit `0` แบบข้อความธรรมดาที่ไม่ใช่ JSON) โดยข้อความ diagnostic ที่ตัดช่องว่างหัวท้ายแล้วตรงกับรูปแบบข้อความยืนยันว่าไม่มี config แบบ **whole-line anchored** เท่านั้น:
     - `/^\s*no (?:serve|funnel) config(?:uration)?\.?\s*$/i`
     - `/^\s*(?:nothing|no (?:serve|funnel) handlers?) (?:is )?configured\.?\s*$/i`
     - `/^\s*serve config is empty\.?\s*$/i`
     *(ห้ามแมตช์เมื่อ `stdout` เป็น JSON ผิดรูป หรือเมื่อข้อความเป็น error ทั่วไปเช่น `Logged out.` / `failed to connect to local tailscaled` / timeout)*

3. **ข้อมูลผิดรูป / อ่านไม่ได้ / ขาดฟิลด์ที่รู้จัก (Malformed / Unparseable → ต้องได้ `'unknown'` ห้ามถือว่าปิดสำเร็จ):**
   - `parseTailscaleServeConfig` **ต้องคืน `{ funnel: 'unknown', serve: 'unknown' }`** ในทุกกรณีต่อไปนี้:
     - `stdout.trim() === ''` แม้ exit `0`
     - `JSON.parse` ล้มเหลว (และข้อความไม่ตรง whole-line anchored empty diagnostic ในข้อ 2(ค))
     - ค่าที่ parse ได้ไม่ใช่ plain object (`null`, `[]`, string, number, boolean)
     - Plain object ที่มี ≥ 1 คีย์ แต่ **ไม่มีคีย์ใดเลยในชุดที่รู้จัก** (`TCP`, `Web`, `AllowFunnel`, `Foreground`, `Services`, `ETag`) เช่น `{"error":"daemon not ready"}` หรือ `{"status":"ok"}`
     - คีย์ที่รู้จักมีชนิดข้อมูลผิด:
       - `Web`: ไม่ใช่ `undefined`/`null`/plain object, หรือค่าของ hostPort ใดไม่ใช่ plain object, หรือ `Handlers` (ถ้ามีและไม่ใช่ `null`) ไม่ใช่ plain object (หรือ handler entry ไม่ใช่ plain object)
       - `TCP`: ไม่ใช่ `undefined`/`null`/plain object, หรือคีย์ไม่ใช่หมายเลขพอร์ต `"1".."65535"` (ตัวเลขล้วน), หรือค่าไม่ใช่ plain object, หรือฟิลด์ย่อยผิดชนิด (`HTTPS`/`HTTP` ไม่ใช่ boolean, `TCPForward`/`TerminateTLS` ไม่ใช่ string)
       - `AllowFunnel`: ไม่ใช่ `undefined`/`null`/plain object, หรือคีย์ว่าง, หรือค่าใดๆ ไม่ใช่ **boolean แท้** (`true`/`false` — ปฏิเสธ `"true"`, `1`, `0`, `null`, `{}`)
       - `Foreground` / `Services`: ไม่ใช่ `undefined`/`null`/plain object หรือรายการข้างในผิดรูป
       - `ETag`: ไม่ใช่ `undefined`/`null`/string
     - Exit non-zero ที่มีข้อความอื่นนอกเหนือจากข้อ 2(ค)
   - **สถานะและ Error ที่บังคับเมื่อมีประตูใดเป็น `'unknown'`:**
     - `RemoteAccessStatus`: ใส่ชื่อประตูนั้นลง `unverifiedDoors` (เช่น `['tailscale-funnel', 'tailscale-serve']`), ตั้ง `mismatch` เป็นข้อความเตือนภาษาไทย (`ตรวจสอบสถานะประตูไม่ได้ (...) — ยืนยันไม่ได้ว่าประตูปิดอยู่`), และตั้ง `options[off].active = false`
     - `applyRemoteAccessMode` (ทั้งเมื่อ `targetMode === 'off'` และเมื่อสลับไปประตูอื่น):
       - **Closure Gate:** จะผ่านไปเปิดประตูใหม่หรือยืนยัน `off` ได้ก็ต่อเมื่อ `funnelState === 'closed' && serveState === 'closed' && cloudflareState === 'closed'` (`unverifiedDoors.length === 0`) เท่านั้น
       - หากยังมีประตู `'open'` หรือ `'unknown'`: **ห้ามเปิดประตูใหม่**, **ห้ามคืน `ok: true`**, **ห้ามตั้ง `updatedRemoteAccess.mode = 'off'`** (ถ้ามีประตูที่ยังเปิดให้คงโหมดนั้น; ถ้ามีเฉพาะ `'unknown'` ให้คงโหมดประตูที่เปิดก่อน teardown หรือโหมดเดิมใน `settings.remoteAccess.mode`), และคืน `{ ok: false, status, updatedRemoteAccess, error }` โดย `error` เป็นข้อความภาษาไทยที่ระบุชัดว่าปิดหรือยืนยันการปิดประตูเดิมไม่ได้

4. **การแยก Funnel vs Serve เมื่อ CLI คืน `ServeConfig` รูปทรงร่วมกัน (Endpoint-Level Classification — ห้ามนับ 1 public listener เป็น 2 ประตู):**
   เนื่องจาก Tailscale upstream (`serve_v2.go`, `serve_legacy.go`, `serve_status.go`) ลงทะเบียน handler เดียวกันให้ทั้ง `tailscale serve status --json` และ `tailscale funnel status --json` โดยคืน `ServeConfig` ชุดเดียวกันที่ `AllowFunnel` ผูกกับ `HostPort` (`<host>:<port>`) เช่น public Funnel บนพอร์ต 443 จะมีทั้ง `TCP["443"]` และ `Web["pc-home.tailnet.ts.net:443"]` พร้อม `AllowFunnel["pc-home.tailnet.ts.net:443"]: true` — ให้จำแนกระดับ endpoint ตามลำดับนี้เป๊ะๆ:
   1. ตั้ง `funnelOpen = false`, `serveOpen = false`, `webPorts = new Set<string>()`
   2. วนทุก `[hostPort, _webCfg]` ใน `Web`:
      - แยกพอร์ตหลัง `:` ตัวสุดท้าย (ถ้ามี) ใส่ `webPorts`
      - ถ้า `AllowFunnel[hostPort] === true` → `funnelOpen = true`
      - มิฉะนั้น (`AllowFunnel[hostPort]` เป็น `false` หรือไม่มี) → `serveOpen = true`
   3. วนทุก `[port, tcpHandler]` ใน `TCP`:
      - ถ้า `(tcpHandler.HTTPS === true || tcpHandler.HTTP === true)` และไม่มี `tcpHandler.TCPForward` และไม่มี `tcpHandler.TerminateTLS` และ `webPorts.has(port)` → **ข้าม** (เป็น transport ของ `Web` พอร์ตเดียวกันที่จำแนกแล้วในข้อ 2 — ห้ามนับซ้ำเป็น Serve!)
      - มิฉะนั้น (เป็น raw `TCPForward` / `TerminateTLS` หรือ `TCP` ที่ไม่มี `Web` บนพอร์ตนั้น): ถ้ามีรายการ `[hp, enabled]` ใน `AllowFunnel` ที่ `enabled === true` และพอร์ตของ `hp` เท่ากับ `port` → `funnelOpen = true` มิฉะนั้น → `serveOpen = true`
   4. ตรวจ `AllowFunnel` ที่เหลือ (กัน dangling flag หลัง reset ไม่สมบูรณ์): ถ้ามีรายการใดที่ `enabled === true` → `funnelOpen = true`
   5. ถ้า `Foreground` มีรายการ → จำแนกแต่ละ `ServeConfig` ข้างในด้วยข้อ 2–4 แล้ว OR รวมผล; ถ้า `Services` มีรายการ → จำแนกด้วยข้อ 2–4 หากมีโครงสร้าง `Web`/`TCP`/`AllowFunnel` มิฉะนั้นตั้ง `serveOpen = true`
   6. **เกณฑ์ยืนยันหลังสลับโหมดสำเร็จ (`ok: true`):**
      - `tailscale-funnel`: `funnelState === 'open'`, `serveState === 'closed'`, `cloudflare === 'closed'`, `unverifiedDoors.length === 0`, `mismatch === undefined`
      - `tailscale-serve`: `serveState === 'open'`, `funnelState === 'closed'`, `cloudflare === 'closed'`, `unverifiedDoors.length === 0`, `mismatch === undefined`
      - `off`: `funnelState === 'closed'`, `serveState === 'closed'`, `cloudflare === 'closed'`, `unverifiedDoors.length === 0`, `mismatch === undefined`, `options[off].active === true`

5. **ตารางตัวอย่าง Input → ผลการจำแนก (Test Fixtures สำหรับ W2):**

| # | คำสั่ง / Exit | ตัวอย่าง Output (`stdout` / `stderr`) | `funnelState` | `serveState` | นับเป็นปิด (`offOK`)? | หมายเหตุการใช้งานในเทสต์ |
|---|---|---|---|---|---|---|
| F1 | `version` ENOENT | *(ไม่พบไบนารี `tailscale`)* | `closed` | `closed` | ใช่ (`true`) | `installation: 'not-installed'` |
| F2 | exit `0` | `{}` | `closed` | `closed` | ใช่ (`true`) | `ServeConfig` ว่างมาตรฐาน |
| F3 | exit `0` | `{"TCP":{},"Web":{},"AllowFunnel":{}}` | `closed` | `closed` | ใช่ (`true`) | แผนที่ว่างทั้งหมด |
| F4 | exit `0` | `{"TCP":null,"Web":null,"AllowFunnel":null}` | `closed` | `closed` | ใช่ (`true`) | ฟิลด์ที่รู้จักเป็น `null` |
| F5 | exit `0` | `{"AllowFunnel":{"pc-home.tailnet.ts.net:443":false}}` | `closed` | `closed` | ใช่ (`true`) | ไม่มี listener และไม่มี `AllowFunnel: true` |
| F6 | exit `1` | stderr: `No serve config.` (หรือ `No funnel config`) | `closed` | `closed` | ใช่ (`true`) | ตรง anchored empty diagnostic whitelist |
| F7 | exit `0` (ทั้ง 2 คำสั่งคืนชุดเดียวกัน) | `{"TCP":{"443":{"HTTPS":true}},"Web":{"pc-home.tailnet.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}}},"AllowFunnel":{"pc-home.tailnet.ts.net:443":true}}` | **`open`** | **`closed`** | ไม่ (`false`) | **1 public Funnel listener — ห้ามนับเป็น Serve, `mismatch === undefined`** |
| F8 | exit `0` (ทั้ง 2 คำสั่งคืนชุดเดียวกัน) | `{"TCP":{"443":{"HTTPS":true}},"Web":{"pc-home.tailnet.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}}}}` (หรือ `AllowFunnel[...]: false`) | **`closed`** | **`open`** | ไม่ (`false`) | 1 private Serve listener |
| F9 | exit `0` | `TCP` พอร์ต `443`+`8443`, `Web` `:443` (`AllowFunnel: true`) + `:8443` (`AllowFunnel: false`) | **`open`** | **`open`** | ไม่ (`false`) | มีทั้งประตูสาธารณะและประตูส่วนตัวพร้อมกัน |
| F10 | exit `0` | `{"TCP":{"8443":{"TCPForward":"127.0.0.1:3000"}},"AllowFunnel":{"pc-home.tailnet.ts.net:8443":true}}` | **`open`** | **`closed`** | ไม่ (`false`) | Raw TCP Funnel (ไม่มี `Web`) |
| F11 | exit `0` | `{"TCP":{"8443":{"TCPForward":"127.0.0.1:3000"}}}` | **`closed`** | **`open`** | ไม่ (`false`) | Raw TCP Serve (ไม่มี `AllowFunnel`) |
| F12 | exit `0` | `{"AllowFunnel":{"pc-home.tailnet.ts.net:443":true}}` | **`open`** | **`closed`** | ไม่ (`false`) | Dangling `AllowFunnel: true` — ห้ามผ่าน Off |
| F13 | exit `0` | `{"Web":[],"TCP":"none","AllowFunnel":0}` | **`unknown`** | **`unknown`** | **ไม่ (`false`)** | ฟิลด์ที่รู้จักผิดชนิด → `unverifiedDoors` มีทั้ง 2 ประตู, ปฏิเสธ Off/สลับโหมด |
| F14 | exit `0` | `{"Web":{},"TCP":{},"AllowFunnel":{"pc-home.tailnet.ts.net:443":"true"}}` | **`unknown`** | **`unknown`** | **ไม่ (`false`)** | ค่าใน `AllowFunnel` ไม่ใช่ boolean แท้ |
| F15 | exit `0` | `{"TCP":{"not-a-port":{}}}` หรือ `{"Web":{"pc-home.tailnet.ts.net:443":null}}` | **`unknown`** | **`unknown`** | **ไม่ (`false`)** | พอร์ต `TCP` ผิดรูป หรือ entry ของ `Web` ไม่ใช่ object |
| F16 | exit `0` | `{"error":"daemon unavailable"}` หรือ `{"status":"ok"}` | **`unknown`** | **`unknown`** | **ไม่ (`false`)** | Object ไม่มีฟิลด์ `ServeConfig` ที่รู้จักเลย |
| F17 | exit `0` | `""` (ว่าง), `null`, `[]`, `"No serve config"` (JSON string), หรือ `{"Web":` (JSON ขาดตอน) | **`unknown`** | **`unknown`** | **ไม่ (`false`)** | Output ว่าง / ไม่ใช่ plain object / parse ไม่ได้ |
| F18 | exit `1` | stderr: `Logged out.` หรือ `failed to connect to local tailscaled` หรือ timeout | **`unknown`** | **`unknown`** | **ไม่ (`false`)** | Error ทั่วไปไม่ใช่หลักฐานว่าปิดแล้ว |
| F19 | split probes | `serve status --json` คืน `{}` (exit 0), `funnel status --json` คืน `{"Web":[]}` หรือ timeout | **`unknown`** | **`closed`** | **ไม่ (`false`)** | `unverifiedDoors: ['tailscale-funnel']` → ปฏิเสธ Off/เปิดประตูใหม่ |

### 3.4.3 สัญญาของ W3 (`src/rate-limit.ts`, `src/server-v2.ts` & REST API)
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

// ค่าคงที่ Rate Limit ตามคำตัดสินเจ้าของ (28 พ.ย.)
export const RATE_LIMIT_FAILURE_WINDOW_MS = 10 * 60 * 1000; // 10 นาที
export const RATE_LIMIT_MAX_FAILURES = 5;                    // ผิดครบ 5 ครั้ง
export const RATE_LIMIT_LOCKOUT_MS = 15 * 60 * 1000;         // ล็อก 15 นาที (900s)
export const PROGRESSIVE_DELAY_MS = [0, 0, 0, 1000, 3000] as const;
export const GLOBAL_REMOTE_WINDOW_MS = 10 * 60 * 1000;
export const GLOBAL_REMOTE_MAX_FAILURES = 15;
export const GLOBAL_REMOTE_LOCKOUT_MS = 10 * 60 * 1000;

// Helpers ตรวจขอบเขตความปลอดภัย (src/server-v2.ts & src/routes.ts)
export class UnsupportedMediaTypeError extends Error {} // แปลงเป็น 415 Unsupported Media Type

export function isLoopbackAddress(address: string | undefined | null): boolean;
export function isAllowedLoopbackHost(host: string | string[] | undefined, listenPort: number): boolean;
export function hasProxyHeaders(req: IncomingMessage): boolean;
export function expectedRequestOrigin(req: IncomingMessage, listenPort: number): string | null;
export function isLoopbackDirect(req: IncomingMessage, listenPort?: number): boolean;
export function isJsonContentType(req: IncomingMessage): boolean;
export function normalizeClientIp(raw: string): string | null;
export function rightmostXffIp(req: IncomingMessage): string | null;
export function getClientKey(
  req: IncomingMessage,
  activeMode?: RemoteAccessMode,
  listenPort?: number,
): string; // คืนคีย์สตริงตรงๆ (เช่น 'loopback-direct', 'untrusted-loopback:<ip>', 'ip:<ip>', 'proxy-unknown', 'untrusted-proxy:<ip>'); ส่วน `isRemote` ใน `ApiRouteContext` คำนวณแยกเป็น `!loopbackDirect`
```
- **ลำดับ Middleware ใน `createServerV2` (บังคับตาม Section 1.1.1 ข้อ 4):**
  1. **Gate 0 (Host & DNS Rebinding — ทุกคำขอรวม static และ `/api/*`):** `Host` หาย/ผิดรูป → `400`; `isLoopbackAddress && !hasProxyHeaders && !isAllowedLoopbackHost(host, listenPort)` → **`403`** ทันที (ก่อน static, routing, rate limit, state, หรือ `scrypt`)
  2. **Static Shell (`!pathname.startsWith('/api/')`):** เฉพาะ `GET`/`HEAD`
  3. **Gate 1 (Cross-Origin / CSRF — ทุก `/api/*`):** `Origin` present & mismatch (รวม `'null'`) → **`403`**; `Sec-Fetch-Site` present & `∉ {'same-origin', 'none'}` → **`403`**
  4. **Gate 2 (Route Match, `loopbackOnly`, Default-Deny Auth):** ไม่พบ route (`401`/`404`) → `route.loopbackOnly && !loopbackDirect` (`403`) → `health` remote unauth (`401`) → `auth` unauth (`401`)
  5. **Gate 3 (`Content-Type` — ทุก mutating `/api/*`):** JSON-body route ต้องเป็น `application/json` (มิฉะนั้น **`415`**); bodyless/optional-body route หากมี `Content-Type` หรือ body ไม่ว่างต้องเป็น `application/json` (มิฉะนั้น **`415`**)
  6. **Gate 4 (Handler):** Body limit `16 KB`/`1 MB` (`413`) → JSON parse (`400`) → Rate limit (`429`) → Scrypt semaphore (`429`) → Business logic; ส่ง `ctx.listenPort` (พอร์ต TCP ที่ bind จริงจาก `server.address().port`) เข้า `ApiRouteContext` เสมอ

#### ตาราง REST API ทั้งหมด (W3 ↔ W4)
**กฎเหล็ก Public Funnel:** ไม่มี endpoint ใดใช้งานได้โดยไม่ล็อกอิน ยกเว้นหน้าล็อกอิน, `GET /api/auth-state` (ข้อมูลขั้นต่ำ), `POST /api/login`, และ `POST /api/pairing/redeem` (ส่วน `GET /api/health` และ `POST /api/setup` เปิดเฉพาะ **เครื่องคอมหลัก (`isLoopbackDirect(req, listenPort)`)** เท่านั้น)

| Method & Path | การเข้าถึง (Auth & Scope) | Request Body / Query | Response JSON (200) | หมายเหตุ & ความปลอดภัย |
|---|---|---|---|---|
| `GET /api/health` | **Loopback-direct เท่านั้น** (ถ้าผ่าน proxy และไม่ล็อกอิน → **`401`**) | - | `{ ok: true, version, mode, port, bindHost }` | สำหรับ Tauri บน PC; **ห้ามเปิดรับแบบไม่ล็อกอินผ่าน Funnel/Tunnel**; `Host` แปลกปลอม (DNS rebinding) → `403` |
| `GET /api/auth-state` | ไม่ต้องล็อกอิน (ข้อมูลขั้นต่ำเท่านั้น) | - | `{ authenticated, needsSetup, settingsError, isLoopbackDirect, setupRequiredOnPc?, authMethod?, expiresAt?, deviceId? }` | เมื่อไม่ล็อกอินจากภายนอก: ห้ามคืน version/host/profile; `Host` แปลกปลอมโดยไม่มี proxy header → `403`; เมื่อ settings เสีย → `needsSetup: false, settingsError: true` |
| `POST /api/setup` | **Loopback-direct เท่านั้น** (`403` ถ้าผ่าน proxy/ข้ามต้นทาง/DNS rebinding) | `{ password }` (`application/json`, ≤ 16 KB) | `{ ok: true, token?, expiresAt }` | Atomic (`409` ซ้ำ), `text/plain` → `415`, settings เสีย `503`, ใช้ shared scrypt semaphore |
| `POST /api/login` | ไม่ต้องล็อกอิน (**Rate limit 5/10m→15m + delay + lockout**) | `{ password, rememberMe?, clientType? }` (`application/json`, ≤ 16 KB) | `{ ok: true, token?, expiresAt }` | รหัสผ่านสำรอง (7d / 30d); Gate 0–3 (`403`/`415`) ก่อน rate limit; mode-aware `getClientKey`; shared scrypt semaphore max 2 (`429` + `Retry-After`) |
| `POST /api/pairing/redeem` | ไม่ต้องล็อกอิน (**Rate limit 5/10m→15m + delay + lockout**) | `{ code, deviceName? }` (`application/json`, ≤ 16 KB) | `{ ok: true, token, device }` | Single-use atomic + หมดอายุ 10 นาที; Gate 0–3 (`403`/`415`) ก่อน rate limit; mode-aware `getClientKey`; cookie `HttpOnly; SameSite=Strict` (+ `Secure` เมื่อ HTTPS); ผิด/ซ้ำ/หมดอายุตอบ `401` ข้อความรวม |
| `POST /api/pairing/create` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าจากมือถือ/proxy/DNS rebinding) | *(bodyless หรือ `{}` `application/json`)* | `{ code, pairPath, pairUrl, expiresAt }` | สร้างรหัสจับคู่ 10 นาที (เก็บเฉพาะ hash ใน RAM); `pairUrl` ใช้ `#pair=<code>` |
| `DELETE /api/pairing/pending` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าจากมือถือ/proxy) | - | `{ ok: true }` | ยกเลิกรหัสจับคู่ที่รออยู่ |
| `GET /api/devices` | Authenticated | - | `{ devices: PairedDevicePublic[] }` | ชื่อ, เวลาใช้งานล่าสุด, `isCurrent` — **ห้ามคืน `tokenHash`** |
| `DELETE /api/devices/:id` | Authenticated | - | `{ ok: true }` | เพิกถอนสิทธิ์อุปกรณ์นั้นทันที (ลบ hash ออกจาก `devices.json`) |
| `POST /api/devices/revoke-all` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าผ่าน proxy) | *(bodyless หรือ `{}` `application/json`)* | `{ ok: true, revokedCount }` | เพิกถอนอุปกรณ์ที่จับคู่ทั้งหมด |
| `GET /api/remote-access` | Authenticated | - | `{ status: RemoteAccessStatus, canManageRemoteAccess }` | ส่ง `ctx.listenPort` เข้า `getRemoteAccessStatus`; สถานะทั้ง 4 โหมด, URL ที่ใช้งาน, คำแนะนำเมื่อ Tailscale ยังไม่ล็อกอินหรือ Cloudflare ยังไม่ตั้งค่า |
| `POST /api/remote-access/mode` | **Authenticated + Loopback-direct เท่านั้น** (`403` ถ้าจากมือถือ/proxy) | `{ mode, cloudflareTunnel? }` (`application/json`) | `{ ok: true, status: RemoteAccessStatus }` | ส่ง `ctx.listenPort` เข้า `applyRemoteAccessMode`; สลับประตู `off` / `tailscale-funnel` / `tailscale-serve` / `cloudflare-tunnel` โดยไม่แก้โปรแกรม |
| `POST /api/logout` | Authenticated | `{ allPasswordSessions?, allDevices? }` (optional `application/json`, ≤ 16 KB, หรือ bodyless) | `{ ok: true }` (+ `Set-Cookie` ล้าง `orca_session` `Max-Age=0`) | • `allPasswordSessions: true` (ปุ่ม "ออกจากระบบทุกเซสชันรหัสผ่าน" ใช้ได้ทั้ง PC และมือถือ): ล้างเซสชันรหัสผ่านทั้งหมดใน `sessions.json` รวมของผู้เรียก + ล้าง cookie โดย **ไม่แตะ `devices.json`** (อุปกรณ์ที่จับคู่ไว้ยังใช้งานต่อได้) และจบคำขอทันที<br>• ค่าเริ่มต้น (ไม่ส่งธง): ลบเฉพาะเซสชันรหัสผ่านปัจจุบันใน `sessions.json` (เมื่อล็อกอินด้วยรหัสผ่าน) + ล้าง cookie (ไม่เพิกถอน per-device pass)<br>• `allDevices: true`: ล้างเซสชันรหัสผ่านทั้งหมด และเพิกถอนอุปกรณ์ที่จับคู่ทั้งหมด **เฉพาะเมื่อ `ctx.loopbackDirect === true`** (หากเรียกจากมือถือ/proxy จะไม่แตะ `devices.json`) |
| `POST /api/change-password` | Authenticated (**Rate limit 5/10m→15m + shared scrypt semaphore max 2**; `signOutAllDevices` = **Loopback-direct เท่านั้น**) | `{ currentPassword, newPassword, signOutAllDevices? }` (`application/json`, ≤ 16 KB; รองรับ alias `revokePairedDevices` / `allDevices`) | `{ ok: true, revokedDeviceCount, signedOut: true }` (เมื่อ `signOutAllDevices`/alias — ไม่มี token; + `Set-Cookie` ล้าง `orca_session` `Max-Age=0`) หรือ `{ ok: true, revokedDeviceCount }` (ไม่ติ๊ก; ไม่คืน token ใน body) | ตรวจ `signOutAllDevices` off-PC → **`403`** ก่อน rate limit/scrypt; จากนั้นตรวจ `rateLimiter.check` + shared scrypt semaphore (`429`); รหัสเดิมผิด (`INVALID_CURRENT_PASSWORD`) เรียก `rateLimiter.recordFailure` (ครบ 5/10m → `429` `Retry-After: 900`, ครั้ง 3–4 หน่วง 1s/3s แล้วตอบ `400`); สำเร็จเรียก `recordSuccess`; เมื่อ `signOutAllDevices: true` (หรือ alias) บน `ctx.loopbackDirect === true` ผู้เรียกถูกออกจากระบบทุกเครื่องรวมตัวเอง — ไม่ส่ง `keepSessionToken` เข้า `store.changePassword` (store จึงล้างทุกเซสชันรหัสผ่าน) **ไม่สร้างเซสชันใหม่** และคืน `{ ok: true, revokedDeviceCount, signedOut: true }` พร้อม `Set-Cookie` ล้าง `orca_session` (`Max-Age=0`) โดย **ไม่เคยใส่ raw token ใน JSON body** (UI พาผู้ใช้กลับหน้า login); เปลี่ยนรหัสผ่านโดยไม่ติ๊กยังคงเดิม: store คงเซสชันรหัสผ่านของผู้เรียกไว้ (cookie เดิมใช้ได้) และคืน `{ ok: true, revokedDeviceCount }` ไม่มี token ใน body; แปลง `ChangePasswordResult.code` โดยตรง: `INVALID_CURRENT_PASSWORD` / `INVALID_NEW_PASSWORD` / `PASSWORD_NOT_SET` / `SETTINGS_INVALID_PATH` → **`400`** `{ error, code }`; `DEVICES_READ_FAILED` / `SETTINGS_WRITE_FAILED` / `DEVICES_REVOKE_FAILED` / `SESSIONS_REVOKE_FAILED` / `ROLLBACK_PARTIAL` / `ROLLBACK_FAILED` → **`500`** `{ error, code, causeCode?, rollback? }`; `SettingsCorruptError` → **`503`** |
| `GET /api/state` | Authenticated | - | `{ settings, profiles, active, options, optionsError, departments, warnings, quota, remoteAccess, devices, canManageRemoteAccess, dataDir? }` | โหลดสถานะเริ่มต้นทั้งหมดในครั้งเดียว; รวมฟิลด์ `dataDir` เฉพาะเมื่อ `ctx.loopbackDirect === true` เท่านั้น (ละฟิลด์ `dataDir` เมื่อเรียกจากมือถือหรือผ่าน proxy); ค่า `dataDir` คือ **ข้อความแสดงผลคงที่ `%USERPROFILE%\.orca\console-data` ไม่ใช่ path จริงของเครื่อง** (B3 — ห้ามเปิดเผย path ภายใน) |
| `POST /api/profiles/new`, `POST /api/profiles`, `DELETE /api/profiles/:id`, `POST /api/active`, `POST /api/warnings` | Authenticated | ตามเดิม (`application/json` สำหรับ POST) | ตามเดิม | ซิงก์ `active-profile.json` แบบ atomic |
| `POST /api/settings` | Authenticated (**`remoteAccess`, `server`, `desktop` และเปลี่ยนค่า `optionsPath`/`sundayThresholdsPath`/`sundayLatestReadingPath` = Loopback-direct เท่านั้น → `403`**) | `Partial<Settings>` (`application/json`) | `{ ok: true, settings }` | ปฏิเสธ `body.remoteAccess !== undefined`, `body.server !== undefined`, หรือ `body.desktop !== undefined` ด้วย **`403`** เมื่อ `!ctx.loopbackDirect`; เส้นทางไฟล์ซันเดย์ทั้งสาม (`optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath`) เปลี่ยนค่าได้เฉพาะ loopback-direct (**`403`** เมื่อ `!ctx.loopbackDirect` และค่าที่ส่งมาต่างจากค่าปัจจุบัน โดยไม่แก้ `settings.json`; หากส่งค่าเดิมเท่าเดิมกลับมาพร้อมแก้ฟิลด์อื่นอย่าง `coordinatorProvider` หรือ `globalBlocked` ยังตอบ `200`); ตรวจ allowed read paths (`400` เมื่อ UNC/นอกขอบเขต) + ซิงก์ `active-profile.json` |
| `GET /api/departments`, `POST /api/departments/config` | Authenticated | ตามเดิม (`application/json` สำหรับ POST) | ตามเดิม | รายชื่อแผนกอัตโนมัติ + จัดการเอง |
| `GET /api/quota`, `POST /api/autopick/preview` | Authenticated | ตามเดิม (`application/json` สำหรับ POST) | `QuotaSnapshot` / `AutoPickResult` | ใช้เกณฑ์ไดนามิกจากซันเดย์ |
| `GET /api/backup/export`, `POST /api/backup/import` | Authenticated (`import` ที่มี `settings` = **Loopback-direct เท่านั้น → `403`**) | ตามเดิม (`application/json` สำหรับ POST) | `export`: backup JSON · `import`: `{ ok: true, restored }` | `export` ไม่รวม `sessions.json`, `devices.json` และไม่รวม `passwordHash`/`passwordSalt`; `import` ตรวจ allowed paths และ bounds ทุกส่วนก่อนเขียน — เมื่อมี `payload.settings` โค้ดจะตัด `passwordHash`/`passwordSalt` ที่ติดมากับไฟล์สำรองทิ้งและคง `passwordHash`/`passwordSalt` เดิมของเครื่องไว้ (หากเครื่องยังไม่ตั้งรหัสผ่านค่าทั้งสองยังคงเป็น `undefined`) |

**คำตัดสินเจ้าของ 28 พ.ย. — คำสั่งควบคุมที่เป็น PC-only (`isLoopbackDirect === true`, อื่นได้ `403`):**
1. **`signOutAllDevices` ใน `POST /api/change-password`** (รวม alias `revokePairedDevices` / `allDevices`): ใช้ได้เฉพาะเครื่องคอมหลักเท่านั้น หากส่งจากมือถือหรือผ่าน proxy ให้ตอบ **`403`** เหมือน `POST /api/devices/revoke-all` (การเปลี่ยนรหัสผ่านโดยไม่ติ๊กตัวเลือกนี้ยังทำได้จากมือถือใต้ rate limit + scrypt semaphore)
2. **เส้นทางไฟล์แหล่งข้อมูลซันเดย์ใน `POST /api/settings` (`optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath`):** แก้ไขได้เฉพาะเครื่องคอมหลักเท่านั้น หากคำขอจากมือถือ/proxy ส่งค่าที่ต่างจากค่าปัจจุบันให้ตอบ **`403`** โดยไม่แก้ `settings.json` (แต่ยอมรับคำขอที่ส่งค่าเดิมเท่าเดิมกลับมาเพื่อให้ฟอร์มบนมือถือบันทึก `coordinatorProvider` ได้ และ UI มือถือแสดงช่องทั้งสามเป็น read-only)

**คำตัดสินเจ้าของ 28 พ.ย. — `signOutAllDevices` เป็นคำสั่ง PC-only:** ตัวเลือกนี้ (และ alias `revokePairedDevices` / `allDevices`) ใช้ได้เฉพาะ direct loopback เท่านั้น ถ้าส่งจากมือถือหรือผ่าน proxy ให้ตอบ **`403`** เหมือน `POST /api/devices/revoke-all`; การเปลี่ยนรหัสผ่านโดยไม่ส่งตัวเลือกนี้ยังทำได้จากมือถือ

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
     - `listPairedDevices()`, `revokePairedDevice(id)`, `revokeAllPairedDevices()` — ขณะมี `changePassword` ค้างอยู่ ต้องบันทึก `id` ที่ถูกเพิกถอนลง `tombstoneIds` ตามสัญญา Section 3.4.1
   - **`changePassword(currentPassword, newPassword, options)`:** ทำตามลำดับ Preflight → Commit 1 (`settings.json`) → Commit 2 (อ่าน `devices.json` สดใหม่หลัง `await` แล้วล้าง) → Commit 3 (`sessions.json`) และ Rollback แบบแยก `try/catch` อิสระ R1 (กู้คืนรหัสผ่านเดิมก่อนเสมอ) → R2 (กู้คืนเฉพาะอุปกรณ์ที่ไม่อยู่ใน `tombstoneIds`) → R3 (คืน `ChangePasswordResult` พร้อม `code` และ `rollback` — ไม่โยน `Error` เปล่า ยกเว้น `SettingsCorruptError`)
   - `exportBackup()` ไม่รวม `sessions.json`, `devices.json` และไม่รวม `passwordHash`/`passwordSalt`; `importBackup(payload)` ตัด `passwordHash`/`passwordSalt` ที่ติดมากับ `payload.settings` ทิ้งและคง `passwordHash`/`passwordSalt` เดิมของเครื่องไว้ (เครื่องที่ยังไม่ตั้งรหัสผ่านยังคง `undefined`)
5. สร้าง `src/store.test.ts`:
   - เทสต์เดิมทั้งหมด (migration, 11/12 ตัว, escalation/swarm/quotaGuard, active-profile, sessions 30d, warnings, fail-closed, atomic setup, UNC/symlink path guard, async scrypt)
   - **เทสต์จับคู่มือถือ (ใหม่):** single-use (เรียก `redeemPairingCodeAtomic` พร้อมกัน/ซ้ำด้วยรหัสเดิม → ผ่าน 1 ครั้ง, ครั้งที่ 2 ล้มเหลว), หมดอายุหลัง 10 นาที (ใช้ `nowMs` จำลอง `now + 10m + 1s` → ล้มเหลว), ตรวจไฟล์ `devices.json` บนดิสก์ต้อง **ไม่พบ** raw device token หรือ raw pairing code (เก็บเฉพาะ SHA-256 hash), `verifyDeviceToken` อัปเดต `lastUsedAt`, `revokePairedDevice` ทำให้ `verifyDeviceToken` คืน `null` ทันที, `exportBackup()` ไม่มี tokenHash
   - **เทสต์ `changePassword` แบบ All-or-Nothing & Rollback (ใหม่ — คัดลอกเป็นเทสต์ได้ตรง):**
     1. *Preflight rejection (`SETTINGS_INVALID_PATH` / `DEVICES_READ_FAILED` / `INVALID_CURRENT_PASSWORD` / `INVALID_NEW_PASSWORD`):* คืน `{ ok: false, code }` ตรงสาเหตุ และรหัสเดิม + `sessions.json` + `devices.json` คงเดิม 100%
     2. *Commit failure → Full Rollback (`SESSIONS_REVOKE_FAILED`):* จับคู่มือถือ 2 เครื่อง (`devA`, `devB`) แล้วฉีด error ตอนเขียน `sessions.json` → คืน `{ ok: false, code: 'SESSIONS_REVOKE_FAILED', rollback: { passwordRestored: true, devicesRestored: 'restored', preservedConcurrentRevocations: 0 } }`, รหัสเดิมยังใช้ได้, รหัสใหม่ใช้ไม่ได้, ทั้ง `devA` และ `devB` ยังยืนยันได้
     3. *Concurrent individual revoke during `settings.json` write:* แทรก `revokePairedDevice(devA)` ระหว่างรอ `writeSettingsAndSync` แล้วฉีด error ตอนเขียน `sessions.json` → Rollback ต้อง **ไม่คืนชีพ `devA`** (`verifyDeviceToken(devA) === null`), ส่วน `devB` และรหัสเดิมยังใช้ได้
     4. *Concurrent individual revoke during `sessions.json` revoke:* แทรก `revokePairedDevice(devA)` ระหว่างรอ `revokeAllSessionsExcept` (คืน `true`) แล้วฉีด error ตอนเขียน `sessions.json` → `rollback.preservedConcurrentRevocations === 1`, `verifyDeviceToken(devA) === null`, ส่วน `devB` และรหัสเดิมยังใช้ได้
     5. *Device restore failure still restores OLD password (`ROLLBACK_PARTIAL`):* ฉีด error ตอนเขียน `sessions.json` ตามด้วยฉีด error ตอนเขียนกู้คืน `devices.json` ขณะที่ `settings.json` ยังเขียนได้ → คืน `{ ok: false, code: 'ROLLBACK_PARTIAL', causeCode: 'SESSIONS_REVOKE_FAILED', rollback: { passwordRestored: true, devicesRestored: 'failed', ... } }` (**ไม่โยน Error**), และยืนยันว่า **รหัสเดิมผ่าน ส่วนรหัสใหม่ไม่ผ่าน**
     6. *Password restore failure (`ROLLBACK_FAILED`):* ฉีด error ตอนเขียน `sessions.json` และตอนเขียนกู้คืน `settings.json` → คืน `{ ok: false, code: 'ROLLBACK_FAILED', causeCode: 'SESSIONS_REVOKE_FAILED', rollback: { passwordRestored: false, ... } }`

### ชิ้นงาน W2: Orca CLI, Remote Access Doors (4 Modes), Dynamic Departments, Dynamic Quota & Auto-pick
1. สร้าง `src/adapters/orca-cli.ts`: `execFile` เท่านั้น (`orca bot list --json`, `orca account list --json`)
2. สร้าง `src/adapters/remote-access.ts`:
   - ใช้ `execFile('tailscale', args, { timeout: 10000, windowsHide: true })` และ `execFile('cloudflared', args, { timeout: 10000, windowsHide: true })` เท่านั้น (**ห้ามใช้ shell string**)
   - `parseTailscaleServeConfig(outcome)` และ `observeDoors(settings, cliRunner)`:
     - ทำตามกฎ Section 3.4.2 ครบทุกข้อ: ตรวจ `tailscale version` แยก `installed` / `not-installed` / `unknown`; เรียก `tailscale status --json`, `tailscale serve status --json`, `tailscale funnel status --json`
     - ตรวจ schema ของ `ServeConfig` อย่างเข้มงวด (ปฏิเสธฟิลด์ `Web`/`TCP`/`AllowFunnel`/`Foreground`/`Services`/`ETag` ที่ผิดชนิด, object ที่ไม่มีคีย์ที่รู้จัก, `stdout` ว่าง, non-object JSON, error ทั่วไป → คืน `'unknown'` ห้ามถือว่า `'closed'`)
     - จำแนก Funnel vs Serve ระดับ endpoint (`Web` ตรวจ `AllowFunnel[hostPort] === true`; `TCP` พอร์ตที่คู่กับ `Web` ห้ามนับซ้ำ; raw `TCP` ตรวจ `AllowFunnel` ที่ลงท้ายด้วย `:<port>`) เพื่อให้ 1 public Funnel listener ได้ `funnelState: 'open'` และ `serveState: 'closed'` เท่านั้น
   - `getRemoteAccessStatus(settings, cliRunner?)`:
     - เช็ก `cloudflared --version` และฟิลด์ `settings.remoteAccess.cloudflareTunnel` (`configured`, `hostname`, `tunnelName`, `accessConfigured`): ถ้าไม่ครบตั้ง `available: false` พร้อม `setupSteps` ภาษาไทย (ระบุชัดว่าต้องมีโดเมนส่วนตัว ~$11/ปี + Named Tunnel + Cloudflare Access, ไม่ใช้ Quick Tunnel)
     - คืนรายการครบทั้ง 4 โหมด (`tailscale-funnel`, `tailscale-serve`, `cloudflare-tunnel`, `off`), `activeUrl`, `unverifiedDoors`, `mismatch`, และฟิลด์สังเกตการณ์ (`installation`, `funnelState`, `serveState`)
   - `applyRemoteAccessMode(targetMode, settings, cliRunner?)`:
     - รันใต้คิว serial (`switchQueue`) เพื่อกัน 2 คำสั่งสลับประตูพร้อมกัน
     - **Teardown ประตูเดิม + Closure Gate ก่อนเสมอ:** รัน `tailscale funnel reset` และ `tailscale serve reset` และหยุดโปรเซส `cloudflared` ที่แอปคุม (ถ้ามี) จากนั้นเรียก `observeDoors` ซ้ำ — **ห้ามยืนยัน `off` และห้ามเปิดประตูใหม่** จนกว่าทุกประตูจะเป็น `'closed'` และ `unverifiedDoors.length === 0` (หากมีประตู `'open'` หรือ `'unknown'` คืน `{ ok: false, status, updatedRemoteAccess, error }` โดยไม่บันทึก `mode: 'off'`)
     - เปิดโหมดเป้าหมาย:
       - `off`: จบหลังผ่าน Closure Gate และตรวจยืนยัน `options[off].active === true`
       - `tailscale-funnel`: ตรวจว่า Tailscale ติดตั้งและล็อกอินแล้ว (ถ้ายังไม่ล็อกอินคืน `ok: false` พร้อมขั้นตอนภาษาไทย); รัน `tailscale funnel --bg http://127.0.0.1:<port>` แล้วเรียก `observeDoors` ยืนยันว่า `funnelState === 'open'`, `serveState === 'closed'`, `mismatch === undefined` (ถ้าติด Funnel ACL คืนข้อความไทย + ลิงก์เปิดสิทธิ์จาก stderr)
       - `tailscale-serve`: ตรวจล็อกอินแล้วรัน `tailscale serve --bg http://127.0.0.1:<port>` แล้วเรียก `observeDoors` ยืนยันว่า `serveState === 'open'`, `funnelState === 'closed'`, `mismatch === undefined`
       - `cloudflare-tunnel`: ตรวจว่า `cloudflared` ติดตั้งแล้ว และ `hostname`/`tunnelName`/`accessConfigured` ตั้งค่าแล้ว (ปฏิเสธลิงก์ `trycloudflare.com` / Quick Tunnel เด็ดขาด!) → รัน Named Tunnel `cloudflared tunnel run <tunnelName>` และรอหลักฐาน readiness ก่อนยืนยันสถานะ
3. สร้าง `src/adapters/departments.ts`: รวมบอทจาก `orca bot list --json` + `departments.json` + custom/overrides/hidden
4. สร้าง `src/adapters/quota.ts`:
   - `loadSundayThresholds(settings, pathValidator)`: ตรวจ `settings.sundayThresholdsPath` ผ่าน `validateAllowedReadPath` แล้วอ่าน **เฉพาะไฟล์แยก `thresholds.json` เท่านั้น** — **ไม่มี fallback ไปอ่านฟิลด์ `thresholds` ที่ฝังอยู่ใน `latest.json` หรือแหล่งอื่น และห้ามมีตัวเลขเกณฑ์ hardcode (65/75/90/95/98) ในโค้ดเด็ดขาด**
   - อ่าน `latest.json` (ผ่าน `validateAllowedReadPath`) เก็บครบ `fiveHour`, `weekly`, **`monthly`** (`null` เมื่อไม่มีหน้าต่างเดือน) และ Antigravity 2 pools (`flash`/`argon`)
   - ประเมินสถานะทุกหน่วยตาม `thresholds`:
     - `stop` เมื่อ `fiveHour >= stop.fiveHour` || `weekly >= stop.weekly` || (`monthly !== null && monthly >= stop.monthly`) || หน้าต่างใดๆ `>= exhausted` (โดย `src/adapters/quota.ts` คงค่า `stop.exhausted` เมื่อพบตัวเลขที่ใช้ได้ใน `thresholds.json` และใช้ `Math.min(stop.exhausted, 100)` หรือ `100` เมื่อไม่มี) || หน้าต่างใดๆ `>= 100`
     - `reserve` (เฉพาะ `reserveProvider`) เมื่อไม่ถึง `stop` แต่ `fiveHour >= reserve.fiveHour` || `weekly >= reserve.weekly` → ตั้ง `workerBlockedByReserve: true`
     - `high` เมื่อ `fiveHour >= highFiveHour`, นอกนั้น `ready`
     - `0%` ที่ไร้ `resetsAt` → `unreadable`
   - ถ้า `thresholds.json` อ่านไม่ได้หรือรูปแบบผิด → คืน `{ source: 'unavailable', stale: false, thresholdsLoaded: false, thresholds: null, units: [], error }` ทันที (ไม่อ่าน `latest.json` มาเป็นเกณฑ์สำรองและไม่เรียก CLI); ถ้าอ่าน `thresholds.json` ได้แต่ `latest.json` เก่าเกิน `thresholds.maxCacheAgeMinutes` หรือหาย → fallback เรียก `orca account list --json` (cache 60 วิ) แล้วประเมินด้วย `thresholds` ที่อ่านมาจากไฟล์ `thresholds.json`
5. สร้าง `src/adapters/autopick.ts`:
   - implement สูตร Section 1.4.2 แบบ pure function โดยอ่านเกณฑ์ทั้งหมดจาก `quota.thresholds` (ไม่มีตัวเลข hardcode) และคืน `thresholdsUsed: SundayThresholds | null` ใน `AutoPickResult`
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
     5. เมื่อ `thresholds.json` อ่านไม่ได้ (แม้ `latest.json` จะมีอยู่หรือมีฟิลด์ `thresholds` ฝังอยู่) → ไม่ fallback ไปแหล่งอื่น คืน `thresholdsLoaded: false` / `source: 'unavailable'` และคงลำดับเดิมไม่สลับ
   - **เทสต์ Remote Access & Tailscale Status Fixtures (ใหม่ — คัดลอกจากตาราง F1–F19 ได้ตรง):**
     1. *Stateful shared-config transition:* สร้าง mock `cliRunner` ที่ให้ทั้ง `tailscale serve status --json` และ `tailscale funnel status --json` คืน `ServeConfig` ชุดเดียวกัน → สลับ `off` → `tailscale-funnel` (ยืนยัน `funnelState === 'open'`, `serveState === 'closed'`, `mismatch === undefined`, `options` เปิดเฉพาะ Funnel ไม่นับเป็น 2 ประตู) → `tailscale-serve` (ยืนยัน `reset` ก่อน, `serveState === 'open'`, `funnelState === 'closed'`) → `off` (ยืนยัน `reset`, ทั้งสองเป็น `'closed'`, `options[off].active === true`)
     2. *Fixture matrix F1–F19:* รันครบทุกแถวในตาราง Section 3.4.2 ยืนยัน `funnelState`, `serveState`, `unverifiedDoors`, และ `offOK` ตรงทุกแถว โดยเฉพาะ F13–F19 (ฟิลด์ผิดชนิด `{"Web":[],"TCP":"none","AllowFunnel":0}`, `AllowFunnel` ค่าไม่ใช่ boolean, พอร์ต `TCP` ผิดรูป, object ที่ไม่มีคีย์ที่รู้จัก, `""`/`null`/`[]`/JSON ขาดตอน, error ทั่วไป, split probe ล้มเหลว) ต้องได้ `ok: false`, `unverifiedDoors` ไม่ว่าง, และไม่บันทึก `mode: 'off'`
     3. *Error cases:* Tailscale logged-out คืนคำแนะนำภาษาไทย; Cloudflare ที่ยังไม่ตั้งค่าหรือส่ง `trycloudflare.com` ถูกปฏิเสธ; probe ล้มเหลวหลัง teardown ปฏิเสธการเปิดประตูใหม่

### ชิ้นงาน W3: HTTP Server v2, Rate Limit & Lockout, Security Middleware, Pairing & Remote Access Routes
1. สร้าง `src/rate-limit.ts`:
   - Implement `AuthRateLimiter` ตาม Section 1.1.1 ข้อ 5 (คำตัดสินเจ้าของ 28 พ.ย.):
     - รายคีย์ต้นทาง (หน้าต่างเลื่อน 10 นาที / `600,000 ms`): ผิดครั้ง 1–2 delay `0ms`, ครั้ง 3 delay `1000ms`, ครั้ง 4 delay `3000ms`, **ผิดครบครั้งที่ 5 ใน 10 นาที ล็อกชั่วคราว `900s` (15 นาที)**
     - Global remote bucket (เฉพาะ `isRemote === true`, **ไม่กระทบ `loopback-direct`**): ผิดรวม `15` ครั้งใน 10 นาที → ล็อกฝั่ง remote `600s` (10 นาที)
     - กวาดล้าง (prune) รายการที่หมดอายุใน `keys` Map เพื่อไม่ให้หน่วยความจำรั่ว
     - รองรับ inject `nowMs` / `delayFn` เพื่อเทสต์ได้เร็วและแม่นยำไม่ต้องรอเวลาจริง
2. สร้าง `src/routes.ts`: implement route handlers ครบตามตาราง Section 3.4.3 (รวม `/api/pairing/*`, `/api/devices*`, `/api/remote-access*`):
   - `POST /api/change-password`: ตรวจ `signOutAllDevices` (และ alias) off-PC → `403` ก่อน rate limit/scrypt; ใช้ shared `rateLimiter` + shared async `scrypt` semaphore (max 2) คุ้มกันการตรวจรหัสเดิม; รหัสเดิมผิดเรียก `recordFailure` (ครบ 5/10m → `429` `Retry-After: 900`), สำเร็จเรียก `recordSuccess`; แปลง `ChangePasswordResult.code` เป็น HTTP status (`400` / `500`, และ `503` สำหรับ `SettingsCorruptError`) โดยตรง **ห้ามเดาสาเหตุด้วยการตรวจรหัสผ่านซ้ำ**
   - `POST /api/settings`: ปฏิเสธ `body.remoteAccess !== undefined`, `body.server !== undefined`, หรือ `body.desktop !== undefined` ด้วย **`403`** เมื่อ `!ctx.loopbackDirect` และปฏิเสธการเปลี่ยนค่า `optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath` ด้วย **`403`** เมื่อ `!ctx.loopbackDirect` (ยอมรับเฉพาะกรณีส่งค่าเดิมเท่าเดิมกลับมาเพื่อให้ฟอร์มมือถือบันทึกฟิลด์อื่นได้)
   - `GET /api/remote-access` และ `POST /api/remote-access/mode`: ส่ง `ctx.listenPort` ให้ `getRemoteAccessStatus` / `applyRemoteAccessMode` เสมอ
3. สร้าง `src/server-v2.ts`:
   - Default `HOST = '127.0.0.1'`; ดึง `listenPort` จริงจาก `server.address().port` (fallback `options.listenPort ?? settings.server.port`)
   - `hasProxyHeaders(req)` ตรวจ `x-forwarded-for`, `x-forwarded-proto`, `x-forwarded-host`, `forwarded`, `tailscale-user-login`, `cf-connecting-ip`, `cf-ray`, `cf-access-jwt-assertion`
   - `isLoopbackDirect(req, listenPort)` ตรวจครบ 5 ข้อตาม Section 1.1.1 ข้อ 4 (`isLoopbackAddress`, `!hasProxyHeaders`, `isAllowedLoopbackHost(host, listenPort)`, `Origin` ตรงเมื่อมีส่งมา, `Sec-Fetch-Site ∈ {'same-origin','none'}` เมื่อมีส่งมา)
   - `getClientKey(req, activeMode, listenPort)` ทำตามตาราง Mode × Header ใน Section 1.1.1 ข้อ 5.1 เป๊ะๆ (`CF-Connecting-IP` เฉพาะ `cloudflare-tunnel`, ค่าขวาสุดของ `X-Forwarded-For` ตัวเดียวใน `tailscale-funnel`/`tailscale-serve` ไม่ใช้ค่าแรกและไม่ไล่ซ้าย, เมินทั้งสอง header ใน `off`/non-loopback)
   - **บังคับ Gate 0–3 + Default-Deny ตามลำดับเป๊ะ (ก่อน body read, rate limit, state change, หรือ `scrypt`):**
     - Gate 0: `Host` หาย/ผิดรูป → `400`; `!hasProxyHeaders && !isAllowedLoopbackHost` → **`403`** (ทั้ง static และทุก `/api/*`)
     - Gate 1 (ทุก `/api/*`): `Origin` present & mismatch (รวม `'null'`) → **`403`**; `Sec-Fetch-Site` present & `∉ {'same-origin', 'none'}` → **`403`**
     - Gate 2: Route match, `loopbackOnly` → **`403`** (`/api/setup`, `/api/pairing/create`, `/api/pairing/pending`, `/api/remote-access/mode`, `/api/devices/revoke-all`), `health` remote unauth → **`401`**, `auth` unauth → **`401`**
     - Gate 3 (mutating `/api/*`): บังคับ `Content-Type: application/json` (`415` เมื่อเป็น `text/plain` หรืออื่นที่ไม่ใช่ `application/json`)
   - Auth middleware ตรวจทั้ง `store.verifySession(token)` (รหัสผ่านสำรอง) **และ** `store.verifyDeviceToken(token)` (per-device pass) จาก Cookie `orca_session` หรือ Header `Authorization: Bearer <token>`
   - ทั้ง `POST /api/login`, `POST /api/pairing/redeem`, และ `POST /api/change-password` ผ่าน `readJsonBody(req, 16 * 1024)` (`413`) + `rateLimiter` (`429` + `Retry-After` + progressive delay); login/setup/change-password แชร์ async scrypt semaphore (max 2 → `429`)
   - Cookie `orca_session`: `HttpOnly; SameSite=Strict; Path=/` เสมอ + `Secure` เมื่อ `isRequestHttps(req)` เป็นจริง (เชื่อ `X-Forwarded-Proto: https` เฉพาะเมื่อ socket เป็น loopback)
4. สร้าง `src/server-v2.test.ts`:
   - เทสต์เดิมทั้งหมด (bind `127.0.0.1`, 30d session, Bearer, trusted proxy `Secure` cookie, loopback-only atomic setup `403`/`409`, fail-closed `503`, body `413`, scrypt semaphore `429`, UNC `400`, path traversal `404`)
   - **เทสต์ความปลอดภัยรอบ 28 พ.ย. + รอบทบทวน (ครบตาม H3-1 ถึง H3-11):**
     1. **Rate limiting + progressive delay + lockout (5/10m → 15m) บน `/api/login` และ `/api/pairing/redeem`:** ผิด 3/4 หน่วง `1s`/`3s`, ผิดครั้งที่ 5 ใน 10 นาทีได้ `429` + `Retry-After: 900`, ทำผิดรวม 15 ครั้งจากหลาย IP ได้ `429` ฝั่ง remote แต่ `loopback-direct` บนคอมยังล็อกอินผ่านได้
     2. **Pairing E2E:** `POST /api/pairing/create` จาก proxy ได้ `403`; จาก loopback ได้รหัส + `expiresAt`; `POST /api/pairing/redeem` ผ่าน proxy ได้ `200` + cookie `Secure; HttpOnly; SameSite=Strict`; ยิง redeem รหัสเดิมซ้ำได้ `401`; ใช้ token ใหม่เรียก `GET /api/state` ได้ `200`; `GET /api/devices` เห็นชื่อและ `lastUsedAt` (ไม่มี `tokenHash`); `DELETE /api/devices/:id` แล้วเรียก `GET /api/state` ด้วย token เดิมได้ `401` ทันที
     3. **Zero unauthenticated endpoints over proxy/Funnel:** จำลองคำขอมี `X-Forwarded-Proto: https` + `X-Forwarded-For: 198.51.100.10` ยิงทุก endpoint (`/api/health`, `/api/state`, `/api/devices`, `/api/quota`, `/api/departments`, `/api/remote-access`, `/api/backup/export`) โดยไม่ล็อกอิน → ต้องได้ **`401`** ทุกตัว; `GET /api/auth-state` คืนเฉพาะฟิลด์ขั้นต่ำไม่รั่วข้อมูล
     4. **Loopback-only Remote Access Mode Switching:** `POST /api/remote-access/mode` จาก proxy ได้ `403`; จาก loopback สลับ `off` ↔ `tailscale-funnel` ↔ `tailscale-serve` สำเร็จ; สลับไป `cloudflare-tunnel` ที่ยังไม่ตั้งค่าได้ `400` พร้อมข้อความไทย
     5. **Change Password Error Propagation & PC-only `signOutAllDevices` (`POST /api/change-password`):** รหัสเดิมผิดได้ `400` (`INVALID_CURRENT_PASSWORD`), `devices.json` เสียหายได้ `500` (`DEVICES_READ_FAILED`), `SESSIONS_REVOKE_FAILED` / `ROLLBACK_PARTIAL` ได้ `500` พร้อม `code` และ `rollback`, `SettingsCorruptError` ได้ `503`, `signOutAllDevices: true` (และ alias) จากมือถือ/proxy ได้ `403` แต่ไม่ติ๊กยังเปลี่ยนรหัสผ่านได้
     6. **Real-PC Host/Origin/Sec-Fetch-Site/Content-Type (H3-8):** DNS rebinding (`Host: attacker.example:<port>`) ได้ `403` บน `/api/auth-state`, `/api/health`, `/api/setup`, `/api/pairing/create`, `/api/login`, `/`; cross-origin `text/plain` POST ไป `/api/setup` และ `/api/login` ได้ `403` และไม่เปลี่ยน state / ไม่ล็อก `loopback-direct`; `Origin: null` และ `Sec-Fetch-Site: cross-site`/`same-site` ได้ `403`; local `text/plain` POST ไป JSON route ได้ `415` ก่อน rate limit/scrypt; legitimate PC (WebView2 และ Rust healthcheck ที่ไม่มี `Origin`) ผ่าน `200`
     7. **Mode-Aware Forged-Header Matrix (H3-9):** ปลอม `CF-Connecting-IP` และเติม prefix ใน `X-Forwarded-For` ในครบทั้ง 4 โหมด (`tailscale-funnel`, `tailscale-serve`, `cloudflare-tunnel`, `off`) + non-loopback/LAN + XFF ขวาสุดผิดรูป → ทุกกรณีต้องถูกล็อก `429` (`Retry-After: 900`) ที่ครั้งที่ 5 และ `loopback-direct` บนคอมยังไม่ถูกล็อก
     8. **`POST /api/change-password` Rate Limit & Scrypt Semaphore (H3-10):** มือถือที่จับคู่แล้วส่ง `currentPassword` ผิด 5 ครั้งใน 10 นาที → หน่วงครั้งที่ 3–4 แล้วล็อก `429` (`Retry-After: 900`); ยิงพร้อมกัน 3 งานข้าม login/change-password → งานที่ 3 ได้ `429`
     9. **`POST /api/settings` Loopback-Only `server`, `desktop` & เส้นทางไฟล์ซันเดย์ (H3-11):** มือถือที่จับคู่แล้วส่ง `{ server: { port: 9999 } }`, `{ desktop: { autoStart: false } }`, `{ remoteAccess: ... }`, หรือเปลี่ยนค่า `optionsPath` / `sundayThresholdsPath` / `sundayLatestReadingPath` → ได้ **`403`** ทุกกรณีโดยไม่แก้ `settings.json`; ส่ง `{ coordinatorProvider }` / `{ globalBlocked }` หรือส่ง path ทั้งสามค่าเดิมเท่าเดิมพร้อม `{ coordinatorProvider }` ยังได้ `200`; direct loopback แก้ได้ทั้งหมด

### ชิ้นงาน W4: Frontend UI/UX v2 (Desktop + Mobile, ภาษาไทย), 4 Remote Modes, Pairing Modal & Offline QR
ทำตาม wireframe และข้อความไทยใน [06-ux-ui.md](./06-ux-ui.md) ทุกประการ:
1. `public/index.html` + `public/style.css`: ห้าม CDN/Google Fonts, system font stack, responsive ≥1024px & ≤700px (ปุ่ม ≥44px + safe-area)
2. `public/components/qr-svg.js`: สร้าง SVG QR Code แบบ Offline 100% ในเครื่อง รองรับ URL ยาว (รวม `https://<node>.<tailnet>.ts.net/#pair=XXXX-...`) — ห้ามเรียก API/CDN ภายนอก
3. `public/components/pairing-modal.js`: หน้าต่างแสดง QR จับคู่มือถือ + รหัสจับคู่ + ปุ่มคัดลอกรหัส + ปุ่มคัดลอกลิงก์จับคู่ + นับถอยหลัง 10 นาที + ปุ่มสร้างรหัสใหม่ / ยกเลิก
4. `public/components/settings-panel.js`:
   - ส่วนที่ 1: แหล่งข้อมูลซันเดย์ (`optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath`) & ค่ายผู้ประสาน — ช่อง path ทั้งสามแก้ไขได้เฉพาะบนคอมหลัก (`canManageRemoteAccess === true`) และแสดงเป็น `readonly` พร้อมคำอธิบายภาษาไทยเมื่อเปิดจากมือถือ/proxy
   - ส่วนที่ 2: **ช่องทางเข้าถึงระยะไกล (4 โหมด — แก้ได้เฉพาะบนคอมหลัก):**
     - การ์ด/ปุ่มเลือก: `Tailscale Funnel (ค่าเริ่มต้น)`, `Tailscale ส่วนตัว (Serve)`, `Cloudflare Tunnel (Named + Access)` *(แสดง disabled + ปุ่มดูคำแนะนำตั้งค่าเมื่อยังไม่พร้อม)*, `ปิด (เฉพาะคอมหลัก)`
     - ถ้าเปิดจากมือถือ (`!canManageRemoteAccess`): แสดงสถานะแบบอ่านอย่างเดียว + ข้อความ `"เปิด/ปิดหรือเปลี่ยนโหมดการเข้าถึงระยะไกลได้เฉพาะบนเครื่องคอมหลักเท่านั้น"`
     - แสดงลิงก์ + ปุ่มคัดลอก + SVG QR Code ของโหมดที่เปิดอยู่ และแสดงขั้นตอนล็อกอิน/เปิด Funnel ภาษาไทยเมื่อ Tailscale ยังไม่ล็อกอิน
   - ส่วนที่ 3: **การจับคู่มือถือ & อุปกรณ์ที่จับคู่แล้ว:**
     - ปุ่ม **`[+ จับคู่มือถือ]`** (แสดง/เปิดใช้งานเฉพาะเมื่อ `canManageRemoteAccess === true` บนคอมหลัก) เปิด `pairing-modal.js`
     - รายชื่ออุปกรณ์ที่จับคู่: ชื่ออุปกรณ์, เวลาใช้งานล่าสุด, ป้าย `(เครื่องนี้)` ถ้าตรงกับเครื่องปัจจุบัน, และปุ่ม **`[เพิกถอนสิทธิ์]`** แยกแต่ละเครื่อง (+ ปุ่มเพิกถอนทั้งหมดบนคอมหลัก)
   - ส่วนที่ 4–5: โปรแกรม Windows (เวอร์ชัน, autostart, `console-data`, อัปเดต) & ความปลอดภัย/สำรองข้อมูล (ช่องติ๊ก `"ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย"` ในหน้าเปลี่ยนรหัสผ่านแสดงเฉพาะบนคอมหลัก `isLoopbackDirect === true`; ปุ่ม `"ออกจากระบบทุกเซสชันรหัสผ่าน"` เรียก `POST /api/logout` ด้วย `{ allPasswordSessions: true }`)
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

---

## 3.7 แผนแก้งานความปลอดภัยรอบทบทวน (Security Hardening Delta — 2 ชิ้นงานแยกไฟล์ขาดจากกัน)

สำหรับรอบแก้ช่องโหว่จากการตรวจพิจารณา (`partB-review-r1`) แบ่งงานฝั่งออกแบบออกเป็น **2 ชิ้นงานที่แยกไฟล์ขาดจากกัน 100% (`S1 ∩ S2 = ∅`)** และสามารถทำขนานกันหรือ merge ลำดับใดก็ได้ (`S1 → S2` หรือ `S2 → S1`) โดย **ไม่รวม** 3 รายการที่คนทำแก้ไขเองโดยตรงอยู่แล้ว (ไม่ส่ง `passwordHash`/`passwordSalt` ใน backup export, H2-7 residual, เวอร์ชัน `2.0.0`):

| ชิ้นงาน | ขอบเขตงาน | ไฟล์ที่เป็นเจ้าของ (ห้ามแตะไฟล์อื่น) | เกณฑ์ตรวจรับที่ต้องผ่าน |
|---|---|---|---|
| **S1** *(W2 scope)* | รับ `listenPort?: number` จริงใน `getRemoteAccessStatus` / `applyRemoteAccessMode` และใช้ `http://127.0.0.1:<listenPort>` แทนการพึ่ง `settings.server.port` ตรงๆ | `src/adapters/remote-access.ts`, `src/adapters/adapters.test.ts` | `H2-9` (และคงผ่าน `H2-1`..`H2-8`) |
| **S2** *(W3 scope)* | (1) `isLoopbackDirect(req, listenPort)` + Gate 0–3 (`Host` allowlist, `Origin`, `Sec-Fetch-Site`, `Content-Type: application/json`) (2) `getClientKey(req, activeMode, listenPort)` ตามตารางโหมด × header + prune expired keys (3) Rate limit 5/10m→15m + shared `scrypt` semaphore บน `POST /api/change-password` (4) บังคับ `server` และ `desktop` เป็น PC-only (`403`) ใน `POST /api/settings` + ส่ง `ctx.listenPort` เข้า remote-access adapter | `src/rate-limit.ts`, `src/server-v2.ts`, `src/routes.ts`, `src/server-v2.test.ts` | `H3-3`, `H3-7`, `H3-8`, `H3-9`, `H3-10`, `H3-11` (และคงผ่าน `H3-1`..`H3-6`) |

### ขั้นตอนทำตามทีละข้อ (สำหรับโมเดลเล็ก/กลาง)
- **ชิ้นงาน S1:**
  1. ใน `src/adapters/remote-access.ts`: เพิ่มพารามิเตอร์ optional `listenPort?: number` ต่อท้าย `getRemoteAccessStatus(settings, cliRunner?, listenPort?)` และ `applyRemoteAccessMode(targetMode, settings, cliRunner?, listenPort?)`; ใช้ `const targetPort = (typeof listenPort === 'number' && Number.isInteger(listenPort) && listenPort >= 1 && listenPort <= 65535) ? listenPort : settings.server.port` ในทั้ง `status.port` และอาร์กิวเมนต์ `http://127.0.0.1:${targetPort}` ของ `tailscale funnel/serve --bg`
  2. ใน `src/adapters/adapters.test.ts`: เพิ่มเทสต์ `H2-9` (ตั้ง `settings.server.port = 9999`, ส่ง `listenPort = 3000` → ยืนยันว่าคำสั่ง CLI ชี้ไป `http://127.0.0.1:3000` และ `status.port === 3000`)
  3. ตรวจรัน: `npm.cmd run build; node --test dist/adapters/adapters.test.js`
- **ชิ้นงาน S2:**
  1. ใน `src/rate-limit.ts`: คงค่าคงที่ตามคำตัดสินเจ้าของ (`5` fails / `10` min → `15` min `900s`, delay `0/0/0/1000/3000`, global remote `15` / `10` min → `10` min) และเพิ่มการกวาดลบ (prune) คีย์ที่หมดอายุ (`lockedUntil <= nowMs` และ `failures.length === 0`) ใน `check` / `recordFailure`
  2. ใน `src/server-v2.ts`:
     - เพิ่ม `x-forwarded-host` ใน `PROXY_HEADERS`
     - Implement `isLoopbackAddress(address)`, `isAllowedLoopbackHost(host, listenPort)`, `expectedRequestOrigin(req, listenPort)`, `isLoopbackDirect(req, listenPort)`, `isJsonContentType(req)`, `normalizeClientIp(raw: string)`, `rightmostXffIp(req)`, และ `getClientKey(req, activeMode, listenPort): string` (คืนคีย์สตริงตรงๆ โดย `isRemote = !loopbackDirect` คำนวณใน `createServerV2`) ตาม Section 1.1.1 ข้อ 4 และ ข้อ 5.1 เป๊ะๆ
     - ดึง `listenPort` จริงจาก `(server.address() as AddressInfo)?.port` (fallback `options.listenPort ?? storePort`) และอ่าน `activeMode` แบบ fail-closed (`try { mode = store.getSettings().remoteAccess.mode } catch { mode = 'off' }`)
     - บังคับ Gate 0 (Host/DNS rebinding → `400`/`403`) → Static → Gate 1 (Origin/Sec-Fetch-Site → `403`) → Gate 2 (route match, `loopbackOnly` `403`, default-deny `401`) → Gate 3 (`Content-Type` → `415`) ก่อนเรียก handler / rate limiter / `scrypt`; แปลง `UnsupportedMediaTypeError` → `415` ใน `handleError`
  3. ใน `src/routes.ts`:
     - เพิ่ม `listenPort: number` ใน `ApiRouteContext` และส่ง `ctx.listenPort` เข้า `getRemoteAccessStatus` / `applyRemoteAccessMode`
     - `readJsonBody`: ตรวจ `isJsonContentType(req)` (โยน `UnsupportedMediaTypeError` → `415` หากไม่ใช่ `application/json`)
     - `POST /api/change-password`: หลังตรวจ PC-only `signOutAllDevices` (`403`), ให้ตรวจ `rateLimiter.check` → จอง shared `scrypt` semaphore (max 2, คืนใน `finally`) → เรียก `store.changePassword`; เมื่อ `INVALID_CURRENT_PASSWORD` เรียก `rateLimiter.recordFailure` (ล็อก → `429` + `Retry-After`, มิฉะนั้นหน่วง `delayMs` แล้ว `400`), เมื่อสำเร็จเรียก `rateLimiter.recordSuccess`
     - `POST /api/settings`: เมื่อ `!ctx.loopbackDirect` และ `body.remoteAccess !== undefined || body.server !== undefined || body.desktop !== undefined` หรือเปลี่ยนค่า `optionsPath` / `sundayThresholdsPath` / `sundayLatestReadingPath` → ตอบ **`403`** ทันที (ยอมรับเฉพาะการส่ง path ค่าเดิมเท่าเดิมกลับมาจากฟอร์มมือถือ)
  4. ใน `src/server-v2.test.ts`: เพิ่มเทสต์ครบตาม `H3-8`, `H3-9`, `H3-10`, `H3-11` และยืนยันว่า `H3-3` ตรวจ lockout `900s` (15 นาที)
  5. ตรวจรัน: `npm.cmd run build; node --test dist/server-v2.test.js`
