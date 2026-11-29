# Orca Console — Setup, run, test, build

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md) · Security: [`security.md`](./security.md)

---

## 1. เครื่องมือที่ต้องติดตั้ง

| สิ่งที่ต้องมี | ใช้ทำอะไร | หมายเหตุ |
|---|---|---|
| **Node.js >= 22 LTS** | รัน server, build TypeScript, เทสต์ | `package.json` บังคับ `>=22`; รุ่น Windows ต้องติดตั้งด้วยตำแหน่งเริ่มต้น Program Files |
| npm | ติดตั้ง dependency และรัน script | มากับ Node |
| **Rust stable** | build Tauri | `src-tauri/Cargo.toml` ระบุ `rust-version = "1.77"`; ใช้รุ่นใหม่กว่าได้ |
| **Visual Studio 2022 Build Tools** | MSVC + Windows SDK สำหรับ Rust | เลือก workload “Desktop development with C++” |
| **WebView2 Runtime** | หน้าต่างโปรแกรม Windows | Windows 11 มีมาให้; Windows 10 ใช้ Evergreen Runtime |
| **Tauri CLI v2** | `cargo tauri ...` | `cargo install tauri-cli --version "^2"` |
| Tailscale (ไม่บังคับ) | โหมด `tailscale-funnel` / `tailscale-serve` | ต้องล็อกอิน + เปิด MagicDNS/HTTPS + Funnel ACL |
| cloudflared (ไม่บังคับ) | โหมด `cloudflare-tunnel` | ต้องมีโดเมนส่วนตัว, Named Tunnel, Protect with Access สำหรับ audience ของแอป และ HTTPS ที่ edge |

ติดตั้ง dependency ของ repo ด้วย `npm install` (ไม่มี dependency runtime นอกจาก Node stdlib;
`devDependencies` มี TypeScript กับ `@types/node`)

## 2. รันเว็บ (จากซอร์ส)

```sh
npm install
npm start
npm run reset-password    # รีเซ็ตรหัสผ่านบนคอมหลักแบบออฟไลน์ (ต้องปิดเซิร์ฟเวอร์ก่อน; ยืนยันพิมพ์ RESET; ดู --help)
```

- `npm start` = `npm run build` (tsc → `dist/`) แล้ว `node dist/server.js`
- เปิด `http://127.0.0.1:3000`
- เปลี่ยนพอร์ตด้วย env `PORT` (เช่น PowerShell: `$env:PORT = '34123'`)
- เปลี่ยน data dir ด้วย env `DATA_DIR` หรือ `ORCA_CONSOLE_DATA_DIR` (ทั้ง `npm start` และ `npm run reset-password` ใช้ลำดับเดียวกัน: `DATA_DIR` → `ORCA_CONSOLE_DATA_DIR` → `./data`)
- **หมายเหตุ:** entry นี้ใช้ `PORT` (default 3000) โดยตรง ไม่ได้อ่าน `settings.server.port`;
  ค่าใน settings มีผลกับโหมดเดสก์ท็อปที่ Tauri อ่านไป spawn; และก่อนรัน `npm run reset-password`
  ต้องหยุดเซิร์ฟเวอร์ก่อน (หากเซิร์ฟเวอร์ยังทำงานอยู่ CLI จะปฏิเสธด้วย exit code `6` เพื่อกัน race ข้ามโปรเซส)

ครั้งแรกที่เปิด จะเห็นหน้า setup เฉพาะเมื่อเข้าแบบ direct loopback; ตั้งรหัสผ่าน 8–128 ตัวอักษร
จากนั้นเข้าได้ด้วยรหัสผ่านหรือจับคู่มือถือ

ทดสอบ smoke แบบไม่แตะข้อมูลจริง (PowerShell):

```powershell
$env:DATA_DIR = Join-Path $env:TEMP 'orca-console-smoke'
$env:PORT = '34123'
npm start
# อีกหน้าต่าง:
Invoke-WebRequest http://127.0.0.1:34123/api/health -UseBasicParsing
```

ผลที่คาด: `200` และ JSON `{"ok":true,"version":"2.0.0","mode":"off","port":34123,"bindHost":"127.0.0.1"}`

## 3. รันโปรแกรม Windows (Tauri)

```sh
npm install
npm run build        # ให้มี dist/server.js จริงก่อนเปิด dev
npm run tauri:dev
```

- ต้องมี Rust + VS Build Tools + Tauri CLI + WebView2
- `tauri:dev` เรียก `cargo tauri dev`; ครั้งแรกหรือหลังแก้ `src/` ให้รัน `npm run build` ก่อน
  เพื่อให้มี `dist/server.js` จริง (โหมด dev ไม่ได้รัน `beforeBuildCommand`)
- data dir เริ่มต้น: `%USERPROFILE%\.orca\console-data`
- ถ้าไม่พบ Node 22+ ในตำแหน่งมาตรฐาน Windows หรือไฟล์ backend ไม่ครบ จะมี Dialog ภาษาไทย
  แจ้งวิธีแก้แล้วปิดโปรแกรม. รุ่นติดตั้งหา backend ใน bundle ส่วน dev ใช้ checkout ตอน compile.
- ถ้าพอร์ตไม่ว่าง จะขึ้น Dialog “เริ่มเซิร์ฟเวอร์ไม่สำเร็จ” (ไม่ไปเกาะเซิร์ฟเวอร์ของโปรเซสอื่น)

## 4. ทดสอบ

```sh
npm test
```

เทสต์นี้จะ build ก่อน แล้วรัน `node --test` กับ 4 ไฟล์:
`dist/app.test.js`, `dist/store.test.js`, `dist/adapters/adapters.test.js`, `dist/server-v2.test.js`
(ณ เวอร์ชัน 2.0.0 มี 203 เทสต์)

```sh
cd src-tauri
cargo test
```

เทสต์ Rust อยู่ใน `lib.rs`, `server_manager.rs` และ `tray.rs` (ณ เวอร์ชัน 2.0.0 มี 32 เทสต์).
เทสต์ที่ spawn Node จะข้ามถ้าเครื่องไม่มี Node ที่ตำแหน่งที่เทสต์ตรวจ.

คำสั่งเสริม:

```sh
npm run build      # แค่ compile TypeScript
npm test           # build + unit/integration ทั้งหมด
```

เทสต์ถูกออกแบบให้ inject `CliRunner`, นาฬิกา และ `delay` ได้ จึงไม่ spawn Tailscale/Cloudflare จริง
และไม่ต้องรอเวลาจริง

## 5. Build

```sh
npm run tauri:build:unsigned   # build ท้องถิ่น ไม่ต้องมี signing key
npm run tauri:build            # release build เปิด updater artifacts (ต้องมี key)
```

- ทั้งสองคำสั่งรัน `npm run build` ก่อน แล้วเรียก `scripts/tauri-build.mjs`
- script ใส่ `--remap-path-prefix=<home>=/build` เพื่อไม่ให้ path ผู้ใช้ติดไปในไบนารี
- `tauri:build` จะหยุดทันทีถ้าไม่ได้ตั้ง `TAURI_SIGNING_PRIVATE_KEY`
- `beforeBuildCommand` ลบ `*.test.js` ออกจาก `dist/` และล้าง staging เก่า
- ไฟล์ที่ bundle: `../dist/` → `server/dist/`, `../public/` → `server/public/`, `../package.json` → `server/package.json`
  และ `../THIRD_PARTY_NOTICES.txt` → `THIRD_PARTY_NOTICES.txt`
- ผลลัพธ์ (unsigned หรือ signed): `src-tauri/target/release/bundle/nsis/`
  (ตัวติดตั้ง `.exe`; signed build มี `…-setup.exe.sig` เพิ่ม; ไม่มี `.nsis.zip`)

## 6. แก้ปัญหาที่พบบ่อย

| อาการ | สาเหตุ/ทางแก้ |
|---|---|
| เปิดหน้าแล้วขึ้น `503` / “settings เสียหาย” | `settings.json` parse ไม่ได้หรือ credential คู่ไม่ครบ; กู้จาก `backups/pre-v2-*` หรือแก้ไฟล์ด้วยมือ (อย่าลบแล้วปล่อยให้ว่างเพราะจะกลายเป็นยังไม่ตั้งรหัส) |
| มือถือกดสร้างรหัสจับคู่/สลับโหมดไม่ได้ | เป็น PC-only ตามดีไซน์; ต้องทำบนคอมหลัก |
| `429` | ติด rate limit/lockout; รอตาม `Retry-After` (สูงสุด 15 นาที หรือ bucket รวม 10 นาที) |
| เดสก์ท็อปขึ้น “เริ่มเซิร์ฟเวอร์ไม่สำเร็จ” | พอร์ตถูกใช้อยู่ (เช่น `npm start` ค้าง/`node.exe` เก่า) หรือ health ของโปรเซสอื่น; ปิดโปรเซสที่ยึดพอร์ต |
| ลืมรหัสผ่าน | ทำได้เฉพาะบนเครื่องคอมหลัก: รุ่น Windows คลิกขวา System Tray → **“รีเซ็ตรหัสผ่าน…”** แล้วกดยืนยัน (แอปจะหยุดและรีสตาร์ตเซิร์ฟเวอร์บนพอร์ตเดิมให้อัตโนมัติ); รุ่น Web ให้หยุดเซิร์ฟเวอร์ก่อนแล้วรัน `npm run reset-password` พิมพ์ `RESET` (หากเซิร์ฟเวอร์ยังเปิดอยู่จะออกด้วย exit `6`; ล้างเซสชันรหัสผ่านและรหัสจับคู่ที่ค้างอยู่ทั้งหมด คงมือถือที่จับคู่ไว้; อย่าแก้ `settings.json` ด้วยมือ) |
| ขึ้น Dialog “ต้องติดตั้ง Node.js 22” | ติดตั้ง Node.js 22 LTS 64-bit ด้วยตำแหน่งเริ่มต้นใน Program Files จาก nodejs.org (Node ที่ลงผ่าน nvm/fnm/Volta/scoop หรือโฟลเดอร์อื่นจะไม่ถูกค้นพบ — ดู [`known-issues.md`](./known-issues.md) §8) |
| ขึ้น Dialog “ไม่พบไฟล์เซิร์ฟเวอร์” | รุ่นติดตั้งให้ติดตั้งใหม่จาก GitHub Releases ส่วน dev ให้รัน `npm run build` |
| Cloudflare เปิดไม่ได้ | ตรวจ Named Tunnel, Host ของโดเมน, Protect with Access ใน connector และ HTTPS ที่ edge |
| Tailscale เปิดไม่ได้ | ยังไม่ล็อกอิน/ไม่เปิด MagicDNS/HTTPS/Funnel ACL; ดู `setupSteps` ในสถานะ |
| อัปเดตไม่ทำงาน | ตรวจ `latest.json`, signature, URL และ public key id ใน `tauri.conf.json` |
| ข้อมูลไม่อยู่ที่ที่คิด | ตรวจ `DATA_DIR`/`ORCA_CONSOLE_DATA_DIR` และโหมด (web ใช้ `./data`, desktop ใช้ `%USERPROFILE%\.orca\console-data`) |

การเซ็นและปล่อย release อยู่ใน [`release.md`](./release.md)
