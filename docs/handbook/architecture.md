# Orca Console — Architecture and data flow

คู่มือส่วนนี้อธิบายโค้ดจริง (เวอร์ชัน 2.0.0) สำหรับคนหรือ AI ที่จะทำงานต่อ
`docs/design/` เป็นเพียงพื้นหลัง หากโค้ดกับแบบไม่ตรงกัน ให้ยึดโค้ดและบันทึกส่วนต่างไว้ใน
[`known-issues.md`](./known-issues.md)

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md)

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
| `src/types.ts` | สัญญาข้อมูลกลาง Schema v2: `Settings`, `AuthSettings`, `Profile`, `ActiveProfile`, `PairedDeviceRecord`, `SessionRecord`, `SundayThresholds`, `Choice`, `BlockedRule`, `ChangePasswordResult`, `ResetPasswordOptions`/`ResetPasswordResult`, `SecurityAuditEntry` และค่าคงที่ (อายุเซสชัน, อายุรหัสจับคู่, ขอบเขตรหัสผ่าน, `RESET_*`, `SECURITY_AUDIT_MAX_ENTRIES`) ห้ามเปลี่ยนชื่อฟิลด์โดยไม่แก้ทุกฝ่าย |
| `src/migration.ts` | แปลง v1 → v2 และ normalize ค่า (`migrateSettings`, `migrateProfile`, `defaultSettings`, `defaultAuth`, `defaultProfile`) เติมค่าเริ่มต้นที่ปลอดภัย (`auth.requirePasswordOnPc = true`), บังคับ `server.bindHost = '127.0.0.1'`, ตรวจ `passwordHash`/`passwordSalt` แบบ fail-closed (`validateStoredCredentials`) |
| `src/store.ts` | `Store` ชั้นข้อมูลจริง: `init()` (สร้างโฟลเดอร์ + migrate ใต้ `settings.lock` + สำรอง `backups/pre-v2-*`), `defaultDataDir()` (`DATA_DIR` > `ORCA_CONSOLE_DATA_DIR` > `./data`), settings read/write แบบ atomic ใต้คิว + cross-process `settings.lock` และ `server.lock` (serialize การยึด/ตรวจซ้ำ/กู้ stale lock/ปล่อย ใต้ OS guard `withLockGuard`), sessions (เก็บ hash; `resetPassword` อ่านแบบ strict และยืนยันการเขียนจริง), devices (เก็บ hash), pending pairing (เก็บเฉพาะ hash ใน `pending-pairing.json` และลบแบบ fail-closed `unlinkSync`), `changePassword` แบบ all-or-nothing + rollback, `setRequirePasswordOnPc` (ปฏิเสธ ON→OFF เมื่อยังไม่มีรหัสผ่าน), `resetPassword` (ล้าง `sessions.json` + ลบ `pending-pairing.json` ใน transaction + คง `devices.json` + cooldown 60 วิ / 3 ใน 15 นาที + `security-audit.jsonl` แบบตรวจ schema เข้มงวด, ทุก writer คงบรรทัดเสียไม่เขียนทับ, และคืน `ROLLBACK_PARTIAL`/`ROLLBACK_FAILED` เมื่อกู้คืนบางส่วน/ทั้งหมดไม่สำเร็จ), profiles/`active-profile.json`, `exportBackup`/`importBackup` |
| `src/reset-password-cli.ts` | ตัวช่วยรีเซ็ตรหัสผ่านออฟไลน์ (`npm run reset-password` หรือเรียกจาก Tauri Tray ด้วย `--yes-physical-confirm --json`; รองรับ `--help`/`-h`) — ใช้ `defaultDataDir()` เดียวกับเว็บ (`DATA_DIR` > `ORCA_CONSOLE_DATA_DIR` > `./data`), ไม่มี HTTP route, ต้องปิดเซิร์ฟเวอร์ก่อน (ยึด `server.lock` แบบ exclusive), ตรวจ TTY + พิมพ์ `RESET` เมื่อรันมือ; exit codes `0` (สำเร็จ), `2` (ยกเลิก/ไม่ยืนยัน), `3` (`SETTINGS_CORRUPT`), `4` (`RESET_RATE_LIMITED`), `5` (`PASSWORD_NOT_SET`), `6` (`BACKEND_RUNNING`), `1` (`AUDIT_UNAVAILABLE` / `AUDIT_WRITE_FAILED` / `SESSIONS_REVOKE_FAILED` / `PAIRING_REVOKE_FAILED` / `ROLLBACK_PARTIAL` / `ROLLBACK_FAILED` / ข้อผิดพลาดอื่น) |
| `src/policy.ts` | allowed read roots + `validateAllowedReadPath` (กัน UNC/device path/symlink escape), `sanitizeOptionsPayload`, `validateProfileInput`/`validateProfile` (ขอบเขต 0..11 ตัวเลือก — สูงสุด 11 = หลัก 1 + สำรอง 10, escalation 1..10, swarm 2..5, quota guard 0..90), `evaluateWarnings`, `resolveModelSlug`, `isBlocked` |
| `src/rate-limit.ts` | `InMemoryAuthRateLimiter` ใช้ร่วมกันระหว่าง login, pairing redeem, change-password (รหัสผ่านเดิม) และ `POST /api/auth/pc-policy` (ตอนปิด): นับผลล้มเหลวในหน้าต่าง 10 นาที, ล็อก 15 นาทีเมื่อครบ 5 ครั้ง, progressive delay, bucket รวมสำหรับ request ระยะไกล |
| `src/routes.ts` | route table 28 เส้นทาง + handler ทั้งหมด (รวม `POST /api/auth/pc-policy`; ไม่มี HTTP reset route), `readJsonBody` พร้อมขีดจำกัดขนาด, cookie helpers, error classes (`PayloadTooLargeError`, `InvalidJsonError`, `UnsupportedMediaTypeError`), การตรวจ PC-only ภายใน handler |
| `src/server-v2.ts` | HTTP server จริง: Gate 0–3, `isLoopbackDirect`, `getClientKey`, การอ่าน cookie/Bearer และ `loopback-bypass` เฉพาะ PC เมื่อ `requirePasswordOnPc === false` (และ settings ปกติ), static file server ของ `public/`, บังคับ bind `127.0.0.1` (`startServerV2`) |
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
| `autopick.ts` | ฟังก์ชันบริสุทธิ์ `reorderByQuota`: จัด Tier ตาม blocked/stop/reserve/unknown และความเร่งของการรีเซ็ต โดยรักษาลำดับเจ้าของเมื่อข้อมูลไม่พอ; คืน `thresholdsUsed` ด้วย |

### 2.3 Frontend (`public/`)

| ไฟล์ | หน้าที่ |
|---|---|
| `public/index.html` | โครงหน้า login 2 แท็บ (จับคู่ / รหัสผ่าน), ช่องติ๊กเสริมไม่ถามรหัสบนคอมตอน setup, ลิงก์คำแนะนำ “ลืมรหัสผ่าน?” เฉพาะ PC, shell หลัก, ป้าย “เข้าอัตโนมัติบนคอมนี้”, top/bottom nav, toast/modal root; โหลด script ทุกตัวจากเครื่องเอง |
| `public/app.js` | controller หลัก: state, API client (`App.api`), auth/setup/pairing/pc-policy, Modal คำแนะนำรีเซ็ตรหัสผ่าน (ไม่ยิง API/IPC), `#pair=<code>` (ล้าง hash ทันที), โหลด `/api/state`, บันทึกโปรไฟล์/แผนก/รายการห้ามใช้/การตั้งค่า, โควตา, อุปกรณ์, สำรองข้อมูล, เปลี่ยนรหัสผ่าน, ตรวจอัปเดต, เปิดโฟลเดอร์ข้อมูล |
| `public/components/settings-panel.js` | หน้าตั้งค่า: เส้นทางแหล่งข้อมูลและตัวควบคุมประตูอยู่บน PC (ปุ่ม radio เลือกตามโหมดจริงจากเซิร์ฟเวอร์เมื่อเปิดหน้า), จับคู่มือถือ/รายชื่ออุปกรณ์/เพิกถอน pass, ส่วนโปรแกรม Windows (เฉพาะแอปเดสก์ท็อป; เลขหัวข้อเรียงตามที่แสดงจริง เว็บเป็น 1–4 เดสก์ท็อป 1–5), ความปลอดภัย (สวิตช์ PC-only “ต้องใช้รหัสผ่านเมื่อเปิดบนเครื่องคอมหลัก” (ยืนยันปิดด้วยรหัสเดิมในหน้าต่างที่ไม่ปิดเมื่อผิด แสดง error/lockout ในหน้าต่าง ล้างช่องและโฟกัสใหม่; ระหว่างรอเซิร์ฟเวอร์ตอบจะปิด/ยกเลิก/Esc ไม่ได้ ปุ่มและช่องถูก disable) + คำแนะนำรีเซ็ต)/สำรองข้อมูล |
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
| `src-tauri/src/lib.rs` | bootstrap ทั้งหมด: ตรวจ Node, เตรียม data dir, spawn backend, poll health, เปิด WebView2, 4 Tauri commands (`desktop_autostart_get`, `desktop_autostart_set`, `desktop_prompt_update_check`, `desktop_open_data_dir`), `prompt_password_reset` จาก Tray เท่านั้น (ไม่เป็น IPC command; หยุด child, รัน CLI, รองรับ exit code `6`, แล้วรีสตาร์ตกลับบน `state.port` เดิม), single-instance, ปิดหน้าต่าง = ซ่อนลง Tray, ออกจากโปรแกรม = ปิด backend |
| `src-tauri/src/server_manager.rs` | ตรวจ Node 22+ ที่ตำแหน่งมาตรฐานของ Windows, resolve backend/data dir, อ่านพอร์ตจาก `settings.json`, `restart_port` (คงพอร์ตที่ฟังอยู่เดิมเมื่อรีสตาร์ตหลังรีเซ็ตเพื่อไม่ให้หลุดจาก tunnel), spawn หลังตรวจพอร์ตว่าง, health check ผ่าน TCP + ตรวจ PID ของ child, `run_reset_password_cli` (เรียก `dist/reset-password-cli.js --yes-physical-confirm --json`), หยุด child |
| `src-tauri/src/tray.rs` | เมนู System Tray ภาษาไทย: เปิดโปรแกรม, สถานะโหมด + พอร์ตที่กำลังฟังจริง (`state.port`), คัดลอกลิงก์มือถือ, ตรวจอัปเดต, autostart, รีเซ็ตรหัสผ่าน… (`MENU_RESET_PASSWORD`), ออกจากโปรแกรม; รีเฟรชทุก 5 วินาที |
| `src-tauri/tauri.conf.json` | Config แอป, resource ที่ bundle (`dist/`, `public/`, `package.json` ใน `server/...` และ `THIRD_PARTY_NOTICES.txt`), NSIS installer, updater endpoint + public key, `csp: null` |
| `src-tauri/build.rs` | ประกาศรายชื่อ Tauri command ให้ permission ถูก generate และสร้าง stub `dist/server.js` เมื่อยังไม่ build |
| `loopback_remote_capability` ใน `src-tauri/src/lib.rs` | สิทธิ์ IPC แบบ dynamic เฉพาะ WebView `main` และ HTTP loopback origin พอร์ตจริง สำหรับสี่ wrappers ที่ UI ใช้ |
| `src-tauri/Cargo.toml` | dependencies: Tauri v2 + tray, autostart, clipboard, dialog, single-instance, updater, opener บนแพลตฟอร์มอื่น และ `windows-sys` สำหรับ Windows |

### 2.5 Scripts และเทสต์

| ไฟล์ | หน้าที่ |
|---|---|
| `scripts/tauri-build.mjs` | เรียก `cargo tauri build`, ใส่ `--remap-path-prefix=<home>=/build` เพื่อไม่ให้ path ผู้ใช้ติดไปในไบนารี, เปิด/ปิด updater artifacts ตาม `--unsigned`, บังคับมี signing key เมื่อ build แบบ signed |
| `scripts/clean-dist-tests.mjs` | ลบ `*.test.js` ออกจาก `dist/` ก่อน bundle และล้าง staging เก่า |
| `src/app.test.ts` | เทสต์ legacy v1 (`app.ts`) |
| `src/store.test.ts` | เทสต์ Store: migration, path guard, atomic setup, sessions พร้อมกัน, changePassword/rollback, devices, backup, active profile |
| `src/server-v2.test.ts` | เทสต์ HTTP: Gate 0–3, rate limit/lockout, pairing, PC-only routes, settings paths, backup import, remote access |
| `src/adapters/adapters.test.ts` | เทสต์ bot/quota/departments/autopick/remote-access ด้วย fake CLI runner |
| `src-tauri/src/lib.rs`, `server_manager.rs`, `tray.rs` | `#[cfg(test)]` อยู่ในไฟล์ (`cargo test` 32 เทสต์) |

---

## 3. Data flow

1. **โหลดหน้าเว็บ** — เบราว์เซอร์ขอ `/` หรือไฟล์ใน `public/` ผ่าน static server หลังผ่าน **Gate 0**
   (ตรวจ `Host` allowlist และตรวจความน่าเชื่อถือของคำขอผ่าน proxy โดยอ่าน `settings.remoteAccess` แบบ fail-closed ก่อนเสิร์ฟ static; ไม่มี Sec-Fetch-Site gate ที่ static เพื่อให้กล้องมือถือเปิด `/#pair=` ได้)
2. **ตรวจสถานะ login** — `app.js` เรียก `GET /api/auth-state` (public): คำขอระยะไกลที่ยังไม่ล็อกอินได้เฉพาะ 4 ฟิลด์ขั้นต่ำ
   `authenticated`, `needsSetup`, `settingsError`, `isLoopbackDirect`; เมื่อเป็น direct loopback หรือล็อกอินแล้ว (และ settings ไม่เสีย)
   จึงคืน `requirePasswordOnPc`, `hasPassword`, `authMethod` และสถานะ setup จริง
3. **ยืนยันตัวตน**
   - ตั้งรหัสครั้งแรก: `POST /api/setup` (PC-only; รับ `requirePasswordOnPc` เสริมได้) → scrypt hash ลง `settings.json` → ออก session
   - login: `POST /api/login` → ตรวจ rate limit → scrypt → ออก token (cookie + JSON) → เก็บ SHA-256 ใน `sessions.json`
   - จับคู่มือถือ: คอมหลัก `POST /api/pairing/create` (auth + PC-only) → รหัส 24 ตัว Crockford อายุ 10 นาที
     → มือถือ `POST /api/pairing/redeem` (public) → เก็บ device record ที่มีเฉพาะ hash ใน `devices.json`
     → cookie อายุ 365 วัน
   - นโยบายรหัสผ่านบนคอม: `POST /api/auth/pc-policy` (auth + PC-only) — ปิด (`true → false`) ต้องยืนยันรหัสเดิมใต้ shared rate limit/semaphore; เปิด (`false → true`) ทำได้ใน 1 คลิกโดยไม่สร้าง cookie ใหม่
4. **ทุกคำขอ `/api/*`** ผ่านลำดับ: Gate 0 (`Host` allowlist + อ่าน `settings.remoteAccess` ตรวจ trusted proxy แบบ fail-closed)
   → Gate 1 (`Origin` / `Sec-Fetch-Site`) → `isLoopbackDirect` → `readAuth` (ตรวจ `Authorization: Bearer` / cookie `orca_session` ก่อน แล้วค่อยอนุญาต `loopback-bypass` เฉพาะเมื่อ `loopbackDirect && !settingsError && settings.auth.requirePasswordOnPc === false`)
   → match route (ไม่ match = default deny `401`/`404`) → Gate 2 (loopback-only / auth / health) → Gate 3 (`Content-Type`)
   → สร้าง `ApiRouteContext` (รวม `clientKey`, `isRemote`, `listenPort`, `delay`) → handler
5. **`GET /api/state`** ประกอบข้อมูลหน้าจอ: settings ที่ตัด credential แล้ว, profiles, active profile,
   options (อ่านผ่าน path guard), departments (CLI + Sunday + config), warnings, quota, remote status,
   devices, `canManageRemoteAccess`; `dataDir` เป็น placeholder บนคอมหลัก. Remote response ตัด paths
   ใน settings และ `active.sources` ออก.
   `%USERPROFILE%\.orca\console-data` (ไม่ใช่ path จริงของเครื่อง)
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
    `departments-config`. Backup ระยะไกลตัด source paths ด้วย. Import บนคอมหลักคงเส้นทางที่ backup ไม่ได้ระบุ
    และคง credential, โหมดและ config ของประตูที่เปิดอยู่.
11. **เดสก์ท็อป** — Tauri start → หา Node >= 22 → data dir → อ่านพอร์ตจาก `settings.json`
    → โหลด backend จาก `server/` ใน bundle (dev ใช้ checkout ตอน compile) → ตรวจพอร์ตว่าง → spawn node ด้วย
    `HOST=127.0.0.1`, `PORT`, `DATA_DIR`, `ORCA_CONSOLE_MODE=desktop` → poll `/api/health` ทุก 200 ms
    ไม่เกิน 10 วินาที และตรวจว่า PID เจ้าของพอร์ตคือ child → ให้ IPC capability เฉพาะพอร์ตนั้น
    → เปิดหน้าต่าง + Tray; กด X = ซ่อน, “ออกจากโปรแกรม” = `stop_child` แล้ว exit

---

## 4. ขอบเขตระหว่าง source กับ data

**Source** คือทุกอย่างใน repo นี้ (`src/`, `public/`, `src-tauri/`, `scripts/`, docs)
**Data** คือไฟล์ที่แอปเขียน/อ่านตอนรัน และต้องไม่อยู่ใน Git

### 4.1 ตำแหน่ง data dir

| จุดเข้า | ลำดับ |
|---|---|
| ฝั่ง Node ทั้งหมด (`npm start` / `src/server.ts`, `Store` / `defaultDataDir()`, `npm run reset-password` / `src/reset-password-cli.ts`) | `DATA_DIR` → `ORCA_CONSOLE_DATA_DIR` → `./data` |
| Tauri (`server_manager::resolve_data_dir`) | `ORCA_CONSOLE_DATA_DIR` → `DATA_DIR` → `%USERPROFILE%\.orca\console-data` |

ถ้าตั้งค่าทั้งสองตัว ควรตั้งให้ตรงกัน หรือตั้งตัวเดียวให้ชัดเจน
ในเอกสารนี้ใช้ `%USERPROFILE%\.orca\console-data` เป็น **placeholder** ของเครื่องจริงเท่านั้น

สำหรับ child ปกติ (`spawn_server`) Tauri ส่งค่าที่ resolve แล้วผ่าน `DATA_DIR` (ซึ่งฝั่ง Node เลือกก่อน `ORCA_CONSOLE_DATA_DIR` เสมอ) ส่วน `run_reset_password_cli` ส่งทั้ง `DATA_DIR` และ `ORCA_CONSOLE_DATA_DIR` ให้ตรงกัน ดังนั้นฝั่ง Node จึงเห็นโฟลเดอร์เดียวกันทุกครั้ง

### 4.2 ไฟล์ใน data dir

| ไฟล์ | เนื้อหา |
|---|---|
| `settings.json` | Schema v2: `optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath`, `coordinatorProvider`, `passwordHash`/`passwordSalt` (ถ้ามี), `auth {requirePasswordOnPc}` (ค่าเริ่มต้น `true`), `server {port, bindHost}`, `remoteAccess`, `desktop`, `globalBlocked` |
| `profiles/<slug>-<id8>.json` | โปรไฟล์ Schema v2 (departments → workers/reviewers/escalation/swarm/autoPick/blocked) |
| `active-profile.json` | snapshot ที่ activate แล้ว: `sources`, `globalBlocked`, แผนกพร้อม `botName`/`label`/`resolvedSlug`/`effectiveStrategy` |
| `sessions.json` | `{ schemaVersion: 1, sessions: [...] }` เก็บเฉพาะ `tokenHash` (SHA-256), เวลา, `rememberMe`, `clientType`, `label` |
| `devices.json` | `{ schemaVersion: 1, devices: [...] }` เก็บเฉพาะ `tokenHash` (SHA-256), ชื่อ, `lastUsedAt`, user-agent summary |
| `pending-pairing.json` | `{ schemaVersion: 1, codeHashHex, expiresAt }` เก็บเฉพาะ SHA-256 hash ของรหัสจับคู่ที่ยังไม่หมดอายุ (ไม่เก็บ raw code, ไม่รวมใน backup; ลบด้วย `unlinkSync` แบบ fail-closed เฉพาะ `ENOENT` ที่ข้ามได้ — redeem, `DELETE /api/pairing/pending` และ `resetPassword` จะสำเร็จเมื่อยืนยันการลบได้เท่านั้น) |
| `security-audit.jsonl` | บันทึกเหตุการณ์ความปลอดภัยแบบ JSONL (`password_reset`, `pc_password_policy_changed`; ตรวจ `ts`/`event`/`trigger`/`outcome` แบบ strict; ไม่เกิน 500 บรรทัดโดยคงรายการ `password_reset` ที่สำเร็จและยังอยู่ในหน้าต่าง 15 นาทีไว้เสมอเมื่อ rotate; ทุก audit writer อ่านแบบ strict เพื่อไม่เขียนทับบรรทัดที่อ่านไม่ได้; ไม่มีรหัส/hash/token/path/IP จริง และไม่รวมใน backup) |
| `departments-config.json` | `version: 1`, `hidden`, `overrides`, `custom`, `discoveredBotsCache` |
| `backups/pre-v2-<timestamp>/` | สำเนาไฟล์ก่อน migrate v1 → v2 |
| `settings.lock` | cross-process lockfile ชั่วคราว (`{ pid, token, createdAt }`) ใช้ร่วมกันใน `init` migration, `setupPasswordAtomic`, `changePassword`, `setRequirePasswordOnPc`, `resetPassword`, `saveSettings`, `importBackup`, `createVerifiedSession` — การยึด ตรวจซ้ำ กู้ stale lock (เมื่อ PID เจ้าของตาย) และปล่อยถูก serialize ใต้ `withLockGuard`: บน Windows ใช้ kernel named pipe (`exclusive: true` ที่ OS ปลดทันทีเมื่อโปรเซสตาย); บนแพลตฟอร์มอื่นสร้าง temp dir + `owner.json` (`{ pid, instanceId, createdAt }`) ให้สมบูรณ์ก่อนแล้ว `rename` เป็น `guardDir` แบบ atomic (ไม่สร้าง guard ว่างไร้เจ้าของ), ถือว่า published owner ค้างเฉพาะเมื่อ `!isProcessAlive(pid)` (ไม่ลบเจ้าของที่ยังมีชีวิตตามอายุไฟล์) พร้อมผูก stale recovery กับ `instanceId` เดิมด้วย monotonic claim + re-read, และกู้คืน legacy ownerless guardDir ด้วย claim นอก `guardDir` ที่ไม่เปลี่ยน `mtime`/`ino` |
| `server.lock` | cross-process lockfile แสดงสิทธิ์เจ้าของแบบ exclusive (`{ pid, token, owner, startedAt }`): `startServerV2` ยึดด้วย `owner: "server"` ตลอดช่วงที่รัน และ `npm run reset-password` ยึดด้วย `owner: "reset-cli"` ก่อนรีเซ็ต (หาก backend ยังเปิดอยู่จะปฏิเสธด้วย exit `6`; การยึด/กู้ stale lock/ปล่อย serialize ใต้ `withLockGuard` แบบแยกตามแพลตฟอร์มเช่นเดียวกับ `settings.lock`) |

### 4.3 ไฟล์ภายนอกที่อ่านอย่างเดียว

- `<repo>` ไม่เคยเขียนทับไฟล์ของซันเดย์
- อ่านได้เฉพาะ `.json` ภายใต้ allowed roots:
  `%USERPROFILE%\.orca`, `<DATA_DIR>` และ path เพิ่มเติมจาก `ORCA_CONSOLE_ALLOWED_READ_ROOTS`
  (คั่นด้วย `path.delimiter`)
- ตัวอย่างแหล่งข้อมูล (placeholder): `%USERPROFILE%\.orca\bots\sunday\data\departments.json`,
  `...\thresholds.json`, `...\readings\latest.json`

รายละเอียด path guard และกฎที่ห้ามทำแตกอยู่ใน [`security.md`](./security.md)

---

## 5. ตาราง REST API (จาก `src/routes.ts`)

`access`: public = ไม่ต้องล็อกอิน, auth = ต้องมี session/pass, health = direct loopback หรือ auth
`PC-only` = `loopbackOnly` หรือตรวจเองใน handler

| Method | Path | access | PC-only | หมายเหตุ |
|---|---|---|---|---|
| GET | `/api/health` | health | – | `{ok, version, mode, port, bindHost}` |
| GET | `/api/auth-state` | public | – | 4 ฟิลด์ขั้นต่ำเมื่อไม่ล็อกอินจากระยะไกล; คืน `requirePasswordOnPc`/`hasPassword`/`authMethod` เมื่อเป็น PC หรือล็อกอินแล้ว |
| POST | `/api/setup` | public | ✓ | ตั้งรหัสครั้งแรก (รับ `requirePasswordOnPc` เสริมได้, ค่าเริ่มต้น `true`) |
| POST | `/api/auth/pc-policy` | auth | ✓ | เปิด/ปิด `settings.auth.requirePasswordOnPc`; การเปลี่ยนจริง ON→OFF ปฏิเสธเมื่อยังไม่มีรหัสผ่าน (`400 PASSWORD_NOT_SET`) และต้องยืนยันรหัสเดิมใต้ shared rate limit/semaphore |
| POST | `/api/login` | public | – | rate limit + scrypt + session (ระยะไกลเมื่อยังไม่ตั้งรหัสตอบ `401` ข้อความรวม) |
| POST | `/api/pairing/redeem` | public | – | แลกรหัสจับคู่ |
| POST | `/api/pairing/create` | auth | ✓ | สร้างรหัส 10 นาที |
| DELETE | `/api/pairing/pending` | auth | ✓ | ยกเลิกรหัสที่ยังไม่ใช้ |
| POST | `/api/devices/revoke-all` | auth | ✓ | เพิกถอนอุปกรณ์ทั้งหมด |
| GET | `/api/devices` | auth | – | รายการอุปกรณ์ (ไม่คืน hash) |
| DELETE | `/api/devices/:id` | auth | เครื่องอื่น | ระยะไกลเพิกถอน pass ที่ตนใช้ยืนยันตัวตนได้ |
| GET | `/api/remote-access` | auth | – | สถานะ 4 ประตู |
| POST | `/api/remote-access/mode` | auth | ✓ | สลับโหมด |
| POST | `/api/logout` | auth | bulk devices | `{}` เพิกถอน credential ของผู้เรียก, `{allPasswordSessions}` ล้างเซสชันรหัสผ่าน, `{allDevices}` ล้างเซสชันรหัสผ่านพร้อมเพิกถอน pass ตามสิทธิ์; บน PC ขณะปิดรหัสผ่านคืน `pcAutoLoginActive: true` |
| POST | `/api/change-password` | auth | – (ตัวเลือก revoke เป็น PC-only) | all-or-nothing + rollback |
| GET | `/api/state` | auth | – | ข้อมูลหน้าจอทั้งหมด |
| POST | `/api/profiles/new` | auth | – | สร้างโปรไฟล์เริ่มต้น |
| POST | `/api/profiles` | auth | – | บันทึกโปรไฟล์ |
| DELETE | `/api/profiles/:id` | auth | – | ลบโปรไฟล์ |
| POST | `/api/active` | auth | – | ตั้งโปรไฟล์ที่ใช้งาน |
| POST | `/api/warnings` | auth | – | ตรวจคำเตือนของโปรไฟล์ |
| POST | `/api/settings` | auth | บางฟิลด์ | remote patch ตัด path และปฏิเสธ `auth`/`remoteAccess`/`server`/`desktop` (`403`); PC แก้ `auth.requirePasswordOnPc` ตรงนี้ได้ `400` (ต้องใช้ `/api/auth/pc-policy`) |
| GET | `/api/departments` | auth | – | sync แผนก + config |
| POST | `/api/departments/config` | auth | – | บันทึก config แผนก |
| GET | `/api/quota` | auth | – | snapshot โควตา |
| POST | `/api/autopick/preview` | auth | – | จัดลำดับตัวอย่าง |
| GET | `/api/backup/export` | auth | – | ตัด credential/sessions/devices/`pending-pairing.json`/`security-audit.jsonl` เสมอ และตัด source paths เมื่อเรียกระยะไกล |
| POST | `/api/backup/import` | auth | ถ้ามี settings | ตรวจทั้งหมดก่อนเขียน; คง credential, ประตูระยะไกล และ `auth.requirePasswordOnPc` ของเครื่องเดิม |

**Zero HTTP Password Reset Surface:** ไม่มีเส้นทาง HTTP สำหรับรีเซ็ตรหัสผ่านใน `API_ROUTES` (คำขอรีเซ็ตใดๆ ถูก default-deny `401` เมื่อไม่ล็อกอิน หรือ `404` เมื่อล็อกอินแล้ว) — ทำได้เฉพาะผ่าน System Tray หรือ `npm run reset-password` เท่านั้น

Body limits: auth routes 16 KiB, data routes 1 MiB; เกิน → 413; JSON ผิด → 400; Content-Type ผิด → 415
