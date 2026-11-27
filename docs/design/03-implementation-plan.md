# 3. ขั้นตอนการสร้างและการแบ่งงาน (Implementation Plan & Parallel Workstreams)

เอกสารนี้ออกแบบมาให้ละเอียด ชัดเจน และแยกขอบเขตไฟล์ขาดจากกัน เพื่อให้โมเดลขนาดเล็ก (**OpenCode `deepseek-v4.1-flash-low`**) ทำตามทีละขั้นได้โดยไม่ต้องเดา และสามารถแตกทำพร้อมกันใน **Swarm mode (≤ 5 ตัว)** โดยไม่แก้ไฟล์ชนกัน

---

## 3.1 ลำดับงานหลังแบบผ่าน (Execution Sequence & Model Policy)

1. **เจ้าของอนุมัติแบบ** และตอบข้อตัดสินใจใน [07-owner-decisions.md](./07-owner-decisions.md)
2. **เฟส 1 — งานติดตั้งเครื่องมือบน Windows (แผนกระบบ: มันเดย์ / Monday)**
   - **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5) — ทำตามรายการใน [05-monday-setup.md](./05-monday-setup.md)
   - **คนตรวจ:** Codex `gpt-6.2-sol` (`medium`) — รันคำสั่งตรวจยืนยันทุกข้อใน [05-monday-setup.md](./05-monday-setup.md)
3. **เฟส 2 — งานสร้างโปรแกรม Windows + อัปเกรดระบบ (แผนกพัฒนา: ทิวส์เดย์ / Tuesday)**
   - **ขั้นที่ 0 (บังคับก่อนเริ่มแก้โค้ด):** ติด git tag `web-v1` ที่ `main` ปัจจุบัน (`7570a39`)
   - **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5) — แบ่งทำพร้อมกัน **5 ชิ้นงาน** ตาม Section 3.3 (แต่ละชิ้นรันใน `git worktree` แยกผ่าน `orca orchestration worker-start --worktree new-child`)
   - **คนตรวจลงมือ (1:1 ต่อชิ้นงาน):** Antigravity `claude-opus-5-5-medium` (ยกระดับสูงสุด `high`, สำรอง Codex `gpt-6.2-sol` `medium`) — ตรวจลงมือตามส่วน A ของ [04-acceptance-criteria.md](./04-acceptance-criteria.md) ทันทีที่แต่ละชิ้นส่ง `worker_done`
   - **รวมชิ้นงาน (Integration Merge):** หัวหน้าแผนกพัฒนา (Tuesday) merge branch ของทั้ง 5 ชิ้นเข้า branch พัฒนาตามลำดับ `W1 → W2 → W3 → W4 → W5` แล้วปิดงานเชื่อมสายไฟ (Integration step) และรันเทสต์รวม
   - **คนตรวจพิจารณา (ตัวเดียวตอนท้าย):** Claude Opus 5.5 `high` (สำรอง Antigravity `gemini-4-neon-high`) — ตรวจภาพรวมแบบ/โค้ด/ความปลอดภัยตามส่วน B ของ [04-acceptance-criteria.md](./04-acceptance-criteria.md)

---

## 3.2 ขั้นที่ 0: ติด Tag `web-v1` และรักษาหน้าเว็บเดิม (ทำก่อนเริ่มทุกชิ้นงาน)

> **ห้ามข้ามขั้นนี้เด็ดขาด** เพื่อให้สามารถย้อนกลับไปรุ่นหน้าเว็บเดิมที่ใช้งานได้จริงได้ตลอดเวลา

```powershell
# 1. ตรวจสอบว่าอยู่บน main ที่ commit 7570a39 และไม่มีไฟล์ค้าง
git checkout main
git status
git rev-parse --short HEAD   # ต้องได้ 7570a39

# 2. ติด annotated tag web-v1
git tag -a web-v1 -m "Orca Console web v1 baseline before Windows app upgrade"

# 3. ยืนยัน tag และทดสอบรุ่นเดิมยังผ่าน
git tag -l -n1 web-v1
npm.cmd test
```
*หมายเหตุ: ยังไม่ต้อง `git push --tags` จนกว่าเจ้าของจะสั่งอนุญาต push*

**กฎคงรุ่นหน้าเว็บเดิม:**
- คำสั่ง `npm start` (หรือ `npm.cmd start`) และ `npm test` (หรือ `npm.cmd test`) ต้องยังคงรันเซิร์ฟเวอร์หน้าเว็บได้ปกติโดยไม่ต้องเปิด Tauri
- เทสต์เดิมทั้งหมดใน `src/app.test.ts` ต้องยังคงผ่าน (ห้ามลบหรือลดทอนความเข้มงวดของเทสต์เดิม)

---

## 3.3 ตารางแบ่ง 5 ชิ้นงานอิสระ (Non-overlapping File Ownership)

แต่ละชิ้นงานมี **เจ้าของไฟล์ชัดเจน ไม่ทับซ้อนกันแม้แต่ไฟล์เดียว** (ไฟล์กลางที่ต้องแก้ร่วม เช่น `package.json`, `tsconfig.json`, `.gitignore`, `README.md` ถูกรวมไว้ใน **ขั้นตอน Integration** หลัง merge ทั้ง 5 ชิ้น เพื่อกัน merge conflict 100%)

| ชิ้นงาน | ชื่อโมดูล | ไฟล์ที่เป็นเจ้าของ (สร้าง/แก้ได้เฉพาะไฟล์นี้) | พึ่งพาอะไรตอนเขียน |
|---|---|---|---|
| **W1** | Core Schema v2, Store, Migration & Policy | `src/types.ts`, `src/migration.ts`, `src/policy.ts`, `src/store.ts`, `src/store.test.ts` | ใช้ Node built-in (`node:fs`, `node:crypto`, `node:path`) เท่านั้น ไม่มี dependency ภายนอก |
| **W2** | Orca CLI Adapters, Dynamic Departments, Quota & Auto-pick | `src/adapters/orca-cli.ts`, `src/adapters/departments.ts`, `src/adapters/quota.ts`, `src/adapters/autopick.ts`, `src/adapters/adapters.test.ts` | อ้างอิง interface จากสัญญาใน Section 3.4 (นิยาม local type alias ชั่วคราวหรือ import จาก `../types` ได้เมื่อ merge) |
| **W3** | HTTP Server v2, Routes & Persistent Auth | `src/routes.ts`, `src/server-v2.ts`, `src/server-v2.test.ts` | อ้างอิง interface ของ Store/Policy (W1) และ Adapters (W2) ตามสัญญา Section 3.4 (ใช้ dependency injection เพื่อให้เขียน unit/integration test ด้วย mock ได้อิสระ!) |
| **W4** | Frontend UI/UX v2 (Desktop + Mobile, ภาษาไทย) | `public/index.html`, `public/style.css`, `public/app.js`, `public/components/choice-list.js`, `public/components/department-card.js`, `public/components/blocked-panel.js`, `public/components/departments-panel.js`, `public/components/settings-panel.js`, `public/components/quota-strip.js` | อ้างอิง REST API contract ใน Section 3.4.3 เท่านั้น |
| **W5** | Windows Tauri v2 Shell (Tray, Autostart, Updater, Launcher) + Android Scaffold | `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/tray.rs`, `src-tauri/src/server_manager.rs`, `src-tauri/icons/*`, `android/README.md` | อ้างอิงแค่ `GET /api/health` + env vars `PORT`, `DATA_DIR`, `HOST` |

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
export const SESSION_WEB_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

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
  quotaGuardMinRemainingPercent: number;      // default: 30 (0..90)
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
  blocked: BlockedRule[];
}

export interface Profile {
  schemaVersion: 2;
  id: string;
  name: string;
  savedAt?: string;
  blocked: BlockedRule[];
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
  globalBlocked: BlockedRule[];
}
```
ฟังก์ชันหลักที่ W1 ต้อง export:
- `migrateProfile(raw: any): Profile` และ `migrateSettings(raw: any): Settings`
- `defaultDepartmentProfile(): DepartmentProfile` และ `defaultProfile(name: string, deptKeys: string[]): Profile`
- `isBlocked(choice: Choice, rules: BlockedRule[]): BlockedRule | null`
- `validateProfile(profile: Profile): void` (โยน Error ภาษาไทยถ้าซ้ำ, เกิน 11 รายการ, failThreshold นอก 1..10, swarm.maxWorkers นอก 2..5)
- `evaluateWarnings(profile: Profile, settings: Settings, options: any, departmentList: DepartmentMeta[]): WarningItem[]` (คืน `{ code, deptKey?, message }` ครอบคลุม 3 คำเตือนเดิม + เตือนรายการห้ามใช้ + เตือน Swarm เมื่อปิดคนตรวจ)
- `Store` methods: `init()`, `getSettings()`, `saveSettings()`, `options()`, `listProfiles()`, `saveProfile()`, `deleteProfile()`, `activeProfile()`, `setActive(profile, meta)`, `createSession(rememberMe, clientType, label)`, `verifySession(rawToken)`, `revokeSession(rawToken)`, `revokeAllSessions()`, `exportBackup()`, `importBackup(payload)`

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

export interface AutoPickResult {
  ordered: Choice[];
  changed: boolean;
  reasons: string[];       // ข้อความภาษาไทยอธิบายเหตุผลการสลับ
}
```
ฟังก์ชันหลักที่ W2 ต้อง export:
- `syncDepartments(dataDir: string, optionsDepts: Record<string, any>, cliRunner?): Promise<DepartmentMeta[]>`
- `saveDepartmentsConfig(dataDir: string, patch): Promise<DepartmentMeta[]>`
- `getQuotaSnapshot(settings: Settings, options?: { forceRefresh?: boolean; cliRunner? }): Promise<QuotaSnapshot>`
- `reorderByQuota(choices: Choice[], quota: QuotaSnapshot, opts: { coordinatorProvider: string; blockedRules: BlockedRule[]; thresholds?: any }): AutoPickResult`

### 3.4.3 สัญญา REST API ของ W3 ↔ W4

ทุก API ยกเว้น `/api/health`, `/api/auth-state`, `/api/setup`, `/api/login` ต้องผ่านการยืนยันตัวตน (Cookie `orca_session` หรือ Header `Authorization: Bearer <token>`)

| Method & Path | Request Body / Query | Response JSON (200) | หมายเหตุ |
|---|---|---|---|
| `GET /api/health` | - | `{ ok: true, version, mode, port }` | ไม่ต้องล็อกอิน (Tauri และ Android ใช้ตรวจ) |
| `GET /api/auth-state` | - | `{ needsSetup, authenticated, expiresAt? }` | คงเดิม + เพิ่ม `expiresAt` |
| `POST /api/setup` | `{ password }` | `{ ok: true, token?, expiresAt }` | ตั้งรหัสครั้งแรก + ออก cookie |
| `POST /api/login` | `{ password, rememberMe?: boolean, clientType?: string }` | `{ ok: true, token?, expiresAt }` | `rememberMe=true` → 30 วัน; รองรับ rate limit |
| `POST /api/logout` | `{ allDevices?: boolean }` | `{ ok: true }` | ลบ session ปัจจุบันหรือทั้งหมด |
| `POST /api/change-password` | `{ currentPassword, newPassword }` | `{ ok: true }` | เปลี่ยนรหัส + ล้าง session เครื่องอื่น |
| `GET /api/state` | - | `{ settings, profiles, active, options, optionsError, departments, warnings, quota, networkInfo }` | โหลดสถานะเริ่มต้นทั้งหมดในครั้งเดียว |
| `POST /api/profiles/new` | `{ name }` | `{ profile }` | สร้างโปรไฟล์เปล่าตาม schema v2 |
| `POST /api/profiles` | `Profile` | `{ profile, activeUpdated: boolean }` | บันทึกโปรไฟล์ (ถ้าเป็นตัวที่ active อยู่ อัปเดต `active-profile.json` ด้วย) |
| `DELETE /api/profiles/:id` | - | `{ ok: true }` | ลบโปรไฟล์ |
| `POST /api/active` | `{ id }` | `{ ok: true, active }` | ตั้งเป็นโปรไฟล์ใช้งาน + เขียน `active-profile.json` |
| `POST /api/warnings` | `Profile` | `{ warnings: WarningItem[] }` | คำนวณคำเตือนสด (คง compatibility กับข้อความ string ได้) |
| `POST /api/settings` | `Partial<Settings>` | `{ ok: true, settings }` | บันทึกการตั้งค่า + อัปเดต `active-profile.json` ถ้าแก้ coordinator/blocked |
| `GET /api/departments` | `?refresh=1` | `{ departments: DepartmentMeta[], syncedAt }` | ดึง/รีเฟรชรายชื่อแผนกจาก `orca bot list` |
| `POST /api/departments/config` | `{ hiddenKeys?, overrides?, customDepartments? }` | `{ departments: DepartmentMeta[] }` | ซ่อน/แสดง/เปลี่ยนชื่อ/เพิ่มแผนกเอง |
| `GET /api/quota` | `?refresh=1` | `QuotaSnapshot` | ดูโควตาปัจจุบัน |
| `POST /api/autopick/preview` | `{ deptKey, listType, choices, blocked }` | `AutoPickResult` | ดูตัวอย่างลำดับที่ Auto-pick จะจัดให้ตอนนี้ |
| `GET /api/backup/export` | - | JSON backup payload | ส่งออก settings (ไม่รวม sessions) + profiles + departments-config |
| `POST /api/backup/import` | JSON backup payload | `{ ok: true, restoredCount }` | นำเข้าข้อมูลสำรอง (สำรองของเก่าก่อนทับเสมอ) |

### 3.4.4 สัญญาของ W5 (Tauri v2 Shell) ↔ Node Backend
- Tauri ส่ง environment variables ตอน spawn Node backend:
  - `PORT=<port จาก settings.json หรือ 3000>`
  - `HOST=0.0.0.0`
  - `DATA_DIR=<DATA_DIR ของเครื่อง>`
  - `ORCA_CONSOLE_MODE=desktop`
- Tauri รอตรวจ `GET http://127.0.0.1:<port>/api/health` ทุก 200ms (timeout 10 วิ) เมื่อตอบ `{ ok: true }` จึงให้ WebView2 โหลด `http://127.0.0.1:<port>`
- เมื่อออกจากโปรแกรมผ่านเมนู Tray: Tauri ส่งสัญญาณปิด child process (`kill` / graceful shutdown) เพื่อไม่ให้ `node.exe` ค้างเป็น orphan process

---

## 3.5 ขั้นตอนละเอียดรายชิ้นงาน (สำหรับโมเดลเล็กทำตามทีละข้อ)

### ชิ้นงาน W1: Core Schema v2, Store, Migration & Policy
1. สร้าง `src/types.ts` ตามสัญญา Section 3.4.1 ทุกตัวอักษร
2. สร้าง `src/migration.ts`:
   - ฟังก์ชัน `migrateProfile(raw)`: ถ้าไม่มี `schemaVersion` หรือ `< 2` ให้เติม `schemaVersion: 2`, `blocked: []`, และทุกแผนกใน `departments` ให้เติม `escalation`, `coordinatorFallback`, `swarm`, `autoPick`, `blocked` ด้วยค่าเริ่มต้นตามตาราง Section 1.3.4 โดย **ไม่ทำลาย** `workers`/`reviewersEnabled`/`reviewers` เดิม
   - ฟังก์ชัน `migrateSettings(raw)`: เติมค่า default ของ `sundayThresholdsPath`, `sundayLatestReadingPath`, `server`, `desktop`, `globalBlocked`
3. สร้าง `src/policy.ts`:
   - `duplicateChoice(items)`: ตรวจซ้ำด้วย key `provider\0agent\0model\0effort`
   - `isBlocked(choice, rules)`: รองรับ wildcard `"*"` สำหรับ `model` และ `effort`
   - `resolveModelSlug(choice, options)`: อ่าน `slugPattern` จาก `options.optionsByProvider[provider].models` แล้วแทน `{effort}` ด้วย `choice.effort` (ถ้าไม่มี `slugPattern` ใช้ `choice.model`)
   - `validateProfile(profile)`: ตรวจ id (UUID), ชื่อห้ามว่าง, ห้ามซ้ำ, จำนวนแต่ละลิสต์ (`workers`, `reviewers`, `escalationWorkers`) ห้ามเกิน `11`, `failThreshold` อยู่ช่วง `1..10`, `swarm.maxWorkers` อยู่ช่วง `2..5`
   - `evaluateWarnings(...)`: คืน array ของคำเตือน:
     1. ตัวหลักคนทำอยู่ค่ายผู้ประสาน
     2. ตัวหลักคนตรวจอยู่ค่ายเดียวกับคนทำ (เมื่อเปิดคนตรวจ)
     3. โมเดล/agent/effort หายไปจาก `departments.json` (เช็กทั้ง `workers`, `reviewers`, `escalationWorkers` และ `escalation.maxEffort`)
     4. ตัวเลือกใดๆ ตรงกับรายการห้ามใช้ (`globalBlocked` / `profile.blocked` / `dept.blocked`)
     5. เปิด Swarm mode แต่ปิด "คนตรวจ" ไว้ (เตือนเรื่องนโยบาย 1:1)
4. สร้าง `src/store.ts`:
   - คัดลอกและต่อยอดความสามารถทั้งหมดของ `Store` ใน `src/app.ts` เดิม (`atomicWrite` ผ่าน temp file + rename, ชื่อไฟล์ `<slug>-<id8>.json`, ห้ามชื่อโปรไฟล์ซ้ำแบบ case-insensitive)
   - ใน `init()`: ถ้าตรวจพบไฟล์ v1 (`settings.json` หรือโปรไฟล์ไม่มี `schemaVersion: 2`) ให้คัดลอกสำรองไว้ใน `backups/pre-v2-<timestamp>/` ก่อน
   - `setActive(profile, departmentsMeta)`: เขียน `active-profile.json` แบบสมบูรณ์ตาม Section 1.3.5 (รวม `coordinatorProvider`, `globalBlocked`, `resolvedSlug`, `effectiveStrategy`, `botName`, `label`)
   - เพิ่มระบบ persistent sessions ลง `data/sessions.json` (เก็บเฉพาะ `sha256(token)`) รองรับอายุ 7 วัน และ 30 วัน + ทำความสะอาด session ที่หมดอายุอัตโนมัติ
   - เพิ่ม `exportBackup()` และ `importBackup()` (ไม่ส่งออก/นำเข้า `sessions.json` และไม่เขียนทับ `passwordHash` เว้นแต่ระบุ)
5. สร้าง `src/store.test.ts` ทดสอบครบทุกข้อข้างบนด้วย `node:test` บน temp dir

### ชิ้นงาน W2: Orca CLI Adapters, Dynamic Departments, Quota & Auto-pick
1. สร้าง `src/adapters/orca-cli.ts`:
   - ใช้ `execFile('orca', args, { timeout: 10000, windowsHide: true })` (ห้ามใช้ shell string concatenation เพื่อกัน command injection)
   - รับ `cliRunner` injection สำหรับ unit test
   - ฟังก์ชัน `fetchOrcaBots(cliRunner?)` เรียก `orca bot list --json` → คืน `result.bots`
   - ฟังก์ชัน `fetchOrcaAccounts(cliRunner?)` เรียก `orca account list --json` → คืน `result.rateLimits`
   - ฟังก์ชัน `detectNetworkInfo()` อ่าน IPv4 ของ LAN (`os.networkInterfaces()`) และพยายามเรียก `tailscale status --json` แบบ optional (ถ้าไม่มีคำสั่ง `tailscale` ให้คืน `tailscaleAvailable: false` โดยไม่ error)
2. สร้าง `src/adapters/departments.ts`:
   - อ่าน/เขียน `data/departments-config.json` (atomic write)
   - รวมรายชื่อจาก `fetchOrcaBots()` + `options.departments` + `customDepartments` + `overrides` + `hiddenKeys` ตามกฎ Section 1.3.3
   - กรณี `orca bot list` ล้มเหลว ให้ fallback ใช้ `discoveredBotsCache` และ `options.departments` เพื่อไม่ให้แอปพัง
3. สร้าง `src/adapters/quota.ts`:
   - อ่านไฟล์ `settings.sundayLatestReadingPath` ก่อน ตรวจ `runAtUtc` ว่าไม่เก่ากว่า `maxCacheAgeMinutes` (อ่านจาก `sundayThresholdsPath`, ค่าเริ่มต้น 15 นาที)
   - แปลง `providers[]` ของไฟล์ซันเดย์เป็น `QuotaUnitSnapshot[]` (รักษาแยก 2 pool ของ `antigravity`: `flash` และ `argon`)
   - ถ้าไฟล์ไม่มีหรือเก่าเกินเกณฑ์ → fallback เรียก `fetchOrcaAccounts()` พร้อม in-memory cache 60 วินาที และใช้กฎ `zeroPercentWithoutResetIsUnknown` (ถ้า `usedPercent === 0 && !resetsAt` → `status: 'unreadable'`)
4. สร้าง `src/adapters/autopick.ts`:
   - implement สูตรจัดลำดับใน Section 1.4.2 แบบ pure function (ทดสอบง่าย 100%)
   - คืน `{ ordered, changed, reasons }` พร้อมคำอธิบายภาษาไทยชัดเจน
5. สร้าง `src/adapters/adapters.test.ts`:
   - ใช้ mock JSON จำลองรูปแบบจริงของ `orca bot list --json`, `orca account list --json`, และ `sunday/readings/latest.json`
   - ทดสอบกรณี: บอทใหม่ขึ้นเอง, ซ่อน/เพิ่มแผนกเอง, Antigravity แยก pool `flash` vs `argon`, `0%` ที่ไม่มี `resetsAt` ต้องเป็น `unreadable`, ห้ามดันค่ายผู้ประสานแซงค่ายอื่นที่พร้อมใช้, และไม่หยิบตัวเลือกที่ติด `blocked`

### ชิ้นงาน W3: HTTP Server v2, Routes & Persistent Auth
1. สร้าง `src/routes.ts`: implement route handlers ทั้งหมดตามตาราง Section 3.4.3 โดยรับ dependencies `{ store, adapters }` ผ่าน parameter
2. สร้าง `src/server-v2.ts`:
   - รองรับการยืนยันตัวตนทั้ง Cookie `orca_session` และ Header `Authorization: Bearer <token>`
   - ตั้ง cookie flag `Secure` เฉพาะเมื่อ request มาผ่าน HTTPS (`req.headers['x-forwarded-proto'] === 'https'` หรือ TLS socket) เพื่อใช้งานได้ทั้ง LAN HTTP และ Tailscale HTTPS
   - คง rate limit เดิม (ผิด 5 ครั้ง ล็อก 1 นาที) และป้องกัน path traversal ของ static files (รองรับไฟล์ย่อยใน `public/components/*.js` ด้วย!)
   - จำกัดขนาด request body ไม่เกิน 1 MB เพื่อกัน payload ผิดปกติ
   - เมื่อ `POST /api/profiles` บันทึกโปรไฟล์ที่เป็น active อยู่ หรือ `POST /api/settings` แก้ `coordinatorProvider`/`globalBlocked` ให้เรียก `store.setActive(...)` เพื่อซิงก์ `active-profile.json` ทันที
3. สร้าง `src/server-v2.test.ts` ทดสอบ API ใหม่ทุกตัว, session 30 วันข้ามการสร้าง server ใหม่ (persistence), Bearer token สำหรับ Android, และ security edge cases

### ชิ้นงาน W4: Frontend UI/UX v2 (Desktop + Mobile, ภาษาไทย)
ทำตามสเปกและ wireframe ใน [06-ux-ui.md](./06-ux-ui.md) ทุกประการ:
1. `public/index.html` + `public/style.css`:
   - ออกแบบใหม่ให้ทันสมัย สะอาดตา เป็นมิตร รองรับทั้ง Desktop (≥1024px) และ Mobile (≤700px) พร้อม bottom/top navigation tabs (`โปรไฟล์`, `รายการห้ามใช้`, `แผนก`, `การตั้งค่า`)
   - ปุ่มแตะมือถือ ≥44px, มี Safe Area padding สำหรับมือถือ
2. `public/components/choice-list.js`:
   - เรนเดอร์รายการหลัก+สำรอง (เริ่ม 3 ช่อง: ตัวหลัก, สำรอง 1, สำรอง 2; ปุ่ม `+ เพิ่มตัวสำรอง` สูงสุด 10 ตัวสำรอง)
   - ป้องกันเลือกซ้ำ (disable option ที่ซ้ำ), ปุ่มเลื่อนขึ้น/ลง, ลบ, และแสดงป้ายเตือนสีแดงถ้าตัวเลือกติดรายการห้ามใช้ หรือสีส้มถ้าหายจากรายการล่าสุด
3. `public/components/department-card.js`:
   - การ์ดแผนกแบบพับ/ขยายได้ (ตอนพับแสดงสรุปสั้นๆ: คนทำหลัก, คนตรวจ, ป้าย Swarm/Auto-pick)
   - ส่วนคนทำ + คนตรวจ (สวิตช์เปิด/ปิด) + แผง **"ตั้งค่าขั้นสูงของแผนก"** (พับได้):
     - ยกระดับคนทำ: สวิตช์เปิด/ปิด, ตัวเลขรอบไม่ผ่าน (เริ่ม 2), ตัวเลือกวิธี (เพิ่ม effort vs รายการคนทำเมื่อพลาด + choice-list ของคนทำเมื่อพลาด), dropdown effort สูงสุด (กรองเฉพาะ effort ที่โมเดลหลักมีจริง!), สวิตช์ส่งกลับแก้แบบเมื่อยังพลาด
     - สวิตช์ให้ผู้ประสานตัดสินเองเมื่อตัวที่เลือกใช้ไม่ได้
     - Swarm mode: สวิตช์เปิด/ปิด, stepper/slider จำนวนเริ่มต้น 3 สูงสุด 5, ป้าย "คนตรวจ 1:1 กับคนทำ"
     - Auto-pick ("สลับค่ายตามโควตา"): สวิตช์เปิด/ปิด + ปุ่ม "ดูลำดับตอนนี้" ที่เรียก `/api/autopick/preview`
4. `public/components/blocked-panel.js`: เพิ่ม/ลบกฎห้ามใช้ (เลือกค่าย, โมเดลหรือ "ทั้งหมด", effort หรือ "ทั้งหมด", เหตุผล)
5. `public/components/departments-panel.js`: แสดงแผนกที่ดึงจาก Orca อัตโนมัติ, ปุ่มรีเฟรชรายชื่อบอท, สวิตช์ซ่อน/แสดง, แก้ชื่อไทย, ปุ่มเพิ่มแผนกเอง
6. `public/components/settings-panel.js` & `public/components/quota-strip.js`:
   - แสดงแถบสรุปโควตา (Claude, Codex, OpenCode Go, Antigravity แยก 2 pool) พร้อมเวลาอัปเดตและปุ่มรีเฟรช
   - หน้าตั้งค่า: path `departments.json`, ค่ายผู้ประสาน, ข้อมูลเชื่อมต่อ Wi-Fi LAN + Tailscale URL + สร้าง QR Code (เขียน SVG QR generator เบาๆ หรือแสดง URL กดคัดลอกได้ — **ไม่ต้องพึ่ง CDN ภายนอก** เพื่อให้ใช้ใน LAN ไม่มีเน็ตได้), ปุ่มสำรอง/นำเข้าข้อมูล, ปุ่มเปลี่ยนรหัสผ่าน, และปุ่ม "ตรวจอัปเดตโปรแกรม" (แสดงเฉพาะเมื่อรันใน Tauri)
7. `public/app.js`: เชื่อม state, API, toast, unsaved indicator, และ modal ยืนยัน/ตั้งชื่อโปรไฟล์ (แทน `prompt()`/`confirm()` ของเบราว์เซอร์ที่ดูไม่สวยบนมือถือและ WebView2)

### ชิ้นงาน W5: Windows Tauri v2 Shell + Android Scaffold
1. สร้าง `src-tauri/Cargo.toml` ใช้ `tauri = "2"`, `tauri-plugin-autostart = "2"`, `tauri-plugin-updater = "2"`, `tauri-plugin-single-instance = "2"` (กันเปิดแอปซ้ำซ้อนสองหน้าต่าง!), `serde`, `serde_json`
2. สร้าง `src-tauri/tauri.conf.json`:
   - `productName: "Orca Console"`, `identifier: "com.4ek1.orcaconsole"`
   - ตั้ง `bundle.targets: ["nsis"]` (ตัวติดตั้ง Windows ที่รองรับ auto-update ราบรื่น)
   - ตั้ง `plugins.updater` พร้อม placeholder `endpoints` (GitHub Releases `latest.json`) และ `pubkey` (ให้มันเดย์เติม public key จริงหลังสร้าง keypair)
3. สร้าง `src-tauri/src/server_manager.rs`:
   - หา path ของ `node.exe` (ตรวจข้างโปรแกรมก่อน แล้วค่อยใช้จาก `PATH`) และ `dist/server.js`
   - ตั้งค่า `DATA_DIR` เริ่มต้น (ตามข้อตัดสินใจเจ้าของ) และ `PORT` (อ่านจาก `settings.json` ถ้ามี ไม่งั้น 3000)
   - สั่ง spawn `node` ด้วย flag `CREATE_NO_WINDOW` (`0x08000000`) บน Windows เพื่อไม่ให้มีหน้าต่างจอดำ cmd เด้งขึ้นมา!
   - ทำ health check polling ไปที่ `http://127.0.0.1:<port>/api/health`
   - เก็บ handle ของ child process ไว้ปิดอย่างเรียบร้อยเมื่อผู้ใช้กด "ออกจากโปรแกรม"
4. สร้าง `src-tauri/src/tray.rs`:
   - สร้างไอคอนที่ System Tray พร้อมเมนูภาษาไทย:
     - `เปิด Orca Console` (คลิกซ้ายที่ไอคอนก็เปิดหน้าต่างด้วย)
     - `สถานะเซิร์ฟเวอร์: กำลังทำงาน (พอร์ต 3000)` (disabled status item)
     - `คัดลอกลิงก์สำหรับมือถือ`
     - `ตรวจหาอัปเดต`
     - `เปิดอัตโนมัติพร้อม Windows` (check menu item)
     - `ออกจากโปรแกรม` (ปิด Node backend + จบแอปจริง)
5. สร้าง `src-tauri/src/lib.rs` และ `main.rs`:
   - ผูก `single-instance` (ถ้าเปิดแอปซ้ำ ให้ดึงหน้าต่างเดิมขึ้นมาแสดง)
   - ผูก `on_window_event(CloseRequested)` → ซ่อนหน้าต่าง (`window.hide()`) แทนการปิดแอป
   - รองรับ flag `--minimized` (ตอนเปิดพร้อม Windows จะซ่อนลง Tray ทันที)
   - เปิด Tauri IPC command สำหรับ Frontend: `check_for_update`, `install_update`, `get_desktop_status`, `set_autostart`
6. สร้าง `android/README.md` ระบุโครงสร้างโปรเจกต์ Kotlin WebView, API auth 30 วัน, อัปเดต APK ในแอป, และการเก็บ keystore นอก GitHub

---

## 3.6 ขั้นตอน Integration หลัง Merge 5 ชิ้น (ทำโดย Tuesday 1 รอบก่อนส่งตรวจพิจารณา)

1. Merge worktree branches ตามลำดับ: `W1 → W2 → W3 → W4 → W5`
2. อัปเดตไฟล์กลางเพียงครั้งเดียว:
   - `src/app.ts`: re-export functions จาก `src/types.ts`, `src/policy.ts`, `src/store.ts` ให้ `src/app.test.ts` เดิมใช้งานได้ต่อโดยไม่ต้องแก้เทสต์เดิม
   - `src/server.ts`: เชื่อม `createAppServer` เข้ากับ `src/server-v2.ts` + adapters ของ W2
   - `package.json`: เพิ่ม devDependencies สำหรับ Tauri (`@tauri-apps/cli`) และ scripts `tauri:dev`, `tauri:build`, `test:all` (คง `build`, `start`, `test` เดิมไว้)
   - `.gitignore`: เพิ่ม `src-tauri/target/`, `*.jks`, `*.keystore`, `keystore.properties`, `*.key`
   - `README.md`: อัปเดตวิธีรันทั้งโหมดหน้าเว็บ (`npm start`) และโหมดโปรแกรม Windows
3. รันเทสต์ทั้งหมด: `npm.cmd run build && npm.cmd test` (ทั้ง `app.test.ts`, `store.test.ts`, `adapters.test.ts`, `server-v2.test.ts`) และ `cargo check --manifest-path src-tauri/Cargo.toml`
4. ส่งให้ **คนตรวจพิจารณา** (Claude Opus 5.5 `high`) ตรวจรอบสุดท้ายก่อนรายงานเจ้าของ
