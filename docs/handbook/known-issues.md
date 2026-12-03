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

- เทสต์ `Blocker 3: settings.lock recovers ...` อาจล้มด้วย `EPERM` เป็นครั้งคราวบน Windows (หน่วงจากการเปิด/ลบ `settings.lock` ซ้ำเร็ว ๆ); รันซ้ำผ่าน
- รีโหลดหน้าเว็บกลับไปแท็บ “โปรไฟล์” เสมอ (ไม่จำแท็บปัจจุบัน)

## 10. H5-5 (อัปเดตเซ็นแล้ว→เซ็นแล้ว) ยังทดสอบไม่ได้ก่อน 2.0.1

ต้องมีรุ่นที่ใหม่กว่าให้อัปเดต จึงทดสอบตอน release ถัดไป; สำหรับ 2.0.0 เจ้าของตรวจเพียงว่า “Check for updates” แสดงว่าเป็นรุ่นล่าสุด (ดู `release.md`)

## 11. Cloudflare Access JWT ยังไม่ได้ตรวจที่ origin

`src/server-v2.ts` ตรวจเพียงว่ามี `Cf-Access-Jwt-Assertion` รูปแบบสามส่วนและคำขอมาจาก loopback connector ผ่าน hostname/HTTPS ที่ตั้งไว้ แต่ไม่ได้ตรวจ signature ด้วย JWKS หรือยืนยัน `iss`/`aud` เอง (`trustedProxyForRequest`, ปัจจุบันราวบรรทัด 131–144). โค้ดพึ่งพาการตั้งค่า Cloudflare Access ที่ connector เป็นผู้ตรวจ assertion; หากต้องการให้ origin ยืนยันตัวตนได้โดยไม่พึ่งการตั้งค่า connector เพียงอย่างเดียว ต้องเพิ่มการตรวจ JWT ที่ origin.

## 12. Rust startup hardening ยังมีช่องว่าง

ใน `src-tauri/src/server_manager.rs`, `listening_port_owner` ใช้ `dwNumEntries` กับ `from_raw_parts` หลังการเรียก `GetExtendedTcpTable` สำเร็จ แต่ยังไม่ยืนยันว่าจำนวนแถวพอดีกับขนาด buffer ที่ได้มา (ราวบรรทัด 516–518). `query_node_version` เรียก `Command::output()` โดยไม่มี timeout (ราวบรรทัด 101–117) จึงอาจค้างระหว่างเริ่มแอปเมื่อ `node.exe --version` ไม่จบ. `node_command` ลบ environment variables ชื่อขึ้นต้น `NODE_` และ `OPENSSL_` แล้ว แต่ยังไม่มีเทสต์ที่ยืนยันโดยตรงว่า `NODE_OPTIONS` และ `OPENSSL_CONF` ถูกตัดออก.

## 13. บันทึก audit ล้มเหลวหลังเปลี่ยนนโยบายรหัสผ่านบน PC

`Store.setRequirePasswordOnPc()` เขียน `settings.json` ก่อน แล้วเรียก `appendSecurityAudit()` โดยไม่ตรวจผล `false` และไม่คืนค่า settings เดิมเมื่อเขียน audit ไม่สำเร็จ (`src/store.ts`, ราวบรรทัด 1095–1148). ผลคือ API อาจรายงานว่าสำเร็จทั้งที่ไม่มี audit record; ควรทำให้การเปลี่ยนนโยบายกับ audit เป็น transaction หรือคืนข้อผิดพลาดและ rollback.

## 14. การยืนยันทางกายภาพของ CLI เชื่อ flag ที่เรียกได้จากโปรเซสในเครื่อง

`src/reset-password-cli.ts` ยอมรับ `--yes-physical-confirm` โดยตรงเพื่อข้าม TTY และ prompt. Tauri เรียก flag นี้หลังเจ้าของยืนยันผ่าน native dialog และ `server.lock` ป้องกันการรีเซ็ตขณะ backend ทำงาน แต่โปรเซสอื่นบนเครื่องเดียวกันสามารถเรียก CLI ด้วย flag นี้ได้โดยตรง (และ CLI แบบ manual ยังรันภายใต้ environment ของผู้เรียก). นี่เป็นข้อจำกัดใน threat model ของเครื่องที่ผู้โจมตีรันโปรเซสได้อยู่แล้ว ไม่ใช่เส้นทาง HTTP หรือการ bypass auth จากระยะไกล; ควรทำให้ขอบเขตนี้ชัดในคู่มือก่อนใช้งานจริง.

## 15. Named-pipe lock ไม่มี DACL ระบุไว้

Windows `withLockGuard()` ใน `src/store.ts` สร้าง named pipe ด้วย `net.createServer().listen({ path, exclusive: true })` แต่ไม่ได้กำหนด DACL จำกัดผู้เชื่อมต่อ. โปรเซสอื่นบนเครื่องอาจยึด pipe ชื่อเดียวกันก่อนแอปและทำให้ได้ผลเป็น denial of service/แอปเริ่มไม่สำเร็จ; การยึด pipe นี้ไม่ให้สิทธิ์ข้าม authentication หรือเข้าถึงข้อมูล.

## 16. Lock ไม่ครอบคลุมไฟล์ sessions, devices และ pending pairing

`settings.lock` คุ้มครองการเปลี่ยน `settings.json`; settings mutations ก็มีคิวร่วมกันต่อ data directory ภายในโปรเซสแล้ว. อย่างไรก็ตาม การอ่าน/เขียน `sessions.json` ใช้เพียง session mutation queue ในโปรเซส, ส่วน `devices.json` และ `pending-pairing.json` ยังไม่มี lock ข้ามโปรเซสที่สอดคล้องกัน. หากหลายโปรเซสเขียน DATA_DIR เดียวกัน การเปลี่ยนแปลงของไฟล์เหล่านี้อาจชนกันหรือเขียนทับกัน.

## 17. การเขียน `settings.json` ยังขาด file hardening บางส่วน

`Store.atomicWrite()` เขียนไฟล์ชั่วคราวแล้ว rename ทับเป้าหมาย (`src/store.ts`, ราวบรรทัด 310–314) แต่ไม่ได้ `fsync` ข้อมูล/โฟลเดอร์, ไม่กำหนด permission `0o600` ให้ไฟล์ชั่วคราว และไม่มีการตรวจ symlink ของ `settings.json` ก่อนเขียน. พิจารณาเพิ่มมาตรการเหล่านี้เพื่อให้ทนต่อไฟดับและป้องกันไฟล์ที่ถูกแทนด้วย symlink.

## 18. `readSecurityAudit()` เก็บ unknown fields จากบรรทัดที่ผ่าน validation

`isValidSecurityAuditEntry()` ตรวจชนิดและค่าของฟิลด์ที่รู้จัก แต่ `readSecurityAudit()` เพิ่ม object ที่ parse ได้ลงผลลัพธ์ตรง ๆ (`src/store.ts`, ราวบรรทัด 1025–1054). ดังนั้นฟิลด์ส่วนเกินที่ไม่อยู่ใน schema จะถูกส่งต่อและอาจถูกเขียนกลับเมื่อ audit ถูก persist; ควรสร้าง entry ใหม่จาก allowlist ของฟิลด์ที่รู้จัก.

## 19. รายการ proxy headers ใน design ไม่ตรงกับโค้ด

`src/server-v2.ts` มี `tailscale-funnel-request` ใน `PROXY_HEADERS` (ราวบรรทัด 53–64) แต่ `docs/design/01-architecture.md` §1.1.1 ยังไม่มี header นี้ในรายการ (ราวบรรทัด 133). อัปเดต design ให้ตรงกับโค้ดเมื่อแก้เอกสารรอบถัดไป.

## 20. Rust test fixture ยัง bind wildcard socket

เทสต์ `listening_port_owner_accepts_wildcard_listener` ใน `src-tauri/src/server_manager.rs` สร้าง TCP listener ด้วย `TcpListener::bind(("0.0.0.0", 0))` (ราวบรรทัด 1051–1054), และ `listening_port_owner_ignores_non_loopback_listeners` สร้าง UDP probe ด้วย `UdpSocket::bind("0.0.0.0:0")` (ราวบรรทัด 1069). ทั้งคู่เป็น test fixtures ไม่ใช่การ bind ของ backend ที่ใช้งานจริง ซึ่ง bind `127.0.0.1`; อย่างไรก็ดีควรหลีกเลี่ยง wildcard ใน fixtures ตามข้อกำหนดของ audit.

## สถานะความสอดคล้องกับ design

หลังนำเข้าเอกสาร design รอบล่าสุด (`06712b0`, `d0e3ed4`, `b20ebba`) และทำรอบต่อยอด P1–P4 + fix round 1–2 บน branch นี้:

- **ตรงตามแบบแล้ว:** ตัวเลือก “ต้องใช้รหัสผ่านเมื่อเปิดบนเครื่องคอมหลัก” (`settings.auth.requirePasswordOnPc`, ค่าเริ่มต้น `true`), `POST /api/auth/pc-policy` (PC-only + ปฏิเสธ ON→OFF เมื่อยังไม่มีรหัสผ่าน + ยืนยันรหัสเดิมใต้ shared rate limit/semaphore), `loopback-bypass` เฉพาะ PC เมื่อปิดและ settings ปกติ (Gate 0–3 ยังบังคับ 100%), รีเซ็ตรหัสผ่านแบบ Zero HTTP / Zero WebView IPC ผ่าน System Tray (`"รีเซ็ตรหัสผ่าน…"`) + Native Dialog (หยุด backend ก่อนรีเซ็ตและสตาร์ตกลับบนพอร์ตเดิม) และ `npm run reset-password` (ใช้ `DATA_DIR` > `ORCA_CONSOLE_DATA_DIR` > `./data` เดียวกับเว็บ, ยึดสิทธิ์ออฟไลน์ผ่าน `server.lock` และปฏิเสธด้วย exit `6` หาก backend ยังรันอยู่, อ่าน/ยืนยันการล้าง `sessions.json` และลบ `pending-pairing.json` แบบ fail-closed ใน transaction พร้อมรายงาน `ROLLBACK_PARTIAL`/`ROLLBACK_FAILED` ตามจริง, คง `devices.json` ตามคำตัดสินเจ้าของ D5, cooldown 60 วิ / 3 ครั้งใน 15 นาที ผ่าน `security-audit.jsonl` แบบตรวจ schema strict + ทุก writer ไม่เขียนทับบรรทัดเสีย + คงประวัติในหน้าต่าง 15 นาทีเมื่อ rotate, serialize การยึด/กู้ stale `settings.lock`/`server.lock` ใต้ OS guard `withLockGuard`), ปุ่ม radio โหมดระยะไกลใน `public/components/settings-panel.js` เลือกตามโหมดจริงจากเซิร์ฟเวอร์เมื่อเปิดหน้า, บันทึก provenance ของ Nayuki QR subset (`89a7a08`) ใน `THIRD_PARTY_NOTICES.txt` + `public/components/qr-svg.js`, และ UI ไม่มี secure-context-only API (`navigator.clipboard` / `crypto.randomUUID` / `crypto.subtle`)
- **ส่วนต่างที่จงใจคงพฤติกรรมเข้มกว่าของโค้ด (`40cf1bb`) เหนือข้อความบางจุดใน `docs/design/`:**
  1. `POST /api/settings` จากระยะไกล (`src/routes.ts`): ตัด `SOURCE_PATH_FIELDS` ออกจาก patch เสมอแทนการตอบ `403` เพื่อให้ฟอร์มมือถือบันทึกฟิลด์อื่นได้โดยไม่เกิด race ทับ path ของคอมหลัก (C1) และตัด paths ออกจาก `/api/state`, ผลบันทึก settings และ `/api/backup/export` ระยะไกล (C7)
  2. `GET /api/state` (`src/routes.ts`): ส่ง `dataDir` บนคอมหลักเป็นข้อความ placeholder `%USERPROFILE%\.orca\console-data` ไม่ใช่ `ctx.store.root` จริง
  3. `POST /api/change-password` เมื่อติ๊ก `signOutAllDevices` (`src/routes.ts`): ออกจากระบบทุกเครื่อง**รวมผู้เรียก**โดยไม่สร้างเซสชันใหม่และไม่คืน raw token ใน JSON body (UI พากลับหน้าล็อกอิน)
  4. `POST /api/logout` ปกติ (`src/routes.ts`): เพิกถอน per-device pass ของผู้เรียกใน `devices.json` ทันที (C2) และ `DELETE /api/devices/:id` อนุญาตให้ระยะไกลเพิกถอนเฉพาะเครื่องตนเองเท่านั้น (C8)

หากพบข้อที่ design กับโค้ดไม่ตรงกันเพิ่มเติม ให้บันทึกในไฟล์นี้พร้อมระบุไฟล์และบรรทัดของทั้งสองฝั่งก่อนแก้ฝั่งใดฝ่ายหนึ่ง
