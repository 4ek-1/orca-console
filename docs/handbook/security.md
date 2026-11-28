# Orca Console — Security rules

กฎในไฟล์นี้เป็น **invariant**: ถ้าจะเปลี่ยนต้องแก้เทสต์ (`src/server-v2.test.ts`, `src/store.test.ts`)
และอัปเดตเอกสาร design ที่เกี่ยวข้องด้วย ห้ามลดความเข้มงวดเงียบๆ

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md) · โครงสร้าง/data: [`architecture.md`](./architecture.md)

---

## 1. Gate 0–3 (`src/server-v2.ts`)

| Gate | ตรวจอะไร | ผลเมื่อผิด |
|---|---|---|
| **Gate 0** | `Host` ต้องมีค่าเดียวและรูปแบบถูก (ไม่ว่าง, ≤255, ไม่มีช่องว่าง/`@`/`/`/`\`/`?`/`#`/control, ไม่มี comma); direct loopback ใช้ `127.0.0.1:<port>`, `localhost:<port>` หรือ `[::1]:<port>` ของพอร์ตที่ฟังจริง (พอร์ต 80 ใส่หรือไม่ใส่ก็ได้); loopback proxy ต้องผ่านกฎใน §3 | malformed → 400, host หรือ proxy ไม่ผ่าน → 403 |
| **Gate 1** | เฉพาะ `/api/*`: ถ้ามี `Origin` ต้องตรง origin ที่คาด (จาก `Host` ของคำขอตรง หรือ HTTPS origin ของ proxy ที่ตั้งไว้) และ `Sec-Fetch-Site` (ถ้ามี) ต้องเป็น `same-origin` หรือ `none` (ปฏิเสธ `same-site`, `cross-site` และค่าอื่นทั้งหมด) | 403 |
| **Gate 2** | route ที่ `loopbackOnly` ต้องเป็น `isLoopbackDirect`; route `auth` ต้องมี session/pass หรือ `loopback-bypass` (เฉพาะ `isLoopbackDirect && !settingsError && settings.auth.requirePasswordOnPc === false` — คำขอระยะไกลและ proxy ไม่มีวันได้รับ bypass); route `health` เปิดให้ direct loopback หรือผู้ที่ล็อกอิน | 403 / 401 |
| **Gate 3** | route ที่เปลี่ยนข้อมูลต้องส่ง `application/json` (ยังคงบังคับครบแม้เปิด `loopback-bypass`); ยกเว้น 6 เส้นทาง `OPTIONAL_BODY_ROUTE_IDS` (`pairing-create`, `pairing-pending`, `devices-revoke-all`, `device-delete`, `profiles-delete`, `logout`) ที่อนุญาตคำขอแบบไม่มี body และไม่มี `Content-Type` แต่ถ้าส่ง `Content-Type` หรือมี body ต้องเป็น `application/json` | 415 |

`isLoopbackDirect` = socket เป็น loopback **และ** ไม่มี proxy header ใดๆ **และ** Host ผ่าน allowlist
**และ** Origin (ถ้ามี) เป็น same-origin **และ** Sec-Fetch-Site (ถ้ามี) เป็น `same-origin` หรือ `none` (ปฏิเสธ `same-site`, `cross-site` และค่าอื่น)

Static file ถูกเสิร์ฟหลัง Gate 0 แต่ก่อน Gate 1 โดยตั้งใจ (กล้องมือถือเปิด `/#pair=` ได้)
และ resolve ผ่าน `realpathSync` ให้อยู่ใต้ `public/` เท่านั้น

## 2. PC-only (direct loopback เท่านั้น)

Routes ที่ประกาศ `loopbackOnly` ใน `API_ROUTES`:

- `POST /api/setup`
- `POST /api/auth/pc-policy`
- `POST /api/pairing/create`
- `DELETE /api/pairing/pending`
- `POST /api/devices/revoke-all`
- `POST /api/remote-access/mode`

การตรวจ PC-only ภายใน handler (route ไม่ได้ประกาศ `loopbackOnly` แต่ตรวจเอง):

- `POST /api/settings`: ส่ง `auth`, `remoteAccess`, `server` หรือ `desktop` จากระยะไกลได้ `403`.
  บนคอมหลักหากส่ง `auth.requirePasswordOnPc` ที่เปลี่ยนค่าผ่าน `POST /api/settings` ตอบ `400` (บังคับใช้ `POST /api/auth/pc-policy` เพื่อไม่ให้ข้ามการยืนยันรหัสเดิม).
  Server ตัด `optionsPath`, `sundayThresholdsPath` และ `sundayLatestReadingPath` ออกจาก patch ระยะไกลเสมอ
  ทำให้บันทึกฟิลด์อื่นได้และคงเส้นทางล่าสุดของคอมหลัก แม้สองเครื่องบันทึกพร้อมกัน
- `POST /api/backup/import`: ถ้า payload มี `settings` ต้องเป็น direct loopback เท่านั้น
- `POST /api/change-password`: ตัวเลือกเพิกถอนอุปกรณ์ที่จับคู่ (`signOutAllDevices` /
  `revokePairedDevices` / `allDevices`) เป็น PC-only; มือถือเปลี่ยนรหัสผ่านได้แต่ต้องไม่ติ๊ก
- เมื่อติ๊ก `signOutAllDevices` บนเครื่องคอมหลัก จะออกจากระบบทุกเครื่อง**รวมผู้เรียก** —
  ไม่สร้างเซสชันใหม่, ไม่คืน raw token ใน JSON body, ล้าง cookie `orca_session` แล้วพา UI กลับหน้า login;
  เปลี่ยนรหัสผ่านโดยไม่ติ๊กยังคงเซสชันผู้เรียกเดิม (cookie เดิมใช้ได้) และไม่คืน token ใน body
- `DELETE /api/devices/:id`: คอมหลักเพิกถอนเครื่องใดก็ได้ ผู้เรียกระยะไกลใช้ per-device pass
  ของเครื่องตนเองเพื่อเพิกถอนเครื่องนั้นได้เท่านั้น กรณีอื่นได้ `403`.
- `POST /api/logout`: การออกจากระบบปกติเพิกถอน session หรือ per-device pass ของผู้เรียกและล้าง cookie.
  `allDevices` ล้างเซสชันรหัสผ่านทั้งหมดและเพิกถอนอุปกรณ์ทั้งหมดเมื่อเรียกจากคอมหลัก.
  `allPasswordSessions` เป็นคำสั่งแยกที่ล้างเฉพาะเซสชันรหัสผ่าน (ดู [`known-issues.md`](./known-issues.md))

## 3. Trusted proxy และ client-IP header

Gate 0 ตรวจคำขอ loopback ที่มี proxy header ก่อนเสิร์ฟทั้งหน้าเว็บและ API.
โหมด `off`, settings เสีย, HTTPS header กำกวม หรือ origin ของช่องทางไม่ตรง ล้วนได้ `403`.
การปิดโหมดจะต้องสั่งปิด ingress จริงด้วยเพื่อให้ผู้ใช้ภายนอกเชื่อมต่อไม่ได้ตั้งแต่ต้นทาง.

- **Tailscale:** ต้องมี `X-Forwarded-Proto: https` ค่าเดียว และ `X-Forwarded-Host` ตรงกับชื่อ
  `.ts.net` ที่ตั้งไว้สำหรับโหมดนั้น. `Host` ต้องเป็นชื่อเดียวกันหรือ loopback ของพอร์ตจริง.
  โหมด Serve ปฏิเสธ request ที่มี `Tailscale-Funnel-Request`.
- **Cloudflare:** ต้องเป็น Named Tunnel ที่ตั้งค่าแล้ว ส่ง `Host` ของโดเมนที่กำหนด,
  `X-Forwarded-Proto: https` ค่าเดียว และ `Cf-Access-Jwt-Assertion` จาก connector.
  ถ้ามี `X-Forwarded-Host` ต้องตรงกับโดเมน. เปิด **Protect with Access** ใน `cloudflared`
  ให้ตรวจลายเซ็น, issuer และ audience ของ Access app และบังคับ HTTPS ที่ edge.
  `accessConfigured` คือการยืนยันจากผู้ดูแล ส่วน Orca ตรวจรูปแบบ assertion และ hostname.
  อ่านขั้นตอนที่ [Cloudflare origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/#access).

| สภาพ request | โหมด | key ที่ใช้ |
|---|---|---|
| loopback + ไม่มี proxy header | ใดๆ | `loopback-direct` ถ้า Host/Origin/Sec-Fetch-Site ผ่าน ไม่งั้น `untrusted-loopback:<ip>` |
| loopback proxy ที่ผ่าน Gate 0 | `cloudflare-tunnel` | `CF-Connecting-IP` (ถ้าถูกต้อง) แล้วค่อย rightmost `X-Forwarded-For` แล้วค่อย `proxy-unknown` |
| loopback proxy ที่ผ่าน Gate 0 | `tailscale-funnel` / `tailscale-serve` | rightmost `X-Forwarded-For` หรือ `proxy-unknown` |
| loopback + มี proxy header ที่ยังยืนยันไม่ได้ | ทุกโหมดรวม `off` | ปฏิเสธที่ Gate 0 |
| ไม่ใช่ loopback | ใดๆ | `ip:<socket ip>` |

ค่าทางซ้ายของ `X-Forwarded-For` และ `CF-Connecting-IP` ที่ส่งมาในโหมดอื่น **ห้าม** มีผลต่อ key
เพราะผู้โจมตีปลอมได้; ใช้ค่าที่ proxy ในเครื่องต่อท้ายเท่านั้น

## 4. Rate limit / lockout

ใช้ limiter เดียวร่วมกันทั้ง `POST /api/login`, `POST /api/pairing/redeem`, การตรวจรหัสผ่านเดิมของ
`POST /api/change-password` และการปิดการถามรหัสผ่านบนคอมใน `POST /api/auth/pc-policy` (`src/rate-limit.ts`; handler อยู่ `src/routes.ts`):

- `change-password` และ `pc-policy` (ทุกคำขอที่เปลี่ยนเป็น `false`/OFF) ตรวจ lockout ก่อนตรวจรหัส (`rateLimiter.check`) และผ่าน `ScryptSemaphore` ร่วมกัน; หากยังไม่มีรหัสผ่านจะปฏิเสธด้วย `PASSWORD_NOT_SET` (`400`), หากกรอกรหัสผิดจะบันทึก failure + progressive delay (`INVALID_CURRENT_PASSWORD`), และล้างสถานะเมื่อสำเร็จ
- หน้าต่างนับผลล้มเหลว: **10 นาที**
- ครบ **5 ครั้ง** ในหน้าต่าง → ล็อก key นั้น **15 นาที** (ตอบ `429` + `Retry-After`)
- ครั้งที่ 3 และ 4 ของชุด มี progressive delay **1,000 ms** และ **3,000 ms**
- request ที่มาจากระยะไกล (`isRemote`) ยังมี bucket รวม: 15 ครั้งใน 10 นาที → ล็อกทั้ง bucket 10 นาที
- การยืนยันตัวตนสำเร็จ (login / pairing / change-password / pc-policy) ล้างสถานะ key นั้น
- scrypt ถูกจำกัดให้รันพร้อมกันไม่เกิน 2 งาน (`ScryptSemaphore`) เกินแล้วตอบ `429`
- `Store.resetPassword` มี rate limit แยกผ่าน `security-audit.jsonl`: เว้นระยะขั้นต่ำ **60 วินาที** (`RESET_COOLDOWN_MS`) และไม่เกิน **3 ครั้งใน 15 นาที** (`RESET_MAX_PER_WINDOW` / `RESET_WINDOW_MS`) — อ่านและตรวจ schema แบบ strict (invalid timestamp หรือขาด/ผิด `event`/`trigger`/`outcome` ถือว่าเสียหายและปฏิเสธด้วย `AUDIT_UNAVAILABLE` โดยไม่แตะ `settings.json`/`sessions.json`), ทุก audit writer (`appendSecurityAudit` และ `persistSecurityAudit`) อ่านแบบ strict เพื่อไม่เขียนทับหรือลบบรรทัดที่อ่านไม่ได้, เขียนแบบ fail-safe ใต้ `settings.lock` (หากเขียน audit ล้มเหลวจะพยายาม rollback `settings.json`, `sessions.json` และ `pending-pairing.json` แล้วคืน `AUDIT_WRITE_FAILED` เมื่อกู้คืนครบ, `ROLLBACK_PARTIAL` เมื่อกู้คืนรหัสผ่านเดิมได้แต่กู้เซสชัน/รหัสจับคู่ไม่สำเร็จ, หรือ `ROLLBACK_FAILED` เมื่อกู้รหัสผ่านเดิมไม่สำเร็จ), และเมื่อ rotate ที่เพดาน 500 บรรทัดจะคงรายการ `password_reset` ที่สำเร็จและยังอยู่ในหน้าต่าง 15 นาทีไว้เสมอ

ห้ามลดจำนวนครั้ง/เวลาล็อกโดยไม่แก้ docs และเทสต์ (`server-v2.test.ts`, `store.test.ts`)

## 5. รหัสผ่าน / session / device / pairing / รีเซ็ตรหัสผ่าน

- รหัสผ่าน: 8–128 ตัวอักษร, scrypt (async) + salt 16 ไบต์, hash 64 ไบต์, เปลี่ยนแปลงใต้คิว settings + cross-process `settings.lock` (serialize การยึด ตรวจซ้ำ กู้ stale lock เมื่อ PID ตาย และปล่อย ใต้ `withLockGuard` — Windows ใช้ kernel named pipe `exclusive: true` ที่ OS ปลดเมื่อโปรเซสตาย; แพลตฟอร์มอื่นเตรียม temp dir + `owner.json` `{ pid, instanceId, createdAt }` แล้ว `rename` เป็น `guardDir` แบบ atomic ไม่สร้าง guard ว่างไร้เจ้าของ, ไม่ลบเจ้าของที่ยังมีชีวิตตามอายุไฟล์, ผูก stale removal กับ `instanceId` เดิมด้วย monotonic claim + re-read และกู้คืน legacy ownerless guardDir ด้วย claim นอก `guardDir`), เปรียบเทียบแบบ timing-safe
- ตัวเลือก **“ต้องใช้รหัสผ่านเมื่อเปิดบนเครื่องคอมหลัก”** (`settings.auth.requirePasswordOnPc`): ค่าเริ่มต้น `true` (ON); เปลี่ยนได้เฉพาะ PC ผ่าน `POST /api/auth/pc-policy`; การเปลี่ยนจริงจาก `ON → OFF` **ปฏิเสธเมื่อยังไม่มีรหัสผ่าน (`PASSWORD_NOT_SET`) ภายใน `settings.lock`** และเมื่อมีรหัสผ่านต้องยืนยันรหัสเดิมใต้ shared rate limit/semaphore; เปิดกลับจาก `loopback-bypass` คืน `requiresLogin: true` โดยไม่สร้าง cookie ใหม่; Gate 0–3 ยังบังคับครบ 100% แม้ปิดรหัสบนคอม และระยะไกลไม่เคยได้ bypass
- **รีเซ็ตรหัสผ่านบนคอมหลัก (Zero HTTP & Zero WebView IPC):** ไม่มี HTTP endpoint ใน `API_ROUTES` และไม่มี Tauri IPC command ใน `REMOTE_PERMISSIONS` / `build.rs` — ทำได้เฉพาะผ่าน System Tray (`"รีเซ็ตรหัสผ่าน…"`) + Native Warning Yes/No Dialog หรือ `npm run reset-password` ใน Terminal เท่านั้น. ฝั่ง backend (`startServerV2`) ถือ `server.lock` (`owner: "server"`) ตลอดช่วงที่รัน และ `npm run reset-password` ต้องยึดสิทธิ์ออฟไลน์ผ่าน `server.lock` (`owner: "reset-cli"`, ใต้ `withLockGuard`) ก่อนรีเซ็ต (หาก backend ยังเปิดอยู่จะปฏิเสธด้วย exit code `6`; ส่วน System Tray จะหยุด child backend ก่อนรัน CLI แล้วสตาร์ตกลับบนพอร์ตที่ฟังอยู่เดิม). `Store.resetPassword` ตรวจ `sessions.json` และ `pending-pairing.json` แบบ strict ใน preflight, เขียนยืนยันการล้าง `sessions.json` จริงเมื่อมีไฟล์อยู่ (ไม่ข้ามเมื่อจำนวนเซสชันเป็น 0), ลบ `pending-pairing.json` แบบ fail-closed (`unlinkSync`) เป็นส่วนหนึ่งของ transaction, คืนค่า `auth.requirePasswordOnPc = true`, **ไม่แตะ `devices.json`** (คงมือถือที่จับคู่ไว้ตามคำตัดสินเจ้าของ D5), และบันทึกเฉพาะ metadata ลง `security-audit.jsonl` (สูงสุด 500 รายการ; คงประวัติรีเซ็ตในหน้าต่าง 15 นาทีไว้เมื่อ rotate; ไม่มีรหัส/hash/token/path/IP จริง); หากขั้น Commit ใดล้มเหลวจะพยายาม rollback และรายงานผลตามจริง (`SESSIONS_REVOKE_FAILED`, `PAIRING_REVOKE_FAILED`, `AUDIT_WRITE_FAILED`, `ROLLBACK_PARTIAL` หรือ `ROLLBACK_FAILED`)
- Session: token สุ่ม 32 ไบต์ base64url, เก็บเฉพาะ SHA-256 ใน `sessions.json`,
  อายุ 7 วัน หรือ 30 วันเมื่อ `rememberMe`. การออก session ตรวจ hash/salt ที่ยืนยันอีกครั้ง
  ในคิว settings เดียวกับการเปลี่ยนรหัสและล้าง session. ถ้าการเปลี่ยนรหัสหรือรีเซ็ตเสร็จก่อน คำขอที่ยืนยันรหัสเดิมออก session ไม่ได้.
- Device (per-device pass): token สุ่ม 32 ไบต์, เก็บเฉพาะ SHA-256 ใน `devices.json`,
  cookie อายุ 365 วัน, อัปเดต `lastUsedAt` แบบ throttle ≥ 5 นาที. อายุ pass ฝั่ง server อยู่ใน [`known-issues.md`](./known-issues.md).
- Pairing code: 120-bit (15 ไบต์) เข้ารหัส Crockford Base32 = 24 ตัว, แสดงเป็นกลุ่ม 4 ตัว,
  อายุ 10 นาที, ใช้ได้ครั้งเดียว, เก็บเฉพาะ SHA-256 hash และเวลาหมดอายุใน `pending-pairing.json` (ไม่เก็บ raw code และไม่รวมใน backup),
  การแลก (`POST /api/pairing/redeem`), ยกเลิก (`DELETE /api/pairing/pending`) และ `resetPassword` ลบไฟล์ด้วย `unlinkSync` แบบ fail-closed ก่อนออก token หรือรายงานสำเร็จ (หากลบไม่ได้จะตอบ `500` / ยกเลิก transaction โดยไม่ออก device pass)
- Cookie `orca_session`: `HttpOnly; SameSite=Strict; Path=/` และเพิ่ม `Secure` เมื่อ request เป็น HTTPS
  (ตรวจ `socket.encrypted` หรือผลการตรวจ proxy ใน §3)
- ห้ามเก็บ raw token/password ลงดิสก์หรือ log

## 6. Fail-closed และ path guard

- `settings.json` มีอยู่แต่อ่าน/parse ไม่ได้ หรือ credential คู่ไม่ครบ/รูปแบบผิด → `SettingsCorruptError`
  → API ส่วนใหญ่ตอบ `503` และห้าม fallback เป็น “ยังไม่ตั้งรหัส” หรืออนุญาต `loopback-bypass`
  (ข้อยกเว้น: `GET /api/auth-state` ตอบ `200` พร้อม `{ settingsError: true, needsSetup: false, authenticated: false }`,
  protected routes ตอบ `401`, และคำขอผ่าน proxy ถูกปฏิเสธด้วย `403` ที่ Gate 0)
- การอ่านไฟล์ภายนอกทุกครั้งต้องผ่าน `validateAllowedReadPath`:
  ปฏิเสธ null byte, UNC (`\\...`, `//...`), device path (`\\?\...`, `\\.\...`),
  นามสกุลที่ไม่ใช่ `.json` และ path ที่ `realpath` หลุดออกนอก allowed roots (symlink escape)
- allowed roots: `%USERPROFILE%\.orca`, `<DATA_DIR>` และ `ORCA_CONSOLE_ALLOWED_READ_ROOTS`
- static file ต้องผ่าน `realpathSync` และอยู่ใต้ `public/`
- คำตอบ `/api/state` และ `POST /api/settings` จากระยะไกลตัด source paths ออก
  รวมถึง `active.sources` ใน state. `dataDir` แสดงบนคอมหลักเป็น placeholder.

## 7. Backup

- export ตัด `passwordHash`, `passwordSalt`, `sessions.json`, `devices.json`, `pending-pairing.json` และ `security-audit.jsonl` ออกเสมอ
- export ระยะไกลตัด source paths และ `activeProfile.sources` ออกด้วย. การนำไฟล์นี้เข้าบนคอมหลักคงค่า paths ที่ไฟล์ไม่ได้ระบุ.
- import **ห้ามเขียนทับ credential ของเครื่องนี้** ไม่ว่าไฟล์จะแนบมาแบบใด และ **คงค่า `auth.requirePasswordOnPc` ของเครื่องนี้ไว้เสมอ**
- import คง `remoteAccess.mode` และค่าของประตูที่เปิดใช้งาน เพื่อรักษา host ที่ Gate 0 ใช้ตรวจ proxy. การอ่านค่าปัจจุบัน
  + เขียน `settings.json` ของ import ถูก **serialize กับ `saveSettings` ด้วยคิว settings.json + `settings.lock` ร่วมเดียวกัน**
  จึงโหมดที่เขียนเป็นค่าจริง ณ ขณะเขียนเสมอ ไม่มี race กับการสลับโหมดระยะไกลระหว่างทาง
- import จะตรวจความถูกต้องของ payload ทุกส่วนให้ผ่านก่อนเริ่มเขียน (ถ้า payload ไม่ผ่านจะไม่เขียนไฟล์ใด);
  อย่างไรก็ตามการเขียนหลายไฟล์ (`settings.json`, `profiles/*`, `departments-config.json`, `active-profile.json`)
  ไม่ได้เป็น transaction ที่ rollback หลายไฟล์หากเกิด I/O error กลางคัน
- remote caller นำเข้า backup ที่มี `settings` ไม่ได้ (PC-only)

## 8. หลักทั่วไป

- เซิร์ฟเวอร์ bind `127.0.0.1` เสมอในทุกโหมด; ห้าม bind `0.0.0.0`
- คำสั่ง CLI ฝั่ง Node (`src/adapters/orca-cli.ts`) ใช้ `execFile` (ไม่มี shell string) และมี timeout
  (ยกเว้น `cloudflared` แบบ background ที่ใช้ `startupTimeoutMs` แล้วรันต่อเนื่องจนสั่งหยุด);
  ฝั่ง Rust ใช้ `std::process::Command` โดยตรง (ไม่ผ่าน shell; หมายเหตุ `node --version` ใน `query_node_version` ยังไม่มี timeout)
- Windows shell เรียก Node จาก Program Files ที่ Windows ระบุและ Explorer จากโฟลเดอร์ระบบ.
  รุ่นติดตั้งโหลด backend จาก resource bundle. WebView `main` ที่ HTTP loopback พอร์ตจริงเรียกได้เฉพาะ
  4 Rust wrappers (`desktop_autostart_get`, `desktop_autostart_set`, `desktop_prompt_update_check`, `desktop_open_data_dir`)
  และไม่มี IPC command สำหรับรีเซ็ตรหัสผ่าน.
- ห้าม commit secret, token, อีเมลจริง, IP จริง, path ส่วนตัว; signing key อยู่นอก repo
- ยังไม่มี security headers/CSP — ดู [`known-issues.md`](./known-issues.md)
