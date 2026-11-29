# Orca Console — Changing or adding a feature

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md) · Security invariants: [`security.md`](./security.md)

---

ลำดับที่ควรทำเมื่อเพิ่ม/เปลี่ยนฟีเจอร์:

1. **สัญญาข้อมูล** — ถ้าเพิ่ม/เปลี่ยนฟิลด์ที่ใช้ร่วมกัน แก้ `src/types.ts` ก่อน
   และเพิ่ม default/normalize ใน `src/migration.ts`
2. **Validation** — เพิ่มขอบเขตใน `src/policy.ts` (ตรวจค่าที่ส่งมาก่อน migrate เพื่อไม่ให้ค่าเกินช่วง
   ถูกกลืนเป็น default เงียบๆ)
3. **Persistence** — เพิ่มใน `src/store.ts` โดยใช้ atomic write (temp + rename) และไม่เขียนไฟล์ซันเดย์
4. **REST route** — เพิ่ม handler ใน `src/routes.ts`, เพิ่ม entry ใน `API_ROUTES`
   (method, pattern, `access`, `loopbackOnly`) และถ้ามี body ต้องเพิ่ม id ใน
   `JSON_BODY_ROUTE_IDS` หรือ `OPTIONAL_BODY_ROUTE_IDS` ใน `src/server-v2.ts`
   เพื่อให้ Gate 3 ทำงาน
5. **Frontend** — เพิ่ม API call/UI ใน `public/app.js` หรือ component ที่เกี่ยวข้อง;
   escape ข้อความด้วย `esc()` และห้ามโหลด CDN
6. **Tauri command (ถ้ามี)** — สำหรับคำสั่งที่ UI ต้องเรียกผ่าน IPC ให้เพิ่ม Rust wrapper ใน
   `src-tauri/src/lib.rs`, ประกาศใน `src-tauri/build.rs` และเพิ่ม permission เฉพาะคำสั่งใน
   `REMOTE_PERMISSIONS` ของ WebView `main` บน loopback origin.
7. **เทสต์** — เพิ่มในไฟล์เทสต์ที่ตรงหมวด (`store.test.ts`, `server-v2.test.ts`,
   `adapters.test.ts`, `app.test.ts`) หรือ `#[cfg(test)]` ใน Rust;
   ใช้ fake runner/clock แทนการเรียก CLI หรือรอเวลาจริง
8. **เอกสาร** — ถ้าพฤติกรรม/สัญญาเปลี่ยน ต้องแก้ `docs/design/01-architecture.md`,
   `03-implementation-plan.md`, `04-acceptance-criteria.md` ตามส่วนที่เกี่ยวข้อง;
   แก้ไฟล์หัวข้อใน `docs/handbook/` ที่เกี่ยวข้องและดัชนี `docs/HANDBOOK.md`;
   แก้ `.agents/skills/orca-console/SKILL.md` เมื่อคำแนะนำสั้นๆ เปลี่ยน;
   แก้ `README.md` เมื่อสิ่งที่ผู้ใช้เห็นเปลี่ยน
9. **ตรวจความปลอดภัย** — ยืนยันว่าไม่ลด Gate 0–3, PC-only list, rate limit, hashed storage,
   backup rules; ไม่มี secret/path ส่วนตัวหลุด
10. **รัน** `npm test`, `cd src-tauri && cargo test` และ smoke test ถ้าแตะ server/desktop

สิ่งที่ต้องอัปเดตพร้อมกันทุกครั้ง: **โค้ด + เทสต์ + design doc (ถ้าพฤติกรรมเปลี่ยน) + handbook + skill**

## Checklist สำหรับ pull request

ใช้ `.github/pull_request_template.md` ซึ่งมีช่องยืนยันว่า:

- `npm test` และ `cargo test` ผ่าน
- อัปเดต HANDBOOK (ไฟล์หัวข้อ + index) และ skill แล้ว
- อัปเดต design doc ถ้าสัญญา/พฤติกรรมเปลี่ยน
- ไม่ลด security invariants
- ไม่มี secret/ข้อมูลส่วนตัวในไฟล์ที่เปลี่ยน
