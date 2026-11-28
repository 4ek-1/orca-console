# Orca Console — Known issues and open work

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md)

รายการเหล่านี้ **ยังไม่บล็อก PR ปัจจุบัน** แต่ต้องตัดสินใจ/แก้ก่อนใช้งานจริงเต็มรูปแบบ
เมื่อแก้ข้อใดเสร็จ ให้ลบข้อนั้นออกจากไฟล์นี้และอัปเดต design doc ที่เกี่ยวข้อง

---

## 1. Security headers / CSP

server ยังไม่ส่ง CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` ฯลฯ
และ `src-tauri/tauri.conf.json` ตั้ง `"csp": null`
ต้องออกแบบ CSP ให้เข้ากับ inline style ที่ component สร้าง และทดสอบทั้งหน้าเว็บและเดสก์ท็อป

## 2. คิวเขียน `settings.json` ยังไม่รวมทุกเส้นทาง

`saveSettings` (สลับโหมดระยะไกล) และส่วน `settings` ของ `importBackup` ตอนนี้ serialize
read+write ด้วยคิว `settings.json` ร่วมเดียวกันต่อ DATA_DIR จริง (`serializeSettingsMutation`)
แล้ว — จึงไม่แย่งกันอ่าน/เขียนโหมด `remoteAccess.mode`

แต่ `setupPasswordAtomic` (คิว setup + `setup.lock`) และ `changePassword` (คิว `passwordChangeQueue`)
ยังอ่าน-แก้-เขียน `settings.json` ภายใต้คิวของตัวเองแยกจากคิว settings การเขียน settings พร้อมกัน
ระหว่างเส้นทางที่เหลือเหล่านี้อาจสูญค่า ต้องรวมทุกเส้นทางเข้า write queue ระดับไฟล์/ระดับ DATA_DIR เดียวกัน

## 3. ขอบเขต token ใน JSON ของ login/setup/pairing

`POST /api/login` (`src/routes.ts:469`), `POST /api/setup` (`src/routes.ts:415`) และ
`POST /api/pairing/redeem` (`src/routes.ts:504`) คืน `token` ใน body พร้อม cookie
ฝั่ง browser ใช้ cookie แต่ token ใน body อาจรั่วผ่าน log/extension/XSS ได้
ต้องตัดสินใจว่าจะคงไว้สำหรับ API client หรือเอาออก
(`POST /api/change-password` ไม่คืน `token` ใน body อีกต่อไป — ดู [`security.md`](./security.md) §2)

## 4. `logout allPasswordSessions` จากมือถือ

`POST /api/logout` ที่มี `{ allPasswordSessions: true }` (หรือ `{ allDevices: true }`
ซึ่งล้างเซสชันรหัสผ่านทั้งหมดเช่นกัน) เป็น route `auth` ไม่ใช่ `loopbackOnly`
มือถือที่จับคู่จึงล้างเซสชันรหัสผ่านทั้งหมดได้ — design 03 §3.4.3 ระบุว่าทำได้ทั้ง PC และมือถือแล้ว
จึงไม่ใช่ช่องว่างของ design แต่ยังควรตัดสินใจด้านความปลอดภัยว่าพฤติกรรมนี้เป็นที่ต้องการหรือไม่
(อุปกรณ์ที่จับคู่ยังอยู่ เพราะ bulk device revoke เป็น PC-only)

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

## สถานะความสอดคล้องกับ design

หลัง merge `4ek-1/windows-design` commit `7068b75` (merge commit `551bb6c`) เอกสาร design
ถูกปรับให้ตรงกับโค้ดในประเด็นชุดแรกที่รายงานไปแล้ว: `RemoteAccessStatus` มีฟิลด์สถานะประตูครบ,
`AutoPickResult.thresholdsUsed` ถูกระบุ, เกณฑ์โควตาอ่านเฉพาะ `thresholds.json` แยกโดยไม่มี fallback,
`POST /api/logout` รองรับ `allPasswordSessions`, การเปลี่ยนรหัสผ่านพร้อมเพิกถอนอุปกรณ์เป็น PC-only,
และเส้นทางไฟล์ซันเดย์ทั้งสามเป็น PC-only

**แต่ผู้ออกแบบยังกำลังไล่ปรับความต่างเล็กๆ ที่เหลืออยู่** — ระหว่างนี้ให้ยึด **โค้ดบน branch นี้เป็นความจริง**
หากพบข้อที่ design กับโค้ดไม่ตรงกัน ให้เพิ่มหัวข้อในไฟล์นี้โดยระบุไฟล์/บรรทัดของทั้งสองฝั่ง
แล้วรายงานเจ้าของ/ผู้ออกแบบก่อนแก้ฝั่งใดฝ่ายหนึ่ง
