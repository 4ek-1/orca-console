# เอกสารออกแบบ: Orca Console รุ่นโปรแกรม Windows (+ เตรียมโครงแอป Android)

เอกสารชุดนี้เป็นแบบพิมพ์เขียวสำหรับต่อยอด **Orca Console** จากรุ่นหน้าเว็บ TypeScript/Node (`web-v1`) ไปเป็น **โปรแกรม Windows แบบติดตั้ง (Tauri v2)** ที่เปิดทำงานอัตโนมัติ พับเก็บที่ System Tray อัปเดตตัวเองได้ผ่าน Public GitHub Releases (`4ek-1/orca-console`) เข้าถึงจากมือถือทั้งใน Wi-Fi บ้านและนอกบ้านผ่าน HTTPS (`tailscale serve`) พร้อมขยายความสามารถตั้งค่าแผนก/โควตา/Swarm mode/Auto-pick และวางโครงสำหรับแอป Android ในเฟสถัดไป

> **หลักการสำคัญที่คงไว้ตลอดโปรเจกต์**
> - **โปรแกรมเป็นเครื่องมือ ไม่ใช่ที่เก็บข้อมูล:** ซอร์สโค้ดเปิด Public บน GitHub (`4ek-1/orca-console`, ใบอนุญาต MIT) ส่วนข้อมูลจริงเก็บที่ `%USERPROFILE%\.orca\console-data\` บนเครื่องคอม ไม่ขึ้น GitHub และมีสำรองแยก แก้ข้อมูลได้โดยไม่ต้องแก้โค้ดโปรแกรม
> - **ปลอดภัยตั้งแต่ค่าเริ่มต้น (Secure by Default):** เซิร์ฟเวอร์ฟังเฉพาะ `127.0.0.1` ไม่เปิด HTTP เปล่าออก LAN, การเข้าจากมือถือ (ทั้ง Wi-Fi บ้านและนอกบ้าน) วิ่งผ่าน `tailscale serve` (HTTPS) พร้อม cookie `Secure`/`HttpOnly`/`SameSite=Strict`, ตั้งรหัสครั้งแรกได้เฉพาะบนเครื่องคอมหลักแบบ atomic และ fail-closed เมื่อไฟล์ตั้งค่าเสียหาย
> - **รักษาหน้าเว็บเดิม (`web-v1`):** ก่อนเริ่มสร้างต้องติด git tag `web-v1` ที่ `main` ปัจจุบัน (`e39f48e`) และคำสั่ง `npm start` / `npm test` สำหรับรันรุ่นหน้าเว็บต้องยังใช้งานได้
> - **อ่านไฟล์ภายนอกแบบ Read-only ภายในขอบเขตที่อนุญาต:** อ่านได้เฉพาะไฟล์ JSON ภายใต้โฟลเดอร์ที่อนุญาต (ห้าม UNC/symlink ออกนอกขอบเขต) และไม่แก้ไฟล์ `departments.json` หรือผลอ่านโควตาของซันเดย์โดยตรง
> - **เตือนไม่บังคับ:** คำเตือนทั้ง 3 แบบเดิม (ตัวหลักค่ายผู้ประสาน, คนตรวจค่ายเดียวกับคนทำ, โมเดลหายจากรายการ) และคำเตือนใหม่ (รายการห้ามใช้ส่วนกลาง/เฉพาะแผนก, Swarm ปิดคนตรวจ) เป็นการเตือนเพื่อให้เจ้าของตัดสินใจ ไม่ล็อกไม่ให้บันทึก

---

## สารบัญเอกสาร

| ลำดับ | ไฟล์ | เนื้อหาหลัก |
|---|---|---|
| 1 | [01-architecture.md](./01-architecture.md) | สถาปัตยกรรมระบบ (Loopback + Tailscale Serve HTTPS), มาตรการความปลอดภัย, โครงสร้างโฟลเดอร์, Schema ข้อมูล v2, `active-profile.json` ที่บอทอ่านตรง, การดึงแผนกจาก `orca bot list`, การออกแบบ Auto-pick (จัดลำดับอัตโนมัติตามโควตา) & Swarm mode, และโครงแอป Android |
| 2 | [02-decisions-and-tradeoffs.md](./02-decisions-and-tradeoffs.md) | การเปรียบเทียบทางเลือก (อย่างน้อย 2 ทางต่อเรื่องสำคัญ) พร้อมเหตุผลที่เลือกตามคำตัดสินเจ้าของและผลตรวจความปลอดภัย: Windows Wrapper + Node บนเครื่อง, Public GitHub Releases + MIT, HTTPS ผ่าน `tailscale serve` ทั้งในบ้าน/นอกบ้าน, ระบบรหัสผ่าน/Session 30 วัน, แหล่งโควตา, ชื่อฟีเจอร์ Auto-pick, โครง Android |
| 3 | [03-implementation-plan.md](./03-implementation-plan.md) | ขั้นตอนการสร้างตั้งแต่ติด tag `web-v1`, แบ่งงานเป็น 5 ชิ้นอิสระไม่แตะไฟล์เดียวกัน (พร้อม Interface Contracts, มาตรการความปลอดภัย, Offline QR Code, Dialog เตือนเมื่อไม่พบ Node) ให้โมเดลเล็กทำตามได้, ขั้นตอน Integration (`LICENSE` MIT, `.gitignore`, `README.md`), และลำดับงานของทีมบอทหลังแบบผ่าน |
| 4 | [04-acceptance-criteria.md](./04-acceptance-criteria.md) | เกณฑ์ตรวจรับแยกชัดเจนระหว่าง **คนตรวจลงมือ** (คำสั่ง/ขั้นตอนทดสอบจริงรวมเคสความปลอดภัยทุกข้อ) และ **คนตรวจพิจารณา** (เกณฑ์ตรวจแบบ/โค้ด/ความปลอดภัยก่อนเปิด Public และปล่อย Release) |
| 5 | [05-monday-setup.md](./05-monday-setup.md) | รายการติดตั้งเครื่องมือบนคอม Windows ที่ **มันเดย์ (Monday)** ต้องทำ พร้อมสถานะปัจจุบันของเครื่อง, Node.js ขั้นต่ำ, `tailscale serve`, ยกเลิก Firewall พอร์ต 3000, โฟลเดอร์ `%USERPROFILE%\.orca\console-data\`, คำสั่งตรวจยืนยัน และสรุปสิ่งที่เปลี่ยนจากรุ่นก่อน |
| 6 | [06-ux-ui.md](./06-ux-ui.md) | แนวทาง UX/UI ภาษาไทย (Desktop + Mobile, ไม่ใช้ CDN), ผัง Wireframe แบบข้อความครบทุกหน้าจอและ Tray (รวม QR Code สร้างในเครื่อง, รายการห้ามใช้ส่วนกลาง/เฉพาะแผนก, ปุ่ม Auto-pick (จัดลำดับอัตโนมัติตามโควตา)), สถานะระบบ (รวม Fail-closed และไม่พบ Node), และข้อความคำเตือน |
| 7 | [07-owner-decisions.md](./07-owner-decisions.md) | สรุปคำตัดสินของเจ้าของ (ตัดสินแล้วครบ 9/9 ข้อ) + เรื่องใหม่จากผลตรวจความปลอดภัยที่เจ้าของต้องรับรู้/ยืนยันเพิ่มเติม |

---

## ภาพรวมลำดับงานหลังแบบผ่าน

```text
[คำตัดสิน 9 ข้อใน 07-owner-decisions.md ครบแล้ว + เจ้าของรับทราบ/ยืนยันประเด็นจากผลตรวจความปลอดภัย]
                                  │
                                  ▼
  เฟส 1: ติดตั้งเครื่องมือบน Windows (แผนกระบบ: มันเดย์ / Monday)
  ├─ คนทำ:   OpenCode deepseek-v4.1-flash-low (ยกระดับสูงสุด high, Swarm ≤ 5)
  └─ คนตรวจ: Codex gpt-6.2-sol (medium)
                                  │
                                  ▼
  เฟส 2: สร้างโปรแกรม Windows + อัปเกรด Core/UI + ปิดช่องโหว่ความปลอดภัย (แผนกพัฒนา: ทิวส์เดย์ / Tuesday)
  ├─ ขั้นที่ 0: ติด git tag `web-v1` ที่ main (e39f48e)
  ├─ คนทำ:      OpenCode deepseek-v4.1-flash-low (ยกระดับสูงสุด high, Swarm ≤ 5 แบ่ง 5 ชิ้นอิสระ)
  ├─ ตรวจลงมือ: Antigravity claude-opus-5-5-medium (สูงสุด high, สำรอง Codex gpt-6.2-sol medium) — 1:1 ต่อชิ้นงาน
  ├─ รวมงาน:    Integration (LICENSE MIT, .gitignore, README ขั้นต่ำ Node, เชื่อมโมดูล, ตรวจ secret/ข้อมูลส่วนตัว)
  └─ ตรวจพิจารณา: Claude Opus 5.5 high (สำรอง Antigravity gemini-4-neon-high) — ตัวเดียวตรวจภาพรวมหลังรวมชิ้น
                                  │
                                  ▼
  ก่อนเปิด Public / ปล่อย Release แรก: ตรวจความปลอดภัยซ้ำทุก ref + ทดสอบลายเซ็น Minisign
                                  │
                                  ▼
  เฟส 3 (งานแยกภายหลัง): สร้างแอป Android ตามโครงที่วางไว้ใน 01-architecture.md
```

---

## แหล่งข้อมูลจริงที่ใช้อ้างอิงในการออกแบบ

- โค้ดเดิมใน repo นี้ (branch `main` ที่ commit `e39f48e`): `src/app.ts`, `src/server.ts`, `src/app.test.ts`, `public/index.html`, `public/app.js`, `public/style.css`, `package.json`, `README.md`
- ไฟล์ตัวเลือกของซันเดย์: `%USERPROFILE%\.orca\bots\sunday\data\departments.json`
- เกณฑ์โควตาและผลอ่านล่าสุดของซันเดย์: `%USERPROFILE%\.orca\bots\sunday\data\thresholds.json`, `%USERPROFILE%\.orca\bots\sunday\data\readings\latest.json`
- รายงานวิจัย Swarm Mode ของแซทเทอร์เดย์: `%USERPROFILE%\.orca\bots\saturday\reports\2026-11-27-swarm-mode.md`
- รูปแบบผลลัพธ์จริงจากคำสั่ง CLI (อ่านอย่างเดียว): `orca bot list --json`, `orca account list --json`
- ผลตรวจความปลอดภัยก่อนเปิด Public (ตรวจประวัติ git, listener เครือข่าย, auth/setup, path reading, DoS, ignore/license/signing)
