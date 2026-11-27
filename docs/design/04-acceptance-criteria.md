# 4. เกณฑ์ตรวจรับ (Acceptance Criteria)

เกณฑ์ตรวจรับแบ่งออกเป็น 2 ฝ่ายชัดเจนตามนโยบายการตรวจงานของโปรเจกต์:
- **ส่วน A: คนตรวจลงมือ (Hands-on Verifier)** — ลงมือรันคำสั่ง ทดสอบ API คลิก UI และตรวจผลจริง (Antigravity `claude-opus-5-5-medium`, สูงสุด `high`, สำรอง Codex `gpt-6.2-sol` `medium`, ตรวจ 1:1 ต่อชิ้นงาน + ทดสอบรวม)
- **ส่วน B: คนตรวจพิจารณา (Design & Code Reviewer)** — อ่านแบบและโค้ดเพื่อตรวจสถาปัตยกรรม ความปลอดภัย และความสอดคล้องกับข้อกำหนด (Claude Opus 5.5 `high`, สำรอง Antigravity `gemini-4-neon-high`, ตัวเดียว)

---

## ส่วน A: เกณฑ์สำหรับ "คนตรวจลงมือ" (Hands-on Verification)

### A0. ขั้นเตรียมการ (ก่อนเริ่มสร้าง)
| รหัส | ขั้นตอน / คำสั่งที่รันจริง | ผลลัพธ์ที่คาดหวัง (ผ่านเมื่อ) |
|---|---|---|
| H0-1 | `git tag -l -n1 web-v1` และ `git rev-list -n 1 web-v1` | มี tag `web-v1` ชี้ไปที่ commit `7570a39` (commit ล่าสุดของ `main` เดิม) |
| H0-2 | `npm.cmd test` บน branch งานหลังรวมโค้ด | เทสต์เดิมใน `dist/app.test.js` ผ่าน 100% ไม่มีเทสต์เดิมถูกข้ามหรือลบ |
| H0-3 | `npm.cmd start` แล้วเปิด `http://localhost:3000` | รุ่นหน้าเว็บเดิมยังเปิดใช้งาน ตั้งรหัส ล็อกอิน และบันทึกโปรไฟล์ได้ตามปกติ |

### A1. ตรวจชิ้นงาน W1 (Core Schema v2, Store, Migration & Policy)
```powershell
npm.cmd run build && node --test dist/store.test.js
```
| รหัส | เงื่อนไขที่ต้องทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H1-1 | Migration จาก v1: วางไฟล์ `settings.json` และโปรไฟล์รูปแบบ `web-v1` ลง temp `DATA_DIR` แล้วเรียก `store.init()` | สร้างโฟลเดอร์สำรอง `backups/pre-v2-*` ก่อน, โหลดโปรไฟล์เดิมได้โดยไม่เสีย `workers`/`reviewers`, และเติม default `escalation`/`swarm`/`autoPick`/`blocked` ครบ |
| H1-2 | กฎตัวสำรอง & ห้ามซ้ำ: บันทึกรายการ 11 ตัว (หลัก 1 + สำรอง 10) vs 12 ตัว vs มีตัวซ้ำใน `workers`, `reviewers`, `escalationWorkers` | 11 ตัวไม่ซ้ำผ่าน; 12 ตัวปฏิเสธด้วย Error ภาษาไทย; ตัวซ้ำปฏิเสธด้วย Error ภาษาไทย |
| H1-3 | กฎ Escalation & Swarm bounds: ทดสอบ `failThreshold=0`, `failThreshold=11`, `swarm.maxWorkers=1`, `swarm.maxWorkers=6` | ปฏิเสธทุกค่านอกช่วงด้วย Error ภาษาไทย |
| H1-4 | `active-profile.json`: เรียก `setActive(...)` แล้วอ่านไฟล์ JSON ตรง | มี `schemaVersion: 2`, `coordinatorProvider`, `globalBlocked`, `departments[k].workers[].resolvedSlug`, `escalation.effectiveStrategy` (ถ้าเลือก `fallback_list` แต่รายการว่าง ต้องได้ `"increase_effort"`), `swarm.reviewerRatio === "1:1"` |
| H1-5 | Persistent Sessions: สร้าง session แบบ `rememberMe: true` (30 วัน) แล้วสร้าง `Store` instance ใหม่ชี้ `DATA_DIR` เดิม | `verifySession(rawToken)` ยังผ่าน, อายุห่าง ~30 วัน, และตรวจใน `sessions.json` ต้อง **ไม่พบ** raw token (เก็บเฉพาะ SHA-256 hex) |
| H1-6 | คำเตือน: ทดสอบโปรไฟล์ที่ (ก) ตัวหลักค่ายผู้ประสาน (ข) คนตรวจค่ายเดียวกับคนทำ (ค) โมเดลหาย (ง) ตรง `blocked` (จ) เปิด Swarm แต่ปิดคนตรวจ | `evaluateWarnings` คืนคำเตือนครบทั้ง 5 กรณี แต่ยังเรียก `saveProfile()` ผ่าน (เตือนไม่บังคับ) |

### A2. ตรวจชิ้นงาน W2 (Orca CLI Adapters, Dynamic Departments, Quota & Auto-pick)
```powershell
npm.cmd run build && node --test dist/adapters/adapters.test.js
```
| รหัส | เงื่อนไขที่ต้องทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H2-1 | รายชื่อแผนกอัตโนมัติ: จำลอง `orca bot list --json` ที่มีบอทใหม่ชื่อ `Thursday` ไม่อยู่ใน `departments.json` | `syncDepartments` คืน `thursday` ขึ้นมาเองโดยไม่ต้องแก้โค้ด; บอทเดิมเช่น `Tuesday` จับคู่กับ key `development` และชื่อไทย `"แผนกพัฒนา"` ได้ |
| H2-2 | ซ่อน/เพิ่มแผนกเอง: เรียก `saveDepartmentsConfig` ซ่อน `friday` และเพิ่มแผนก `qa-custom` | บันทึกลง `data/departments-config.json`; เมื่อเรียก `syncDepartments` ซ้ำ ค่าซ่อนและแผนกที่เพิ่มยังอยู่ครบ |
| H2-3 | อ่านโควตาจากซันเดย์ + Fallback CLI: ทดสอบอ่านไฟล์จำลอง `latest.json` (ไม่เก่า) vs ไฟล์เก่าเกิน 15 นาที | ไฟล์สดอ่านจากไฟล์โดยไม่เรียก `cliRunner`; ไฟล์เก่า fallback เรียก `cliRunner` และ cache ไว้ 60 วินาที (เรียกซ้ำทันทีไม่ยิง CLI อีกรอบ) |
| H2-4 | Antigravity 2 pools & `0%` ไม่มี `resetsAt`: ส่งข้อมูลที่ `Gemini Models` เหลือ 99% (มี `resetsAt`) และ `Claude and GPT models` เป็น `0%` (`resetsAt: 0`) | pool `flash` (`gemini-*`) ได้สถานะ `ready`; pool `argon` (`claude-*`, `gpt-*`) ได้สถานะ `unreadable` |
| H2-5 | กฎ Auto-pick ไม่ขัดโควตาสำรองผู้ประสาน: `coordinatorProvider = "claude"`, รายการมี `[opencodeGo (เหลือ 88%, รีเซ็ต 40ชม.), codex (เหลือ 98%, รีเซ็ต 3ชม.), claude (เหลือ 90%, รีเซ็ต 2ชม.)]` | ลำดับใหม่ต้องดัน `codex` ขึ้นอันดับ 1 (ใกล้รีเซ็ต+เหลือเยอะ) และ **ห้าม** ดัน `claude` แซง `codex`/`opencodeGo` แม้ `claude` จะรีเซ็ตเร็วกว่า; ไม่มีโมเดลใดอยู่นอกรายการเดิม |
| H2-6 | Auto-pick เคารพรายการห้ามใช้: ใส่กฎห้าม `codex` ใน `blockedRules` | `codex` ถูกดันไปท้ายสุด ไม่ถูกดันขึ้นอันดับ 1 |

### A3. ตรวจชิ้นงาน W3 (HTTP Server v2, Routes & Auth)
```powershell
npm.cmd run build && node --test dist/server-v2.test.js
```
| รหัส | ขั้นตอน / คำสั่ง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H3-1 | `GET /api/health` โดยไม่ส่ง cookie | ตอบ `200 { ok: true, ... }` |
| H3-2 | `GET /api/state`, `GET /api/quota`, `GET /api/departments` โดยไม่ล็อกอิน | ตอบ `401` ทุก endpoint |
| H3-3 | `POST /api/login` ด้วย `{ password, rememberMe: true }` | ตอบ `200`, `Set-Cookie` มี `Max-Age=2592000` (30 วัน) และคืน `token` ที่ใช้ส่งใน `Authorization: Bearer <token>` ได้จริง |
| H3-4 | ส่ง header `X-Forwarded-Proto: https` vs ไม่ส่ง | เมื่อมี `https` cookie มี `Secure`; เมื่อไม่มี (LAN HTTP) cookie ไม่มี `Secure` |
| H3-5 | บันทึกโปรไฟล์ที่กำลัง active อยู่ผ่าน `POST /api/profiles` | `active-profile.json` บนดิสก์อัปเดตตรงตามค่าที่บันทึกทันที |
| H3-6 | ลองรหัสผิด 5 ครั้งติด | ครั้งที่ 5 ตอบ `429` และล็อก 1 นาที; ทดสอบ path traversal `GET /../../package.json` ต้องตอบ `404` |

### A4. ตรวจชิ้นงาน W4 (Frontend UI/UX v2 — Desktop & Mobile)
เปิดแอปในเบราว์เซอร์ (ทดสอบที่ viewport **1280×800** และ **390×844** มือถือ):
| รหัส | ขั้นตอนทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H4-1 | เปิดครั้งแรก → ตั้งรหัสผ่าน → ล็อกเอาต์ → ล็อกอินใหม่โดยติ๊ก "จำการเข้าสู่ระบบ 30 วัน" | ข้อความภาษาไทยครบ อ่านชัด ไม่มีปุ่มล้นจอในโหมด 390px |
| H4-2 | สร้างโปรไฟล์ใหม่ → ขยายการ์ดแผนกพัฒนา | เห็นช่องเริ่มต้น 3 ช่อง (**ตัวหลัก**, **ตัวสำรอง 1**, **ตัวสำรอง 2**) กด `+ เพิ่มตัวสำรอง` ได้ถึงสำรอง 10 แล้วปุ่มเพิ่มถูกปิดใช้งาน; ตัวเลือกซ้ำถูก disable |
| H4-3 | เปิดคนตรวจ → เปิดแผง "ตั้งค่าขั้นสูงของแผนก" | เห็นครบ: ยกระดับคนทำ (สวิตช์, รอบเริ่ม 2, วิธีเพิ่ม effort / รายการคนทำเมื่อพลาด, effort สูงสุดกรองตามโมเดลหลัก, ส่งกลับแก้แบบ), ผู้ประสานตัดสินเอง, Swarm (เริ่มปิด, ค่า 3, สูงสุด 5, ป้าย 1:1), Auto-pick + ปุ่ม "ดูลำดับตอนนี้" |
| H4-4 | เพิ่มกฎในแท็บ "รายการห้ามใช้" (เช่น ห้าม `codex` effort `ultra`) แล้วกลับไปดูโปรไฟล์ที่มีรายการนั้น | แสดงคำเตือนสีแดง/ส้มชัดเจน แต่ยังกด "บันทึกโปรไฟล์" ได้ |
| H4-5 | เปิดแท็บ "แผนก" → กดรีเฟรช → ซ่อนแผนก 1 แผนก → เพิ่มแผนกเอง 1 แผนก → รีเฟรชหน้าเว็บ (F5) | รายชื่ออัปเดตตรงตามที่ตั้งไว้ และยังอยู่หลัง F5 |
| H4-6 | เปิดแท็บ "การตั้งค่า" | เห็น path `departments.json`, ค่ายผู้ประสาน, ลิงก์เข้าผ่าน Wi-Fi บ้าน + Tailscale, ปุ่มคัดลอก, ปุ่มสำรอง/นำเข้าข้อมูล, ไม่มี error ใน Browser DevTools Console |

### A5. ตรวจชิ้นงาน W5 (Windows Tauri v2 Shell) & End-to-End
```powershell
cargo check --manifest-path src-tauri/Cargo.toml
npm.cmd run tauri:build
```
| รหัส | ขั้นตอนทดสอบจริงบน Windows | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H5-1 | เปิดตัวโปรแกรม Windows ที่ build แล้ว | หน้าต่างเปิดแสดง UI จาก `127.0.0.1:3000` โดย **ไม่มีหน้าต่างจอดำ cmd** เด้งขึ้นมา |
| H5-2 | กดปุ่ม `X` ปิดหน้าต่าง | หน้าต่างซ่อนลง System Tray (ไอคอนยังอยู่ที่ Tray) และ `curl http://127.0.0.1:3000/api/health` ยังตอบ `200` |
| H5-3 | คลิกขวาไอคอนที่ System Tray | เห็นเมนูภาษาไทยครบ (เปิดหน้าต่าง, สถานะ, คัดลอกลิงก์มือถือ, ตรวจอัปเดต, เปิดพร้อม Windows, ออกจากโปรแกรม) |
| H5-4 | สลับสวิตช์ "เปิดอัตโนมัติพร้อม Windows" | ตรวจ Registry `HKCU:\Software\Microsoft\Windows\CurrentVersion\Run` พบ/หายรายการ `Orca Console` ที่มี flag `--minimized` ตรงตามสวิตช์ |
| H5-5 | กด "ออกจากโปรแกรม" ที่เมนู Tray | หน้าต่างและไอคอนปิดลง และตรวจ `Get-Process node` ไม่มี child process ของ Orca Console ค้างอยู่ |
| H5-6 | ทดสอบเข้าจากมือถือ/อุปกรณ์อื่นผ่าน Wi-Fi บ้าน (`http://<LAN-IP>:3000`) และผ่าน Tailscale (`https://<host>.<tailnet>.ts.net`) | เปิดหน้าล็อกอินได้ทั้งคู่ ใช้งานและบันทึกโปรไฟล์ได้จริง และไฟล์ `active-profile.json` บนคอมอัปเดตทันที |
| H5-7 | ทดสอบ Auto-updater (จำลอง local update server หรือ GitHub Release test tag) | ปุ่ม "ตรวจอัปเดต" อ่าน `latest.json` ได้, ตรวจลายเซ็นผ่าน (และปฏิเสธไฟล์ที่ลายเซ็นผิด!), และไม่ลบโฟลเดอร์ `data/` |

---

## ส่วน B: เกณฑ์สำหรับ "คนตรวจพิจารณา" (Design & Code Review Checklist)

คนตรวจพิจารณา (Claude Opus 5.5 `high`) ตรวจสอบข้อต่อไปนี้จากซอร์สโค้ด diff, schema และสถาปัตยกรรมทั้งหมด:

### B1. ความสอดคล้องกับหลักการหลัก (Architectural Integrity)
- [ ] **แยกโปรแกรมออกจากข้อมูล:** ไม่มีไฟล์ใน `data/`, อีเมลบัญชี, รหัสผ่าน, หรือ private key (`.jks`, `.key`) ถูก track ใน git; `.gitignore` ครอบคลุมครบ
- [ ] **Read-only ต่อไฟล์ภายนอก:** โค้ดไม่มีการเขียนทับ `departments.json`, `thresholds.json`, หรือ `readings/latest.json` ของซันเดย์ และไม่มีคำสั่ง `orca` ที่แก้ไขสถานะ (ใช้เฉพาะ `orca bot list --json` และ `orca account list --json`)
- [ ] **คงรุ่นหน้าเว็บเดิม:** มี tag `web-v1` บน `main` เดิม; โหมด `npm start` ยังทำงานได้สมบูรณ์ไม่ผูกติดกับ Tauri IPC (UI ตรวจ `window.__TAURI__` ก่อนเรียกคำสั่งเฉพาะ Desktop)
- [ ] **ไม่ฝังรายชื่อแผนกในโค้ด:** ไม่มีรายชื่อแผนก (`Saturday`, `Monday`, `Tuesday`, `Wednesday`, `Sunday`) แบบ hardcode เป็นรายการตายตัวในโค้ด UI หรือ backend

### B2. คุณภาพ Schema และความเข้ากันได้กับบอท
- [ ] **`active-profile.json` อ่านตรงได้จริง:** บอทอ่านไฟล์นี้ไฟล์เดียวได้ครบทั้ง `workers`, `reviewersEnabled`, `reviewers`, `escalation` (รวม `effectiveStrategy`), `coordinatorFallback`, `swarm` (`1:1`), `autoPick`, `blocked`, `globalBlocked`, `coordinatorProvider`, และ `resolvedSlug`
- [ ] **Backward Compatibility:** โปรไฟล์เดิมจาก `web-v1` migrate ได้โดยไม่สูญเสียข้อมูล และมี backup อัตโนมัติก่อน migrate
- [ ] **Edge cases ของข้อมูลจริง:** รองรับโมเดลที่ไม่มี `efforts` (เช่น `opencode-go/kimi-k2.7-code`), รองรับ Antigravity 2 pools (`flash`/`argon`), และจัดการ `0%` ที่ไม่มี `resetsAt` เป็น `unreadable`

### B3. ความปลอดภัย (Security Review)
- [ ] **Command Injection:** การเรียก `orca` และ `tailscale` ใช้ `execFile` พร้อม array arguments เท่านั้น ห้ามใช้ `exec` ต่อสตริง
- [ ] **Session & Password:** รหัสผ่านเก็บเป็น `scrypt` + random salt และเทียบด้วย `timingSafeEqual`; `sessions.json` เก็บเฉพาะ SHA-256 hash ของ token ไม่เก็บ raw token; มี rate limit + body size limit
- [ ] **Path Traversal & XSS:** Static file server ป้องกัน `..` path traversal ครอบคลุมโฟลเดอร์ย่อย `public/components/`; UI escape HTML ทุกค่าที่มาจากผู้ใช้หรือไฟล์ภายนอก (`esc(...)`)
- [ ] **Tauri Capabilities:** `src-tauri/capabilities/default.json` ให้สิทธิ์เฉพาะ plugin ที่จำเป็น ไม่เปิด shell execute กว้างๆ ให้ฝั่งหน้าเว็บเรียกได้เอง
- [ ] **Updater & Android Signing:** Private key ของ Tauri updater และ Android keystore อยู่นอก repo; updater บังคับตรวจ signature เสมอ

### B4. คุณภาพโค้ดและ UX
- [ ] โค้ดแบ่งโมดูลชัดเจนตามแผน 5 ชิ้น ไม่มีไฟล์ทับซ้อนหรือโค้ดซ้ำซ้อนไม่จำเป็น
- [ ] ข้อความ UI และ Error message ที่แสดงให้ผู้ใช้เป็นภาษาไทยที่สุภาพ ชัดเจน ไม่หลุด stack trace หรือ path ภายในเครื่องตอน error
- [ ] มีเอกสาร `android/README.md` วางโครงสำหรับเฟส 3 ครบตามสเปก (ดึงหน้าจอจากคอม, อัปเดตเอง, จำล็อกอิน 30 วัน, กุญแจเซ็นนอก GitHub)
