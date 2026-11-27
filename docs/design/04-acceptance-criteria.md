# 4. เกณฑ์ตรวจรับ (Acceptance Criteria)

เกณฑ์ตรวจรับแบ่งออกเป็น 2 ฝ่ายชัดเจนตามนโยบายการตรวจงานของโปรเจกต์ และครอบคลุมทั้งคำตัดสินเจ้าของ 9 ข้อ และผลตรวจความปลอดภัยก่อนเปิด Public (High / Medium / Low):
- **ส่วน A: คนตรวจลงมือ (Hands-on Verifier)** — ลงมือรันคำสั่ง ทดสอบ API/ความปลอดภัย คลิก UI และตรวจผลจริง (Antigravity `claude-opus-5-5-medium`, สูงสุด `high`, สำรอง Codex `gpt-6.2-sol` `medium`, ตรวจ 1:1 ต่อชิ้นงาน + ทดสอบรวม)
- **ส่วน B: คนตรวจพิจารณา (Design & Code Reviewer)** — อ่านแบบและโค้ดเพื่อตรวจสถาปัตยกรรม ความปลอดภัย และความสอดคล้องกับข้อกำหนดก่อนเปิด Public และปล่อย Release (Claude Opus 5.5 `high`, สำรอง Antigravity `gemini-4-neon-high`, ตัวเดียว)

---

## ส่วน A: เกณฑ์สำหรับ "คนตรวจลงมือ" (Hands-on Verification)

### A0. ขั้นเตรียมการ และความพร้อมก่อนเปิด Public (หลัง Integration)
| รหัส | ขั้นตอน / คำสั่งที่รันจริง | ผลลัพธ์ที่คาดหวัง (ผ่านเมื่อ) |
|---|---|---|
| H0-1 | `git tag -l -n1 web-v1` และ `git rev-list -n 1 web-v1` | มี tag `web-v1` ชี้ไปที่ commit `e39f48e` (commit ล่าสุดของ `main` เดิม) |
| H0-2 | `npm.cmd test` บน branch งานหลังรวมโค้ด | เทสต์เดิมใน `dist/app.test.js` ผ่าน 100% ไม่มีเทสต์เดิมถูกข้ามหรือลบ |
| H0-3 | `npm.cmd start` แล้วตรวจ listener ด้วย `netstat -ano \| findstr :3000` และเปิด `http://127.0.0.1:3000` | ฟังเฉพาะ `127.0.0.1:3000` (**ไม่พบ** `0.0.0.0:3000`); รุ่นหน้าเว็บยังเปิดใช้งาน ตั้งรหัส ล็อกอิน และบันทึกโปรไฟล์ได้ตามปกติ |
| H0-4 | ตรวจไฟล์ `LICENSE`, `README.md`, และรัน `git check-ignore -v .env .env.local .npmrc sample.key sample.pem sample.jks data/settings.json` | มีไฟล์ `LICENSE` แบบ MIT; `README.md` ระบุขั้นต่ำ Node.js 22 LTS + ลิงก์ `https://nodejs.org/`; `git check-ignore` ยืนยันว่าไฟล์ secret/key/data ทุกตัวถูก ignore |
| H0-5 | รัน grep ตรวจข้อมูลส่วนตัว/path เครื่องจริง และตรวจ git log email | ไม่พบ path เครื่องจริง, IP จริง, หรืออีเมลส่วนตัวใน tracked files และ commit ใช้ GitHub noreply email |

### A1. ตรวจชิ้นงาน W1 (Core Schema v2, Store, Migration, Policy, Path Guard & Async Crypto)
```powershell
npm.cmd run build; node --test dist/store.test.js
```
| รหัส | เงื่อนไขที่ต้องทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H1-1 | Migration จาก v1: วางไฟล์ `settings.json` และโปรไฟล์รูปแบบ `web-v1` ลง temp `DATA_DIR` แล้วเรียก `store.init()` | สร้างโฟลเดอร์สำรอง `backups/pre-v2-*` ก่อน, โหลดโปรไฟล์เดิมได้โดยไม่เสีย `workers`/`reviewers`, เติม default `server.bindHost === "127.0.0.1"`, `escalation`, `swarm` (`quotaGuardMinRemainingPercent: 30`), `autoPick`, `blocked` ครบ |
| H1-2 | กฎตัวสำรอง & ห้ามซ้ำ: บันทึกรายการ 11 ตัว (หลัก 1 + สำรอง 10) vs 12 ตัว vs มีตัวซ้ำใน `workers`, `reviewers`, `escalationWorkers` | 11 ตัวไม่ซ้ำผ่าน; 12 ตัวปฏิเสธด้วย Error ภาษาไทย; ตัวซ้ำปฏิเสธด้วย Error ภาษาไทย |
| H1-3 | กฎ Escalation & Swarm bounds: ทดสอบ `failThreshold=0/11`, `swarm.maxWorkers=1/6`, `quotaGuardMinRemainingPercent=-1/91` และ `quotaGuardMinRemainingPercent=0` | ปฏิเสธค่านอกช่วงทั้งหมดด้วย Error ภาษาไทย; ค่า `0` (ปิดเกณฑ์เสริม) และ `30` ผ่าน |
| H1-4 | `active-profile.json`: เรียก `setActive(...)` แล้วอ่านไฟล์ JSON ตรง | มี `schemaVersion: 2`, `coordinatorProvider`, `globalBlocked`, `departments[k].blocked`, `workers[].resolvedSlug`, `escalation.effectiveStrategy`, `swarm.reviewerRatio === "1:1"`, `swarm.quotaGuardMinRemainingPercent` |
| H1-5 | Persistent Sessions: สร้าง session แบบ `rememberMe: true` (30 วัน) แล้วสร้าง `Store` instance ใหม่ชี้ `DATA_DIR` เดิม | `verifySession(rawToken)` ยังผ่าน, อายุห่าง ~30 วัน, และตรวจใน `sessions.json` ต้อง **ไม่พบ** raw token (เก็บเฉพาะ SHA-256 hex) |
| H1-6 | คำเตือน: ทดสอบโปรไฟล์ที่ (ก) ตัวหลักค่ายผู้ประสาน (ข) คนตรวจค่ายเดียวกับคนทำ (ค) โมเดลหาย (ง) ตรง `globalBlocked` หรือ `dept.blocked` (จ) เปิด Swarm แต่ปิดคนตรวจ | `evaluateWarnings` คืนคำเตือนครบทั้ง 5 กรณี แต่ยังเรียก `saveProfile()` ผ่าน (เตือนไม่บังคับ) |
| H1-7 | **[Security High] Fail-closed เมื่อ `settings.json` เสียหาย:** เขียน JSON พัง (`"{broken"`) ลง `settings.json` แล้วเรียก `store.init()` / `store.getSettings()` / `store.setupPasswordAtomic(...)` | โยน `SettingsCorruptError`, `hasCorruptSettings() === true`, **ไม่** ถอยกลับเป็นสภาพไร้รหัส, และไฟล์ `settings.json` เดิมไม่ถูกเขียนทับ |
| H1-8 | **[Security High] Atomic First-time Setup:** เรียก `Promise.allSettled([store.setupPasswordAtomic('pass-1111'), store.setupPasswordAtomic('pass-2222')])` พร้อมกันบน `DATA_DIR` ว่าง | สำเร็จเพียง **1 รายการ** อีกรายการถูกปฏิเสธด้วย `SetupConflictError` และรหัสที่ยืนยันได้ตรงกับรายการที่ชนะเท่านั้น |
| H1-9 | **[Security Medium] Path Guard (ห้าม UNC / นอกโฟลเดอร์อนุญาต / Symlink Escape):** เรียก `validateAllowedReadPath` ด้วย `\\192.168.1.x\share\a.json`, `//192.168.1.x/share/a.json`, `\\?\C:\Windows\win.ini`, ไฟล์ `.txt`, path นอก `allowedRoots`, และ symlink ใน `allowedRoots` ที่ชี้ไปไฟล์นอกขอบเขต | ปฏิเสธทุกกรณีด้วย Error ภาษาไทย; ยอมรับเฉพาะไฟล์ `.json` ที่ canonical path อยู่ภายใน `allowedRoots` และ `store.options()` คืนเฉพาะ `optionsByProvider` + `departments` |
| H1-10 | **[Security Medium] Async `scrypt` & Password Bounds:** ทดสอบ `hashPasswordAsync` / `verifyPasswordAsync` ด้วยรหัสยาว 7 ตัว, 129 ตัว, และ 16 ตัว | `<8` และ `>128` ถูกปฏิเสธก่อน hash; 16 ตัวทำงานแบบ async (ไม่บล็อก timer/event loop) และเทียบผ่านด้วย `timingSafeEqual` |

### A2. ตรวจชิ้นงาน W2 (Orca CLI Adapters, Dynamic Departments, Quota & Auto-pick)
```powershell
npm.cmd run build; node --test dist/adapters/adapters.test.js
```
| รหัส | เงื่อนไขที่ต้องทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H2-1 | รายชื่อแผนกอัตโนมัติ: จำลอง `orca bot list --json` ที่มีบอทใหม่ชื่อ `Thursday` ไม่อยู่ใน `departments.json` | `syncDepartments` คืน `thursday` ขึ้นมาเองโดยไม่ต้องแก้โค้ด; บอทเดิมเช่น `Tuesday` จับคู่กับ key `development` และชื่อไทย `"แผนกพัฒนา"` ได้ |
| H2-2 | ซ่อน/เพิ่มแผนกเอง: เรียก `saveDepartmentsConfig` ซ่อน `friday` และเพิ่มแผนก `qa-custom` | บันทึกลง `departments-config.json`; เมื่อเรียก `syncDepartments` ซ้ำ ค่าซ่อนและแผนกที่เพิ่มยังอยู่ครบ |
| H2-3 | อ่านโควตาจากซันเดย์ + Fallback CLI + Path Guard: ทดสอบ (ก) ไฟล์สด (ข) ไฟล์เก่าเกิน 15 นาที (ค) `sundayLatestReadingPath` เป็น UNC path (`\\192.168.1.x\share\latest.json`) | ไฟล์สดอ่านจากไฟล์โดยไม่เรียก CLI; ไฟล์เก่า fallback เรียก CLI และ cache 60 วิ; UNC path ถูกปฏิเสธโดยไม่แตะเครือข่าย |
| H2-4 | Antigravity 2 pools & `0%` ไม่มี `resetsAt`: ส่งข้อมูลที่ `Gemini Models` เหลือ 99% (มี `resetsAt`) และ `Claude and GPT models` เป็น `0%` (`resetsAt: 0`) | pool `flash` (`gemini-*`) ได้สถานะ `ready`; pool `argon` (`claude-*`, `gpt-*`) ได้สถานะ `unreadable` |
| H2-5 | กฎ Auto-pick ไม่ขัดโควตาสำรองผู้ประสาน: `coordinatorProvider = "claude"`, รายการมี `[opencodeGo (เหลือ 88%, รีเซ็ต 40ชม.), codex (เหลือ 98%, รีเซ็ต 3ชม.), claude (เหลือ 90%, รีเซ็ต 2ชม.)]` | ลำดับใหม่ดัน `codex` ขึ้นอันดับ 1 และ **ห้าม** ดัน `claude` แซง `codex`/`opencodeGo`; ไม่มีโมเดลใดอยู่นอกรายการเดิม |
| H2-6 | Auto-pick เคารพรายการห้ามใช้ (ส่วนกลาง + เฉพาะแผนก): ใส่กฎห้าม `codex` ใน `globalBlocked` หรือ `dept.blocked` | `codex` ถูกดันไปท้ายสุด ไม่ถูกดันขึ้นอันดับ 1 |
| H2-7 | `detectNetworkInfo`: จำลองผล `tailscale serve status --json` | คืน `tailscaleAvailable: true` และ `tailscaleServeUrl` เป็น `https://<machine>.<tailnet>.ts.net` โดยใช้ `execFile` เท่านั้น |

### A3. ตรวจชิ้นงาน W3 (HTTP Server v2, Security Middleware, Routes & Persistent Auth)
```powershell
npm.cmd run build; node --test dist/server-v2.test.js
```
| รหัส | ขั้นตอน / คำสั่ง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H3-1 | `GET /api/health` โดยไม่ส่ง cookie และตรวจ address ที่ server bind เป็นค่าเริ่มต้น | ตอบ `200 { ok: true, bindHost: "127.0.0.1", ... }` และ `server.address().address === "127.0.0.1"` (**ไม่ bind `0.0.0.0`**) |
| H3-2 | `GET /api/state`, `GET /api/quota`, `GET /api/departments` โดยไม่ล็อกอิน | ตอบ `401` ทุก endpoint |
| H3-3 | `POST /api/login` ด้วย `{ password, rememberMe: true }` | ตอบ `200`, `Set-Cookie` มี `HttpOnly`, `SameSite=Strict`, `Max-Age=2592000` (30 วัน) และคืน `token` ที่ใช้ส่งใน `Authorization: Bearer <token>` ได้จริง |
| H3-4 | **[Security High] Trusted Proxy & `Secure` Cookie:** (ก) ส่ง `X-Forwarded-Proto: https` จาก loopback (`127.0.0.1`) (ข) จำลองคำขอที่ `remoteAddress` ไม่ใช่ loopback พร้อมปลอม `X-Forwarded-Proto: https` | (ก) `Set-Cookie` มี **`Secure; HttpOnly; SameSite=Strict`**; (ข) header ที่ปลอมจาก non-loopback **ไม่ถูกเชื่อ** |
| H3-5 | **[Security High] Loopback-only & Atomic `POST /api/setup`:** (ก) เรียก `/api/setup` พร้อม header `X-Forwarded-Proto: https` หรือ `X-Forwarded-For: 100.64.0.2` (ข) เรียก `/api/setup` ตรงจาก loopback พร้อมกัน 2 คำขอ | (ก) ปฏิเสธด้วย **`403`**; (ข) สำเร็จ 1 ตัว (`200`) อีกตัวได้ **`409`** |
| H3-6 | **[Security High] Fail-closed ทาง HTTP:** ทำไฟล์ `settings.json` ให้พัง แล้วเรียก `GET /api/auth-state`, `POST /api/setup`, `POST /api/login` | `/api/auth-state` คืน `{ needsSetup: false, authenticated: false, settingsError: true }`; `/api/setup` และ `/api/login` ตอบ **`503`** |
| H3-7 | **[Security Medium] Streaming Body Limit & Pre-hash Rate Limit / Concurrency Cap:** (ก) ส่ง body ขนาด 32 KB ไปที่ `POST /api/login` (ข) ยิง `POST /api/login` พร้อมกัน 6 คำขอ (ค) รหัสผิด 5 ครั้งติด | (ก) ตัดรับทันทีและตอบ **`413`**; (ข) คำขอที่เกิน semaphore (max 2) ตอบ **`429`** ทันที; (ค) ครั้งที่ 5 ตอบ **`429`** ล็อก 1 นาที |
| H3-8 | **[Security Medium] Path Guard & Static Traversal:** (ก) `POST /api/settings` ด้วย `optionsPath: "\\\\192.168.1.x\\share\\d.json"` หรือ `C:\Windows\System32\drivers\etc\hosts` (ข) `GET /../../package.json` | (ก) ตอบ **`400`** ข้อความภาษาไทย ไม่บันทึก path นั้น; (ข) ตอบ **`404`** |
| H3-9 | บันทึกโปรไฟล์ที่กำลัง active อยู่ผ่าน `POST /api/profiles` และแก้ `globalBlocked` ผ่าน `POST /api/settings` | `active-profile.json` บนดิสก์อัปเดตตรงตามค่าที่บันทึกทันที |

### A4. ตรวจชิ้นงาน W4 (Frontend UI/UX v2 — Desktop & Mobile, Zero CDN & Offline QR)
เปิดแอปในเบราว์เซอร์ (ทดสอบที่ viewport **1280×800** และ **390×844** มือถือ พร้อมเปิด DevTools Network Tab):
| รหัส | ขั้นตอนทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H4-1 | เปิดครั้งแรก → ตั้งรหัสผ่าน → ล็อกเอาต์ → ล็อกอินใหม่โดยติ๊ก "จำการเข้าสู่ระบบ 30 วัน" | ข้อความภาษาไทยครบ อ่านชัด ไม่มีปุ่มล้นจอในโหมด 390px; ถ้าจำลอง `settingsError: true` หรือ `403` จากเครื่องอื่น แสดงข้อความไทยชัดเจน |
| H4-2 | สร้างโปรไฟล์ใหม่ → ขยายการ์ดแผนกพัฒนา | เห็นช่องเริ่มต้น 3 ช่อง (**ตัวหลัก**, **ตัวสำรอง 1**, **ตัวสำรอง 2**) กด `+ เพิ่มตัวสำรอง` ได้ถึงสำรอง 10 แล้วปุ่มเพิ่มถูกปิดใช้งาน; ตัวเลือกซ้ำถูก disable |
| H4-3 | เปิดคนตรวจ → เปิดแผง "ตั้งค่าขั้นสูงของแผนก" | เห็นครบ: ยกระดับคนทำ, ผู้ประสานตัดสินเอง, Swarm (เริ่มปิด, ค่า 3, สูงสุด 5, ป้าย 1:1, **กันโควตาหมดเริ่มต้น 30% และใส่ `0` = ปิดได้**), ปุ่ม/สวิตช์ชื่อ **`Auto-pick (จัดลำดับอัตโนมัติตามโควตา)`** + ปุ่ม "ดูลำดับตอนนี้", และส่วน **รายการห้ามใช้เฉพาะแผนกนี้** |
| H4-4 | เพิ่มกฎในแท็บ "รายการห้ามใช้" (ส่วนกลาง) และเพิ่มกฎเฉพาะแผนกในการ์ดแผนก | แสดงคำเตือนสีแดง/ส้มชัดเจนทั้งสองระดับ แต่ยังกด "บันทึกโปรไฟล์" ได้ |
| H4-5 | เปิดแท็บ "แผนก" → กดรีเฟรช → ซ่อนแผนก 1 แผนก → เพิ่มแผนกเอง 1 แผนก → รีเฟรชหน้าเว็บ (F5) | รายชื่ออัปเดตตรงตามที่ตั้งไว้ และยังอยู่หลัง F5 |
| H4-6 | **[Decision #9 & Zero CDN]** เปิดแท็บ "การตั้งค่า" แล้วตรวจ DevTools Network tab + สแกน QR Code | เห็นลิงก์ Tailscale HTTPS + ปุ่ม **"คัดลอกลิงก์"** + **SVG QR Code** ที่สแกนได้ตรงกับ URL จริง; **DevTools Network Tab มีคำขอไปยังโดเมนภายนอก/CDN/Google Fonts = 0 รายการ**; ไม่มี Error ใน Console |

### A5. ตรวจชิ้นงาน W5 (Windows Tauri v2 Shell) & End-to-End
```powershell
cargo check --manifest-path src-tauri/Cargo.toml
npm.cmd run tauri:build
```
| รหัส | ขั้นตอนทดสอบจริงบน Windows | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H5-1 | เปิดตัวโปรแกรม Windows ที่ build แล้ว และรัน `netstat -ano \| findstr :3000` | หน้าต่างเปิดแสดง UI จาก `127.0.0.1:3000` โดย **ไม่มีหน้าต่างจอดำ cmd**, พอร์ต 3000 ฟังเฉพาะ **`127.0.0.1:3000`** (ไม่ฟัง `0.0.0.0`), และโฟลเดอร์ข้อมูลใช้ **`%USERPROFILE%\.orca\console-data\`** |
| H5-2 | **[Decision #6] ทดสอบเครื่องที่ไม่มี Node.js:** รันไฟล์ `.exe` ใน environment ที่ถอด Node ออกจาก `PATH` (เช่น `$env:PATH = "C:\Windows\System32"; & .\orca-console.exe`) | โปรแกรม **ไม่ปิดเงียบ** — ขึ้นหน้าต่างแจ้งเตือนภาษาไทยชัดเจนว่าต้องติดตั้ง Node.js 22 LTS ขึ้นไป พร้อมลิงก์ `https://nodejs.org/` |
| H5-3 | กดปุ่ม `X` ปิดหน้าต่าง | หน้าต่างซ่อนลง System Tray (ไอคอนยังอยู่ที่ Tray) และ `curl http://127.0.0.1:3000/api/health` ยังตอบ `200` |
| H5-4 | คลิกขวาไอคอนที่ System Tray + สลับ "เปิดอัตโนมัติพร้อม Windows" | เห็นเมนูภาษาไทยครบ; Registry `HKCU:\Software\Microsoft\Windows\CurrentVersion\Run` พบ/หายรายการ `Orca Console` ที่มี `--minimized` ตรงตามสวิตช์ |
| H5-5 | กด "ออกจากโปรแกรม" ที่เมนู Tray | หน้าต่างและไอคอนปิดลง และตรวจ `Get-Process node` ไม่มี child process ของ Orca Console ค้างอยู่ |
| H5-6 | ทดสอบเข้าจากมือถือผ่าน **`https://<machine>.<tailnet>.ts.net`** (`tailscale serve`) ทั้งตอนต่อ **Wi-Fi บ้าน** และตอนใช้ **เน็ตมือถือ (นอกบ้าน)** | เปิดผ่าน HTTPS ได้ทั้งคู่ (cookie มี flag `Secure`), สแกน QR จากหน้าตั้งค่าเปิดได้ตรง, ล็อกอินด้วยรหัสเดียว + ติ๊กจำ 30 วันใช้งานได้, และ `active-profile.json` ใน `%USERPROFILE%\.orca\console-data\` อัปเดตทันที |
| H5-7 | **[Security Low #8] ทดสอบ Auto-updater & Signature Rejection:** จำลอง local/test update server ปล่อยไฟล์ (ก) เซ็นถูกต้องด้วย Minisign keypair (ข) ไฟล์ถูกแก้ไบต์/ลายเซ็นผิด | (ก) ตรวจลายเซ็นผ่านและอัปเดตได้โดยไม่ลบ `%USERPROFILE%\.orca\console-data\`; (ข) **ตัวอัปเดตปฏิเสธและไม่ติดตั้งไฟล์ที่ถูกดัดแปลงหรือมีลายเซ็นผิด** |

---

## ส่วน B: เกณฑ์สำหรับ "คนตรวจพิจารณา" (Design & Code Review Checklist)

คนตรวจพิจารณา (Claude Opus 5.5 `high`) ตรวจสอบข้อต่อไปนี้จากซอร์สโค้ด diff, schema, config และเอกสารทั้งหมด:

### B1. ความสอดคล้องกับหลักการหลักและคำตัดสินเจ้าของ
- [ ] **แยกโปรแกรมออกจากข้อมูล:** ไม่มีไฟล์ใน `data/`, ข้อมูลส่วนตัว, path เครื่องจริง, IP จริง, อีเมลจริง, รหัสผ่าน, หรือ private key ถูก track ใน git; `.gitignore` ครอบคลุม `.env`, `.env.*`, `.npmrc`, `*.key`, `*.pem`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `keystore.properties`, `data/`, `src-tauri/target/`
- [ ] **พร้อมเปิด Public (`4ek-1/orca-console`):** มีไฟล์ **`LICENSE` (MIT)**, `README.md` ระบุเวอร์ชัน Node.js ขั้นต่ำ (`>= 22 LTS`) พร้อมลิงก์ `https://nodejs.org/`, และ commit history ใช้อีเมล GitHub noreply
- [ ] **Read-only ต่อไฟล์ภายนอก:** โค้ดไม่มีการเขียนทับ `departments.json`, `thresholds.json`, หรือ `readings/latest.json` ของซันเดย์ และไม่มีคำสั่ง `orca`/`tailscale` ที่แก้ไขสถานะ
- [ ] **คงรุ่นหน้าเว็บเดิม:** มี tag `web-v1` บน `main` (`e39f48e`); โหมด `npm start` ยังทำงานได้สมบูรณ์ไม่ผูกติดกับ Tauri IPC
- [ ] **ไม่ฝังรายชื่อแผนกในโค้ด:** ไม่มีรายชื่อแผนกแบบ hardcode เป็นรายการตายตัวในโค้ด UI หรือ backend
- [ ] **ตรงคำตัดสินเจ้าของ 9/9 ข้อ:** `data/` ที่ `%USERPROFILE%\.orca\console-data\`, ชื่อ UI `Auto-pick (จัดลำดับอัตโนมัติตามโควตา)`, รายการห้ามใช้ส่วนกลาง + เฉพาะแผนก, Swarm quota guard 30% (0 = ปิด), รหัสเดียวทุกช่องทาง + จำ 30 วัน, ปุ่มคัดลอก + QR Code ในเครื่องไม่ใช้ CDN, Dialog ภาษาไทยเมื่อไม่พบ Node

### B2. คุณภาพ Schema และความเข้ากันได้กับบอท
- [ ] **`active-profile.json` อ่านตรงได้จริง:** บอทอ่านไฟล์นี้ไฟล์เดียวได้ครบทั้ง `workers`, `reviewersEnabled`, `reviewers`, `escalation` (รวม `effectiveStrategy`), `coordinatorFallback`, `swarm` (`1:1`, `quotaGuardMinRemainingPercent`), `autoPick`, `globalBlocked`, `departments[k].blocked`, `coordinatorProvider`, และ `resolvedSlug`
- [ ] **Backward Compatibility:** โปรไฟล์เดิมจาก `web-v1` migrate ได้โดยไม่สูญเสียข้อมูล และมี backup อัตโนมัติก่อน migrate
- [ ] **Edge cases ของข้อมูลจริง:** รองรับโมเดลที่ไม่มี `efforts` (เช่น `opencode-go/kimi-k2.7-code`), รองรับ Antigravity 2 pools (`flash`/`argon`), และจัดการ `0%` ที่ไม่มี `resetsAt` เป็น `unreadable`

### B3. ความปลอดภัย (Security Review — ครบทุกข้อจากผลตรวจก่อนเปิด Public)
- [ ] **[High #1] Loopback Default + HTTPS Everywhere:** ค่าเริ่มต้น `HOST` / `bindHost` คือ `127.0.0.1` ทั้งในโหมด Web และ Tauri; ไม่มี HTTP เปล่าบน LAN; Cookie ตั้ง `HttpOnly; SameSite=Strict` เสมอ และตั้ง `Secure` เมื่อรับส่งผ่าน HTTPS โดยเชื่อ `X-Forwarded-Proto` **เฉพาะเมื่อ TCP socket ต้นทางเป็น loopback** เท่านั้น
- [ ] **[High #2] Loopback-only Atomic Setup & Fail-closed:** `POST /api/setup` ปฏิเสธ non-loopback และปฏิเสธคำขอที่มี proxy header (`403`), ทำขั้นตอนตั้งรหัสแบบ atomic (mutex + lockfile), และเมื่อ `settings.json` อ่าน/parse ไม่ได้ต้อง **fail-closed** (`settingsError: true`, `503`) ห้าม fallback ไป `needsSetup: true` หรือเขียนทับไฟล์
- [ ] **[Medium #4] Allowed Read Roots & No UNC:** ทุกจุดที่อ่านไฟล์ตาม path จาก settings (`store.options()`, `quota.ts`, `POST /api/settings`) ผ่าน `validateAllowedReadPath` ซึ่งปฏิเสธ UNC (`\\`, `//`), device path (`\\?\`, `\\.\`), และ symlink/junction escape ด้วย `realpathSync`; คืนเฉพาะฟิลด์ตาม schema; static file server ใช้ `realpathSync` ตรวจขอบเขต `public/`
- [ ] **[Medium #5] Anti-DoS Before Login:** จำกัดขนาด body ระหว่าง streaming (`16 KB` auth / `1 MB` data → `413`), จำกัดความยาวรหัสผ่าน `8..128`, ตรวจ rate limit ก่อน hash, ใช้ `crypto.scrypt` แบบ **async** พร้อม concurrency cap (max 2 → `429`), เทียบด้วย `timingSafeEqual`, และ `sessions.json` เก็บเฉพาะ SHA-256 hash
- [ ] **[Low #6–#8] Hygiene, Injection, Capabilities & Signing:** เรียก `orca`/`tailscale` ด้วย `execFile` เท่านั้น; UI escape HTML ทุกค่า (`esc(...)`) และไม่โหลด CDN/สคริปต์ภายนอก; `src-tauri/capabilities/default.json` ให้สิทธิ์ขั้นต่ำ; กุญแจเซ็น Tauri/Android อยู่นอก repo; updater บังคับตรวจลายเซ็น Minisign

### B4. คุณภาพโค้ดและ UX
- [ ] โค้ดแบ่งโมดูลชัดเจนตามแผน 5 ชิ้น ไม่มีไฟล์ทับซ้อนหรือโค้ดซ้ำซ้อนไม่จำเป็น
- [ ] ข้อความ UI, Dialog เตือนไม่พบ Node, และ Error message เป็นภาษาไทยที่สุภาพ ชัดเจน ไม่หลุด stack trace หรือ path ภายในเครื่องตอน error
- [ ] มีเอกสาร `android/README.md` วางโครงสำหรับเฟส 3 ครบตามสเปก (เชื่อมผ่าน Tailscale HTTPS URL เดียว, อัปเดตเอง, จำล็อกอิน 30 วัน, กุญแจเซ็นนอก GitHub)
