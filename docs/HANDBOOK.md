# Orca Console — HANDBOOK (index)

คู่มือนี้แยกตามหัวข้อใน [`docs/handbook/`](./handbook/) อธิบาย **ระบบจริงตามโค้ด** (เวอร์ชัน 2.0.0)
`docs/design/` ใช้เป็นพื้นหลังเท่านั้น หากโค้ดกับแบบไม่ตรงกัน ให้ยึดโค้ดและบันทึกส่วนต่างไว้ใน
[`known-issues.md`](./handbook/known-issues.md)

## อ่านอะไรก่อน

| อยากทำอะไร | เปิดไฟล์ |
|---|---|
| เข้าใจระบบ โครงสร้างแต่ละส่วน และ data flow | [`handbook/architecture.md`](./handbook/architecture.md) |
| รู้ว่า source หมดตรงไหน data เริ่มตรงไหน (`DATA_DIR` / `ORCA_CONSOLE_DATA_DIR`) | [`handbook/architecture.md`](./handbook/architecture.md) §4 |
| ตรวจ/แก้กฎความปลอดภัย (Gate 0–3, proxy, PC-only, session, backup, desktop IPC) | [`handbook/security.md`](./handbook/security.md) |
| ติดตั้งเครื่องมือ รันเว็บ/เดสก์ท็อป ทดสอบ และ build | [`handbook/setup-run-test-build.md`](./handbook/setup-run-test-build.md) |
| เซ็นและปล่อย release, ตรวจ notice ใน installer | [`handbook/release.md`](./handbook/release.md) |
| เพิ่ม/เปลี่ยนฟีเจอร์ และรู้ว่าต้องอัปเดตอะไรด้วย | [`handbook/changing-features.md`](./handbook/changing-features.md) |
| งานที่ยังเปิดอยู่ / ข้อจำกัด / สถานะเทียบ design | [`handbook/known-issues.md`](./handbook/known-issues.md) |
| ตาราง REST API | [`handbook/architecture.md`](./handbook/architecture.md) §5 |

## คำสั่งสั้นๆ

```sh
npm install
npm start                 # web: build + node dist/server.js (127.0.0.1:3000, env PORT/DATA_DIR)
npm run reset-password    # รีเซ็ตรหัสผ่านบนคอมหลักแบบออฟไลน์ (ต้องปิดเซิร์ฟเวอร์ก่อน; ล้าง sessions/pending pairing, คงมือถือที่จับคู่)
npm run build && npm run tauri:dev   # desktop dev
npm test                  # build + node --test 4 ไฟล์
cd src-tauri && cargo test
npm run tauri:build:unsigned         # local installer
npm run tauri:build                  # signed release (needs TAURI_SIGNING_PRIVATE_KEY)
```

Smoke test: ตั้ง `DATA_DIR` เป็นโฟลเดอร์ temp และ `PORT` อื่น แล้วเปิด
`http://127.0.0.1:<port>/api/health` ให้ได้ `200` (รายละเอียดใน setup-run-test-build.md)

## กติกาการอัปเดต (บังคับ)

**ทุกการแก้โค้ดต้องอัปเดตไฟล์หัวข้อใน `docs/handbook/` ที่เกี่ยวข้องและดัชนีนี้
เมื่อข้อมูลเดิมกลายเป็นผิด และอัปเดต `.agents/skills/orca-console/SKILL.md` เมื่อคำแนะนำสั้นๆ เปลี่ยน**

- พฤติกรรม/สัญญา/route/ไฟล์ข้อมูล/กฎความปลอดภัย/คำสั่ง/known issue เปลี่ยน → แก้หัวข้อที่เกี่ยวข้อง
- สิ่งที่ผู้ใช้เห็นเปลี่ยน → แก้ `README.md`
- สัญญา/พฤติกรรมเปลี่ยน → แก้ `docs/design/01-architecture.md`, `03-implementation-plan.md`,
  `04-acceptance-criteria.md` ตามส่วนที่เกี่ยวข้อง

รายละเอียดกติกาเต็มอยู่ใน [`AGENTS.md`](../AGENTS.md) และ checklist อยู่ใน
[`.github/pull_request_template.md`](../.github/pull_request_template.md)
