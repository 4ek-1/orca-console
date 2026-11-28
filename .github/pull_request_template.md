## สรุปการเปลี่ยนแปลง

<!-- อธิบายสั้นๆ ว่าเปลี่ยนอะไร เพราะอะไร และกระทบผู้ใช้หรือไม่ -->

## การทดสอบ

- [ ] `npm test` ผ่าน
- [ ] `cd src-tauri && cargo test` ผ่าน
- [ ] smoke test ด้วย `DATA_DIR` ชั่วคราว + `GET /api/health` (ถ้าแตะ server/desktop)
- [ ] ทดสอบมือถือ/ระยะไกลตามที่เปลี่ยน (ถ้าเกี่ยวข้อง)

## Checklist

- [ ] **อัปเดตไฟล์หัวข้อใน `docs/handbook/` และดัชนี `docs/HANDBOOK.md` แล้ว** (และ `.agents/skills/orca-console/SKILL.md` เมื่อคำแนะนำสั้นๆ เปลี่ยน)
- [ ] อัปเดต `docs/design/` ที่เกี่ยวข้อง ถ้าพฤติกรรม/สัญญา/REST เปลี่ยน
- [ ] อัปเดต `README.md` ถ้าสิ่งที่ผู้ใช้เห็นเปลี่ยน
- [ ] ไม่ลดความปลอดภัย: Gate 0–3, PC-only list, trusted client-IP, rate limit/lockout 5→15 นาที,
      hashed devices/pairing, backup ไม่มี credential
- [ ] path ใหม่ผ่าน `validateAllowedReadPath` และไม่เขียนไฟล์ของซันเดย์
- [ ] ไม่มี secret, token, key, อีเมลจริง, IP จริง หรือ path ผู้ใช้จริงในไฟล์ที่เปลี่ยน
- [ ] เพิ่ม/แก้เทสต์สำหรับพฤติกรรมใหม่ และเทสต์เดิมยังผ่าน

## หมายเหตุสำหรับคนตรวจ

<!-- จุดที่ควรดูเป็นพิเศษ, ข้อจำกัด, งานที่ยังเหลือ -->
