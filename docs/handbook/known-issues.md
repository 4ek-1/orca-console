# Orca Console — Known issues and open work

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md)

รายการเหล่านี้ **ยังไม่บล็อก PR ปัจจุบัน** แต่ต้องตัดสินใจ/แก้ก่อนใช้งานจริงเต็มรูปแบบ
เมื่อแก้ข้อใดเสร็จ ให้ลบข้อนั้นออกจากไฟล์นี้และอัปเดต design doc ที่เกี่ยวข้อง

---

## 1. Security headers / CSP

server ยังไม่ส่ง CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` ฯลฯ
และ `src-tauri/tauri.conf.json` ตั้ง `"csp": null`
ต้องออกแบบ CSP ให้เข้ากับ inline style ที่ component สร้าง และทดสอบทั้งหน้าเว็บและเดสก์ท็อป

## 2. อายุ per-device pass ฝั่งเซิร์ฟเวอร์ (หลัง 2.0.0)

Cookie ของเครื่องที่จับคู่มีอายุ 365 วัน. Per-device pass ฝั่งเซิร์ฟเวอร์ยังใช้งานได้จนกว่าจะถูกเพิกถอน
ผ่านการออกจากระบบหรือการจัดการอุปกรณ์. งานหลัง 2.0.0 คือเพิ่มอายุ pass ที่เซิร์ฟเวอร์และย้ายข้อมูลของอุปกรณ์เดิม.

## 3. ขอบเขต token ใน JSON ของ login/setup/pairing

`POST /api/login`, `POST /api/setup` และ `POST /api/pairing/redeem` ใน `src/routes.ts`
คืน `token` ใน body พร้อม cookie
ฝั่ง browser ใช้ cookie แต่ token ใน body อาจรั่วผ่าน log/extension/XSS ได้
ต้องตัดสินใจว่าจะคงไว้สำหรับ API client หรือเอาออก
(`POST /api/change-password` ไม่คืน `token` ใน body อีกต่อไป — ดู [`security.md`](./security.md) §2)

## 4. `logout allPasswordSessions` จากมือถือ

`POST /api/logout` ที่มี `{ allPasswordSessions: true }` (หรือ `{ allDevices: true }`
ซึ่งล้างเซสชันรหัสผ่านทั้งหมดเช่นกัน) เป็น route `auth` ไม่ใช่ `loopbackOnly`
มือถือที่จับคู่จึงล้างเซสชันรหัสผ่านทั้งหมดได้ — design 03 §3.4.3 ระบุว่าทำได้ทั้ง PC และมือถือแล้ว
จึงไม่ใช่ช่องว่างของ design แต่ยังควรตัดสินใจด้านความปลอดภัยว่าพฤติกรรมนี้เป็นที่ต้องการหรือไม่
(กรณี `allDevices` จากเครื่องที่จับคู่จะเพิกถอนเครื่องของผู้เรียกตัวเดียว; bulk device revoke เป็น PC-only)

## 5. normalize `departmentsConfig` ตอน import

`importBackup` เขียน `payload.departmentsConfig` ดิบลงไฟล์ (ไม่ผ่าน `normalizeDepartmentsConfig`
เหมือน `POST /api/departments/config`) backup ที่ผิดรูปอาจทำให้ config เพี้ยน ควร normalize ก่อนเขียน

## 6. ไม่มี Job Object สำหรับ `node.exe` เมื่อ kill แรง

Tauri ปิด child ตอนออกจากโปรแกรม/ติดตั้งอัปเดต แต่ถ้าโปรเซส Orca Console ถูก force-kill
`node.exe` อาจค้างและยึดพอร์ต เปิดครั้งถัดไปจะเจอ “เริ่มเซิร์ฟเวอร์ไม่สำเร็จ” (W5 ข้อ 10)
ทางแก้คือ Job Object ที่มี `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`

## 7. Tailscale Funnel จริง + QR มือถือจริงยังไม่ทดสอบ

เทสต์ทั้งหมดใช้ fake CLI ต้องทดสอบ Funnel/Serve/Cloudflare Named Tunnel บนเครื่องจริง
และสแกน QR ด้วยมือถือจริง (ระหว่างพัฒนาห้ามเปิด Funnel ค้างไว้)
Cloudflare ต้องเปิด Protect with Access ใน connector สำหรับ audience ที่กำหนด และบังคับ HTTPS ที่ edge.
สถานะใน Orca แสดงค่าที่ผู้ดูแลยืนยันเกี่ยวกับนโยบาย Access และสถานะโปรเซสในเครื่อง.

## 8. Node.js จากตัวจัดการเวอร์ชัน (nvm / fnm / Volta / scoop) หรือโฟลเดอร์อื่นขึ้น Dialog “ต้องติดตั้ง Node.js 22”

โปรแกรม Windows (Tauri) ตรวจหา `node.exe` เฉพาะที่โฟลเดอร์ `Program Files\nodejs\node.exe` ที่ได้จาก Win32 API `SHGetFolderPathW(CSIDL_PROGRAM_FILES)` เพื่อปิดความเสี่ยง `PATH`/`cwd` hijack (`src-tauri/src/server_manager.rs:47-74`) และไม่อ่าน `PATH` หรือ `%ProgramFiles%`
ดังนั้นการติดตั้งผ่านตัวจัดการเวอร์ชัน (`nvm-windows`, `fnm`, `Volta`, `scoop`, `mise`), รุ่น 32-bit (`Program Files (x86)`) หรือโฟลเดอร์กำหนดเองที่อยู่เฉพาะบน `PATH`/โฟลเดอร์อื่นจะแสดง Dialog “ต้องติดตั้ง Node.js 22 LTS” (หากตัวจัดการเวอร์ชันวางหรือเชื่อม symlink/junction ของ `node.exe` ไว้ที่ตำแหน่งมาตรฐาน `Program Files\nodejs\node.exe` จริง การตรวจจะผ่านได้ตามปกติ)
**ทางแก้ชั่วคราว:** ติดตั้งตัวติดตั้งมาตรฐาน 64-bit จาก <https://nodejs.org/> ในตำแหน่งเริ่มต้น (`C:\Program Files\nodejs\`)

## 9. ข้อสังเกตจากการเดินตรวจแอปจริง (sweep) — ยังไม่แก้

- หน้าตั้งค่าบนเว็บ (ไม่ใช่แอป Windows) ข้ามจากหัวข้อ “3.” ไปเป็น “5.” เพราะหัวข้อ “4. โปรแกรม Windows” แสดงเฉพาะในแอปเดสก์ท็อป (`public/components/settings-panel.js`)
- หน้าต่างยืนยัน “ปิดการถามรหัสผ่านบนคอมหลัก” ปิดตัวเองเมื่อกรอกรหัสผ่านผิด (แจ้งผ่าน toast) ต้องติ๊กใหม่เพื่อลองอีกครั้ง (`openDisablePcPassword`)
- เทสต์ `Blocker 3: settings.lock recovers ...` อาจล้มด้วย `EPERM` เป็นครั้งคราวบน Windows (หน่วงจากการเปิด/ลบ `settings.lock` ซ้ำเร็ว ๆ); รันซ้ำผ่าน
- รีโหลดหน้าเว็บกลับไปแท็บ “โปรไฟล์” เสมอ (ไม่จำแท็บปัจจุบัน)

## สถานะความสอดคล้องกับ design

หลังนำเข้าเอกสาร design รอบล่าสุด (`06712b0`, `d0e3ed4`, `b20ebba`) และทำรอบต่อยอด P1–P4 + fix round 1–2 บน branch นี้:

- **ตรงตามแบบแล้ว:** ตัวเลือก “ต้องใช้รหัสผ่านเมื่อเปิดบนเครื่องคอมหลัก” (`settings.auth.requirePasswordOnPc`, ค่าเริ่มต้น `true`), `POST /api/auth/pc-policy` (PC-only + ปฏิเสธ ON→OFF เมื่อยังไม่มีรหัสผ่าน + ยืนยันรหัสเดิมใต้ shared rate limit/semaphore), `loopback-bypass` เฉพาะ PC เมื่อปิดและ settings ปกติ (Gate 0–3 ยังบังคับ 100%), รีเซ็ตรหัสผ่านแบบ Zero HTTP / Zero WebView IPC ผ่าน System Tray (`"รีเซ็ตรหัสผ่าน…"`) + Native Dialog (หยุด backend ก่อนรีเซ็ตและสตาร์ตกลับบนพอร์ตเดิม) และ `npm run reset-password` (ใช้ `DATA_DIR` > `ORCA_CONSOLE_DATA_DIR` > `./data` เดียวกับเว็บ, ยึดสิทธิ์ออฟไลน์ผ่าน `server.lock` และปฏิเสธด้วย exit `6` หาก backend ยังรันอยู่, อ่าน/ยืนยันการล้าง `sessions.json` และลบ `pending-pairing.json` แบบ fail-closed ใน transaction พร้อมรายงาน `ROLLBACK_PARTIAL`/`ROLLBACK_FAILED` ตามจริง, คง `devices.json` ตามคำตัดสินเจ้าของ D5, cooldown 60 วิ / 3 ครั้งใน 15 นาที ผ่าน `security-audit.jsonl` แบบตรวจ schema strict + ทุก writer ไม่เขียนทับบรรทัดเสีย + คงประวัติในหน้าต่าง 15 นาทีเมื่อ rotate, serialize การยึด/กู้ stale `settings.lock`/`server.lock` ใต้ OS guard `withLockGuard`), ปุ่ม radio โหมดระยะไกลใน `public/components/settings-panel.js` เลือกตามโหมดจริงจากเซิร์ฟเวอร์เมื่อเปิดหน้า, บันทึก provenance ของ Nayuki QR subset (`89a7a08`) ใน `THIRD_PARTY_NOTICES.txt` + `public/components/qr-svg.js`, และ UI ไม่มี secure-context-only API (`navigator.clipboard` / `crypto.randomUUID` / `crypto.subtle`)
- **ส่วนต่างที่จงใจคงพฤติกรรมเข้มกว่าของโค้ด (`40cf1bb`) เหนือข้อความบางจุดใน `docs/design/`:**
  1. `POST /api/settings` จากระยะไกล (`src/routes.ts`): ตัด `SOURCE_PATH_FIELDS` ออกจาก patch เสมอแทนการตอบ `403` เพื่อให้ฟอร์มมือถือบันทึกฟิลด์อื่นได้โดยไม่เกิด race ทับ path ของคอมหลัก (C1) และตัด paths ออกจาก `/api/state`, ผลบันทึก settings และ `/api/backup/export` ระยะไกล (C7)
  2. `GET /api/state` (`src/routes.ts`): ส่ง `dataDir` บนคอมหลักเป็นข้อความ placeholder `%USERPROFILE%\.orca\console-data` ไม่ใช่ `ctx.store.root` จริง
  3. `POST /api/change-password` เมื่อติ๊ก `signOutAllDevices` (`src/routes.ts`): ออกจากระบบทุกเครื่อง**รวมผู้เรียก**โดยไม่สร้างเซสชันใหม่และไม่คืน raw token ใน JSON body (UI พากลับหน้าล็อกอิน)
  4. `POST /api/logout` ปกติ (`src/routes.ts`): เพิกถอน per-device pass ของผู้เรียกใน `devices.json` ทันที (C2) และ `DELETE /api/devices/:id` อนุญาตให้ระยะไกลเพิกถอนเฉพาะเครื่องตนเองเท่านั้น (C8)

หากพบข้อที่ design กับโค้ดไม่ตรงกันเพิ่มเติม ให้บันทึกในไฟล์นี้พร้อมระบุไฟล์และบรรทัดของทั้งสองฝั่งก่อนแก้ฝั่งใดฝ่ายหนึ่ง
