---
name: orca-console
description: Work on the Orca Console repository (local web console + Windows Tauri shell). Use when changing code, tests, REST routes, data files, security gates, build/release, or docs in this repo.
---

# Orca Console — AI skill

อ่าน [`docs/HANDBOOK.md`](../../../docs/HANDBOOK.md) (ดัชนี) ก่อนเริ่มงานทุกครั้ง แล้วเปิดไฟล์หัวข้อ
ใน `docs/handbook/` ที่เกี่ยวกับงาน (architecture, security, setup-run-test-build, release,
changing-features, known-issues) คู่มือนั้นคือความจริงของระบบ

## ขั้นตอนทำงาน

1. อ่านดัชนี `docs/HANDBOOK.md` แล้วเปิดไฟล์หัวข้อใน `docs/handbook/` ที่เกี่ยวกับงาน
   และอ่านไฟล์จริงที่จะแก้ (อย่าเดาจาก `docs/design/` อย่างเดียว)
2. หาเส้นทางข้อมูล: `src/types.ts` → `src/migration.ts` → `src/policy.ts` → `src/store.ts`
   → `src/routes.ts` → `src/server-v2.ts` → `public/app.js` → `src-tauri/src/*`
3. แก้ให้เข้ากับรูปแบบเดิม และเพิ่ม/แก้เทสต์ในไฟล์หมวดเดียวกัน
4. รันเทสต์ทั้งสองชุด (ด้านล่าง) และ smoke test ถ้าแตะ server/desktop
5. อัปเดตเอกสารตามกฎด้านล่างใน commit เดียวกัน

## คำสั่ง

```sh
npm install
npm start                 # web: build + node dist/server.js (127.0.0.1:3000, env PORT/DATA_DIR)
npm run reset-password    # รีเซ็ตรหัสผ่านบนคอมหลักแบบออฟไลน์ (ต้องปิดเซิร์ฟเวอร์ก่อน; exit 6 ถ้ารันอยู่; ล้าง sessions/pending pairing, คงมือถือที่จับคู่)
npm run build && npm run tauri:dev   # desktop dev (ต้องมี Rust + VS Build Tools + tauri-cli v2)
npm test                  # build + node --test 4 ไฟล์ (203 เทสต์)
cd src-tauri && cargo test           # 32 เทสต์
npm run tauri:build:unsigned   # local installer, no signing key
npm run tauri:build            # signed release, needs TAURI_SIGNING_PRIVATE_KEY
# Release: output is Orca Console_<v>_x64-setup.exe + .exe.sig (no .nsis.zip). Copy to a no-space name
# (GitHub turns spaces into dots), latest.json platforms["windows-x86_64"] = {signature: .sig CONTENT, url: .../releases/download/v<v>/Orca-Console_<v>_x64-setup.exe}.
# Upload 3 files to Release v<v>. H5-5 signed->signed test needs a later version (2.0.1). See docs/handbook/release.md
```

Smoke test แบบไม่แตะข้อมูลจริง: ตั้ง `DATA_DIR` เป็นโฟลเดอร์ temp และ `PORT` อื่น
แล้วเปิด `http://127.0.0.1:<port>/api/health` ให้ได้ `200`

## กฎความปลอดภัยที่ห้ามทำแตก

- เซิร์ฟเวอร์ bind `127.0.0.1` เสมอ และ static file ต้องอยู่ใต้ `public/` หลัง `realpathSync`
- Gate 0–3 ใน `src/server-v2.ts`: Host allowlist + proxy trust, Origin/Sec-Fetch-Site, auth/loopback-only (`loopback-bypass` เฉพาะ PC เมื่อ `requirePasswordOnPc === false` และ settings ปกติ; ห้าม bypass จากระยะไกล/proxy),
  Content-Type `application/json` สำหรับ route ที่เปลี่ยนข้อมูล (ยังบังคับครบแม้ปิดรหัสบนคอม; ยกเว้น 6 `OPTIONAL_BODY_ROUTE_IDS` เมื่อไม่มี body/header)
- PC-only: `setup`, `auth/pc-policy`, `pairing/create`, `pairing/pending`, `devices/revoke-all`, `remote-access/mode`,
  ฟิลด์ `auth`/path/remote/server/desktop ของ settings, backup import ที่มี settings, การเพิกถอน pass ของอุปกรณ์อื่น,
  ตัวเลือกเพิกถอนอุปกรณ์ใน change-password, bulk device revoke ใน logout
- **Zero HTTP / Zero WebView IPC password reset:** ห้ามเพิ่ม HTTP route หรือ Tauri IPC command สำหรับรีเซ็ตรหัสผ่าน — ทำได้เฉพาะผ่าน Native System Tray (`MENU_RESET_PASSWORD`, หยุด backend ก่อนแล้วรีสตาร์ตกลับบนพอร์ตเดิม) หรือ `npm run reset-password` แบบออฟไลน์ (ใช้ `DATA_DIR` > `ORCA_CONSOLE_DATA_DIR` > `./data`, ยึด `server.lock` และออกด้วย exit `6` หาก backend ยังรันอยู่; อ่าน/ยืนยันล้าง `sessions.json` และลบ `pending-pairing.json` แบบ fail-closed ใน transaction พร้อมรายงาน `ROLLBACK_PARTIAL`/`ROLLBACK_FAILED` ตามจริง, คง `devices.json`, คืนค่า `requirePasswordOnPc = true`, cooldown 60 วิ / 3 ใน 15 นาที ผ่าน `security-audit.jsonl` แบบตรวจ schema strict + ทุก writer ไม่เขียนทับบรรทัดเสีย + คงประวัติในหน้าต่าง 15 นาทีเมื่อ rotate)
- คำขอ proxy ต้องผ่าน Gate 0 ตาม mode + HTTPS + hostname; `off` และ proxy ที่ยืนยันไม่ได้ตอบ `403`.
  Tailscale ใช้ rightmost `X-Forwarded-For`; Cloudflare ใช้ `CF-Connecting-IP` ก่อน แล้วค่อยใช้ hop ขวาสุด.
  Cloudflare ต้องเปิด Protect with Access ใน connector ให้ตรวจ audience ของแอป และบังคับ HTTPS ที่ edge.
- Rate limit/login+pairing+change-password+pc-policy: 5 ครั้งใน 10 นาที → ล็อก 15 นาที (+ progressive delay, bucket ระยะไกล); `POST /api/auth/pc-policy` ปฏิเสธ ON→OFF เมื่อยังไม่มีรหัสผ่าน (`PASSWORD_NOT_SET`) ภายใน `settings.lock`
- เก็บเฉพาะ hash: session/device token และ `pending-pairing.json` เก็บเฉพาะ SHA-256 hash (ลบแบบ fail-closed `unlinkSync` ก่อนออก pass/ยืนยันยกเลิก),
  ห้าม log/เขียน raw token หรือรหัสผ่าน
- Backup export ห้ามมี `passwordHash`/`passwordSalt`/`sessions.json`/`devices.json`/`pending-pairing.json`/`security-audit.jsonl`.
  Remote state/settings/backup ตัด source paths ออก. Settings patch ระยะไกลทิ้งฟิลด์ path ทั้งสาม.
  Import คง credential, `auth.requirePasswordOnPc`, โหมดและค่าประตูที่เปิดอยู่ รวมถึง paths ที่ไม่มีในไฟล์สำรอง.
- `init` migration, setup, การเปลี่ยนรหัสผ่าน, `setRequirePasswordOnPc`, `resetPassword`, การตรวจ credential ก่อนออก session และการเขียน settings ใช้คิว `settings.json` + cross-process `settings.lock` (serialize การยึด/ตรวจซ้ำ/กู้ stale lock เมื่อ PID ตาย/ปล่อย ใต้ `withLockGuard` ร่วมกับ `server.lock`: Windows ใช้ kernel exclusive named pipe ที่ OS ปลดเมื่อโปรเซสตาย; แพลตฟอร์มอื่นเตรียม temp dir + `owner.json` `{ pid, instanceId }` แล้ว `rename` เป็น `guardDir` แบบ atomic ไม่เกิด guard ว่าง, ไม่ลบเจ้าของที่ยังมีชีวิตตามอายุไฟล์, ผูก stale recovery กับ `instanceId` เดิมด้วย monotonic claim + re-read และกู้คืน legacy ownerless guard ด้วย external claim นอก `guardDir`)
  ร่วมกันต่อ DATA_DIR. การออก session ที่ยืนยันรหัสเดิมแข่งกับการเปลี่ยนรหัสผ่านหรือรีเซ็ตต้องถูกปฏิเสธหลัง revoke.
- Logout ปกติเพิกถอน per-device pass ของผู้เรียกบน server. ผู้เรียกระยะไกลใช้ pass ของตนเพื่อเพิกถอนเครื่องตนเองได้.
- change-password ที่ติ๊ก `signOutAllDevices`: ออกจากระบบทุกเครื่องรวมผู้เรียก ไม่สร้างเซสชันใหม่
  และไม่คืน raw token ใน JSON body (UI พากลับหน้า login)
- อ่านไฟล์ภายนอกได้เฉพาะ `.json` ใต้ allowed roots ผ่าน `validateAllowedReadPath`
- รุ่น Windows ที่ติดตั้งใช้ backend จาก resource bundle และ Node จาก Program Files ที่ Windows ระบุ.
  IPC ของ WebView `main` ที่ origin ของ backend มีเฉพาะ Rust wrappers ที่ UI ใช้.
- ห้าม commit secret, key, token, อีเมลจริง, IP จริง หรือ path ผู้ใช้จริง

## กฎการอัปเดต (บังคับ)

**ทุกการแก้โค้ดต้องอัปเดตไฟล์หัวข้อใน `docs/handbook/` ที่เกี่ยวข้องและดัชนี `docs/HANDBOOK.md`
เมื่อข้อมูลเดิมกลายเป็นผิด และอัปเดตไฟล์สกิลนี้เมื่อคำแนะนำสั้นๆ เปลี่ยน**
ถ้าพฤติกรรม/สัญญาเปลี่ยน ต้องอัปเดต `docs/design/` ที่เกี่ยวข้อง (`01`, `03`, `04`) ด้วย
และ `README.md` เมื่อสิ่งที่ผู้ใช้เห็นเปลี่ยน

รายละเอียดทั้งหมดอยู่ใน `AGENTS.md` — ถ้าไม่แน่ใจ ให้ยึด HANDBOOK เป็นแหล่งความจริง
