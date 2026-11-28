# Orca Console — HANDBOOK

คู่มือสำหรับคนหรือ AI ที่จะทำงานต่อใน repo นี้ อธิบาย **ระบบจริงตามโค้ด** (ณ เวอร์ชัน 2.0.0)
เอกสารออกแบบใน `docs/design/` ใช้เป็นพื้นหลังเท่านั้น หากโค้ดกับแบบไม่ตรงกัน ให้ยึดโค้ดและอ่านหัวข้อ
[ข้อที่แบบกับโค้ดยังไม่ตรงกัน](#12-ข้อที่แบบ-design-กับโค้ดยังไม่ตรงกัน)

> กติกาเจ้าของ: ระบบที่ใช้งานได้ต้องมีคู่มือ (ไฟล์นี้) และ AI skill (`.agents/skills/orca-console/SKILL.md`)
> ใน repo ก่อน deploy และต้องอัปเดตทุกครั้งที่เปลี่ยนระบบ

---

## 1. ระบบนี้ทำอะไร

Orca Console เป็น **หน้าจัดการทีมเอเจนต์แบบรันในเครื่อง** ใช้ทั้งจากเบราว์เซอร์บนคอมหลักและจากมือถือ
ผ่านช่องทางระยะไกล 4 โหมด ข้อมูลทั้งหมดอยู่ในเครื่อง ไม่มีเซิร์ฟเวอร์ภายนอก และไม่โหลด CDN

ความสามารถหลัก:

- จัดการ **โปรไฟล์** แยกตาม **แผนก** กำหนดคนทำ (workers), คนตรวจ (reviewers), การยกระดับ (escalation),
  Swarm mode, Auto-pick และรายการห้ามใช้ (global / profile / department)
- อ่าน **รายชื่อแผนก/บอท** จาก `orca bot list --json` ผสานกับ `departments.json` ของซันเดย์
  และ `departments-config.json` ของแอป (แผนกที่ซ่อน/เปลี่ยนชื่อ/เพิ่มเอง/แคชรายชื่อบอท)
- อ่าน **โควตา** จากไฟล์ของซันเดย์แบบ read-only และจัดลำดับ Auto-pick โดยไม่ hardcode ตัวเลขเกณฑ์
- **จับคู่มือถือ** ด้วยรหัสใช้ครั้งเดียว + QR ที่สร้างเองในเครื่อง แล้วออก per-device pass
  (เก็บเฉพาะ SHA-256 hash)
- **4 ช่องทางระยะไกล**: `off`, `tailscale-funnel`, `tailscale-serve`, `cloudflare-tunnel`
  (Named Tunnel + Access เท่านั้น; ปฏิเสธ Quick Tunnel)
- **โปรแกรม Windows (Tauri v2)** เปิดอัตโนมัติ พับลง System Tray อัปเดตตัวเองผ่าน GitHub Releases
  และเปิด/ปิด Node backend ให้เอง

---

## 2. โครงสร้างและหน้าที่ของแต่ละส่วน

### 2.1 Core และ Store (`src/`)

| ไฟล์ | หน้าที่ |
|---|---|
| `src/types.ts` | สัญญาข้อมูลกลาง Schema v2: `Settings`, `Profile`, `ActiveProfile`, `PairedDeviceRecord`, `SessionRecord`, `SundayThresholds`, `Choice`, `BlockedRule`, `ChangePasswordResult` และค่าคงที่ (อายุเซสชัน, อายุรหัสจับคู่, ขอบเขตรหัสผ่าน) ห้ามเปลี่ยนชื่อฟิลด์โดยไม่แก้ทุกฝ่าย |
| `src/migration.ts` | แปลง v1 → v2 และ normalize ค่า (`migrateSettings`, `migrateProfile`, `defaultSettings`, `defaultProfile`) เติมค่าเริ่มต้นที่ปลอดภัย, บังคับ `server.bindHost = '127.0.0.1'`, ตรวจ `passwordHash`/`passwordSalt` แบบ fail-closed (`validateStoredCredentials`) |
| `src/store.ts` | `Store` ชั้นข้อมูลจริง: `init()` (สร้างโฟลเดอร์ + migrate + สำรอง `backups/pre-v2-*`), settings read/write แบบ atomic, sessions (เก็บ hash), devices (เก็บ hash), pairing code, `changePassword` แบบ all-or-nothing + rollback, profiles/`active-profile.json`, `exportBackup`/`importBackup` |
| `src/policy.ts` | allowed read roots + `validateAllowedReadPath` (กัน UNC/device path/symlink escape), `sanitizeOptionsPayload`, `validateProfileInput`/`validateProfile` (ขอบเขต 1..11 ตัวเลือก, escalation 1..10, swarm 2..5, quota guard 0..90), `evaluateWarnings`, `resolveModelSlug`, `isBlocked` |
| `src/rate-limit.ts` | `InMemoryAuthRateLimiter` ใช้ร่วมกันระหว่าง login และ pairing redeem: นับผลล้มเหลวในหน้าต่าง 10 นาที, ล็อก 15 นาทีเมื่อครบ 5 ครั้ง, progressive delay, bucket รวมสำหรับ request ระยะไกล |
| `src/routes.ts` | route table 27 เส้นทาง + handler ทั้งหมด, `readJsonBody` พร้อมขีดจำกัดขนาด, cookie helpers, error classes (`PayloadTooLargeError`, `InvalidJsonError`, `UnsupportedMediaTypeError`), การตรวจ PC-only ภายใน handler |
| `src/server-v2.ts` | HTTP server จริง: Gate 0–3, `isLoopbackDirect`, `getClientKey`, การอ่าน cookie/Bearer, static file server ของ `public/`, บังคับ bind `127.0.0.1` (`startServerV2`) |
| `src/server.ts` | entry point ของ `npm start`: สร้าง `Store`, `init()`, `startServerV2()` และพิมพ์ URL ออกมา; ยังเก็บ `createAppServer` รุ่นเก่าไว้ให้ `src/app.test.ts` เท่านั้น |
| `src/app.ts` | โค้ด v1 เดิม (Store/validation/warnings แบบเก่า) ใช้เฉพาะ legacy server และ `src/app.test.ts` **ไม่ใช่เส้นทาง production ของ `npm start`** |

### 2.2 Adapters (`src/adapters/`)

ทุก adapter รับ `CliRunner` แบบ inject ได้ เพื่อให้เทสต์ไม่ spawn กระบวนการจริง

| ไฟล์ | หน้าที่ |
|---|---|
| `orca-cli.ts` | `execFile` wrapper (ไม่ใช้ shell string), timeout 10 วินาที, background process พร้อม `readyPattern`/`stop`/`waitExit`; แปลง `orca bot list --json` (`parseBotList`) และ `orca account list --json` (`parseAccountQuota`) โดยไม่เก็บอีเมล/identity |
| `remote-access.ts` | เปิด/ปิด/ตรวจ 4 ประตูผ่าน `tailscale` และ `cloudflared`: `getRemoteAccessStatus`, `applyRemoteAccessMode` (จัดคิวสลับทีละครั้ง, ปิดประตูเดิมและ **พิสูจน์ว่าปิดจริง** ก่อนเปิดใหม่, คืน `unknown` เมื่อ probe ไม่ได้, ปฏิเสธ `trycloudflare.com`), parse `ServeConfig` แบบเข้มงวด |
| `departments.ts` | รวมรายชื่อบอท + แผนกจากซันเดย์ + config ของแอป, รองรับแผนกซ่อน/เปลี่ยนชื่อ/เพิ่มเอง/แคชบอท, เขียน `departments-config.json` แบบ atomic |
| `quota.ts` | อ่าน `thresholds.json` และ `readings/latest.json` ผ่าน path guard, จัดสถานะ `ready/high/reserve/stop/unreadable`, fallback ไป `orca account list --json` (cache 60 วินาที), ไม่ประดิษฐ์ตัวเลขเกณฑ์ |
| `autopick.ts` | ฟังก์ชันบริสุทธิ์ `reorderByQuota`: จัด Tier ตาม blocked/stop/reserve/unknown และความเร่งของการรีเซ็ต โดยรักษาลำดับเจ้าของเมื่อข้อมูลไม่พอ |

### 2.3 Frontend (`public/`)

| ไฟล์ | หน้าที่ |
|---|---|
| `public/index.html` | โครงหน้า login 2 แท็บ (จับคู่ / รหัสผ่าน), shell หลัก, top/bottom nav, toast/modal root; โหลด script ทุกตัวจากเครื่องเอง |
| `public/app.js` | controller หลัก: state, API client (`App.api`), auth/setup/pairing, `#pair=<code>` (ล้าง hash ทันที), โหลด `/api/state`, บันทึกโปรไฟล์/แผนก/รายการห้ามใช้/การตั้งค่า, โควตา, อุปกรณ์, สำรองข้อมูล, เปลี่ยนรหัสผ่าน, ตรวจอัปเดต, เปิดโฟลเดอร์ข้อมูล |
| `public/components/settings-panel.js` | หน้าตั้งค่า: แหล่งข้อมูล (แก้ได้เฉพาะ PC), 4 โหมดระยะไกล (PC-only), จับคู่มือถือ/รายชื่ออุปกรณ์, ส่วนโปรแกรม Windows, ความปลอดภัย/สำรองข้อมูล |
| `public/components/pairing-modal.js` | QR + รหัสจับคู่ + นับถอยหลัง (สร้าง QR ในเครื่อง) |
| `public/components/qr-svg.js` | ตัวสร้าง QR SVG แบบ offline 100% (ไม่เรียก API/CDN) |
| `public/components/department-card.js`, `choice-list.js`, `departments-panel.js`, `blocked-panel.js`, `quota-strip.js` | UI ของแผนก/ตัวเลือก/รายการห้ามใช้/แถบโควตา |
| `public/style.css` | สไตล์ทั้งหมด (desktop + mobile, dark) |

Frontend ไม่มี build step: `npm run build` แปลงเฉพาะ TypeScript ใน `src/` เป็น `dist/`
ส่วน `public/` ถูกเสิร์ฟตรงจากดิสก์

### 2.4 Tauri shell (`src-tauri/`)

| ไฟล์ | หน้าที่ |
|---|---|
| `src-tauri/src/main.rs` | เรียก `orca_console_lib::run()`; ซ่อนหน้าต่างคอนโซลใน release |
| `src-tauri/src/lib.rs` | bootstrap ทั้งหมด: ตรวจ Node, เตรียม data dir, spawn backend, poll health, เปิด WebView2, Tauri commands (`desktop_version`, autostart, update, open data dir), single-instance, ปิดหน้าต่าง = ซ่อนลง Tray, ออกจากโปรแกรม = ปิด backend |
| `src-tauri/src/server_manager.rs` | หา `node` จาก PATH และบังคับ >= 22, resolve data dir, อ่านพอร์ตจาก `settings.json`, ตรวจพอร์ตว่าง, spawn node แบบไม่มีหน้าต่าง, health check ผ่าน TCP + ตรวจว่า PID ที่ LISTEN เป็น child ของเรา, หยุด child |
| `src-tauri/src/tray.rs` | เมนู System Tray ภาษาไทย: เปิดโปรแกรม, สถานะโหมด + พอร์ต, คัดลอกลิงก์มือถือ, ตรวจอัปเดต, autostart, ออกจากโปรแกรม; รีเฟรชทุก 5 วินาที |
| `src-tauri/tauri.conf.json` | ชื่อ/เวอร์ชัน, resource ที่ bundle (`dist/`, `public/`, `package.json` ไปเป็น `server/...`), NSIS installer, updater endpoint + public key, `csp: null` |
| `src-tauri/build.rs` | ประกาศรายชื่อ Tauri command ให้ permission ถูก generate และสร้าง stub `dist/server.js` เมื่อยังไม่ build |
| `src-tauri/capabilities/default.json` | สิทธิ์ขั้นต่ำของหน้าต่าง `main`; URL ของ backend บน loopback ถูกเพิ่มเป็น capability ตอนรันตามพอร์ตจริง (`grant_loopback_remote_capability`) |
| `src-tauri/Cargo.toml` | dependencies: tauri v2 + tray, autostart, clipboard, dialog, opener, single-instance, updater, `windows-sys` สำหรับตรวจเจ้าของพอร์ต |

### 2.5 Scripts และเทสต์

| ไฟล์ | หน้าที่ |
|---|---|
| `scripts/tauri-build.mjs` | เรียก `cargo tauri build`, ใส่ `--remap-path-prefix=<home>=/build` เพื่อไม่ให้ path ผู้ใช้ติดไปในไบนารี, เปิด/ปิด updater artifacts ตาม `--unsigned`, บังคับมี signing key เมื่อ build แบบ signed |
| `scripts/clean-dist-tests.mjs` | ลบ `*.test.js` ออกจาก `dist/` ก่อน bundle และล้าง staging เก่า |
| `src/app.test.ts` | เทสต์ legacy v1 (`app.ts`) |
| `src/store.test.ts` | เทสต์ Store: migration, path guard, atomic setup, sessions พร้อมกัน, changePassword/rollback, devices, backup, active profile |
| `src/server-v2.test.ts` | เทสต์ HTTP: Gate 0–3, rate limit/lockout, pairing, PC-only routes, settings paths, backup import, remote access |
| `src/adapters/adapters.test.ts` | เทสต์ bot/quota/departments/autopick/remote-access ด้วย fake CLI runner |
| `src-tauri/src/server_manager.rs`, `tray.rs` | `#[cfg(test)] mod tests` อยู่ในไฟล์ (cargo test 23 เทสต์) |

---

## 3. Data flow

1. **โหลดหน้าเว็บ** — เบราว์เซอร์ขอ `/` หรือไฟล์ใน `public/` ผ่าน static server
   (Gate 0 ตรวจ Host เท่านั้น; ไม่มี Sec-Fetch-Site gate เพื่อให้กล้องมือถือเปิด `/#pair=` ได้)
2. **ตรวจสถานะ login** — `app.js` เรียก `GET /api/auth-state` (public) ได้แค่ 4 ฟิลด์หลัก:
   `authenticated`, `needsSetup`, `settingsError`, `isLoopbackDirect`; สถานะ setup จริงจะเห็นเฉพาะ
   direct loopback หรือผู้ที่ล็อกอินแล้ว
3. **ยืนยันตัวตน**
   - ตั้งรหัสครั้งแรก: `POST /api/setup` (PC-only) → scrypt hash ลง `settings.json` → ออก session
   - login: `POST /api/login` → ตรวจ rate limit → scrypt → ออก token (cookie + JSON) → เก็บ SHA-256 ใน `sessions.json`
   - จับคู่มือถือ: คอมหลัก `POST /api/pairing/create` (auth + PC-only) → รหัส 24 ตัว Crockford อายุ 10 นาที
     → มือถือ `POST /api/pairing/redeem` (public) → เก็บ device record ที่มีเฉพาะ hash ใน `devices.json`
     → cookie อายุ 365 วัน
4. **ทุกคำขอ `/api/*`** ผ่านลำดับ: Gate 0 (Host) → Gate 1 (Origin / Sec-Fetch-Site)
   → อ่าน token จาก `Authorization: Bearer` หรือ cookie `orca_session` → match route (ไม่ match = default deny)
   → Gate 2 (loopback-only / auth) → Gate 3 (Content-Type) → อ่าน `remoteAccess.mode` แบบ fail-closed
   → สร้าง `ApiRouteContext` (รวม `clientKey`, `isRemote`, `listenPort`, `delay`) → handler
5. **`GET /api/state`** ประกอบข้อมูลหน้าจอ: settings ที่ตัด credential แล้ว, profiles, active profile,
   options (อ่านผ่าน path guard), departments (CLI + Sunday + config), warnings, quota, remote status,
   devices, `canManageRemoteAccess`; `dataDir` ใส่ให้เฉพาะ direct loopback
6. **บันทึกโปรไฟล์** — `POST /api/profiles` → `validateProfileInput` (ตรวจค่าที่ส่งมาก่อน) → `migrateProfile`
   → `validateProfile` → กันชื่อซ้ำ → เขียน atomic ลง `profiles/` → ถ้าเป็นโปรไฟล์ที่ active อยู่
   จะเขียน `active-profile.json` ใหม่พร้อม `resolvedSlug` และ `effectiveStrategy`
7. **บันทึกการตั้งค่า** — `POST /api/settings` → ประกอบ patch กับค่าปัจจุบัน (`composeSettings`)
   → ตรวจ path ทุกเส้นผ่าน allowed roots → เขียน atomic → พยายาม sync `active-profile.json` (best effort)
8. **สลับโหมดระยะไกล** — `POST /api/remote-access/mode` (PC-only) → `applyRemoteAccessMode` แบบมีคิว:
   observe → teardown ทุกประตู → observe ซ้ำเพื่อพิสูจน์ว่าปิดจริง → เปิดประตูเป้าหมาย → ตรวจสถานะสุดท้าย
   → บันทึก `remoteAccess` ลง settings
9. **โควตา / Auto-pick** — `getQuotaSnapshot` อ่าน `thresholds.json` + `readings/latest.json`;
   ถ้าผลอ่านหาย/เก่าเกิน `maxCacheAgeMinutes` → `orca account list --json` (cache 60 วินาที);
   `reorderByQuota` เป็นฟังก์ชันบริสุทธิ์ ใช้เฉพาะข้อมูลใน snapshot
10. **สำรองข้อมูล** — `GET /api/backup/export` คืน settings ที่ตัด credential, profiles, active profile,
    `departments-config`; **ไม่รวม** `sessions.json`, `devices.json`, `passwordHash`, `passwordSalt`
11. **เดสก์ท็อป** — Tauri start → หา Node >= 22 → data dir → อ่านพอร์ตจาก `settings.json`
    → หา `dist/server.js` (resource หรือโฟลเดอร์ dev) → ตรวจพอร์ตว่าง → spawn node ด้วย
    `HOST=127.0.0.1`, `PORT`, `DATA_DIR`, `ORCA_CONSOLE_MODE=desktop` → poll `/api/health` ทุก 200 ms
    ไม่เกิน 10 วินาที และตรวจว่า PID เจ้าของพอร์ตคือ child → ให้ IPC capability เฉพาะพอร์ตนั้น
    → เปิดหน้าต่าง + Tray; กด X = ซ่อน, “ออกจากโปรแกรม” = `stop_child` แล้ว exit

---

## 4. ขอบเขตระหว่าง source กับ data

**Source** คือทุกอย่างใน repo นี้ (`src/`, `public/`, `src-tauri/`, `scripts/`, docs)
**Data** คือไฟล์ที่แอปเขียน/อ่านตอนรัน และต้องไม่อยู่ใน Git

### 4.1 ตำแหน่ง data dir

ลำดับความสำคัญต่างกันเล็กน้อยระหว่าง entry point (ข้อควรระวัง):

| จุดเข้า | ลำดับ |
|---|---|
| `npm start` (`src/server.ts`) | `DATA_DIR` → `ORCA_CONSOLE_DATA_DIR` → `./data` |
| `Store` default (`store.ts` → `defaultDataDir()`) | `ORCA_CONSOLE_DATA_DIR` → `DATA_DIR` → `./data` |
| Tauri (`server_manager::resolve_data_dir`) | `ORCA_CONSOLE_DATA_DIR` → `DATA_DIR` → `%USERPROFILE%\.orca\console-data` |

ถ้าตั้งค่าทั้งสองตัว ควรตั้งให้ตรงกัน หรือตั้งตัวเดียวให้ชัดเจน
ในเอกสารนี้ใช้ `%USERPROFILE%\.orca\console-data` เป็น **placeholder** ของเครื่องจริงเท่านั้น

Tauri ส่ง `DATA_DIR` ที่ resolve แล้วให้ Node backend เสมอ ดังนั้นฝั่ง Node จึงเห็นค่าเดียวกัน

### 4.2 ไฟล์ใน data dir

| ไฟล์ | เนื้อหา |
|---|---|
| `settings.json` | Schema v2: `optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath`, `coordinatorProvider`, `passwordHash`/`passwordSalt` (ถ้ามี), `server {port, bindHost}`, `remoteAccess`, `desktop`, `globalBlocked` |
| `profiles/<slug>-<id8>.json` | โปรไฟล์ Schema v2 (departments → workers/reviewers/escalation/swarm/autoPick/blocked) |
| `active-profile.json` | snapshot ที่ activate แล้ว: `sources`, `globalBlocked`, แผนกพร้อม `botName`/`label`/`resolvedSlug`/`effectiveStrategy` |
| `sessions.json` | `{ schemaVersion: 1, sessions: [...] }` เก็บเฉพาะ `tokenHash` (SHA-256), เวลา, `rememberMe`, `clientType`, `label` |
| `devices.json` | `{ schemaVersion: 1, devices: [...] }` เก็บเฉพาะ `tokenHash` (SHA-256), ชื่อ, `lastUsedAt`, user-agent summary |
| `departments-config.json` | `version: 1`, `hidden`, `overrides`, `custom`, `discoveredBotsCache` |
| `backups/pre-v2-<timestamp>/` | สำเนาไฟล์ก่อน migrate v1 → v2 |
| `setup.lock` | lockfile ชั่วคราว أثناءตั้งรหัสครั้งแรก (ถูกลบใน `finally`) |

### 4.3 ไฟล์ภายนอกที่อ่านอย่างเดียว

- `<repo>` ไม่เคยเขียนทับไฟล์ของซันเดย์
- อ่านได้เฉพาะ `.json` ภายใต้ allowed roots:
  `%USERPROFILE%\.orca`, `<DATA_DIR>` และ path เพิ่มเติมจาก `ORCA_CONSOLE_ALLOWED_READ_ROOTS`
  (คั่นด้วย `path.delimiter`)
- ตัวอย่างแหล่งข้อมูล (placeholder): `%USERPROFILE%\.orca\bots\sunday\data\departments.json`,
  `...\thresholds.json`, `...\readings\latest.json`

`validateAllowedReadPath` ปฏิเสธ null byte, UNC (`\\...`, `//...`), device path (`\\?\...`, `\\.\...`),
นามสกุลที่ไม่ใช่ `.json` และ path ที่ `realpath` หลุดออกนอก allowed roots (symlink escape)

---

## 5. กฎความปลอดภัยที่ห้ามทำแตก

### 5.1 Gate 0–3 (`src/server-v2.ts`)

| Gate | ตรวจอะไร | ผลเมื่อผิด |
|---|---|---|
| **Gate 0** | `Host` ต้องรูปแบบถูก (ไม่ว่าง, ≤255, ไม่มีช่องว่าง/`@`/`/`/`\`/`?`/`#`/control, ไม่มี comma) และถ้าเป็น direct loopback ต้องเป็น `127.0.0.1:<port>`, `localhost:<port>` หรือ `[::1]:<port>` ของพอร์ตที่ฟังจริง (พอร์ต 80 ใส่หรือไม่ใส่ก็ได้) | malformed → 400, host ไม่อยู่ใน allowlist → 403 |
| **Gate 1** | เฉพาะ `/api/*`: ถ้ามี `Origin` ต้องตรง origin ที่คาด (จาก `Host` หรือ `X-Forwarded-Host` + `X-Forwarded-Proto` เมื่อมาจาก loopback proxy) และ `Sec-Fetch-Site` ต้องเป็น `same-origin` หรือ `none` | 403 |
| **Gate 2** | route ที่ `loopbackOnly` ต้องเป็น `isLoopbackDirect`; route `auth` ต้องมี session/pass; route `health` เปิดให้ direct loopback หรือผู้ที่ล็อกอิน | 403 / 401 |
| **Gate 3** | route ที่เปลี่ยนข้อมูลต้องส่ง `application/json` (มี body หรือไม่มีก็ตามที่กำหนด) | 415 |

`isLoopbackDirect` = socket เป็น loopback **และ** ไม่มี proxy header ใดๆ **และ** Host ผ่าน allowlist
**และ** Origin (ถ้ามี) เป็น same-origin **และ** Sec-Fetch-Site (ถ้ามี) ไม่ใช่ cross-site

Static file ถูกเสิร์ฟหลัง Gate 0 แต่ก่อน Gate 1 โดยตั้งใจ (กล้องมือถือเปิด `/#pair=` ได้)
และ resolve ผ่าน `realpathSync` ให้อยู่ใต้ `public/` เท่านั้น

### 5.2 PC-only (direct loopback เท่านั้น)

Routes ที่ประกาศ `loopbackOnly` ใน `API_ROUTES`:

- `POST /api/setup`
- `POST /api/pairing/create`
- `DELETE /api/pairing/pending`
- `POST /api/devices/revoke-all`
- `POST /api/remote-access/mode`

การตรวจ PC-only ภายใน handler (route ไม่ได้ประกาศ `loopbackOnly` แต่ตรวจเอง):

- `POST /api/settings`: ห้ามแก้ `remoteAccess`, `server`, `desktop` จากระยะไกล และห้ามเปลี่ยน
  `optionsPath` / `sundayThresholdsPath` / `sundayLatestReadingPath` (ยอมรับได้ถ้าส่งค่าเดิมมา)
- `POST /api/backup/import`: ถ้า payload มี `settings` ต้องเป็น direct loopback เท่านั้น
- `POST /api/change-password`: ตัวเลือกเพิกถอนอุปกรณ์ที่จับคู่ (`signOutAllDevices` /
  `revokePairedDevices` / `allDevices`) เป็น PC-only; มือถือเปลี่ยนรหัสผ่านได้แต่ต้องไม่ติ๊ก
- `POST /api/logout`: `allDevices` ล้างเซสชันรหัสผ่านทั้งหมดเสมอ แต่จะล้างอุปกรณ์ที่จับคู่ทั้งหมด
  เฉพาะ direct loopback; มือถือจึงเพิกถอน per-device pass ของเครื่องอื่นไม่ได้ (แต่ล้างเซสชันรหัสผ่านได้ — ดู §11)

### 5.3 Trusted client-IP header ต่อโหมด (`getClientKey`)

| สภาพ request | โหมด | key ที่ใช้ |
|---|---|---|
| loopback + ไม่มี proxy header | ใดๆ | `loopback-direct` ถ้า Host/Origin ผ่าน ไม่งั้น `untrusted-loopback:<ip>` |
| loopback + มี proxy header | `cloudflare-tunnel` | `cf-connecting-ip` (ถ้าถูกต้อง) ไม่งั้น rightmost `X-Forwarded-For` |
| loopback + มี proxy header | `tailscale-funnel` / `tailscale-serve` | rightmost `X-Forwarded-For` เท่านั้น |
| loopback + มี proxy header | `off` | `untrusted-proxy:<socket ip>` (ถือว่า header ปลอม) |
| ไม่ใช่ loopback | ใดๆ | `ip:<socket ip>` |

ค่าทางซ้ายของ `X-Forwarded-For` และ `CF-Connecting-IP` ที่ส่งมาในโหมดอื่น **ห้าม** มีผลต่อ key
เพราะผู้โจมตีปลอมได้; ใช้ค่าที่ proxy ในเครื่องต่อท้ายเท่านั้น

### 5.4 Rate limit / lockout

ใช้ limiter เดียวร่วมกันทั้ง `POST /api/login` และ `POST /api/pairing/redeem` (`src/rate-limit.ts`):

- หน้าต่างนับผลล้มเหลว: **10 นาที**
- ครบ **5 ครั้ง** ในหน้าต่าง → ล็อก key นั้น **15 นาที** (ตอบ `429` + `Retry-After`)
- ครั้งที่ 3 และ 4 ของชุด มี progressive delay **1,000 ms** และ **3,000 ms**
- request ที่มาจากระยะไกล (`isRemote`) ยังมี bucket รวม: 15 ครั้งใน 10 นาที → ล็อกทั้ง bucket 10 นาที
- login สำเร็จล้างสถานะ key นั้น
- scrypt ถูกจำกัดให้รันพร้อมกันไม่เกิน 2 งาน (`ScryptSemaphore`) เกินแล้วตอบ `429`

ห้ามลดจำนวนครั้ง/เวลาล็อกโดยไม่แก้ docs และเทสต์ (`server-v2.test.ts`)

### 5.5 รหัสผ่าน / session / device / pairing

- รหัสผ่าน: 8–128 ตัวอักษร, scrypt (async) + salt 16 ไบต์, hash 64 ไบต์, เปรียบเทียบแบบ timing-safe
- Session: token สุ่ม 32 ไบต์ base64url, เก็บเฉพาะ SHA-256 ใน `sessions.json`,
  อายุ 7 วัน หรือ 30 วันเมื่อ `rememberMe`
- Device (per-device pass): token สุ่ม 32 ไบต์, เก็บเฉพาะ SHA-256 ใน `devices.json`,
  cookie อายุ 365 วัน, อัปเดต `lastUsedAt` แบบ throttle ≥ 5 นาที
- Pairing code: 120-bit (15 ไบต์) เข้ารหัส Crockford Base32 = 24 ตัว, แสดงเป็นกลุ่ม 4 ตัว,
  อายุ 10 นาที, ใช้ได้ครั้งเดียว, เก็บเฉพาะ hash ในหน่วยความจำ (ไม่ลงดิสก์),
  แลกแบบ synchronous/atomic ก่อนออก token
- Cookie `orca_session`: `HttpOnly; SameSite=Strict; Path=/` และเพิ่ม `Secure` เมื่อ request เป็น HTTPS
  (ตรวจ `socket.encrypted` หรือ `X-Forwarded-Proto: https` จาก loopback proxy)
- ห้ามเก็บ raw token/password ลงดิสก์หรือ log

### 5.6 Fail-closed และ path guard

- `settings.json` มีอยู่แต่อ่าน/parse ไม่ได้ หรือ credential คู่ไม่ครบ/รูปแบบผิด → `SettingsCorruptError`
  → API ตอบ `503` และห้าม fallback เป็น “ยังไม่ตั้งรหัส”
- การอ่านไฟล์ภายนอกทุกครั้งต้องผ่าน `validateAllowedReadPath` (ดู §4.3)
- static file ต้องผ่าน `realpathSync` และอยู่ใต้ `public/`

### 5.7 Backup

- export ตัด `passwordHash`, `passwordSalt`, `sessions.json`, `devices.json` ออกเสมอ
- import **ห้ามเขียนทับ credential ของเครื่องนี้** ไม่ว่าไฟล์จะแนบมาแบบใด
- import จะตรวจทุกส่วนให้ผ่านก่อน แล้วจึงเขียน (ไม่เขียนบางส่วนถ้าตรวจไม่ผ่าน)
- remote caller นำเข้า backup ที่มี `settings` ไม่ได้ (PC-only)

### 5.8 หลักทั่วไป

- เซิร์ฟเวอร์ bind `127.0.0.1` เสมอในทุกโหมด; ห้าม bind `0.0.0.0`
- คำสั่ง CLI ทุกตัวใช้ `execFile` (ไม่มี shell string) และมี timeout
- ห้าม commit secret, token, อีเมลจริง, IP จริง, path ส่วนตัว; signing key อยู่นอก repo
- ยังไม่มี security headers/CSP (ดู §11)

---

## 6. เครื่องมือที่ต้องติดตั้ง

| สิ่งที่ต้องมี | ใช้ทำอะไร | หมายเหตุ |
|---|---|---|
| **Node.js >= 22 LTS** | รัน server, build TypeScript, เทสต์ | `package.json` บังคับ `>=22`; Tauri ตรวจ `node --version` จาก PATH |
| npm | ติดตั้ง dependency และรัน script | มากับ Node |
| **Rust stable** | build Tauri | `src-tauri/Cargo.toml` ระบุ `rust-version = "1.77"`; ใช้รุ่นใหม่กว่าได้ |
| **Visual Studio 2022 Build Tools** | MSVC + Windows SDK สำหรับ Rust | เลือก workload “Desktop development with C++” |
| **WebView2 Runtime** | หน้าต่างโปรแกรม Windows | Windows 11 มีมาให้; Windows 10 ใช้ Evergreen Runtime |
| **Tauri CLI v2** | `cargo tauri ...` | `cargo install tauri-cli --version "^2"` |
| Tailscale (ไม่บังคับ) | โหมด `tailscale-funnel` / `tailscale-serve` | ต้องล็อกอิน + เปิด MagicDNS/HTTPS + Funnel ACL |
| cloudflared (ไม่บังคับ) | โหมด `cloudflare-tunnel` | ต้องมีโดเมนส่วนตัว + Named Tunnel + Cloudflare Access; ห้ามใช้ Quick Tunnel |

ติดตั้ง dependency ของ repo ด้วย `npm install` (ไม่มี dependency runtime นอกจาก Node stdlib;
`devDependencies` มี TypeScript กับ `@types/node`)

---

## 7. วิธีรัน

### 7.1 เว็บ (จากซอร์ส)

```sh
npm install
npm start
```

- `npm start` = `npm run build` (tsc → `dist/`) แล้ว `node dist/server.js`
- เปิด `http://127.0.0.1:3000`
- เปลี่ยนพอร์ตด้วย env `PORT` (เช่น PowerShell: `$env:PORT = '34123'`)
- เปลี่ยน data dir ด้วย env `DATA_DIR` หรือ `ORCA_CONSOLE_DATA_DIR`
- **หมายเหตุ:** entry นี้ใช้ `PORT` (default 3000) โดยตรง ไม่ได้อ่าน `settings.server.port`;
  ค่าใน settings มีผลกับโหมดเดสก์ท็อปที่ Tauri อ่านไป spawn

ครั้งแรกที่เปิด จะเห็นหน้า setup เฉพาะเมื่อเข้าแบบ direct loopback; ตั้งรหัสผ่าน 8–128 ตัวอักษร
จากนั้นเข้าได้ด้วยรหัสผ่านหรือจับคู่มือถือ

ทดสอบ smoke แบบไม่แตะข้อมูลจริง (PowerShell):

```powershell
$env:DATA_DIR = Join-Path $env:TEMP 'orca-console-smoke'
$env:PORT = '34123'
npm start
# อีกหน้าต่าง:
Invoke-WebRequest http://127.0.0.1:34123/api/health -UseBasicParsing
```

ผลที่คาด: `200` และ JSON `{"ok":true,"version":"2.0.0","mode":"off","port":34123,"bindHost":"127.0.0.1"}`

### 7.2 โปรแกรม Windows (Tauri)

```sh
npm install
npm run build        # ให้มี dist/server.js จริงก่อนเปิด dev
npm run tauri:dev
```

- ต้องมี Rust + VS Build Tools + Tauri CLI + WebView2
- `tauri:dev` เรียก `cargo tauri dev`; ครั้งแรกหรือหลังแก้ `src/` ให้รัน `npm run build` ก่อน
  เพื่อให้มี `dist/server.js` จริง (MODE dev ไม่ได้รัน `beforeBuildCommand`)
- data dir เริ่มต้น: `%USERPROFILE%\.orca\console-data`
- ถ้าไม่พบ Node หรือเวอร์ชัน < 22 จะขึ้น Dialog ภาษาไทยพร้อมลิงก์ nodejs.org แล้วปิดโปรแกรม
- ถ้าพอร์ตไม่ว่าง จะขึ้น Dialog “เริ่มเซิร์ฟเวอร์ไม่สำเร็จ” (ไม่ไปเกาะเซิร์ฟเวอร์ของโปรเซสอื่น)

---

## 8. วิธีทดสอบ

```sh
npm test
```

เทสต์นี้จะ build ก่อน แล้วรัน `node --test` กับ 4 ไฟล์:
`dist/app.test.js`, `dist/store.test.js`, `dist/adapters/adapters.test.js`, `dist/server-v2.test.js`
(ณ เวอร์ชัน 2.0.0 มี 170 เทสต์)

```sh
cd src-tauri
cargo test
```

เทสต์ Rust อยู่ใน `server_manager.rs` และ `tray.rs` (ณ เวอร์ชัน 2.0.0 มี 23 เทสต์)
บางเทสต์จะ skip ถ้าเครื่องไม่มี `node` ใน PATH

คำสั่งเสริม:

```sh
npm run build      # แค่ compile TypeScript
npm test           # build + unit/integration ทั้งหมด
```

เทสต์ถูกออกแบบให้ inject `CliRunner`, นาฬิกา และ `delay` ได้ จึงไม่ spawn Tailscale/Cloudflare จริง
และไม่ต้องรอเวลาจริง

---

## 9. วิธี build / เซ็น / ปล่อย release

### 9.1 Build

```sh
npm run tauri:build:unsigned   # build ท้องถิ่น ไม่ต้องมี signing key
npm run tauri:build            # release build เปิด updater artifacts (ต้องมี key)
```

- ทั้งสองคำสั่งรัน `npm run build` ก่อน แล้วเรียก `scripts/tauri-build.mjs`
- script ใส่ `--remap-path-prefix=<home>=/build` เพื่อไม่ให้ path ผู้ใช้ติดไปในไบนารี
- `tauri:build` จะหยุดทันทีถ้าไม่ได้ตั้ง `TAURI_SIGNING_PRIVATE_KEY`
- `beforeBuildCommand` ลบ `*.test.js` ออกจาก `dist/` และล้าง staging เก่า
- ไฟล์ที่ bundle: `../dist/` → `server/dist/`, `../public/` → `server/public/`, `../package.json` → `server/package.json`
- ผลลัพธ์ (unsigned หรือ signed): `src-tauri/target/release/bundle/nsis/`
  (ตัวติดตั้ง `.exe`; signed build มี `.nsis.zip` และ `.nsis.zip.sig` เพิ่ม)

### 9.2 เซ็นและ publish

ทำตามหัวข้อ **“Owner: signing a release” ใน `README.md`** เท่านั้น (ไม่คัดลอก secret มาที่นี่):

- ตั้ง `TAURI_SIGNING_PRIVATE_KEY` และ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` จาก key ที่เก็บ **นอก repo**
- build, เก็บ `.exe` + `.nsis.zip` + `.sig`
- สร้าง `latest.json` ที่มี `signature` และ URL ของ artifact
- `gh release create v<version> ...` (แอปตรวจ `releases/latest/download/latest.json`)
- ทดสอบอัปเดตจากรุ่นเซ็นแล้วไปรุ่นเซ็นแล้ว และทดสอบว่าไฟล์ที่ถูกแก้/ลายเซ็นผิดถูกปฏิเสธ
- ตรวจ public key id ใน `src-tauri/tauri.conf.json` กับไฟล์ `.pub` ของ keypair จริงก่อนปล่อยทุกครั้ง

ห้ามเก็บ private key, passphrase หรือไฟล์ `.sig` ที่ยังไม่ publish ลง repo

---

## 10. วิธีเปลี่ยนหรือเพิ่มฟีเจอร์

ลำดับที่ควรทำ:

1. **สัญญาข้อมูล** — ถ้าเพิ่ม/เปลี่ยนฟิลด์ที่ใช้ร่วมกัน แก้ `src/types.ts` ก่อน
   และเพิ่ม default/normalize ใน `src/migration.ts`
2. **Validation** — เพิ่มขอบเขตใน `src/policy.ts` (ตรวจค่าที่ส่งมาก่อน migrate เพื่อไม่ให้ค่าเกินช่วง
   ถูกกลืนเป็น default เงียบๆ)
3. **Persistence** — เพิ่มใน `src/store.ts` โดยใช้ atomic write (temp + rename) และไม่เขียนไฟล์ซันเดย์
4. **REST route** — เพิ่ม handler ใน `src/routes.ts`, เพิ่ม entry ใน `API_ROUTES`
   (method, pattern, `access`, `loopbackOnly`) และถ้ามี body ต้องเพิ่ม id ใน
   `JSON_BODY_ROUTE_IDS` หรือ `OPTIONAL_BODY_ROUTE_IDS` ใน `src/server-v2.ts`
   เพื่อให้ Gate 3 ทำงาน
5. **Frontend** — เพิ่ม API call/UI ใน `public/app.js` หรือ component ที่เกี่ยวข้อง;
   escape ข้อความด้วย `esc()` และห้ามโหลด CDN
6. **Tauri command (ถ้ามี)** — เพิ่มใน `src-tauri/src/lib.rs`, ประกาศใน `src-tauri/build.rs`,
   เพิ่ม permission ใน `src-tauri/capabilities/default.json` และ `REMOTE_PERMISSIONS`
   ถ้า frontend ต้องเรียกผ่าน IPC
7. **เทสต์** — เพิ่มในไฟล์เทสต์ที่ตรงหมวด (`store.test.ts`, `server-v2.test.ts`,
   `adapters.test.ts`, `app.test.ts`) หรือ `#[cfg(test)]` ใน Rust;
   ใช้ fake runner/clock แทนการเรียก CLI หรือรอเวลาจริง
8. **เอกสาร** — ถ้าพฤติกรรม/สัญญาเปลี่ยน ต้องแก้ `docs/design/01-architecture.md`,
   `03-implementation-plan.md`, `04-acceptance-criteria.md` ตามส่วนที่เกี่ยวข้อง;
   แก้ `docs/HANDBOOK.md` และ `.agents/skills/orca-console/SKILL.md` เมื่อข้อมูลเดิมผิด;
   แก้ `README.md` เมื่อสิ่งที่ผู้ใช้เห็นเปลี่ยน
9. **ตรวจความปลอดภัย** — ยืนยันว่าไม่ลด Gate 0–3, PC-only list, rate limit, hashed storage,
   backup rules; ไม่มี secret/path ส่วนตัวหลุด
10. **รัน** `npm test`, `cd src-tauri && cargo test` และ smoke test ถ้าแตะ server/desktop

สิ่งที่ต้องอัปเดตพร้อมกันทุกครั้ง: **โค้ด + เทสต์ + design doc (ถ้าพฤติกรรมเปลี่ยน) + HANDBOOK + skill**

---

## 11. งานที่ยังเปิดอยู่ / ข้อจำกัดที่รู้

รายการเหล่านี้ **ยังไม่บล็อก PR ปัจจุบัน** แต่ต้องตัดสินใจ/แก้ก่อนใช้งานจริงเต็มรูปแบบ:

1. **Security headers / CSP** — server ยังไม่ส่ง CSP, `X-Content-Type-Options`, `X-Frame-Options`,
   `Referrer-Policy` ฯลฯ และ `src-tauri/tauri.conf.json` ตั้ง `"csp": null`
   ต้องออกแบบ CSP ให้เข้ากับ inline style ที่ component สร้าง และทดสอบหน้าเว็บ/เดสก์ท็อป
2. **คิวเดียวสำหรับ `settings.json`** — `saveSettings`, `setupPasswordAtomic`, `changePassword`,
   `importBackup` ต่างอ่าน-แก้-เขียนไฟล์เดียวกัน มีเพียง setup/password queue ภายใน `Store`
   และคิว `sessions.json` (ต่อ DATA_DIR จริง) เท่านั้นที่ serialize
   การเขียน settings พร้อมกันอาจสูญค่า ต้องทำ write queue ระดับไฟล์หรือระดับ DATA_DIR
3. **ขอบเขต token ใน JSON ของ login/setup** — `POST /api/login` และ `POST /api/setup`
   คืน `token` ใน body พร้อม cookie; ฝั่ง browser ใช้ cookie แต่ token ใน body อาจรั่วผ่าน log/
   extension/XSS ได้ ต้องตัดสินใจว่าจะคงไว้สำหรับ API client หรือเอาออก
4. **`logout allPasswordSessions` จากมือถือ** — `POST /api/logout` ที่มี `{ allPasswordSessions: true }`
   (หรือ `{ allDevices: true }` ซึ่งล้างเซสชันรหัสผ่านทั้งหมดเช่นกัน) เป็น route `auth` ไม่ใช่
   `loopbackOnly` มือถือที่จับคู่จึงล้างเซสชันรหัสผ่านทั้งหมดได้ แบบยังไม่ได้กำหนดใน design
   (อุปกรณ์ที่จับคู่ยังอยู่ เพราะ bulk device revoke เป็น PC-only)
5. **normalize `departmentsConfig` ตอน import** — `importBackup` เขียน `payload.departmentsConfig`
   ดิบลงไฟล์ (ไม่ผ่าน `normalizeDepartmentsConfig` เหมือน `POST /api/departments/config`)
   backup ที่ผิดรูปอาจทำให้ config เพี้ยน ควร normalize ก่อนเขียน
6. **ไม่มี Job Object สำหรับ `node.exe` เมื่อ kill แรง** — Tauri ปิด child ตอนออกจากโปรแกรม/
   ติดตั้งอัปเดต แต่ถ้าโปรเซส Orca Console ถูก force-kill, `node.exe` อาจค้างและยึดพอร์ต
   เปิดครั้งถัดไปจะเจอ “เริ่มเซิร์ฟเวอร์ไม่สำเร็จ” (W5 ข้อ 10); ทางแก้คือ Job Object ที่มี
   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
7. **Tailscale Funnel จริง + QR มือถือจริงยังไม่ทดสอบ** — เทสต์ทั้งหมดใช้ fake CLI;
   ต้องทดสอบ Funnel/Serve/Cloudflare Named Tunnel บนเครื่องจริงและสแกน QR ด้วยมือถือจริง
   (ระหว่างพัฒนาห้ามเปิด Funnel ค้างไว้)

---

## 12. ข้อที่แบบ (design) กับโค้ดยังไม่ตรงกัน

สรุปจาก `report-friday.md` และตรวจซ้ำกับไฟล์ ณ เวอร์ชันนี้:

1. **`RemoteAccessStatus` §3.4.2** — report ระบุว่าแบบยังไม่มี `mismatch`, `funnelState`,
   `serveState`, `installation`, `unverifiedDoors`; ตรวจไฟล์ปัจจุบันพบว่า
   `docs/design/03-implementation-plan.md` §3.4.2 **มีครบทั้ง 5 ฟิลด์แล้ว** (บรรทัดประมาณ 281–312)
   ข้อนี้จึงถือว่าปิดแล้ว
2. **`AutoPickResult.thresholdsUsed`** — โค้ด `src/adapters/autopick.ts` คืน `thresholdsUsed`
   (ฟิลด์ที่ 6) แต่ §3.4.2 ยังระบุแค่ 5 ฟิลด์; ต้องเพิ่มในแบบ
3. **Fallback ของไฟล์ thresholds** — `01-architecture.md` §1.4.1 บอกว่าถ้าอ่าน `thresholds.json`
   และฟิลด์ `thresholds` ใน `latest.json` ไม่ได้จึงคืน `unavailable`
   แต่ `03-implementation-plan.md` §3.5 W2 บอกให้อ่านเกณฑ์จาก `thresholds.json` ไฟล์เดียว
   และถ้าอ่านไม่ได้ให้ `thresholdsLoaded: false` ทันที
   โค้ดจริง (`src/adapters/quota.ts`) อ่านเฉพาะ `settings.sundayThresholdsPath`
   และไม่ใช้ `thresholds` ที่ฝังใน `latest.json` → **โค้ดตรงกับ 03; 01 ต้องแก้**
4. **`POST /api/logout` §3.4.3** — แบบระบุ body แค่ `{ allDevices? }`
   แต่โค้ดรองรับ `{ allPasswordSessions: true }` (ล้างเฉพาะ `sessions.json`, ไม่แตะ devices)
   และ frontend ใช้ปุ่ม “ออกจากระบบทุกเซสชันรหัสผ่าน”; ต้องเพิ่มในแบบ
5. **มือถือเปลี่ยนรหัสผ่าน + ติ๊ก “ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย”** — แบบไม่ได้กำหนดว่า
   มือถือทำได้หรือไม่; โค้ดตัดสินให้เป็น PC-only (`changePassword` ตรวจ `loopbackDirect`)
   และ UI ซ่อน checkbox บนมือถือ ต้องบันทึกคำตัดสินนี้ใน design/owner decisions

---

## 13. ตาราง REST API (จาก `src/routes.ts`)

`access`: public = ไม่ต้องล็อกอิน, auth = ต้องมี session/pass, health = direct loopback หรือ auth
`PC-only` = `loopbackOnly` หรือตรวจเองใน handler

| Method | Path | access | PC-only | หมายเหตุ |
|---|---|---|---|---|
| GET | `/api/health` | health | – | `{ok, version, mode, port, bindHost}` |
| GET | `/api/auth-state` | public | – | 4 ฟิลด์หลัก; รายละเอียดเพิ่มเมื่อ login/PC |
| POST | `/api/setup` | public | ✓ | ตั้งรหัสครั้งแรก |
| POST | `/api/login` | public | – | rate limit + scrypt + session |
| POST | `/api/pairing/redeem` | public | – | แลกรหัสจับคู่ |
| POST | `/api/pairing/create` | auth | ✓ | สร้างรหัส 10 นาที |
| DELETE | `/api/pairing/pending` | auth | ✓ | ยกเลิกรหัสที่ยังไม่ใช้ |
| POST | `/api/devices/revoke-all` | auth | ✓ | เพิกถอนอุปกรณ์ทั้งหมด |
| GET | `/api/devices` | auth | – | รายการอุปกรณ์ (ไม่คืน hash) |
| DELETE | `/api/devices/:id` | auth | – | เพิกถอนรายเครื่อง |
| GET | `/api/remote-access` | auth | – | สถานะ 4 ประตู |
| POST | `/api/remote-access/mode` | auth | ✓ | สลับโหมด |
| POST | `/api/logout` | auth | – | `{}` / `{allPasswordSessions}` / `{allDevices}` (bulk devices PC-only) |
| POST | `/api/change-password` | auth | – (ตัวเลือก revoke เป็น PC-only) | all-or-nothing + rollback |
| GET | `/api/state` | auth | – | ข้อมูลหน้าจอทั้งหมด |
| POST | `/api/profiles/new` | auth | – | สร้างโปรไฟล์เริ่มต้น |
| POST | `/api/profiles` | auth | – | บันทึกโปรไฟล์ |
| DELETE | `/api/profiles/:id` | auth | – | ลบโปรไฟล์ |
| POST | `/api/active` | auth | – | ตั้งโปรไฟล์ที่ใช้งาน |
| POST | `/api/warnings` | auth | – | ตรวจคำเตือนของโปรไฟล์ |
| POST | `/api/settings` | auth | บางฟิลด์ | path/remote/server/desktop เป็น PC-only |
| GET | `/api/departments` | auth | – | sync แผนก + config |
| POST | `/api/departments/config` | auth | – | บันทึก config แผนก |
| GET | `/api/quota` | auth | – | snapshot โควตา |
| POST | `/api/autopick/preview` | auth | – | จัดลำดับตัวอย่าง |
| GET | `/api/backup/export` | auth | – | ไม่มี credential/sessions/devices |
| POST | `/api/backup/import` | auth | ถ้ามี settings | ตรวจทั้งหมดก่อนเขียน |

Body limits: auth routes 16 KiB, data routes 1 MiB; เกิน → 413; JSON ผิด → 400; Content-Type ผิด → 415

---

## 14. แก้ปัญหาที่พบบ่อย

| อาการ | สาเหตุ/ทางแก้ |
|---|---|
| เปิดหน้าแล้วขึ้น `503` / “settings เสียหาย” | `settings.json` parse ไม่ได้หรือ credential คู่ไม่ครบ; กู้จาก `backups/pre-v2-*` หรือแก้ไฟล์ด้วยมือ (อย่าลบแล้วปล่อยให้ว่างเพราะจะกลายเป็นยังไม่ตั้งรหัส) |
| มือถือกดสร้างรหัสจับคู่/สลับโหมดไม่ได้ | เป็น PC-only ตามดีไซน์; ต้องทำบนคอมหลัก |
| `429` | ติด rate limit/lockout; รอตาม `Retry-After` (สูงสุด 15 นาที หรือ bucket รวม 10 นาที) |
| เดสก์ท็อปขึ้น “เริ่มเซิร์ฟเวอร์ไม่สำเร็จ” | พอร์ตถูกใช้อยู่ (เช่น `npm start` ค้าง/`node.exe` เก่า) หรือ health ของโปรเซสอื่น; ปิดโปรเซสที่ยึดพอร์ต |
| ขึ้น Dialog “ต้องติดตั้ง Node.js 22” | `node` ไม่อยู่ใน PATH หรือเวอร์ชัน < 22 |
| Cloudflare เปิดไม่ได้ | ต้องมี Named Tunnel + โดเมน + Access; ระบบปฏิเสธ `trycloudflare.com` |
| Tailscale เปิดไม่ได้ | ยังไม่ล็อกอิน/ไม่เปิด MagicDNS/HTTPS/Funnel ACL; ดู `setupSteps` ในสถานะ |
| อัปเดตไม่ทำงาน | ตรวจ `latest.json`, signature, URL และ public key id ใน `tauri.conf.json` |
| ข้อมูลไม่อยู่ที่ที่คิด | ตรวจ `DATA_DIR`/`ORCA_CONSOLE_DATA_DIR` และโหมด (web ใช้ `./data`, desktop ใช้ `%USERPROFILE%\.orca\console-data`) |

---

## 15. เอกสารที่เกี่ยวข้อง

- `README.md` — วิธีใช้สำหรับผู้ใช้ + วิธีเซ็น release
- `docs/design/01-architecture.md` — สถาปัตยกรรมและความปลอดภัย
- `docs/design/03-implementation-plan.md` — สัญญา interface / REST / ขั้นตอนงาน
- `docs/design/04-acceptance-criteria.md` — เกณฑ์ตรวจรับ
- `docs/design/06-ux-ui.md` — UX/UI
- `docs/design/07-owner-decisions.md` — คำตัดสินเจ้าของ
- `.agents/skills/orca-console/SKILL.md` — สกิลสำหรับ AI ที่ทำงานใน repo นี้

> เมื่อแก้ระบบแล้ว หัวข้อใดในไฟล์นี้กลายเป็นเท็จ **ต้องแก้ทันทีใน commit เดียวกัน**
> และปรับ skill ให้ตรงกันด้วย
