# เอกสารออกแบบ: Orca Console รุ่นโปรแกรม Windows (+ เตรียมโครงแอป Android)

เอกสารชุดนี้เป็นแบบพิมพ์เขียวสำหรับต่อยอด **Orca Console** จากรุ่นหน้าเว็บ TypeScript/Node (`web-v1`) ไปเป็น **โปรแกรม Windows แบบติดตั้ง (Tauri v2)** ที่เปิดทำงานอัตโนมัติ พับเก็บที่ System Tray อัปเดตตัวเองได้ เข้าถึงได้ทั้งผ่าน Wi-Fi บ้านและนอกบ้านผ่าน Tailscale พร้อมขยายความสามารถตั้งค่าแผนก/โควตา/Swarm mode และวางโครงสำหรับแอป Android ในเฟสถัดไป

> **หลักการสำคัญที่คงไว้ตลอดโปรเจกต์**
> - **โปรแกรมเป็นเครื่องมือ ไม่ใช่ที่เก็บข้อมูล:** ซอร์สโค้ดขึ้น GitHub ส่วนข้อมูลจริงอยู่ใน `data/` บนเครื่องคอม ไม่ขึ้น GitHub และมีสำรองแยก แก้ข้อมูลได้โดยไม่ต้องแก้โค้ดโปรแกรม
> - **รักษาหน้าเว็บเดิม (`web-v1`):** ก่อนเริ่มสร้างต้องติด git tag `web-v1` ที่ `main` ปัจจุบัน (`7570a39`) และคำสั่ง `npm start` / `npm test` สำหรับรันรุ่นหน้าเว็บต้องยังใช้งานได้
> - **อ่านไฟล์ภายนอกแบบ Read-only:** ไม่แก้ไฟล์ `departments.json` หรือผลอ่านโควตาของซันเดย์โดยตรง
> - **เตือนไม่บังคับ:** คำเตือนทั้ง 3 แบบเดิม (ตัวหลักค่ายผู้ประสาน, คนตรวจค่ายเดียวกับคนทำ, โมเดลหายจากรายการ) และคำเตือนใหม่ (รายการห้ามใช้/โควตา) เป็นการเตือนเพื่อให้เจ้าของตัดสินใจ ไม่ล็อกไม่ให้บันทึก

---

## สารบัญเอกสาร

| ลำดับ | ไฟล์ | เนื้อหาหลัก |
|---|---|---|
| 1 | [01-architecture.md](./01-architecture.md) | สถาปัตยกรรมระบบ, โครงสร้างโฟลเดอร์, Schema ข้อมูล v2, `active-profile.json` ที่บอทอ่านตรง, การดึงแผนกจาก `orca bot list`, การออกแบบ Auto-pick & Swarm mode, และโครงแอป Android |
| 2 | [02-decisions-and-tradeoffs.md](./02-decisions-and-tradeoffs.md) | การเปรียบเทียบทางเลือก (อย่างน้อย 2 ทางต่อเรื่องสำคัญ) พร้อมเหตุผลที่เลือก: Windows Wrapper, Auto-update, Wi-Fi/Tailscale, ระบบรหัสผ่าน/Session, แหล่งโควตา, ชื่อฟีเจอร์ Auto-pick, โครง Android |
| 3 | [03-implementation-plan.md](./03-implementation-plan.md) | ขั้นตอนการสร้างตั้งแต่ติด tag `web-v1`, แบ่งงานเป็น 5 ชิ้นอิสระไม่แตะไฟล์เดียวกัน (พร้อม Interface Contracts) ให้โมเดลเล็กทำตามได้, และลำดับงานของทีมบอทหลังแบบผ่าน |
| 4 | [04-acceptance-criteria.md](./04-acceptance-criteria.md) | เกณฑ์ตรวจรับแยกชัดเจนระหว่าง **คนตรวจลงมือ** (คำสั่ง/ขั้นตอนทดสอบจริง) และ **คนตรวจพิจารณา** (เกณฑ์ตรวจแบบ/โค้ด/ความปลอดภัย) |
| 5 | [05-monday-setup.md](./05-monday-setup.md) | รายการติดตั้งเครื่องมือบนคอม Windows ที่ **มันเดย์ (Monday)** ต้องทำ พร้อมสถานะปัจจุบันของเครื่อง คำสั่งติดตั้ง และคำสั่งตรวจยืนยัน |
| 6 | [06-ux-ui.md](./06-ux-ui.md) | แนวทาง UX/UI ภาษาไทย (Desktop + Mobile), ผัง Wireframe แบบข้อความครบทุกหน้าจอและ Tray, สถานะระบบ, ข้อความคำเตือน, และจุดที่ต้องค้นข้อมูลเพิ่ม |
| 7 | [07-owner-decisions.md](./07-owner-decisions.md) | รายการสั้นของประเด็นที่เจ้าของต้องตัดสินใจก่อนลงมือ (พร้อมตัวเลือก คำแนะนำ และค่าเริ่มต้น) |

---

## ภาพรวมลำดับงานหลังแบบผ่าน

```text
[แบบออกแบบผ่านการอนุมัติจากเจ้าของ + ตอบข้อตัดสินใจใน 07-owner-decisions.md]
                                  │
                                  ▼
  เฟส 1: ติดตั้งเครื่องมือบน Windows (แผนกระบบ: มันเดย์ / Monday)
  ├─ คนทำ:   OpenCode deepseek-v4.1-flash-low (ยกระดับสูงสุด high, Swarm ≤ 5)
  └─ คนตรวจ: Codex gpt-6.2-sol (medium)
                                  │
                                  ▼
  เฟส 2: สร้างโปรแกรม Windows + อัปเกรด Core/UI (แผนกพัฒนา: ทิวส์เดย์ / Tuesday)
  ├─ ขั้นที่ 0: ติด git tag `web-v1` ที่ main (7570a39)
  ├─ คนทำ:      OpenCode deepseek-v4.1-flash-low (ยกระดับสูงสุด high, Swarm ≤ 5 แบ่ง 5 ชิ้นอิสระ)
  ├─ ตรวจลงมือ: Antigravity claude-opus-5-5-medium (สูงสุด high, สำรอง Codex gpt-6.2-sol medium) — 1:1 ต่อชิ้นงาน
  └─ ตรวจพิจารณา: Claude Opus 5.5 high (สำรอง Antigravity gemini-4-neon-high) — ตัวเดียวตรวจภาพรวมหลังรวมชิ้น
                                  │
                                  ▼
  เฟส 3 (งานแยกภายหลัง): สร้างแอป Android ตามโครงที่วางไว้ใน 01-architecture.md
```

---

## แหล่งข้อมูลจริงที่ใช้อ้างอิงในการออกแบบ

- โค้ดเดิมใน repo นี้ (branch `main` ที่ commit `7570a39`): `src/app.ts`, `src/server.ts`, `src/app.test.ts`, `public/index.html`, `public/app.js`, `public/style.css`, `package.json`, `README.md`
- ไฟล์ตัวเลือกของซันเดย์: `%USERPROFILE%\.orca\bots\sunday\data\departments.json`
- เกณฑ์โควตาและผลอ่านล่าสุดของซันเดย์: `%USERPROFILE%\.orca\bots\sunday\data\thresholds.json`, `%USERPROFILE%\.orca\bots\sunday\data\readings\latest.json`
- รายงานวิจัย Swarm Mode ของแซทเทอร์เดย์: `%USERPROFILE%\.orca\bots\saturday\reports\2026-11-27-swarm-mode.md`
- รูปแบบผลลัพธ์จริงจากคำสั่ง CLI (อ่านอย่างเดียว): `orca bot list --json`, `orca account list --json`
