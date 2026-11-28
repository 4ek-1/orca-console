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
npm run build && npm run tauri:dev   # desktop dev (ต้องมี Rust + VS Build Tools + tauri-cli v2)
npm test                  # build + node --test 4 ไฟล์
cd src-tauri && cargo test
npm run tauri:build:unsigned   # local installer, no signing key
npm run tauri:build            # signed release, needs TAURI_SIGNING_PRIVATE_KEY
```

Smoke test แบบไม่แตะข้อมูลจริง: ตั้ง `DATA_DIR` เป็นโฟลเดอร์ temp และ `PORT` อื่น
แล้วเปิด `http://127.0.0.1:<port>/api/health` ให้ได้ `200`

## กฎความปลอดภัยที่ห้ามทำแตก

- เซิร์ฟเวอร์ bind `127.0.0.1` เสมอ และ static file ต้องอยู่ใต้ `public/` หลัง `realpathSync`
- Gate 0–3 ใน `src/server-v2.ts`: Host allowlist, Origin/Sec-Fetch-Site, auth/loopback-only,
  Content-Type `application/json` สำหรับ route ที่เปลี่ยนข้อมูล
- PC-only: `setup`, `pairing/create`, `pairing/pending`, `devices/revoke-all`, `remote-access/mode`,
  ฟิลด์ path/remote/server/desktop ของ settings, backup import ที่มี settings,
  ตัวเลือกเพิกถอนอุปกรณ์ใน change-password, bulk device revoke ใน logout
- Client key ต่อโหมด: ใช้ rightmost `X-Forwarded-For` (Tailscale) หรือ `CF-Connecting-IP`
  (Cloudflare เท่านั้น); ห้ามเชื่อค่าซ้ายของ header
- Rate limit/login+pairing+change-password: 5 ครั้งใน 10 นาที → ล็อก 15 นาที (+ progressive delay, bucket ระยะไกล)
- เก็บเฉพาะ hash: session/device token เป็น SHA-256, pairing code เก็บ hash ในหน่วยความจำ,
  ห้าม log/เขียน raw token หรือรหัสผ่าน
- Backup export ห้ามมี `passwordHash`/`passwordSalt`/`sessions.json`/`devices.json`;
  import ห้ามทับ credential และห้ามรับ `remoteAccess.mode` จากไฟล์สำรอง (คงโหมดจริงของเครื่อง,
  serialize read+write กับ `saveSettings` ด้วยคิว `settings.json` ร่วมเดียวกันกัน race)
- change-password ที่ติ๊ก `signOutAllDevices`: ออกจากระบบทุกเครื่องรวมผู้เรียก ไม่สร้างเซสชันใหม่
  และไม่คืน raw token ใน JSON body (UI พากลับหน้า login)
- อ่านไฟล์ภายนอกได้เฉพาะ `.json` ใต้ allowed roots ผ่าน `validateAllowedReadPath`
- ห้าม commit secret, key, token, อีเมลจริง, IP จริง หรือ path ผู้ใช้จริง

## กฎการอัปเดต (บังคับ)

**ทุกการแก้โค้ดต้องอัปเดตไฟล์หัวข้อใน `docs/handbook/` ที่เกี่ยวข้องและดัชนี `docs/HANDBOOK.md`
เมื่อข้อมูลเดิมกลายเป็นผิด และอัปเดตไฟล์สกิลนี้เมื่อคำแนะนำสั้นๆ เปลี่ยน**
ถ้าพฤติกรรม/สัญญาเปลี่ยน ต้องอัปเดต `docs/design/` ที่เกี่ยวข้อง (`01`, `03`, `04`) ด้วย
และ `README.md` เมื่อสิ่งที่ผู้ใช้เห็นเปลี่ยน

รายละเอียดทั้งหมดอยู่ใน `AGENTS.md` — ถ้าไม่แน่ใจ ให้ยึด HANDBOOK เป็นแหล่งความจริง
