# เอกสารออกแบบ: Orca Console รุ่นโปรแกรม Windows (+ เตรียมโครงแอป Android)

เอกสารชุดนี้เป็นแบบพิมพ์เขียว (รอบที่ 3 — อัปเดตคำตัดสินเจ้าของ 28 พ.ย.) สำหรับต่อยอด **Orca Console** จากรุ่นหน้าเว็บ TypeScript/Node (`web-v1`) ไปเป็น **โปรแกรม Windows แบบติดตั้ง (Tauri v2)** ที่เปิดทำงานอัตโนมัติ พับเก็บที่ System Tray อัปเดตตัวเองได้ผ่าน Public GitHub Releases (`4ek-1/orca-console`) เข้าถึงจากมือถือได้จากทุกเครือข่ายขณะคอมเปิดผ่าน **4 โหมดการเข้าถึงระยะไกลที่สลับได้ในหน้าตั้งค่า** (ค่าเริ่มต้น **Tailscale Funnel** ไม่ต้องลงแอปบนมือถือ, **Tailscale ส่วนตัว (`serve`)**, **Cloudflare Tunnel (Named + Access)**, และ **ปิด**) พร้อม **ระบบจับคู่มือถือสไตล์ Orca (QR + รหัสใช้ครั้งเดียว → per-device pass เก็บเฉพาะ hash)** ขยายความสามารถตั้งค่าแผนก/โควตา/Swarm mode/Auto-pick และวางโครงสำหรับแอป Android ในเฟสถัดไป

> **หลักการสำคัญที่คงไว้ตลอดโปรเจกต์**
> - **โปรแกรมเป็นเครื่องมือ ไม่ใช่ที่เก็บข้อมูล:** ซอร์สโค้ดเปิด Public บน GitHub (`4ek-1/orca-console`, ใบอนุญาต MIT) ส่วนข้อมูลจริงเก็บที่ `%USERPROFILE%\.orca\console-data\` บนเครื่องคอม ไม่ขึ้น GitHub และมีสำรองแยก แก้ข้อมูลได้โดยไม่ต้องแก้โค้ดโปรแกรม
> - **ปลอดภัยตั้งแต่ค่าเริ่มต้น (Secure by Default — Loopback-Only):** เซิร์ฟเวอร์ฟังเฉพาะ **`127.0.0.1`** ในทุกโหมดการเข้าถึงระยะไกล ไม่เปิด HTTP เปล่าออก LAN และไม่ต้องเปิด Inbound Windows Firewall พอร์ต 3000 ช่องทางระยะไกลทุกตัวเป็นเพียงประตูส่งต่อเข้ามาที่ `localhost`; การเข้าจากภายนอกต้องผ่านการยืนยันตัวตนทุก endpoint (ยกเว้นหน้าล็อกอินและรับรหัสจับคู่), มี **rate limiting + หน่วงเวลา/ล็อกชั่วคราว**, cookie `Secure`/`HttpOnly`/`SameSite=Strict`, และคำสั่งควบคุมสำคัญ (ตั้งรหัสครั้งแรก, สร้างรหัสจับคู่มือถือ, เปิด/ปิดหรือสลับ Funnel/Serve/Tunnel) ทำได้เฉพาะบนเครื่องคอมหลัก (direct loopback) เท่านั้น พร้อม fail-closed เมื่อไฟล์ตั้งค่าเสียหาย
> - **จับคู่มือถือสะดวก ไม่ต้องพิมพ์รหัสผ่านซ้ำ:** สร้าง QR และรหัสจับคู่แบบใช้ครั้งเดียว (หมดอายุ ~10 นาที) ในเครื่องเองไม่ส่งข้อมูลออก → มือถือได้รับ per-device pass (เก็บเฉพาะ SHA-256 hash บนคอม) พร้อมรายชื่ออุปกรณ์ที่จับคู่และปุ่มเพิกถอนทีละเครื่องในหน้าตั้งค่า โดยคงรหัสผ่าน (จำ 30 วัน) ไว้เป็นทางสำรอง
> - **เกณฑ์โควตาอ่านตรงจากไฟล์ซันเดย์ ไม่ hardcode:** ค่ายผู้ประสานถึงเกณฑ์สำรอง (5 ชม. 65% / สัปดาห์ 75%) → คนทำและคนตรวจห้ามใช้ (ผู้ประสานยังทำงานต่อได้) และทุกค่ายหยุดที่ 5 ชม. 90% / สัปดาห์ 95% / เดือน 98% หรือหน้าต่างใดๆ 100% โดยอ่านตัวเลขทั้งหมดจาก `thresholds.json` ของซันเดย์เสมอ
> - **รักษาหน้าเว็บเดิม (`web-v1`):** ก่อนเริ่มสร้างต้องติด git tag `web-v1` ที่ `main` ปัจจุบัน (`e39f48e`) และคำสั่ง `npm start` / `npm test` สำหรับรันรุ่นหน้าเว็บต้องยังใช้งานได้
> - **อ่านไฟล์ภายนอกแบบ Read-only ภายในขอบเขตที่อนุญาต:** อ่านได้เฉพาะไฟล์ JSON ภายใต้โฟลเดอร์ที่อนุญาต (ห้าม UNC/symlink ออกนอกขอบเขต) และไม่แก้ไฟล์ `departments.json` หรือผลอ่านโควตาของซันเดย์โดยตรง
> - **เตือนไม่บังคับ:** คำเตือนทั้ง 3 แบบเดิม (ตัวหลักค่ายผู้ประสาน, คนตรวจค่ายเดียวกับคนทำ, โมเดลหายจากรายการ) และคำเตือนใหม่ (รายการห้ามใช้ส่วนกลาง/เฉพาะแผนก, Swarm ปิดคนตรวจ) เป็นการเตือนเพื่อให้เจ้าของตัดสินใจ ไม่ล็อกไม่ให้บันทึก

---

## สารบัญเอกสาร

| ลำดับ | ไฟล์ | เนื้อหาหลัก |
|---|---|---|
| 1 | [01-architecture.md](./01-architecture.md) | สถาปัตยกรรมระบบ (Loopback-only + 4 โหมดการเข้าถึงระยะไกล), ระบบจับคู่มือถือสไตล์ Orca (QR/รหัสใช้ครั้งเดียว → per-device pass hash-only), มาตรการความปลอดภัยสำหรับ Public Funnel (rate limit + หน่วงเวลา/ล็อกชั่วคราว, ปิดทุก endpoint เมื่อยังไม่ล็อกอิน, loopback-only control), โครงสร้างโฟลเดอร์, Schema ข้อมูล v2 + `devices.json`, `active-profile.json`, การดึงแผนกจาก `orca bot list`, Auto-pick ที่อ่านเกณฑ์โควตาจากซันเดย์แบบไม่ hardcode, Swarm mode, และโครงแอป Android |
| 2 | [02-decisions-and-tradeoffs.md](./02-decisions-and-tradeoffs.md) | การเปรียบเทียบทางเลือก (อย่างน้อย 2 ทางต่อเรื่องสำคัญ) พร้อมเหตุผลที่เลือก: Windows Wrapper + Node บนเครื่อง, Public GitHub Releases + MIT, ช่องทางระยะไกล 3 ทางเลือก + ปิด (เหตุผลที่เน็ตบ้านติด CGNAT และ Orca Relay ใช้กับแอปอื่นไม่ได้, Funnel ค่าเริ่มต้น vs Serve vs Cloudflare Named Tunnel), ระบบจับคู่มือถือ + รหัสผ่านสำรอง, แหล่งและเกณฑ์โควตาจากซันเดย์, ชื่อฟีเจอร์ Auto-pick, Offline QR, โครง Android |
| 3 | [03-implementation-plan.md](./03-implementation-plan.md) | ขั้นตอนการสร้างตั้งแต่ติด tag `web-v1`, แบ่งงานเป็น 5 ชิ้นอิสระไม่แตะไฟล์เดียวกัน (พร้อม Interface Contracts, REST API สำหรับ pairing/devices/remote-access, rate limiting + lockout, dynamic thresholds, Offline QR, Dialog เตือนเมื่อไม่พบ Node) ให้โมเดลเล็ก/กลางทำตามได้, ขั้นตอน Integration (`LICENSE` MIT, `.gitignore`, `README.md`), และลำดับงานของทีมบอทหลังแบบผ่าน |
| 4 | [04-acceptance-criteria.md](./04-acceptance-criteria.md) | เกณฑ์ตรวจรับแยกชัดเจนระหว่าง **คนตรวจลงมือ** (คำสั่ง/ขั้นตอนทดสอบจริงรวม rate limiting/lockout, pairing single-use/expiry/revoke/hash-only/loopback-only, switching remote access modes, zero unauthenticated endpoints, dynamic quota thresholds) และ **คนตรวจพิจารณา** (เกณฑ์ตรวจแบบ/โค้ด/ความปลอดภัยก่อนเปิด Public และปล่อย Release) |
| 5 | [05-monday-setup.md](./05-monday-setup.md) | รายการติดตั้งเครื่องมือบนคอม Windows ที่ **มันเดย์ (Monday)** ต้องทำ พร้อมสถานะเครื่องจริงอัปเดตล่าสุด (VS2022 Build Tools 17.14, Rust 1.100, tauri-cli 2.12.6, Tailscale 1.104.7), แก้ไข ExecutionPolicy แยก PS 5.1/PS 7, แก้ `vswhere` เรียกทีละ property, แก้สคริปต์ 5.4 และลบ Firewall entries, เพิ่มขั้นตอนล็อกอิน/เปิด Funnel ของ Tailscale และลง `cloudflared` เฉพาะเมื่อเลือก Cloudflare |
| 6 | [06-ux-ui.md](./06-ux-ui.md) | แนวทาง UX/UI ภาษาไทย (Desktop + Mobile, ไม่ใช้ CDN), ผัง Wireframe ครบทุกหน้าจอและ Tray (หน้าล็อกอิน + รับรหัสจับคู่ + นับถอยหลังล็อกชั่วคราว, หน้าตั้งค่าเลือก 4 โหมดระยะไกล, ปุ่มจับคู่มือถือบนคอม + QR/รหัส 10 นาที, รายชื่ออุปกรณ์ที่จับคู่ + ปุ่มเพิกถอน, รายการห้ามใช้ส่วนกลาง/เฉพาะแผนก, ปุ่ม Auto-pick), สถานะระบบ และข้อความคำเตือน |
| 7 | [07-owner-decisions.md](./07-owner-decisions.md) | สรุปคำตัดสินของเจ้าของ (รอบเดิม 9 ข้อ + รอบ 28 พ.ย. เพิ่มเติมเรื่องจับคู่มือถือ, 4 โหมดระยะไกล และเกณฑ์โควตา Auto-pick) + เรื่องใหม่ที่เจ้าของต้องรับรู้หรือตัดสินใจเพิ่มเติม |

---

## ภาพรวมลำดับงานหลังแบบผ่าน

```text
[คำตัดสินเจ้าของครบ (รอบเดิม 9 ข้อ + รอบ 28 พ.ย. 3 ข้อ) + เจ้าของรับทราบ/ยืนยันประเด็นย่อยใน 07-owner-decisions.md]
                                  │
                                  ▼
  เฟส 1: ติดตั้งเครื่องมือบน Windows (แผนกระบบ: มันเดย์ / Monday) — ส่วนใหญ่ติดตั้งแล้ว เหลือรายการเสริม
  ├─ คนทำ:   OpenCode deepseek-v4.1-flash-low (ยกระดับสูงสุด high, Swarm ≤ 5)
  └─ คนตรวจ: Codex gpt-6.2-sol (medium)
                                  │
                                  ▼
  เฟส 2: สร้างโปรแกรม Windows + อัปเกรด Core/UI + ระบบจับคู่/4 โหมดระยะไกล/ความปลอดภัย (แผนกพัฒนา: ทิวส์เดย์ / Tuesday)
  ├─ ขั้นที่ 0: ติด git tag `web-v1` ที่ main (e39f48e)
  ├─ คนทำ:      OpenCode deepseek-v4.1-flash-low (ยกระดับสูงสุด high, Swarm ≤ 5 แบ่ง 5 ชิ้นอิสระ)
  ├─ ตรวจลงมือ: Antigravity claude-opus-5-5-medium (สูงสุด high, สำรอง Codex gpt-6.2-sol medium) — 1:1 ต่อชิ้นงาน
  ├─ รวมงาน:    Integration (LICENSE MIT, .gitignore, README ขั้นต่ำ Node + โหมดระยะไกล, เชื่อมโมดูล, ตรวจ secret/ข้อมูลส่วนตัว)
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
- รายงานวิจัยของแซทเทอร์เดย์:
  - `%USERPROFILE%\.orca\bots\saturday\reports\2026-11-27-swarm-mode.md`
  - `%USERPROFILE%\.orca\bots\saturday\reports\2026-11-28-home-server-access.md` (ผลตรวจเน็ตบ้านติด CGNAT + เปรียบเทียบ Tailscale Funnel / Serve / Cloudflare Tunnel)
  - `%USERPROFILE%\.orca\bots\saturday\reports\2026-11-28-orca-mobile-remote.md` (โครงสร้าง Orca Relay และเหตุผลที่ให้บริการแอปอื่นไม่ได้)
- รูปแบบผลลัพธ์จริงจากคำสั่ง CLI (อ่านอย่างเดียว): `orca bot list --json`, `orca account list --json`
- ผลตรวจความปลอดภัยก่อนเปิด Public (ตรวจประวัติ git, listener เครือข่าย, auth/setup, path reading, DoS/rate limiting, ignore/license/signing)
