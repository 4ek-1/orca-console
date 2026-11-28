# 4. เกณฑ์ตรวจรับ (Acceptance Criteria)

เกณฑ์ตรวจรับแบ่งออกเป็น 2 ฝ่ายชัดเจนตามนโยบายการตรวจงานของโปรเจกต์ และครอบคลุมคำตัดสินเจ้าของครบทุกข้อ (รอบเดิม 9 ข้อ + รอบ 28 พ.ย. เรื่องจับคู่มือถือสไตล์ Orca, 4 โหมดระยะไกล, rate limiting/lockout, เกณฑ์โควตาไดนามิกจากซันเดย์) รวมถึงผลตรวจความปลอดภัยก่อนเปิด Public:
- **ส่วน A: คนตรวจลงมือ (Hands-on Verifier)** — ลงมือรันคำสั่ง ทดสอบ API/ความปลอดภัย คลิก UI และตรวจผลจริง (Antigravity `claude-opus-5-5-medium`, สูงสุด `high`, สำรอง Codex `gpt-6.2-sol` `medium`, ตรวจ 1:1 ต่อชิ้นงาน + ทดสอบรวม)
- **ส่วน B: คนตรวจพิจารณา (Design & Code Reviewer)** — อ่านแบบและโค้ดเพื่อตรวจสถาปัตยกรรม ความปลอดภัย และความสอดคล้องกับข้อกำหนดก่อนเปิด Public และปล่อย Release (Claude Opus 5.5 `high`, สำรอง Antigravity `gemini-4-neon-high`, ตัวเดียว)

---

## ส่วน A: เกณฑ์สำหรับ "คนตรวจลงมือ" (Hands-on Verification)

### A0. ขั้นเตรียมการ และความพร้อมก่อนเปิด Public (หลัง Integration)
| รหัส | ขั้นตอน / คำสั่งที่รันจริง | ผลลัพธ์ที่คาดหวัง (ผ่านเมื่อ) |
|---|---|---|
| H0-1 | `git tag -l -n1 web-v1` และ `git rev-list -n 1 web-v1` | มี tag `web-v1` ชี้ไปที่ commit `e39f48e` |
| H0-2 | `npm.cmd test` บน branch งานหลังรวมโค้ด | เทสต์เดิมใน `dist/app.test.js` ผ่าน 100% ไม่มีเทสต์เดิมถูกข้ามหรือลบ |
| H0-3 | `npm.cmd start` แล้วตรวจ `netstat -ano \| findstr :3000` และเปิด `http://127.0.0.1:3000` | ฟังเฉพาะ `127.0.0.1:3000` (**ไม่พบ** `0.0.0.0:3000`); รุ่นหน้าเว็บยังใช้งานได้ปกติ |
| H0-4 | ตรวจ `LICENSE`, `README.md`, และ `git check-ignore -v .env .env.local .npmrc sample.key sample.pem sample.jks data/settings.json data/devices.json` | มี `LICENSE` (MIT); `README.md` ระบุ Node.js 22 LTS + `https://nodejs.org/` + 4 โหมดระยะไกล + ระบบจับคู่; ไฟล์ secret/data ทุกตัวถูก ignore |
| H0-5 | รัน grep ตรวจข้อมูลส่วนตัว/path เครื่องจริง/IP จริง/อีเมลจริง และตรวจ git log email | ไม่พบข้อมูลส่วนตัวใน tracked files และ commit ใช้ GitHub noreply email |

### A1. ตรวจชิ้นงาน W1 (Core Schema v2, Store, Pairing & Hashed Devices, Policy, Path Guard & Async Crypto)
```powershell
npm.cmd run build; node --test dist/store.test.js
```
| รหัส | เงื่อนไขที่ต้องทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H1-1 | Migration v1→v2: วาง `settings.json` และโปรไฟล์ `web-v1` ลง temp `DATA_DIR` แล้วเรียก `store.init()` | สร้าง `backups/pre-v2-*` ก่อน, เติม `server.bindHost === "127.0.0.1"`, `remoteAccess.mode === "off"`, `remoteAccess.preferredMode === "tailscale-funnel"`, `escalation`, `swarm` (`quotaGuardMinRemainingPercent: 30`), `autoPick`, `blocked` ครบโดยไม่เสียข้อมูลเดิม |
| H1-2 | กฎตัวสำรอง & ห้ามซ้ำ: 11 ตัว vs 12 ตัว vs ซ้ำใน `workers`, `reviewers`, `escalationWorkers` | 11 ตัวไม่ซ้ำผ่าน; 12 ตัวและตัวซ้ำปฏิเสธด้วย Error ภาษาไทย |
| H1-3 | กฎ Escalation & Swarm bounds (`failThreshold` 1..10, `swarm.maxWorkers` 2..5, `quotaGuardMinRemainingPercent` 0..90) | ปฏิเสธค่านอกช่วงทั้งหมด; ค่า `0` และ `30` ผ่าน |
| H1-4 | `active-profile.json`: เรียก `setActive(...)` แล้วอ่านไฟล์ JSON ตรง | มี `schemaVersion: 2`, `coordinatorProvider`, `globalBlocked`, `departments[k].blocked`, `workers[].resolvedSlug`, `escalation.effectiveStrategy`, `swarm.reviewerRatio === "1:1"`, `swarm.quotaGuardMinRemainingPercent` |
| H1-5 | Persistent Sessions (Fallback รหัสผ่าน): สร้าง session `rememberMe: true` (30 วัน) แล้วสร้าง `Store` ใหม่ชี้ `DATA_DIR` เดิม | `verifySession(rawToken)` ผ่าน, อายุ ~30 วัน, ใน `sessions.json` **ไม่พบ** raw token (เก็บเฉพาะ SHA-256 hex) |
| H1-6 | คำเตือน 5 กรณี (ค่ายผู้ประสาน, คนตรวจค่ายเดียวกับคนทำ, โมเดลหาย, `globalBlocked`/`dept.blocked`, Swarm ปิดคนตรวจ) | `evaluateWarnings` คืนครบทั้ง 5 กรณี แต่ `saveProfile()` ยังผ่าน (เตือนไม่บังคับ) |
| H1-7 | **[Security] Fail-closed & Atomic Setup:** (ก) เขียน `"{broken"` ลง `settings.json` (ข) เรียก `setupPasswordAtomic` พร้อมกัน 2 ตัวบน `DATA_DIR` ว่าง | (ก) โยน `SettingsCorruptError` ไม่เขียนทับไฟล์เดิม (ข) สำเร็จ 1 ตัว อีกตัวได้ `SetupConflictError` |
| H1-8 | **[Security] Path Guard & Async `scrypt`:** ทดสอบ UNC (`\\192.168.1.x\share\a.json`), device path (`\\?\C:\a.json`), symlink escape, นอก allowed root, และรหัสผ่านยาว 7/129/16 ตัว | ปฏิเสธ path นอกขอบเขต/UNC/symlink ทุกเคส; `store.options()` กรองเฉพาะฟิลด์ตาม schema; ปฏิเสธรหัส `<8`/`>128`, 16 ตัวทำงานแบบ async |
| H1-9 | **[Pairing] Single-use & Atomic Redeem:** สร้างรหัสจับคู่ด้วย `createPairingCode()` แล้วเรียก `redeemPairingCodeAtomic` 2 ครั้ง (ทั้งแบบลำดับและพร้อมกัน) | สำเร็จเพียง **1 ครั้ง** ได้ 256-bit device token; ครั้งที่ 2 ล้มเหลว (`invalid_or_expired`) |
| H1-10 | **[Pairing] หมดอายุ ~10 นาที:** สร้างรหัสที่เวลา `t0` แล้วเรียก `redeemPairingCodeAtomic` ที่ `t0 + 10*60*1000 + 1` | ถูกปฏิเสธด้วย `invalid_or_expired` |
| H1-11 | **[Pairing] Hash-Only Storage & Revoke & Backup:** ตรวจเนื้อหาไฟล์ `devices.json` บนดิสก์, เรียก `verifyDeviceToken` (ตรวจ `lastUsedAt`), เรียก `revokePairedDevice(id)`, และเรียก `exportBackup()` | **ไม่พบ** raw pairing code หรือ raw device token ใน `devices.json` (เก็บเฉพาะ SHA-256 hex); หลัง revoke แล้ว `verifyDeviceToken` คืน `null` ทันที; `exportBackup()` ไม่มีข้อมูล `devices.json`/`sessions.json` |
| H1-12 | **[Change Password All-or-Nothing & Rollback Safety]** ทดสอบ `changePassword(..., { revokeDevices: true, keepSessionToken })` ครบ 6 กรณี: (ก) สำเร็จปกติ (ข) `settings.json` มี path ออกนอก allowed roots (ค) `devices.json` เสียหายตอน preflight (ง) `sessions.json` เขียนล้มเหลวหลังล้างอุปกรณ์ (จ) `revokePairedDevice(devA)` แทรกทั้งระหว่างเขียน `settings.json` และระหว่างล้าง `sessions.json` แล้วล้าง `sessions.json` ล้มเหลว (ฉ) ล้าง `sessions.json` ล้มเหลว ตามด้วยเขียนกู้คืน `devices.json` ล้มเหลวแต่ `settings.json` ยังเขียนได้ | (ก) คืน `{ ok: true, revokedDeviceCount }`, รหัสใหม่ใช้ได้, อุปกรณ์ทั้งหมดและเซสชันอื่นถูกเพิกถอน, เซสชันผู้เรียกยังอยู่ (ข) คืน `{ ok: false, code: 'SETTINGS_INVALID_PATH' }`, รหัสเดิมและอุปกรณ์ยังอยู่ครบ (ค) คืน `{ ok: false, code: 'DEVICES_READ_FAILED' }`, รหัสเดิมยังอยู่ครบ (ง) คืน `{ ok: false, code: 'SESSIONS_REVOKE_FAILED', rollback: { passwordRestored: true, devicesRestored: 'restored', preservedConcurrentRevocations: 0 } }`, รหัสเดิมและอุปกรณ์เดิมทั้งหมดยังใช้ได้ (จ) `devA` **ไม่ถูกคืนชีพ** (`verifyDeviceToken(devA) === null`), `devB` และรหัสเดิมยังใช้ได้ (ฉ) คืน `{ ok: false, code: 'ROLLBACK_PARTIAL', causeCode: 'SESSIONS_REVOKE_FAILED', rollback: { passwordRestored: true, devicesRestored: 'failed', ... } }` และ **รหัสเดิมยังยืนยันผ่าน ส่วนรหัสใหม่ไม่ผ่าน** |

### A2. ตรวจชิ้นงาน W2 (Orca CLI, Remote Access 4 Modes, Dynamic Departments, Dynamic Quota & Auto-pick)
```powershell
npm.cmd run build; node --test dist/adapters/adapters.test.js
```
| รหัส | เงื่อนไขที่ต้องทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H2-1 | รายชื่อแผนกอัตโนมัติ + ซ่อน/เพิ่มแผนกเอง: จำลอง `orca bot list --json` ที่มีบอทใหม่ `Thursday` | `thursday` ขึ้นเองโดยไม่แก้โค้ด; `Tuesday` จับคู่ `development`; ค่าซ่อนและแผนกที่เพิ่มเองคงอยู่หลังซิงก์ซ้ำ |
| H2-2 | **[Quota Dynamic — ห้าม Hardcode]** ใส่ mock `thresholds.json` ที่แก้เกณฑ์เป็น `reserve: 50/60`, `stop: 80/85/92` แล้วรัน `getQuotaSnapshot` + `reorderByQuota` | ระบบใช้ตัวเลข `50/60` และ `80/85/92` จากไฟล์ทันที (พิสูจน์ว่าไม่มีตัวเลข 65/75/90/95/98 hardcode ในโค้ด); เมื่อไฟล์เกณฑ์อ่านไม่ได้ต้องคงลำดับเดิมไม่สลับ |
| H2-3 | **[Quota Reserve Rule]** ค่ายผู้ประสาน (`claude`) มี `fiveHour = 65` (หรือ `weekly = 75`) ตาม `thresholds.json` | ได้ `status === "reserve"`, `workerBlockedByReserve === true`; `reorderByQuota` กันออกจากกลุ่มพร้อมใช้ของ workers/reviewers (ไปอยู่ `ineligibleItems`) พร้อมเหตุผลว่าผู้ประสานยังทำงานต่อได้ |
| H2-4 | **[Quota Stop Rule + Monthly Null]** ทดสอบทุกเงื่อนไขหยุด: (ก) ค่ายใดๆ (รวมผู้ประสาน) ที่ `fiveHour = 90` (ข) `weekly = 95` (ค) `opencodeGo` ที่ `monthly = 98` (ง) หน้าต่างใดๆ `= 100` (จ) ค่ายที่ `monthly: null` | เคส (ก)–(ง) ได้ `status === "stop"` และถูกกันออกทุกคน; เคส (จ) ค่ายที่ `monthly: null` **ไม่ติดเกณฑ์เดือนและไม่ถูกคำนวณเป็น 0%** |
| H2-5 | Antigravity 2 pools & `0%` ไร้ `resetsAt` + Fallback CLI + UNC Path Guard | `flash`/`argon` แยกถูกต้อง; `0%` ไร้ `resetsAt` เป็น `unreadable`; ไฟล์เก่าเกิน `maxCacheAgeMinutes` fallback เรียก CLI + cache 60 วิ; UNC path ถูกปฏิเสธก่อนแตะเครือข่าย |
| H2-6 | Auto-pick เคารพโควตาสำรอง & รายการห้ามใช้ (`globalBlocked` + `dept.blocked`) | ไม่ดันค่ายผู้ประสานแซงค่ายอื่นที่พร้อมใช้; ตัวเลือกที่ติด `globalBlocked` หรือ `dept.blocked` ถูกดันไปท้ายสุด; ไม่มีโมเดลนอกรายการ |
| H2-7 | **[Remote Access Switching & Closure Verification]** จำลอง `cliRunner` แบบ **shared stateful `ServeConfig`** (ทั้ง `serve status --json` และ `funnel status --json` คืน JSON ชุดเดียวกันตาม upstream Tailscale) สลับโหมด `off` → `tailscale-funnel` → `tailscale-serve` → `off`, และทดสอบ `tailscale` logged-out + `cloudflare-tunnel` ที่ยังไม่ตั้งค่า / ส่ง `trycloudflare.com` + probe ล้มเหลว/คืนค่าผิดรูปหลัง teardown | ทุกการสลับเรียก teardown ประตูเดิม (`reset`) และยืนยันว่าทุกประตูปิดจริงก่อนเปิดประตูใหม่ด้วย `execFile` เท่านั้น; หลังสลับไป `tailscale-funnel` ด้วย 1 public listener ต้องได้ `funnelState === 'open'`, `serveState === 'closed'`, `mismatch === undefined` (**ไม่นับเป็น 2 ประตู**); Tailscale logged-out คืนคำแนะนำภาษาไทย; Cloudflare ที่ยังไม่ตั้งค่าหรือ Quick Tunnel ถูกปฏิเสธ (`available: false`); เมื่อ probe ล้มเหลวหรือคืนค่าผิดรูปหลัง teardown ต้องปฏิเสธ `off` และปฏิเสธการเปิดประตูใหม่ (`ok: false`, `unverifiedDoors` ไม่ว่าง, ไม่บันทึก `mode: 'off'`) |
| H2-8 | **[Tailscale Status Fixtures — Closed vs Malformed vs Funnel/Serve]** รันชุด fixture F1–F19 ตาม Section 3.4.2 ครบทุกกรณี: (ก) รูปทรงปิดที่ถูกต้อง (`{}`, empty maps, `null` maps, `AllowFunnel: false`, `No serve config.`, `version` ENOENT) (ข) รูปทรงผิดรูป/ขาดฟิลด์ (`{"Web":[],"TCP":"none","AllowFunnel":0}`, `AllowFunnel` ค่าไม่ใช่ boolean, `TCP` พอร์ตผิดรูป, `{"error":"..."}`, `""`, `null`, `[]`, JSON ขาดตอน, stderr error ทั่วไป, split probe ล้มเหลวข้างเดียว) (ค) การแยก Funnel vs Serve (1 public Web listener, 1 private Web listener, mixed 443+8443, raw TCP Funnel/Serve, dangling `AllowFunnel: true`) | ผลจำแนก `funnelState`, `serveState`, `unverifiedDoors`, และ `offOK` ตรงตาราง F1–F19 ทุกแถว 100%; ไม่มีกรณีผิดรูปใดผ่านเป็น `closed` หรือ `offOK: true`; และ 1 public Funnel listener ไม่ถูกนับเป็น `serveState: 'open'` |

### A3. ตรวจชิ้นงาน W3 (HTTP Server v2, Rate Limit & Lockout, Pairing & Remote Access Routes)
```powershell
npm.cmd run build; node --test dist/server-v2.test.js
```
| รหัส | ขั้นตอน / คำสั่ง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H3-1 | ตรวจ default bind และ `GET /api/health` ทั้งจาก **direct loopback** และจาก **proxied/remote** (`X-Forwarded-Proto: https`, `X-Forwarded-For: 198.51.100.10`) โดยไม่ล็อกอิน | `server.address().address === "127.0.0.1"`; direct loopback ได้ `200`; **proxied/remote ไม่ล็อกอินได้ `401`** |
| H3-2 | **[Public Funnel — Zero Unauthenticated Endpoints]** ยิงทุก API (`/api/state`, `/api/quota`, `/api/departments`, `/api/devices`, `/api/remote-access`, `/api/backup/export`, `/api/profiles`) ผ่าน proxy โดยไม่ล็อกอิน + ตรวจ `GET /api/auth-state` | ทุก API ได้ **`401`** ทั้งหมด; `GET /api/auth-state` คืนเฉพาะ `{ authenticated: false, needsSetup: false, settingsError: false, isLoopbackDirect: false }` ไม่มีข้อมูลภายในรั่ว |
| H3-3 | **[Rate Limiting + Progressive Delay + Lockout — Login & Pairing Redeem]** ทดสอบส่งรหัสผิดซ้ำที่ (ก) `POST /api/login` และ (ข) `POST /api/pairing/redeem` ผ่าน proxy header และ (ค) ยิงผิดรวม 15 ครั้งจากหลาย IP | (ก) & (ข) ครั้งที่ 3 หน่วง ~1s, ครั้งที่ 4 หน่วง ~3s, ครั้งที่ 5 ตอบ **`429`** + `Retry-After` (300s) และโดนซ้ำใน 30 นาทีล็อก 900s; (ค) ครบ 15 ครั้งล็อกฝั่ง remote (`429`) **แต่ `loopback-direct` บนคอมยังล็อกอินได้ปกติ** |
| H3-4 | **[Pairing Loopback-Only + Full HTTP Flow + Revoke]** (ก) ยิง `POST /api/pairing/create` พร้อม proxy header (ข) ยิงจาก loopback-direct ได้รหัส (ค) ยิง `POST /api/pairing/redeem` ผ่าน proxy (`X-Forwarded-Proto: https`) (ง) ยิง redeem รหัสเดิมซ้ำ (จ) ใช้ cookie/token เรียก `GET /api/state` และ `GET /api/devices` (ฉ) เรียก `DELETE /api/devices/:id` แล้วเรียก `GET /api/state` ซ้ำ | (ก) **`403`** (ข) `200` ได้รหัส + `expiresAt` (ค) `200` ได้ cookie `Secure; HttpOnly; SameSite=Strict` + `token` (ง) **`401`** (จ) `200`, `/api/devices` มี `name`/`lastUsedAt` และ **ไม่มี `tokenHash`** (ฉ) หลัง revoke เรียก `/api/state` ได้ **`401`** ทันที |
| H3-5 | **[Remote Access Loopback-Only Mode Switch]** (ก) ยิง `POST /api/remote-access/mode` จากมือถือ/proxy (แม้ล็อกอินแล้ว) (ข) ยิงจาก loopback-direct สลับ `tailscale-funnel` / `tailscale-serve` / `off` (ค) ยิงเลือก `cloudflare-tunnel` ที่ยังไม่ตั้งค่า | (ก) **`403 Forbidden`** (ข) `200` สลับโหมดสำเร็จและบันทึก `settings.json` (ค) **`400`** พร้อมข้อความแนะนำตั้งค่าภาษาไทย |
| H3-6 | **[Security] Password Fallback (30d), Trusted Proxy Cookie, Loopback Atomic Setup, Fail-closed, Body Limit `413`, Scrypt Semaphore `429`, UNC `400`, Traversal `404`** | ผ่านครบทุกข้อเหมือนรอบก่อน (login `rememberMe: true` ได้ `Max-Age=2592000`; `X-Forwarded-Proto` เชื่อเฉพาะจาก loopback; `/api/setup` ผ่าน proxy ได้ `403`, พร้อมกัน 2 ตัวได้ `200`+`409`; settings เสียได้ `503`; body > 16 KB ได้ `413`; scrypt > 2 ได้ `429`; UNC ได้ `400`; `/../../package.json` ได้ `404`) |
| H3-7 | **[Change Password Error Propagation — W1 → W3]** ยิง `POST /api/change-password` พร้อม `signOutAllDevices: true` ใน 4 กรณี: (ก) รหัสเดิมผิด (ข) `devices.json` เสียหายตอน preflight (ค) `sessions.json` เขียนล้มเหลวแล้ว rollback สมบูรณ์ (ง) `sessions.json` ล้มเหลวและกู้คืน `devices.json` ล้มเหลวแต่กู้คืนรหัสเดิมสำเร็จ (`ROLLBACK_PARTIAL`) | (ก) ได้ **`400`** `{ error, code: 'INVALID_CURRENT_PASSWORD' }` (ข) ได้ **`500`** `{ error, code: 'DEVICES_READ_FAILED' }` (ไม่ตอบหลอกว่ารหัสผิด) (ค) ได้ **`500`** `{ error, code: 'SESSIONS_REVOKE_FAILED', rollback: { passwordRestored: true, devicesRestored: 'restored', ... } }` (ง) ได้ **`500`** `{ error, code: 'ROLLBACK_PARTIAL', rollback: { passwordRestored: true, devicesRestored: 'failed', ... } }` และล็อกอินต่อด้วยรหัสเดิมยังผ่าน; กรณี `settings.json` เสียหายยังคงได้ **`503`**; **`signOutAllDevices` (และ alias) ทำได้เฉพาะ direct loopback — จากมือถือ/proxy ตอบ `403` แต่เปลี่ยนรหัสผ่านโดยไม่ส่งตัวเลือกนี้ยังทำได้** |

### A4. ตรวจชิ้นงาน W4 (Frontend UI/UX v2 — Desktop & Mobile, Zero CDN, Pairing & 4 Modes)
ทดสอบที่ viewport **1280×800** และ **390×844** พร้อมเปิด DevTools Network Tab:
| รหัส | ขั้นตอนทดสอบจริง | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H4-1 | หน้าล็อกอิน & รับรหัสจับคู่: (ก) เปิด URL ที่มี `#pair=<code>` (ข) สลับไปแท็บรหัสผ่าน + ติ๊ก "จำการเข้าสู่ระบบ 30 วัน" (ค) จำลอง `429` lockout | (ก) แถบ URL ลบ `#pair=...` ทันที, เติมรหัสอัตโนมัติ, แตะ 1 ครั้งจับคู่ได้เลยไม่ต้องพิมพ์รหัสผ่าน (ข) ล็อกอินด้วยรหัสผ่านสำรองได้ (ค) แสดงเวลานับถอยหลังปลดล็อกภาษาไทยชัดเจน |
| H4-2 | หน้าโปรไฟล์: สร้างโปรไฟล์ → ขยายการ์ดแผนกพัฒนา → เปิดตั้งค่าขั้นสูง | ช่องเริ่ม 1+2 เพิ่มได้ถึง 10 (รวม 11), กันซ้ำ, เห็น ยกระดับ, ผู้ประสานตัดสินเอง, Swarm (3, max 5, 1:1, กันโควตา 30% / 0=ปิด), ป้าย **`Auto-pick (จัดลำดับอัตโนมัติตามโควตา)`**, รายการห้ามใช้เฉพาะแผนก, แถบโควตาแสดง `reserve`/`stop`/`monthly` |
| H4-3 | แท็บ "การตั้งค่า" บนคอม (`isLoopbackDirect === true`) + ตรวจ DevTools Network Tab | เห็นครบทั้ง **4 โหมดระยะไกล** (`Tailscale Funnel (ค่าเริ่มต้น)`, `Tailscale ส่วนตัว`, `Cloudflare Tunnel` [ปิดไว้พร้อมวิธีตั้งเมื่อยังไม่พร้อม], `ปิด`); เห็นลิงก์ + ปุ่มคัดลอก + SVG QR ในเครื่อง; ปุ่ม **`+ จับคู่มือถือ`** เปิดหน้าต่างแสดง QR + รหัสคัดลอก + นับถอยหลัง 10 นาที; เห็นรายชื่ออุปกรณ์ที่จับคู่ (ชื่อ, เวลาใช้งานล่าสุด) + ปุ่ม **เพิกถอนสิทธิ์**; **คำขอออกโดเมนภายนอก/CDN = 0 รายการ** |
| H4-4 | แท็บ "การตั้งค่า" เมื่อจำลองเปิดจากมือถือ (`canManageRemoteAccess === false`) | ปุ่มเปลี่ยนโหมดระยะไกลและปุ่ม `+ จับคู่มือถือ` ถูกซ่อน/ปิดใช้งาน พร้อมข้อความไทยชัดเจนว่าทำได้เฉพาะบนเครื่องคอมหลัก |
| H4-5 | แท็บ "รายการห้ามใช้" และแท็บ "แผนก" | เพิ่ม/ลบกฎส่วนกลาง+เฉพาะแผนกแสดงเตือนแต่ยังบันทึกได้; รีเฟรช/ซ่อน/เพิ่มแผนกเองคงอยู่หลัง F5 |

### A5. ตรวจชิ้นงาน W5 (Windows Tauri v2 Shell) & End-to-End
```powershell
cargo check --manifest-path src-tauri/Cargo.toml
npm.cmd run tauri:build
```
| รหัส | ขั้นตอนทดสอบจริงบน Windows | ผลลัพธ์ที่คาดหวัง |
|---|---|---|
| H5-1 | เปิดโปรแกรม Windows และรัน `netstat -ano \| findstr :3000` | เปิดแสดง UI จาก `127.0.0.1:3000` ไม่มีหน้าต่างจอดำ cmd, พอร์ต 3000 ฟังเฉพาะ `127.0.0.1`, ข้อมูลอยู่ใน `%USERPROFILE%\.orca\console-data\` |
| H5-2 | ทดสอบเครื่องที่ไม่มี Node.js (ถอด Node ออกจาก `PATH` แล้วรัน `.exe`) | ไม่ปิดเงียบ — แสดง Native Windows Dialog ภาษาไทยบอกให้ติดตั้ง Node.js 22 LTS จาก `https://nodejs.org/` |
| H5-3 | ปิดหน้าต่าง (`X`), ตรวจเมนู System Tray (ภาษาไทย + สถานะโหมดระยะไกล + Autostart), และกด "ออกจากโปรแกรม" | ซ่อนลง Tray ตอนกด `X`, Registry `HKCU\...\Run` สลับตามสวิตช์, ปิด `node.exe` สะอาดตอนออกจากโปรแกรม |
| H5-4 | **[E2E Tailscale Funnel + Phone Pairing (มือถือไม่ลงแอป Tailscale)]** บนคอมเปิดโหมด `Tailscale Funnel` → กด "จับคู่มือถือ" → ใช้มือถือเปิดกล้องสแกน QR (โดยไม่เปิดแอป VPN) → แก้ไขโปรไฟล์ → กด "เพิกถอนสิทธิ์" บนคอม → รีเฟรชบนมือถือ → สลับโหมดเป็น `Off` บนคอม | มือถือจับคู่สำเร็จโดยไม่ต้องพิมพ์รหัสผ่านและไม่ต้องลงแอป Tailscale; หลังเพิกถอนสิทธิ์บนคอม มือถือหลุดกลับหน้าล็อกอิน (`401`) ทันที; หลังสลับเป็น `Off` ลิงก์ Funnel เข้าไม่ได้ |
| H5-5 | ทดสอบ Auto-updater & Signature Rejection (Minisign) | ไฟล์เซ็นถูกอัปเดตได้โดยไม่ลบ `console-data`; ไฟล์ดัดแปลง/ลายเซ็นผิดถูกปฏิเสธ |

---

## ส่วน B: เกณฑ์สำหรับ "คนตรวจพิจารณา" (Design & Code Review Checklist)

คนตรวจพิจารณา (Claude Opus 5.5 `high`) ตรวจสอบข้อต่อไปนี้จากซอร์สโค้ด diff, schema, config และเอกสารทั้งหมด:

### B1. ความสอดคล้องกับหลักการหลักและคำตัดสินเจ้าของ (12/12 ข้อ)
- [ ] **แยกโปรแกรมออกจากข้อมูล & พร้อมเปิด Public:** มี `LICENSE` (MIT), `.gitignore` ครบ (รวม `data/`, `.env*`, `.npmrc`, กุญแจทุกนามสกุล), ไม่มี path เครื่องจริง/IP จริง/อีเมลส่วนตัว/secret ใน tracked files, `README.md` ระบุ Node.js >= 22 LTS + `https://nodejs.org/` + 4 โหมดระยะไกล + ระบบจับคู่
- [ ] **Read-only ต่อไฟล์ภายนอก & ไม่ hardcode แผนก/โควตา:** ไม่เขียนทับไฟล์ซันเดย์; ไม่มีรายชื่อแผนกตายตัวในโค้ด; **ไม่มีตัวเลขเกณฑ์โควตา (65/75/90/95/98) ฝังตายตัวในโค้ด** — อ่านจาก `thresholds.json` ของซันเดย์ทั้งหมด
- [ ] **กฎโควตา Auto-pick ตรงซันเดย์ 100%:** ค่ายผู้ประสานถึง `reserve` → กันออกจาก workers/reviewers (ผู้ประสานยังทำต่อได้); ทุกค่ายรวมผู้ประสานหยุดที่ `stop` (5ชม./สัปดาห์/เดือน/100%); `monthly: null` ไม่ถือเป็น 0% และไม่ติดเกณฑ์เดือน
- [ ] **คงรุ่นหน้าเว็บเดิม:** มี tag `web-v1` ที่ `e39f48e`; `npm start` / `npm test` ยังทำงานได้ครบ

### B2. ความปลอดภัยของ Public Funnel, ระบบจับคู่มือถือ และ 4 โหมดระยะไกล
- [ ] **Loopback-Only เสมอ (`127.0.0.1`):** แอปฟัง `127.0.0.1` ในทุกโหมด ไม่ bind `0.0.0.0` และไม่สร้างกฎ Inbound Windows Firewall พอร์ต 3000
- [ ] **Zero Unauthenticated Endpoints บน Public Funnel:** เมื่อเข้าผ่าน proxy โดยไม่ล็อกอิน ไม่มี `/api/*` ใดใช้งานได้ (รวมถึง `/api/health` ต้องคืน `401`) ยกเว้นหน้าล็อกอิน, `GET /api/auth-state` (ข้อมูลขั้นต่ำ), `POST /api/login`, และ `POST /api/pairing/redeem`
- [ ] **Rate Limiting + Progressive Delay + Temporary Lockout:** บังคับใช้ครบทั้งบน `/api/login` และ `/api/pairing/redeem` พร้อม global remote bucket ที่ไม่ล็อก `loopback-direct` บนเครื่องคอมหลัก, streaming body limit (`16 KB`/`1 MB`), และ async `scrypt` semaphore max 2
- [ ] **Orca-style Phone Pairing Security & All-or-Nothing Password Change:** `POST /api/pairing/create` และ `DELETE /api/pairing/pending` บังคับ direct loopback (`403` ถ้าผ่าน proxy); รหัสจับคู่สุ่ม ≥120-bit ใช้ครั้งเดียวแบบ atomic หมดอายุ ~10 นาที เก็บเฉพาะ hash; QR ใช้ `#pair=<code>` และสร้างในเครื่อง (0 CDN); per-device pass สุ่ม 256-bit เก็บเฉพาะ SHA-256 hash ใน `devices.json`; เพิกถอนรายเครื่องมีผลทันที; `exportBackup()` ไม่รวม `devices.json`/`sessions.json`; `changePassword` (เมื่อติ๊ก `revokeDevices`) ทำงานแบบ all-or-nothing พร้อม rollback ที่แยก `try/catch` อิสระ (กู้คืน `devices.json` ล้มเหลวยังคงต้องกู้คืนรหัสผ่านเดิม), ไม่คืนชีพอุปกรณ์ที่ถูกเพิกถอนรายเครื่องแทรกระหว่างทาง, และคืน `ChangePasswordResult` พร้อมรหัสสาเหตุให้ W3 โดยตรง
- [ ] **Remote Access Mode Control & Strict Tailscale Status Verification:** สลับได้ครบทั้ง 4 โหมด (`tailscale-funnel` ค่าเริ่มต้น, `tailscale-serve`, `cloudflare-tunnel`, `off`) จากหน้าตั้งค่าโดยไม่แก้โปรแกรม; ปิดประตูเก่าและยืนยันการปิดก่อนเปิดประตูใหม่; **ห้ามนับผล `tailscale serve/funnel status --json` ที่ผิดรูป/ขาดฟิลด์/อ่านไม่ได้ว่าปิดแล้ว** (ต้องเป็น `unknown` + `unverifiedDoors` + ปฏิเสธ `off` และปฏิเสธเปิดประตูใหม่); แยก Funnel vs Serve ระดับ endpoint บน `ServeConfig` ชุดเดียวกันโดยไม่นับ 1 public listener เป็น 2 ประตู; **ห้าม Quick Tunnel (`trycloudflare.com`) เป็นทางหลัก**; Cloudflare ปิดไว้พร้อมคำแนะนำเมื่อยังไม่ตั้งค่า; การเปิด/ปิด/สลับโหมดบังคับ **direct loopback เท่านั้น (`403` ถ้าจากมือถือ/proxy)**; ไม่เปิด Funnel อัตโนมัติตอนติดตั้ง
- [ ] **การป้องกันเดิมครบถ้วน:** Trusted proxy check เชื่อ `X-Forwarded-Proto` เฉพาะจาก loopback socket; Cookie `Secure; HttpOnly; SameSite=Strict`; Loopback-only atomic `/api/setup`; Fail-closed `settings.json`; `validateAllowedReadPath` ห้าม UNC/device/symlink escape; `execFile` เท่านั้น; UI escape HTML ทุกค่า + 0 CDN; Minisign signing key นอก repo

### B3. คุณภาพโค้ดและ UX
- [ ] โค้ดแบ่ง 5 ชิ้นงานชัดเจน ไม่มีไฟล์ทับซ้อน; ข้อความ UI, Dialog เตือน Node, คำแนะนำ Tailscale/Cloudflare และ Error message เป็นภาษาไทยชัดเจน ไม่หลุด stack trace หรือ path ภายในเครื่อง
- [ ] `android/README.md` ครอบคลุมการจับคู่ด้วย QR/รหัส + รหัสผ่าน 30 วันสำรอง + ทั้ง 3 โหมด HTTPS (Funnel/Serve/Cloudflare Access) + APK updater + กุญแจเซ็นนอก GitHub
