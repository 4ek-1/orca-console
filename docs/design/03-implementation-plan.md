# 3. ขั้นตอนการสร้างและการแบ่งงาน (Implementation Plan & Parallel Workstreams)

เอกสารนี้ออกแบบมาให้ละเอียด ชัดเจน และแยกขอบเขตไฟล์ขาดจากกัน เพื่อให้โมเดลขนาดเล็ก (**OpenCode `deepseek-v4.1-flash-low`**) ทำตามทีละขั้นได้โดยไม่ต้องเดา และสามารถแตกทำพร้อมกันใน **Swarm mode (≤ 5 ตัว)** โดยไม่แก้ไฟล์ชนกัน พร้อมผนวกมาตรการแก้ผลตรวจความปลอดภัยครบทุกข้อ (High / Medium / Low)

---

## 3.1 ลำดับงานหลังแบบผ่าน (Execution Sequence & Model Policy)

1. **คำตัดสินของเจ้าของทั้ง 9 ข้อครบแล้ว** ใน [07-owner-decisions.md](./07-owner-decisions.md) — เหลือเพียงให้เจ้าของรับทราบ/ยืนยันประเด็นเปลี่ยนวิธีเข้าจากมือถือใน Wi-Fi บ้านผ่าน Tailscale HTTPS
2. **เฟส 1 — งานติดตั้งเครื่องมือบน Windows (แผนกระบบ: มันเดย์ / Monday)**
   - **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5) — ทำตามรายการใน [05-monday-setup.md](./05-monday-setup.md)
   - **คนตรวจ:** Codex `gpt-6.2-sol` (`medium`) — รันคำสั่งตรวจยืนยันทุกข้อใน [05-monday-setup.md](./05-monday-setup.md)
3. **เฟส 2 — งานสร้างโปรแกรม Windows + อัปเกรดระบบ + ปิดช่องโหว่ความปลอดภัย (แผนกพัฒนา: ทิวส์เดย์ / Tuesday)**
   - **ขั้นที่ 0 (บังคับก่อนเริ่มแก้โค้ด):** ติด git tag `web-v1` ที่ `main` ปัจจุบัน (`e39f48e`)
   - **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5) — แบ่งทำพร้อมกัน **5 ชิ้นงาน** ตาม Section 3.3 (แต่ละชิ้นรันใน `git worktree` แยกผ่าน `orca orchestration worker-start --worktree new-child`)
   - **คนตรวจลงมือ (1:1 ต่อชิ้นงาน):** Antigravity `claude-opus-5-5-medium` (ยกระดับสูงสุด `high`, สำรอง Codex `gpt-6.2-sol` `medium`) — ตรวจลงมือตามส่วน A ของ [04-acceptance-criteria.md](./04-acceptance-criteria.md) ทันทีที่แต่ละชิ้นส่ง `worker_done`
   - **รวมชิ้นงาน (Integration Merge):** หัวหน้าแผนกพัฒนา (Tuesday) merge branch ของทั้ง 5 ชิ้นเข้า branch พัฒนาตามลำดับ `W1 → W2 → W3 → W4 → W5` แล้วปิดงานเชื่อมสายไฟ + สร้าง `LICENSE` (MIT) + อัปเดต `.gitignore`/`README.md`/`package.json` + รันเทสต์รวม + สแกนความลับ/ข้อมูลส่วนตัว
   - **คนตรวจพิจารณา (ตัวเดียวตอนท้าย):** Claude Opus 5.5 `high` (สำรอง Antigravity `gemini-4-neon-high`) — ตรวจภาพรวมแบบ/โค้ด/ความปลอดภัยตามส่วน B ของ [04-acceptance-criteria.md](./04-acceptance-criteria.md)
4. **ก่อนเปลี่ยน repo เป็น Public และปล่อย Release แรก:** ยืนยันผลตรวจความปลอดภัยซ้ำทุก ref (ไม่มีข้อมูลส่วนตัว/path จริง), เซ็น artifact ด้วย Minisign private key นอก repo, และทดสอบว่าตัวอัปเดตปฏิเสธไฟล์ที่ถูกดัดแปลงหรือมีลายเซ็นผิด

---

## 3.2 ขั้นที่ 0: ติด Tag `web-v1` และรักษาหน้าเว็บเดิม (ทำก่อนเริ่มทุกชิ้นงาน)

> **ห้ามข้ามขั้นนี้เด็ดขาด** เพื่อให้สามารถย้อนกลับไปรุ่นหน้าเว็บเดิมที่ใช้งานได้จริงได้ตลอดเวลา

```powershell
# 1. ตรวจสอบว่าอยู่บน main ที่ commit e39f48e และไม่มีไฟล์ค้าง
git checkout main
git status
git rev-parse --short HEAD   # ต้องได้ e39f48e

# 2. ติด annotated tag web-v1
git tag -a web-v1 -m "Orca Console web v1 baseline before Windows app upgrade"

# 3. ยืนยัน tag และทดสอบรุ่นเดิมยังผ่าน
git tag -l -n1 web-v1
npm.cmd test
```
*หมายเหตุ: ยังไม่ต้อง `git push --tags` จนกว่าเจ้าของจะสั่งอนุญาต push*

**กฎคงรุ่นหน้าเว็บเดิม:**
- คำสั่ง `npm start` (หรือ `npm.cmd start`) และ `npm test` (หรือ `npm.cmd test`) ต้องยังคงรันเซิร์ฟเวอร์หน้าเว็บได้ปกติโดยไม่ต้องเปิด Tauri (โดยค่าเริ่มต้นของรุ่นใหม่ฟังที่ `127.0.0.1:3000` เพื่อความปลอดภัย)
- เทสต์เดิมทั้งหมดใน `src/app.test.ts` ต้องยังคงผ่าน (ห้ามลบหรือลดทอนความเข้มงวดของเทสต์เดิม)

---

## 3.3 ตารางแบ่ง 5 ชิ้นงานอิสระ (Non-overlapping File Ownership)

คงจำนวน **5 ชิ้นงาน** เพื่อไม่เกินโควตา Swarm (≤ 5) และแต่ละชิ้นงานมี **เจ้าของไฟล์ชัดเจน ไม่ทับซ้อนกันแม้แต่ไฟล์เดียว** (ไฟล์กลางที่ต้องแก้ร่วม เช่น `package.json`, `tsconfig.json`, `.gitignore`, `LICENSE`, `README.md`, `src/app.ts`, `src/server.ts` ถูกรวมไว้ใน **ขั้นตอน Integration** หลัง merge ทั้ง 5 ชิ้น เพื่อกัน merge conflict 100%)

| ชิ้นงาน | ชื่อโมดูล | ไฟล์ที่เป็นเจ้าของ (สร้าง/แก้ได้เฉพาะไฟล์นี้) | ครอบคลุมความปลอดภัย & คำตัดสิน |
|---|---|---|---|
| **W1** | Core Schema v2, Store, Migration, Policy, Path Guard & Async Crypto | `src/types.ts`, `src/migration.ts`, `src/policy.ts`, `src/store.ts`, `src/store.test.ts` | `bindHost: "127.0.0.1"`, `validateAllowedReadPath` (ห้าม UNC/device/symlink escape), fail-closed เมื่อ `settings.json` เสียหาย, atomic first-time setup, async `scrypt` + password `8..128`, blocked ส่วนกลาง+เฉพาะแผนก, Swarm quota guard 30% (0=ปิด) |
| **W2** | Orca CLI Adapters, Dynamic Departments, Quota & Auto-pick | `src/adapters/orca-cli.ts`, `src/adapters/departments.ts`, `src/adapters/quota.ts`, `src/adapters/autopick.ts`, `src/adapters/adapters.test.ts` | `execFile` เท่านั้น, ตรวจ path ผ่าน allowed-root guard ก่อนอ่านไฟล์ซันเดย์, ดึง Tailscale Serve HTTPS URL, ชื่อ Auto-pick (จัดลำดับอัตโนมัติตามโควตา) |
| **W3** | HTTP Server v2, Security Middleware, Routes & Persistent Auth | `src/routes.ts`, `src/server-v2.ts`, `src/server-v2.test.ts` | Default `HOST=127.0.0.1`, `Secure`/`HttpOnly`/`SameSite=Strict` + trusted loopback proxy check, loopback-only non-proxied `/api/setup` (`403`/`409`/`503`), streaming body limit (`16 KB` auth / `1 MB` data → `413`), pre-hash rate limit + async scrypt semaphore max 2 (`429`), canonical `realpathSync` static files |
| **W4** | Frontend UI/UX v2 (Desktop + Mobile, ภาษาไทย) + Offline QR Code | `public/index.html`, `public/style.css`, `public/app.js`, `public/components/choice-list.js`, `public/components/department-card.js`, `public/components/blocked-panel.js`, `public/components/departments-panel.js`, `public/components/settings-panel.js`, `public/components/quota-strip.js`, `public/components/qr-svg.js` | ปุ่มคัดลอก + Offline SVG QR Code (ไม่ใช้ CDN, ไม่ส่งข้อมูลออก), ถอด Google Fonts `@import`, ป้าย `Auto-pick (จัดลำดับอัตโนมัติตามโควตา)`, รายการห้ามใช้ส่วนกลาง+เฉพาะแผนก, Swarm guard 30% (0=ปิด), จำล็อกอิน 30 วัน, หน้าแจ้งเตือน Fail-closed/403 |
| **W5** | Windows Tauri v2 Shell (Node Check Dialog, Tray, Autostart, Updater) + Android Scaffold | `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/tray.rs`, `src-tauri/src/server_manager.rs`, `src-tauri/icons/*`, `android/README.md` | `HOST=127.0.0.1`, `DATA_DIR=%USERPROFILE%\.orca\console-data`, ตรวจ Node >= 22 + แสดงหน้าต่างข้อความไทยพร้อมลิงก์ติดตั้งถ้าไม่พบ (ห้ามปิดเงียบ), Public GitHub Releases `4ek-1/orca-console` + Minisign pubkey, `android/README.md` ผ่าน Tailscale HTTPS |

> **ทำไม W3 ถึงสร้างเป็น `src/server-v2.ts` แทนการแก้ `src/server.ts` ตรงๆ?**
> เพื่อให้เทสต์เดิม `src/app.test.ts` ยังรันผ่านระหว่างทำชิ้นงาน และใน **ขั้น Integration** ค่อยสลับ `src/server.ts` กับ `src/app.ts` ให้เชื่อมเข้ากับ W1+W2+W3 อย่างสะอาดในครั้งเดียว

---

## 3.4 สัญญา Interface ระหว่างชิ้นงาน (Interface Contracts)

ทุกชิ้นงานต้องยึดชื่อ type, ชื่อฟังก์ชัน และ JSON format ต่อไปนี้เป๊ะๆ ห้ามเปลี่ยนชื่อเองโดยพลการ

### 3.4.1 สัญญาของ W1 (`src/types.ts`, `src/store.ts`, `src/policy.ts`)
```ts
// ค่าคงที่สำคัญ
export const MAX_BACKUPS = 10;          // หลัก 1 + สำรองสูงสุด 10 = รวมสูงสุด 11 รายการ
export const DEFAULT_SLOTS = 3;         // UI แสดงเริ่มต้น หลัก 1 + สำรอง 2
export const SWARM_MIN = 2;
export const SWARM_DEFAULT = 3;
export const SWARM_MAX = 5;
export const SWARM_QUOTA_GUARD_DEFAULT = 30; // 0..90 (0 = ปิด)
export const PASSWORD_MIN_LEN = 8;
export const PASSWORD_MAX_LEN = 128;
export const SESSION_WEB_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_BIND_HOST = '127.0.0.1';

export class SettingsCorruptError extends Error {
  readonly code = 'SETTINGS_CORRUPT';
}

export class SetupConflictError extends Error {
  readonly code = 'SETUP_ALREADY_COMPLETED';
}

export interface Choice {
  provider: string;
  agent: string;
  model: string;
  effort: string;          // "" เมื่อโมเดลไม่มี efforts
  resolvedSlug?: string;   // เติมตอนเขียน active-profile.json
}

export interface BlockedRule {
  id: string;
  provider: string;        // เช่น "codex"
  model: string;           // "*" หรือ model id
  effort: string;          // "*" หรือชื่อ effort
  reason?: string;
}

export interface EscalationConfig {
  enabled: boolean;                           // default: true
  failThreshold: number;                      // default: 2 (1..10)
  strategy: 'increase_effort' | 'fallback_list'; // default: 'increase_effort'
  maxEffort: string;                          // default: 'high'
  escalationWorkers: Choice[];                // หลัก 1 + สำรองสูงสุด 10
  returnToDesignOnFailure: boolean;           // default: true
}

export interface SwarmConfig {
  enabled: boolean;                           // default: false
  maxWorkers: number;                         // default: 3 (2..5)
  reviewerRatio: '1:1';                       // คงที่
  quotaGuardMinRemainingPercent: number;      // default: 30 (0..90; 0 = ปิด)
}

export interface AutoPickConfig {
  enabled: boolean;                           // default: false
}

export interface DepartmentProfile {
  workers: Choice[];
  reviewersEnabled: boolean;                  // default: false
  reviewers: Choice[];
  escalation: EscalationConfig;
  coordinatorFallback: boolean;               // default: false
  swarm: SwarmConfig;
  autoPick: AutoPickConfig;
  blocked: BlockedRule[];                     // รายการห้ามใช้เฉพาะแผนก
}

export interface Profile {
  schemaVersion: 2;
  id: string;
  name: string;
  savedAt?: string;
  blocked: BlockedRule[];                     // คงไว้ [] เพื่อความเข้ากันได้
  departments: Record<string, DepartmentProfile>;
}

export interface Settings {
  schemaVersion: 2;
  optionsPath: string;
  sundayThresholdsPath: string;
  sundayLatestReadingPath: string;
  coordinatorProvider: string;
  passwordHash?: string;
  passwordSalt?: string;
  server: { port: number; bindHost: string; tailscaleUrl: string };
  desktop: { autoStart: boolean; minimizeToTray: boolean; autoCheckUpdates: boolean };
  globalBlocked: BlockedRule[];               // รายการห้ามใช้ส่วนกลาง
}
```
ฟังก์ชันหลักที่ W1 ต้อง export:
- `migrateProfile(raw: any): Profile` และ `migrateSettings(raw: any): Settings`
- `defaultDepartmentProfile(): DepartmentProfile` และ `defaultProfile(name: string, deptKeys: string[]): Profile`
- `getAllowedReadRoots(dataDir: string): string[]` (คืน `[path.join(os.homedir(), '.orca'), dataDir]` + ค่าจาก env `ORCA_CONSOLE_ALLOWED_READ_ROOTS` ถ้ามี)
- `validateAllowedReadPath(inputPath: string, allowedRoots: string[], opts?: { mustExist?: boolean }): string`
  - **กฎบังคับ:** ปฏิเสธ null byte, UNC path (`\\...`, `//...`), Windows device path (`\\?\...`, `\\.\...`), นามสกุลที่ไม่ใช่ `.json`, และตรวจ `fs.realpathSync` ให้แน่ใจว่าไฟล์จริง (หรือ parent directory เมื่อไฟล์ยังไม่เกิด) อยู่ภายใน `allowedRoots` (case-insensitive บน Windows พร้อม trailing separator เพื่อกัน prefix collision เช่น `\.orca-evil`)
- `hashPasswordAsync(password: string, saltHex?: string): Promise<{ hash: string; salt: string }>` (ใช้ `crypto.scrypt` แบบ async + ตรวจความยาว `8..128`)
- `verifyPasswordAsync(password: string, hashHex: string, saltHex: string): Promise<boolean>` (ใช้ `crypto.scrypt` แบบ async + `crypto.timingSafeEqual`)
- `isBlocked(choice: Choice, rules: BlockedRule[]): BlockedRule | null`
- `validateProfile(profile: Profile): void` (โยน Error ภาษาไทยถ้าซ้ำ, เกิน 11 รายการ, `failThreshold` นอก `1..10`, `swarm.maxWorkers` นอก `2..5`, `quotaGuardMinRemainingPercent` นอก `0..90`)
- `evaluateWarnings(profile: Profile, settings: Settings, options: any, departmentList: DepartmentMeta[]): WarningItem[]`
- `Store` methods: `init()`, `getSettings()` (โยน `SettingsCorruptError` เมื่อไฟล์มีอยู่แต่อ่าน/parse ไม่ได้ — **ห้าม fallback เป็นไร้รหัส**), `hasCorruptSettings()`, `setupPasswordAtomic(password)` (ใช้ mutex + lockfile `wx`, โยน `SetupConflictError` ถ้ามีรหัสแล้ว, โยน `SettingsCorruptError` ถ้า settings เสีย), `saveSettings()` (ตรวจ path ทุกฟิลด์ด้วย `validateAllowedReadPath` ก่อนบันทึก), `options()` (ตรวจ path ด้วย `validateAllowedReadPath` + คืนเฉพาะ `{ optionsByProvider, departments }`), `listProfiles()`, `saveProfile()`, `deleteProfile()`, `activeProfile()`, `setActive(profile, meta)`, `createSession(rememberMe, clientType, label)`, `verifySession(rawToken)`, `revokeSession(rawToken)`, `revokeAllSessions()`, `exportBackup()`, `importBackup(payload)`

### 3.4.2 สัญญาของ W2 (`src/adapters/*`)
```ts
export interface DepartmentMeta {
  key: string;
  label: string;
  botId: string | null;
  botName: string | null;
  specialty?: string;
  isCoordinator?: boolean;
  source: 'orca-bot' | 'options-file' | 'custom';
  hidden: boolean;
  order: number;
}

export interface QuotaUnitSnapshot {
  provider: string;        // 'claude' | 'codex' | 'opencodeGo' | 'antigravity'
  pool: string | null;     // null หรือ 'flash' | 'argon'
  status: 'ready' | 'high' | 'wait' | 'unreadable';
  critical: boolean;
  fiveHour: { usedPercent: number; resetsAt: number | null; windowMinutes: number } | null;
  weekly: { usedPercent: number; resetsAt: number | null; windowMinutes: number } | null;
}

export interface QuotaSnapshot {
  source: 'sunday-file' | 'orca-cli' | 'unavailable';
  fetchedAt: string;
  stale: boolean;
  error?: string;
  units: QuotaUnitSnapshot[];
}

export interface NetworkInfo {
  bindHost: string;
  port: number;
  tailscaleAvailable: boolean;
  tailscaleServeUrl: string | null; // เช่น "https://<machine>.<tailnet>.ts.net"
  tailscaleNote?: string;
}

export interface AutoPickResult {
  ordered: Choice[];
  changed: boolean;
  reasons: string[];       // ข้อความภาษาไทยอธิบายเหตุผลการสลับ
}
```
ฟังก์ชันหลักที่ W2 ต้อง export:
- `syncDepartments(dataDir: string, optionsDepts: Record<string, any>, cliRunner?): Promise<DepartmentMeta[]>`
- `saveDepartmentsConfig(dataDir: string, patch): Promise<DepartmentMeta[]>`
- `getQuotaSnapshot(settings: Settings, options?: { forceRefresh?: boolean; cliRunner?; allowedRoots?: string[]; pathValidator?: (p: string) => string }): Promise<QuotaSnapshot>`
- `detectNetworkInfo(settings: Settings, cliRunner?): Promise<NetworkInfo>`
- `reorderByQuota(choices: Choice[], quota: QuotaSnapshot, opts: { coordinatorProvider: string; blockedRules: BlockedRule[]; thresholds?: any }): AutoPickResult`

### 3.4.3 สัญญา REST API ของ W3 ↔ W4

ทุก API ยกเว้น `/api/health`, `/api/auth-state`, `/api/setup`, `/api/login` ต้องผ่านการยืนยันตัวตน (Cookie `orca_session` หรือ Header `Authorization: Bearer <token>`)

| Method & Path | Request Body / Query | Response JSON (200) | หมายเหตุ & ความปลอดภัย |
|---|---|---|---|
| `GET /api/health` | - | `{ ok: true, version, mode, port, bindHost }` | ไม่ต้องล็อกอิน (Tauri และ Android ใช้ตรวจ) |
| `GET /api/auth-state` | - | `{ needsSetup, authenticated, expiresAt?, settingsError?, isLoopbackDirect? }` | ถ้า `settings.json` เสียหาย → `needsSetup: false, settingsError: true` (Fail-closed) |
| `POST /api/setup` | `{ password }` (body ≤ 16 KB) | `{ ok: true, token?, expiresAt }` | **Loopback ตรงเท่านั้น** (ปฏิเสธ proxy headers ด้วย `403`), **Atomic** (ซ้ำตอบ `409`), settings เสียตอบ `503` |
| `POST /api/login` | `{ password, rememberMe?: boolean, clientType?: string }` (body ≤ 16 KB) | `{ ok: true, token?, expiresAt }` | ตรวจ rate limit + scrypt semaphore (max 2) **ก่อน** hash (`429`), async `scrypt`, `rememberMe=true` → 30 วัน, settings เสียตอบ `503` |
| `POST /api/logout` | `{ allDevices?: boolean }` | `{ ok: true }` | ลบ session ปัจจุบันหรือทั้งหมด + ล้าง cookie |
| `POST /api/change-password` | `{ currentPassword, newPassword }` | `{ ok: true }` | async `scrypt` + ล้าง session เครื่องอื่น |
| `GET /api/state` | - | `{ settings, profiles, active, options, optionsError, departments, warnings, quota, networkInfo }` | โหลดสถานะเริ่มต้นทั้งหมดในครั้งเดียว |
| `POST /api/profiles/new` | `{ name }` | `{ profile }` | สร้างโปรไฟล์เปล่าตาม schema v2 |
| `POST /api/profiles` | `Profile` | `{ profile, activeUpdated: boolean }` | บันทึกโปรไฟล์ (ถ้าเป็นตัวที่ active อยู่ อัปเดต `active-profile.json` ด้วย) |
| `DELETE /api/profiles/:id` | - | `{ ok: true }` | ลบโปรไฟล์ |
| `POST /api/active` | `{ id }` | `{ ok: true, active }` | ตั้งเป็นโปรไฟล์ใช้งาน + เขียน `active-profile.json` |
| `POST /api/warnings` | `Profile` | `{ warnings: WarningItem[] }` | คำนวณคำเตือนสด |
| `POST /api/settings` | `Partial<Settings>` | `{ ok: true, settings }` | ตรวจ path ด้วย `validateAllowedReadPath` (ปฏิเสธ UNC/นอกขอบเขตด้วย `400`) + ซิงก์ `active-profile.json` |
| `GET /api/departments` | `?refresh=1` | `{ departments: DepartmentMeta[], syncedAt }` | ดึง/รีเฟรชรายชื่อแผนกจาก `orca bot list` |
| `POST /api/departments/config` | `{ hiddenKeys?, overrides?, customDepartments? }` | `{ departments: DepartmentMeta[] }` | ซ่อน/แสดง/เปลี่ยนชื่อ/เพิ่มแผนกเอง |
| `GET /api/quota` | `?refresh=1` | `QuotaSnapshot` | ดูโควตาปัจจุบัน |
| `POST /api/autopick/preview` | `{ deptKey, listType, choices, blocked }` | `AutoPickResult` | ดูตัวอย่างลำดับที่ Auto-pick (จัดลำดับอัตโนมัติตามโควตา) เลือกตอนนี้ |
| `GET /api/backup/export` | - | JSON backup payload | ส่งออก settings (ไม่รวม sessions) + profiles + departments-config |
| `POST /api/backup/import` | JSON backup payload | `{ ok: true, restoredCount }` | นำเข้าข้อมูลสำรอง (ตรวจ allowed paths + สำรองของเก่าก่อนทับเสมอ) |

### 3.4.4 สัญญาของ W5 (Tauri v2 Shell) ↔ Node Backend
- ก่อน spawn Backend: Tauri ตรวจหา `node.exe` ใน `PATH` แล้วรัน `node -v` (ด้วย `CREATE_NO_WINDOW`) ตรวจว่าเวอร์ชันหลัก `>= 22`:
  - หากไม่พบ `node.exe` หรือเวอร์ชัน `< 22`: แสดง Native Windows MessageBox / Dialog ภาษาไทย (ใช้ `tauri-plugin-dialog` หรือ Win32 `MessageBoxW`) ข้อความระบุว่า **"ไม่พบ Node.js หรือเวอร์ชันต่ำกว่าที่กำหนด (ต้องใช้ Node.js 22 LTS ขึ้นไป) กรุณาติดตั้งจาก https://nodejs.org/ แล้วเปิดโปรแกรมใหม่อีกครั้ง"** แล้วค่อยปิดเมื่อผู้ใช้กดตกลง (**ห้ามปิดเงียบ**)
- Tauri ส่ง environment variables ตอน spawn Node backend:
  - `PORT=<port จาก settings.json หรือ 3000>`
  - `HOST=127.0.0.1` *(ค่าเริ่มต้นที่ปลอดภัย ห้ามส่ง `0.0.0.0`)*
  - `DATA_DIR=%USERPROFILE%\.orca\console-data` *(ขยาย `%USERPROFILE%` เป็น path จริงตอนรัน; เคารพ `ORCA_CONSOLE_DATA_DIR` / `DATA_DIR` ถ้ามีตั้งไว้ก่อน)*
  - `ORCA_CONSOLE_MODE=desktop`
- Tauri รอตรวจ `GET http://127.0.0.1:<port>/api/health` ทุก 200ms (timeout 10 วิ) เมื่อตอบ `{ ok: true }` จึงให้ WebView2 โหลด `http://127.0.0.1:<port>` (หากเปิดไม่ขึ้นให้แสดง Dialog ภาษาไทยพร้อมสาเหตุ ไม่ปิดเงียบ)
- เมื่อออกจากโปรแกรมผ่านเมนู Tray: Tauri ส่งสัญญาณปิด child process (`kill` / graceful shutdown) เพื่อไม่ให้ `node.exe` ค้างเป็น orphan process

---

## 3.5 ขั้นตอนละเอียดรายชิ้นงาน (สำหรับโมเดลเล็กทำตามทีละข้อ)

### ชิ้นงาน W1: Core Schema v2, Store, Migration, Policy, Path Guard & Async Crypto
1. สร้าง `src/types.ts` ตามสัญญา Section 3.4.1 ทุกตัวอักษร (`DEFAULT_BIND_HOST = '127.0.0.1'`, `SettingsCorruptError`, `SetupConflictError`, `PASSWORD_MIN_LEN = 8`, `PASSWORD_MAX_LEN = 128`, `SWARM_QUOTA_GUARD_DEFAULT = 30`)
2. สร้าง `src/migration.ts`:
   - `migrateProfile(raw)`: เติม `schemaVersion: 2`, `blocked: []`, และทุกแผนกเติม `escalation`, `coordinatorFallback`, `swarm` (`quotaGuardMinRemainingPercent: 30`), `autoPick`, `blocked: []` โดย **ไม่ทำลาย** `workers`/`reviewersEnabled`/`reviewers` เดิม
   - `migrateSettings(raw)`: เติม default ของ `sundayThresholdsPath`, `sundayLatestReadingPath`, `server` (`bindHost: '127.0.0.1'`, `port: 3000`, `tailscaleUrl: ''`), `desktop`, `globalBlocked` (หากค่าเดิมไม่มี `bindHost` หรือมาจาก v1 ให้ใช้ `'127.0.0.1'`)
3. สร้าง `src/policy.ts`:
   - `getAllowedReadRoots(dataDir)` และ `validateAllowedReadPath(inputPath, allowedRoots, opts)`:
     1. ตรวจ `typeof inputPath === 'string'`, ห้ามว่าง, ห้าม `\0`
     2. **ปฏิเสธทันที** ถ้าขึ้นต้นด้วย `\\` หรือ `//` (กัน UNC `\\server\share` และ device paths `\\?\...`, `\\.\...` ก่อนแตะ filesystem)
     3. บังคับนามสกุลลงท้าย `.json` (case-insensitive)
     4. `path.resolve(inputPath)` แล้วคลี่ `fs.realpathSync` (ถ้าไฟล์ยังไม่เกิดแต่ `mustExist` เป็น `false` ให้คลี่ `realpathSync` ของ parent directory ที่ใกล้ที่สุด)
     5. เทียบกับ `realpathSync` ของแต่ละ root ใน `allowedRoots` (บน Windows เทียบแบบ lowercase + ต่อท้าย `path.sep`) ถ้าอยู่นอกทุก root ให้โยน Error ภาษาไทย (`"ไม่อนุญาตให้อ่านไฟล์นอกโฟลเดอร์ที่กำหนด"`)
   - `sanitizeOptionsPayload(raw)`: ตรวจโครงสร้างแล้วคัดเฉพาะ `optionsByProvider` (label, agentIds, models) และ `departments` (label, bot, selected, notes) เท่านั้น ไม่คืนฟิลด์แปลกปลอม
   - `duplicateChoice(items)`, `isBlocked(choice, rules)`, `resolveModelSlug(choice, options)`, `validateProfile(profile)` (เพิ่มตรวจ `quotaGuardMinRemainingPercent` เป็นจำนวนเต็ม `0..90`), `evaluateWarnings(...)` (ตรวจทั้ง `globalBlocked`, `profile.blocked`, `dept.blocked`, และ Swarm ที่ปิดคนตรวจ)
4. สร้าง `src/store.ts`:
   - ใช้ **`crypto.scrypt` แบบ async** (`hashPasswordAsync`, `verifyPasswordAsync` ด้วย `util.promisify` + `crypto.timingSafeEqual`) และตรวจความยาวรหัสผ่าน `8..128` ตัวอักษร
   - **Fail-closed `getSettings()` / `init()`:**
     - แยก `ENOENT` (ยังไม่มีไฟล์ `settings.json` → สร้าง default ในหน่วยความจำ, `needsSetup: true`) ออกจาก Error อื่นทุกชนิด (JSON พัง, ไม่มีสิทธิ์อ่าน, root ไม่ใช่ object) → ตั้งธง `settingsCorrupt = true` และโยน `SettingsCorruptError` **ห้าม** คืนค่า default ที่ไม่มี `passwordHash` และ **ห้าม** เขียนทับ `settings.json` เดิม
   - **Atomic `setupPasswordAtomic(password)`:**
     - ใช้ in-process promise mutex + สร้าง lockfile `setup.lock` ด้วย flag `'wx'` (ลบใน `finally`)
     - อ่านสถานะล่าสุดจากดิสก์ใน critical section: ถ้า `settingsCorrupt` โยน `SettingsCorruptError`; ถ้ามี `passwordHash` แล้วโยน `SetupConflictError`; จากนั้นคำนวณ `hashPasswordAsync` แล้ว `atomicWrite` ลง `settings.json`
   - `saveSettings(patch)` และ `options()`: ตรวจ `optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath` ด้วย `validateAllowedReadPath` เสมอ (คืนผลผ่าน `sanitizeOptionsPayload`)
   - Persistent sessions ลง `sessions.json` (เก็บเฉพาะ `sha256(token)`), `setActive` เขียน `active-profile.json` แบบ atomic, `exportBackup()` / `importBackup()`
5. สร้าง `src/store.test.ts` ทดสอบครบทุกข้อด้วย `node:test` บน temp dir:
   - Migration v1→v2 + backup, 11 vs 12 ตัว + ห้ามซ้ำ, bounds ของ escalation/swarm/quotaGuard (0..90), `active-profile.json`, persistent session 30 วัน, คำเตือน 5 กรณี
   - **Security tests:** `settings.json` เสียหายต้อง Fail-closed (โยน `SettingsCorruptError` และไม่เขียนทับไฟล์), `setupPasswordAtomic` เรียกพร้อมกัน 2 ตัวต้องสำเร็จ 1 และอีกตัวได้ `SetupConflictError`, `validateAllowedReadPath` ปฏิเสธ UNC (`\\192.168.1.x\share\a.json`), device path (`\\?\C:\a.json`), path นอก allowed root, และ symlink ออกนอก root, `hashPasswordAsync`/`verifyPasswordAsync` ทำงานแบบ async และปฏิเสธรหัส `<8` หรือ `>128` ตัว

### ชิ้นงาน W2: Orca CLI Adapters, Dynamic Departments, Quota & Auto-pick
1. สร้าง `src/adapters/orca-cli.ts`:
   - ใช้ `execFile('orca', args, { timeout: 10000, windowsHide: true })` และ `execFile('tailscale', args, { timeout: 5000, windowsHide: true })` เท่านั้น (ห้ามใช้ shell string concatenation)
   - `fetchOrcaBots(cliRunner?)` → `orca bot list --json`
   - `fetchOrcaAccounts(cliRunner?)` → `orca account list --json`
   - `detectNetworkInfo(settings, cliRunner?)`: รัน `tailscale serve status --json` (หรือ fallback `tailscale status --json`) แบบ read-only เพื่อดึง URL `https://<machine>.<tailnet>.ts.net` (ถ้าตั้ง `settings.server.tailscaleUrl` ไว้เองให้ใช้ค่านั้นเป็นลำดับแรก; ถ้าไม่พบ `tailscale` คืน `tailscaleAvailable: false` พร้อมคำแนะนำสั้นๆ โดยไม่ error)
2. สร้าง `src/adapters/departments.ts`:
   - อ่าน/เขียน `departments-config.json` (atomic write) รวมรายชื่อจาก `fetchOrcaBots()` + `options.departments` + `customDepartments` + `overrides` + `hiddenKeys` (fallback `discoveredBotsCache` เมื่อ CLI ล้มเหลว)
3. สร้าง `src/adapters/quota.ts`:
   - **ตรวจ path ก่อนอ่านไฟล์ซันเดย์:** ตรวจ `settings.sundayLatestReadingPath` และ `settings.sundayThresholdsPath` ผ่าน `pathValidator` (ซึ่งผูกกับ `validateAllowedReadPath` — ห้าม UNC/นอก allowed roots; ถ้าไม่ผ่านให้บันทึก `error` ภาษาไทยแล้วไม่แตะไฟล์นั้น)
   - อ่าน `latest.json` ตรวจอายุเทียบ `maxCacheAgeMinutes` (15 นาที) แยก Antigravity 2 pools (`flash`, `argon`) ถ้าไฟล์เก่า/หาย fallback ไป `fetchOrcaAccounts()` พร้อม cache 60 วิ และใช้กฎ `0%` ที่ไม่มี `resetsAt` → `unreadable`
4. สร้าง `src/adapters/autopick.ts`:
   - implement สูตร **Auto-pick (จัดลำดับอัตโนมัติตามโควตา)** ตาม Section 1.4.2 แบบ pure function เคารพทั้ง `globalBlocked` และ `dept.blocked`, ไม่ดันค่ายผู้ประสานแซงค่ายอื่นที่พร้อมใช้, และไม่เลือกโมเดลนอกรายการ
5. สร้าง `src/adapters/adapters.test.ts`:
   - ทดสอบบอทใหม่ขึ้นเอง, ซ่อน/เพิ่มแผนก, Antigravity 2 pools + `0%` ไร้ `resetsAt`, fallback CLI + cache 60 วิ, ปฏิเสธ UNC/นอก allowed root ใน `quota.ts`, `detectNetworkInfo` ดึง Tailscale HTTPS URL, และ Auto-pick ไม่แซงค่ายผู้ประสาน + เคารพ blocked ส่วนกลางและเฉพาะแผนก

### ชิ้นงาน W3: HTTP Server v2, Security Middleware, Routes & Persistent Auth
1. สร้าง `src/routes.ts`: implement route handlers ทั้งหมดตามตาราง Section 3.4.3 รับ `{ store, adapters, security }` ผ่าน dependency injection
2. สร้าง `src/server-v2.ts`:
   - **Default host = `'127.0.0.1'`** (อ่านจาก `options.host ?? process.env.HOST ?? settings.server.bindHost ?? '127.0.0.1'`)
   - **Streaming Body Limit (ก่อน parse JSON):**
     - `readJsonBody(req, maxBytes)`: นับไบต์จากแต่ละ `chunk.length` ระหว่างรับข้อมูลทันที — Auth routes (`/api/login`, `/api/setup`, `/api/change-password`) จำกัด **`16 * 1024` (16 KB)**, route อื่นจำกัด **`1024 * 1024` (1 MB)** — ทันทีที่เกินให้ `req.destroy()` / หยุดอ่านและตอบ **`413 Payload Too Large`**
   - **Pre-hash Rate Limit + Async Scrypt Concurrency Semaphore:**
     - ตรวจ rate limit ราย IP (ผิด 5 ครั้ง ล็อก 1 นาที) **ก่อน** เรียก `verifyPasswordAsync` / `setupPasswordAtomic`
     - สร้าง semaphore `maxConcurrentHashes = 2` ครอบการเรียก `scrypt` ทั้งหมด — ถ้ามีคำขอ hash พร้อมกันเกิน 2 ให้ตอบ **`429 Too Many Requests`** ทันทีโดยไม่ต่อคิวกิน CPU
   - **Loopback-only Non-proxied First-time Setup (`POST /api/setup`):**
     - ฟังก์ชัน `isLoopbackAddress(addr)` ตรวจ `127.0.0.1`, `::1`, `::ffff:127.0.0.1`
     - ฟังก์ชัน `hasProxyHeaders(req)` ตรวจ `x-forwarded-for`, `x-forwarded-proto`, `forwarded`, `tailscale-user-login`
     - `POST /api/setup` ต้องผ่าน `isLoopbackAddress(req.socket.remoteAddress) && !hasProxyHeaders(req)` เท่านั้น ไม่งั้นตอบ **`403 Forbidden`** (`"การตั้งรหัสผ่านครั้งแรกทำได้เฉพาะบนเครื่องคอมหลักเท่านั้น"`)
     - เรียก `store.setupPasswordAtomic(password)`: ถ้าได้ `SetupConflictError` ตอบ **`409 Conflict`**, ถ้าได้ `SettingsCorruptError` ตอบ **`503 Service Unavailable`**
   - **Fail-closed Handling:**
     - เมื่อ `store.hasCorruptSettings()` หรือได้รับ `SettingsCorruptError`: `GET /api/auth-state` คืน `{ needsSetup: false, authenticated: false, settingsError: true }` และ `/api/setup`, `/api/login` คืน **`503`** พร้อมข้อความภาษาไทยให้กู้คืนไฟล์บนเครื่อง
   - **Trusted Proxy & Cookie Policy:**
     - Cookie `orca_session` ตั้ง **`HttpOnly; SameSite=Strict; Path=/`** เสมอ
     - ฟังก์ชัน `isRequestHttps(req)`: เป็น `true` เมื่อ socket เป็น TLS (`req.socket.encrypted`) **หรือ** (`isLoopbackAddress(req.socket.remoteAddress)` **และ** `req.headers['x-forwarded-proto'] === 'https'`) — **ห้ามเชื่อ `X-Forwarded-Proto` หาก `remoteAddress` ไม่ใช่ loopback**
     - ตั้ง flag **`Secure`** บน cookie ทุกครั้งที่ `isRequestHttps(req)` เป็น `true`
   - **Canonical Static File Serving (`public/`):**
     - ใช้ `fs.realpathSync` ตรวจว่าไฟล์ที่จะเสิร์ฟอยู่ภายใน `realpathSync(publicDir)` จริง (รองรับ `public/components/*.js` และกัน `..`/symlink escape)
   - เมื่อ `POST /api/settings` บันทึก path ที่ไม่ผ่าน `validateAllowedReadPath` (เช่น UNC หรือนอก allowed root) ให้ตอบ **`400 Bad Request`** พร้อมข้อความภาษาไทยชัดเจน
   - เมื่อ `POST /api/profiles` บันทึกโปรไฟล์ที่ active อยู่ หรือ `POST /api/settings` แก้ `coordinatorProvider`/`globalBlocked` ให้ซิงก์ `active-profile.json` ทันที
3. สร้าง `src/server-v2.test.ts` ทดสอบครบทุกข้อ:
   - API ทุก endpoint, session 30 วันข้ามการสร้าง server ใหม่, Bearer token, default bind `127.0.0.1`
   - **Security tests:** `POST /api/setup` จาก header proxy (`X-Forwarded-Proto: https` / `X-Forwarded-For`) ต้องได้ `403`, setup พร้อมกัน 2 คำขอได้ `200` + `409`, `settings.json` เสียหายได้ `settingsError: true` + `503`, body > 16 KB ที่ `/api/login` ได้ `413`, login พร้อมกันเกิน semaphore ได้ `429`, `X-Forwarded-Proto: https` จาก loopback ได้ cookie `Secure; HttpOnly; SameSite=Strict`, `POST /api/settings` ด้วย UNC path (`\\192.168.1.x\share\x.json`) ได้ `400`, path traversal `/../../package.json` ได้ `404`

### ชิ้นงาน W4: Frontend UI/UX v2 (Desktop + Mobile, ภาษาไทย) + Offline QR Code
ทำตามสเปกและ wireframe ใน [06-ux-ui.md](./06-ux-ui.md) ทุกประการ:
1. `public/index.html` + `public/style.css`:
   - **ห้ามโหลดทรัพยากรจากภายนอก/CDN** (ลบ `@import url('https://fonts.googleapis.com/...')` ออก ใช้ system font stack `'Segoe UI', 'Noto Sans Thai', 'Tahoma', sans-serif` ล้วน)
   - รองรับ Desktop (≥1024px) และ Mobile (≤700px) พร้อมปุ่มแตะ ≥44px และ Safe Area padding
2. `public/components/qr-svg.js`:
   - โมดูลสร้าง **SVG QR Code แบบ Offline ในเครื่อง 100%** (export `renderQrSvg(text, opts)` คืน `<svg ...>` มาตรฐาน QR Model 2 Byte mode ระดับแก้ผิดพลาด M รองรับ URL ยาวถึง ~150 ตัวอักษร เช่น `https://<machine>.<tailnet>.ts.net`) — **ไม่เรียก CDN, ไม่ส่ง URL ออกนอกเครื่อง**
   - *(หมายเหตุสำหรับโมเดลเล็ก: ใช้ตาราง generator polynomial ของ Reed-Solomon GF(256) และ mask pattern มาตรฐาน QR Model 2 อย่างแม่นยำ หรือ vendor โค้ด MIT ของ `qrcode-generator` เวอร์ชัน single-file ที่มี license header ชัดเจนไว้ในไฟล์นี้ เพื่อให้สแกนติด 100% บนมือถือจริง)*
3. `public/components/choice-list.js`:
   - เรนเดอร์รายการหลัก+สำรอง (เริ่ม 3 ช่อง: ตัวหลัก, สำรอง 1, สำรอง 2; ปุ่ม `+ เพิ่มตัวสำรอง` สูงสุด 10 ตัวสำรอง), ป้องกันเลือกซ้ำ, เลื่อนขึ้น/ลง, ลบ, แสดงป้ายเตือนติดรายการห้ามใช้หรือหายจากรายการ
4. `public/components/department-card.js`:
   - การ์ดแผนกพับ/ขยายได้ + ส่วนคนทำ + คนตรวจ + แผง **"ตั้งค่าขั้นสูงของแผนก"**:
     - ยกระดับคนทำ (สวิตช์, รอบเริ่ม 2, วิธีเพิ่ม effort / รายการคนทำเมื่อพลาด, effort สูงสุดกรองตามโมเดลหลัก, ส่งกลับแก้แบบ)
     - ผู้ประสานตัดสินเองเมื่อตัวที่เลือกใช้ไม่ได้
     - Swarm mode: สวิตช์เปิด/ปิด, จำนวน 2–5 (เริ่ม 3), ป้าย 1:1, ช่อง **กันโควตาหมด** (`30%`, ปรับ `0..90`, ระบุ `0 = ปิด`)
     - **`Auto-pick (จัดลำดับอัตโนมัติตามโควตา)`**: ใช้ป้ายชื่อนี้ทุกจุด + ปุ่ม `"ดูลำดับตอนนี้"` เรียก `/api/autopick/preview`
     - **รายการห้ามใช้เฉพาะแผนกนี้** (`dept.blocked`): เพิ่ม/ลบกฎเฉพาะแผนกได้ตรงในการ์ด
5. `public/components/blocked-panel.js`: จัดการ **รายการห้ามใช้ส่วนกลาง** (`settings.globalBlocked`) พร้อมสรุปรายการห้ามใช้เฉพาะแผนกที่มีอยู่
6. `public/components/departments-panel.js`: แสดงแผนกอัตโนมัติจาก Orca, รีเฟรช, ซ่อน/แสดง, แก้ชื่อไทย, เพิ่มแผนกเอง
7. `public/components/settings-panel.js` & `public/components/quota-strip.js`:
   - แถบสรุปโควตา (Claude, Codex, OpenCode Go, Antigravity แยก 2 pool) + เวลาอัปเดต + ปุ่มรีเฟรช
   - ส่วนการเชื่อมต่อจากมือถือ: แสดง **Tailscale HTTPS URL** (ลิงก์เดียวใช้ทั้งใน Wi-Fi บ้านและนอกบ้าน) + **ปุ่ม "คัดลอกลิงก์"** + **QR Code (สร้างในเครื่องผ่าน `qr-svg.js`)** พร้อมข้อความอธิบายสั้นกรณี Tailscale Serve ยังไม่เปิด
   - ส่วนโปรแกรม Windows: แสดงเวอร์ชัน, สวิตช์เปิดพร้อม Windows, ตำแหน่ง `%USERPROFILE%\.orca\console-data\`, ปุ่มตรวจหาอัปเดต
   - ส่วนความปลอดภัย & สำรองข้อมูล: เปลี่ยนรหัสผ่าน, ออกจากระบบทุกอุปกรณ์, ส่งออก/นำเข้าข้อมูลสำรอง
8. `public/app.js`:
   - เชื่อม state, API, toast, unsaved indicator, modal ภาษาไทย (ไม่ใช้ `prompt()`/`confirm()`)
   - รองรับหน้าล็อกอินพร้อมติ๊ก **"จำการเข้าสู่ระบบ 30 วัน"**, หน้าแจ้งเตือน **Fail-closed** เมื่อ `settingsError: true` (แสดงคำแนะนำกู้คืนจาก `backups/` บนคอม), และแสดงข้อความชัดเจนเมื่อได้รับ `403` ตอนพยายามตั้งรหัสครั้งแรกจากมือถือ

### ชิ้นงาน W5: Windows Tauri v2 Shell (Node Check Dialog, Tray, Autostart, Updater) + Android Scaffold
1. สร้าง `src-tauri/Cargo.toml` ใช้ `tauri = "2"`, `tauri-plugin-autostart = "2"`, `tauri-plugin-updater = "2"`, `tauri-plugin-single-instance = "2"`, `tauri-plugin-dialog = "2"`, `serde`, `serde_json`
2. สร้าง `src-tauri/tauri.conf.json`:
   - `productName: "Orca Console"`, `identifier: "app.orcaconsole.desktop"` *(ห้ามมีชื่อผู้ใช้/ข้อมูลส่วนตัว)*
   - `bundle.targets: ["nsis"]`
   - `plugins.updater.endpoints`: `["https://github.com/4ek-1/orca-console/releases/latest/download/latest.json"]`
   - `plugins.updater.pubkey`: placeholder สำหรับใส่ public key ของ Minisign จาก `%USERPROFILE%\.orca\secrets\orca-console\tauri-updater.key.pub`
3. สร้าง `src-tauri/src/server_manager.rs`:
   - **ตรวจ Node.js ก่อนรัน Backend:**
     - ค้นหา `node.exe` ใน `PATH` (หรือตำแหน่งข้างโปรแกรมเป็น fallback) แล้วรัน `node -v` ด้วย `CREATE_NO_WINDOW` (`0x08000000`)
     - Parse เวอร์ชัน `vMAJOR.MINOR.PATCH` — ถ้าไม่พบหรือ `MAJOR < 22`: คืน error ชนิด `NodeMissingOrTooOld { found: Option<String>, required: "22.0.0" }` เพื่อให้ `lib.rs` แสดง **Dialog ข้อความภาษาไทย** บอกให้ติดตั้ง Node.js 22 LTS ขึ้นไปจาก `https://nodejs.org/` แล้วค่อยจบโปรแกรม (**ห้ามปิดเงียบ**)
   - ตั้ง `HOST = "127.0.0.1"` เป็นค่าเริ่มต้น (ห้ามใช้ `0.0.0.0`)
   - ตั้ง `DATA_DIR` เริ่มต้นเป็น `%USERPROFILE%\.orca\console-data` (ขยายจาก `USERPROFILE` ของระบบ, เคารพ `ORCA_CONSOLE_DATA_DIR` / `DATA_DIR` ถ้าผู้ใช้กำหนดไว้)
   - Spawn `node dist/server.js` ด้วย `CREATE_NO_WINDOW`, polling `GET http://127.0.0.1:<port>/api/health`, และปิด child process ให้เรียบร้อยเมื่อออกจากโปรแกรม
4. สร้าง `src-tauri/src/tray.rs`:
   - เมนู System Tray ภาษาไทย:
     - `เปิด Orca Console`
     - `● กำลังทำงาน · 127.0.0.1:3000 (Tailscale HTTPS)` (disabled status item)
     - `คัดลอกลิงก์สำหรับมือถือ (Tailscale HTTPS)`
     - `ตรวจหาอัปเดต`
     - `เปิดอัตโนมัติพร้อม Windows` (check item)
     - `ออกจากโปรแกรม`
5. สร้าง `src-tauri/src/lib.rs` และ `main.rs`:
   - ผูก `single-instance`, `on_window_event(CloseRequested)` → `window.hide()`, รองรับ `--minimized`
   - เมื่อ `server_manager` คืน `NodeMissingOrTooOld` หรือเปิด backend ไม่สำเร็จ ให้แสดง native error dialog ภาษาไทย (ผ่าน `tauri-plugin-dialog`) ก่อนออกเสมอ
   - IPC commands: `check_for_update`, `install_update`, `get_desktop_status`, `set_autostart`
6. สร้าง `android/README.md` ระบุโครงสร้างโปรเจกต์ Kotlin WebView ที่เชื่อมผ่าน **Tailscale HTTPS URL เดียว** (ไม่ต้องเปิด cleartext HTTP), จำล็อกอิน 30 วัน, อัปเดต APK จาก Public Releases `4ek-1/orca-console` พร้อมตรวจ SHA-256, และการเก็บ keystore นอก GitHub

---

## 3.6 ขั้นตอน Integration หลัง Merge 5 ชิ้น (ทำโดย Tuesday 1 รอบก่อนส่งตรวจพิจารณา)

1. Merge worktree branches ตามลำดับ: `W1 → W2 → W3 → W4 → W5`
2. อัปเดตและสร้างไฟล์กลางเพียงครั้งเดียว:
   - **`LICENSE` (สร้างใหม่):** ใบอนุญาต **MIT License** ฉบับเต็ม (ใช้ชื่อเจ้าของ/โปรเจกต์ `Orca Console Contributors` หรือ `4ek-1`, ไม่มีอีเมลส่วนตัว)
   - **`.gitignore` (อัปเดต):** ครอบคลุมครบทุกไฟล์ลับและ build artifacts:
     ```gitignore
     node_modules/
     dist/
     data/
     src-tauri/target/
     .env
     .env.*
     .npmrc
     *.key
     *.pem
     *.p12
     *.pfx
     *.jks
     *.keystore
     keystore.properties
     ```
   - **`src/app.ts`:** re-export functions จาก `src/types.ts`, `src/policy.ts`, `src/store.ts` ให้ `src/app.test.ts` เดิมใช้งานได้ต่อโดยไม่ต้องแก้เทสต์เดิม
   - **`src/server.ts`:** เชื่อม `createAppServer` เข้ากับ `src/server-v2.ts` + adapters ของ W2 (default `HOST='127.0.0.1'`)
   - **`package.json`:** เพิ่ม `"engines": { "node": ">=22.0.0" }`, `"license": "MIT"`, devDependencies สำหรับ Tauri (`@tauri-apps/cli`) และ scripts `tauri:dev`, `tauri:build`, `test:all` (คง `build`, `start`, `test` เดิมไว้)
   - **`README.md`:** อัปเดตเป็นเอกสาร Public ที่สะอาด (ไม่มี path เครื่องจริง/อีเมลจริง/IP จริง) ระบุชัดเจน:
     - เวอร์ชัน **Node.js ขั้นต่ำ (`Node.js 22 LTS ขึ้นไป`)** พร้อมลิงก์ติดตั้ง `https://nodejs.org/`
     - วิธีรันโหมดเว็บ (`npm start`, ฟัง `127.0.0.1:3000`) และโหมดโปรแกรม Windows
     - วิธีเชื่อมมือถืออย่างปลอดภัยผ่าน `tailscale serve --bg http://127.0.0.1:3000` (ใช้ได้ทั้งใน Wi-Fi บ้านและนอกบ้าน)
     - ตำแหน่งเก็บข้อมูล `%USERPROFILE%\.orca\console-data\` และใบอนุญาต MIT
3. รันเทสต์ทั้งหมด + ตรวจความปลอดภัยก่อนส่งพิจารณา:
   ```powershell
   npm.cmd run build
   node --test dist/app.test.js dist/store.test.js dist/adapters/adapters.test.js dist/server-v2.test.js
   cargo check --manifest-path src-tauri/Cargo.toml
   git check-ignore -v .env .env.local .npmrc test.key test.jks data/settings.json
   ```
4. รัน secret scan (`gitleaks` ถ้ามี) + grep ตรวจข้อมูลส่วนตัว/path เครื่องจริงบนทุกไฟล์ที่เปลี่ยน (ต้องได้ 0 รายการ) แล้วส่งให้ **คนตรวจพิจารณา** (Claude Opus 5.5 `high`) ตรวจรอบสุดท้ายก่อนรายงานเจ้าของ
