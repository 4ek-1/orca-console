# Orca Console — Security rules

กฎในไฟล์นี้เป็น **invariant**: ถ้าจะเปลี่ยนต้องแก้เทสต์ (`src/server-v2.test.ts`, `src/store.test.ts`)
และอัปเดตเอกสาร design ที่เกี่ยวข้องด้วย ห้ามลดความเข้มงวดเงียบๆ

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md) · โครงสร้าง/data: [`architecture.md`](./architecture.md)

---

## 1. Gate 0–3 (`src/server-v2.ts`)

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

## 2. PC-only (direct loopback เท่านั้น)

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
- เมื่อติ๊ก `signOutAllDevices` บนเครื่องคอมหลัก จะออกจากระบบทุกเครื่อง**รวมผู้เรียก** —
  ไม่สร้างเซสชันใหม่, ไม่คืน raw token ใน JSON body, ล้าง cookie `orca_session` แล้วพา UI กลับหน้า login;
  เปลี่ยนรหัสผ่านโดยไม่ติ๊กยังคงเซสชันผู้เรียกเดิม (cookie เดิมใช้ได้) และไม่คืน token ใน body
- `POST /api/logout`: `allDevices` ล้างเซสชันรหัสผ่านทั้งหมดเสมอ แต่จะล้างอุปกรณ์ที่จับคู่ทั้งหมด
  เฉพาะ direct loopback; มือถือจึงเพิกถอน per-device pass ของเครื่องอื่นไม่ได้
  (แต่ล้างเซสชันรหัสผ่านได้ — ดู [`known-issues.md`](./known-issues.md))

## 3. Trusted client-IP header ต่อโหมด (`getClientKey`)

| สภาพ request | โหมด | key ที่ใช้ |
|---|---|---|
| loopback + ไม่มี proxy header | ใดๆ | `loopback-direct` ถ้า Host/Origin ผ่าน ไม่งั้น `untrusted-loopback:<ip>` |
| loopback + มี proxy header | `cloudflare-tunnel` | `cf-connecting-ip` (ถ้าถูกต้อง) ไม่งั้น rightmost `X-Forwarded-For` |
| loopback + มี proxy header | `tailscale-funnel` / `tailscale-serve` | rightmost `X-Forwarded-For` เท่านั้น |
| loopback + มี proxy header | `off` | `untrusted-proxy:<socket ip>` (ถือว่า header ปลอม) |
| ไม่ใช่ loopback | ใดๆ | `ip:<socket ip>` |

ค่าทางซ้ายของ `X-Forwarded-For` และ `CF-Connecting-IP` ที่ส่งมาในโหมดอื่น **ห้าม** มีผลต่อ key
เพราะผู้โจมตีปลอมได้; ใช้ค่าที่ proxy ในเครื่องต่อท้ายเท่านั้น

## 4. Rate limit / lockout

ใช้ limiter เดียวร่วมกันทั้ง `POST /api/login`, `POST /api/pairing/redeem` และการตรวจรหัสผ่านเดิมของ
`POST /api/change-password` (`src/rate-limit.ts`; handler อยู่ `src/routes.ts`):

- `change-password` ตรวจ lockout ก่อนตรวจรหัส (`rateLimiter.check`), บันทึก failure + progressive delay
  เมื่อ `INVALID_CURRENT_PASSWORD`, และล้างสถานะเมื่อเปลี่ยนรหัสสำเร็จ
- หน้าต่างนับผลล้มเหลว: **10 นาที**
- ครบ **5 ครั้ง** ในหน้าต่าง → ล็อก key นั้น **15 นาที** (ตอบ `429` + `Retry-After`)
- ครั้งที่ 3 และ 4 ของชุด มี progressive delay **1,000 ms** และ **3,000 ms**
- request ที่มาจากระยะไกล (`isRemote`) ยังมี bucket รวม: 15 ครั้งใน 10 นาที → ล็อกทั้ง bucket 10 นาที
- การยืนยันตัวตนสำเร็จ (login / pairing / change-password) ล้างสถานะ key นั้น
- scrypt ถูกจำกัดให้รันพร้อมกันไม่เกิน 2 งาน (`ScryptSemaphore`) เกินแล้วตอบ `429`

ห้ามลดจำนวนครั้ง/เวลาล็อกโดยไม่แก้ docs และเทสต์ (`server-v2.test.ts`)

## 5. รหัสผ่าน / session / device / pairing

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

## 6. Fail-closed และ path guard

- `settings.json` มีอยู่แต่อ่าน/parse ไม่ได้ หรือ credential คู่ไม่ครบ/รูปแบบผิด → `SettingsCorruptError`
  → API ตอบ `503` และห้าม fallback เป็น “ยังไม่ตั้งรหัส”
- การอ่านไฟล์ภายนอกทุกครั้งต้องผ่าน `validateAllowedReadPath`:
  ปฏิเสธ null byte, UNC (`\\...`, `//...`), device path (`\\?\...`, `\\.\...`),
  นามสกุลที่ไม่ใช่ `.json` และ path ที่ `realpath` หลุดออกนอก allowed roots (symlink escape)
- allowed roots: `%USERPROFILE%\.orca`, `<DATA_DIR>` และ `ORCA_CONSOLE_ALLOWED_READ_ROOTS`
- static file ต้องผ่าน `realpathSync` และอยู่ใต้ `public/`
- เปลี่ยนค่า path ทั้งสามได้เฉพาะ PC (ดู §2)

## 7. Backup

- export ตัด `passwordHash`, `passwordSalt`, `sessions.json`, `devices.json` ออกเสมอ
- import **ห้ามเขียนทับ credential ของเครื่องนี้** ไม่ว่าไฟล์จะแนบมาแบบใด
- import **ห้ามรับ `remoteAccess.mode` จากไฟล์สำรอง** — คงโหมดประตูจริงของเครื่องเสมอ
  (ไม่ให้ backup เปลี่ยนโหมดที่ `getClientKey` ใช้ตัดสินว่า header ใดเชื่อถือได้); การอ่านค่าปัจจุบัน
  + เขียน `settings.json` ของ import ถูก **serialize กับ `saveSettings` ด้วยคิว settings.json ร่วมเดียวกัน**
  จึงโหมดที่เขียนเป็นค่าจริง ณ ขณะเขียนเสมอ ไม่มี race กับการสลับโหมดระยะไกลระหว่างทาง
- import จะตรวจทุกส่วนให้ผ่านก่อน แล้วจึงเขียน (ไม่เขียนบางส่วนถ้าตรวจไม่ผ่าน)
- remote caller นำเข้า backup ที่มี `settings` ไม่ได้ (PC-only)

## 8. หลักทั่วไป

- เซิร์ฟเวอร์ bind `127.0.0.1` เสมอในทุกโหมด; ห้าม bind `0.0.0.0`
- คำสั่ง CLI ทุกตัวใช้ `execFile` (ไม่มี shell string) และมี timeout
- ห้าม commit secret, token, อีเมลจริง, IP จริง, path ส่วนตัว; signing key อยู่นอก repo
- ยังไม่มี security headers/CSP — ดู [`known-issues.md`](./known-issues.md)
