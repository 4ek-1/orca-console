# Orca Console

Orca Console คือหน้าจัดการทีมเอเจนต์ (profiles, แผนก, ค่าย/โมเดล, โควตา และ Auto-pick) ที่รันบนคอมของผู้ใช้เอง
มีทั้งหน้าเว็บและโปรแกรม Windows (Tauri) พร้อมระบบจับคู่มือถือและช่องทางเข้าถึงระยะไกล 4 โหมด
โดยข้อมูลทั้งหมดเก็บไว้ในเครื่อง ไม่มีเซิร์ฟเวอร์ภายนอก

> **คำเตือนสำคัญเกี่ยวกับรุ่น v1 (`web-v1`):** รุ่นเดิม `web-v1` ผูกพอร์ต `0.0.0.0` ผ่าน HTTP เปล่าและ **ยกเลิกการใช้งานแล้ว (Deprecated)** — **ห้ามเปิดใช้งาน `web-v1` ออกสู่เครือข่าย LAN หรืออินเทอร์เน็ตเด็ดขาด** ให้ใช้รุ่น v2.0.0 ขึ้นไปเท่านั้น (ดูประกาศใน [docs/release/web-v1-deprecation.md](docs/release/web-v1-deprecation.md))

## เอกสารสำหรับผู้พัฒนาต่อ

- [docs/HANDBOOK.md](docs/HANDBOOK.md) — ดัชนีคู่มือระบบจริง (แยกหัวข้อใน [docs/handbook/](docs/handbook/): architecture, security, setup-run-test-build, release, changing-features, known-issues)
- [.agents/skills/orca-console/SKILL.md](.agents/skills/orca-console/SKILL.md) — AI skill สำหรับทำงานใน repo นี้
- [AGENTS.md](AGENTS.md) — กติกาบังคับ: ทุกการแก้โค้ดต้องอัปเดตหัวข้อใน `docs/handbook/` + ดัชนี และ skill เมื่อข้อมูลเดิมผิด

## สิ่งที่ต้องมี

- **Node.js >= 22 LTS** ดาวน์โหลดจาก <https://nodejs.org/>
- Windows 10/11 สำหรับโปรแกรมเดสก์ท็อป (ต้องมี Rust + Tauri CLI เฉพาะตอนพัฒนา/สร้างตัวติดตั้ง)
- ไม่ต้องติดตั้งอะไรเพิ่มสำหรับหน้าเว็บ

## รันหน้าเว็บ (Web)

```sh
npm install
npm start
```

เปิด <http://127.0.0.1:3000> บนคอมเครื่องเดียวกัน เซิร์ฟเวอร์ฟังเฉพาะ `127.0.0.1` เสมอ
(ไม่ bind `0.0.0.0` และไม่เปิดพอร์ตออก LAN โดยตรง) การเข้าถึงจากมือถือให้ใช้ช่องทางระยะไกลด้านล่าง

รันเทสต์ทั้งหมด (app, store, adapters, server-v2):

```sh
npm test
# หรือ
npm run test:all
```

## รันโปรแกรม Windows (Tauri)

```sh
npm install
npm run build                # ครั้งแรก/หลังแก้ src/ เพื่อให้มี dist/server.js
npm run tauri:dev            # โหมดพัฒนา
npm run tauri:build:unsigned # build ท้องถิ่น (ไม่สร้าง updater artifacts และไม่ต้องมี signing key)
npm run tauri:build          # release build (เปิด updater artifacts; ต้องมี signing key)
```

สคริปต์ `tauri:build` ตั้ง `RUSTFLAGS=--remap-path-prefix=<USERPROFILE>=/build` ให้อัตโนมัติ
เพื่อไม่ให้ path ของเจ้าของติดไปในไบนารี และจะไม่ทำงานถ้าไม่ได้ตั้ง `TAURI_SIGNING_PRIVATE_KEY`

โปรแกรม Windows ใช้ Node.js 22 ขึ้นไปจากตำแหน่งติดตั้งเริ่มต้นใน Program Files.
หากไม่พบ Node หรือไฟล์เซิร์ฟเวอร์ในชุดติดตั้งไม่ครบ จะมี Dialog ภาษาไทยแจ้งวิธีแก้.
ชุดติดตั้งรวม [ประกาศลิขสิทธิ์ Project Nayuki](THIRD_PARTY_NOTICES.txt) สำหรับตัวสร้าง QR Code.

ข้อมูลของโปรแกรม Windows อยู่ที่ `%USERPROFILE%\.orca\console-data\` และจะไม่ถูกลบเมื่ออัปเดต
ส่วนโฟลเดอร์ `data/` ใช้เมื่อรันจากซอร์สในโหมด Web

## ช่องทางเข้าถึงระยะไกล 4 โหมด

เลือกได้จากหน้า **การตั้งค่า** บนคอมหลักเท่านั้น (มือถือดูสถานะได้แต่เปลี่ยนโหมดไม่ได้):

1. **Tailscale Funnel (ค่าเริ่มต้นที่แนะนำ)** — เปิดลิงก์ HTTPS สาธารณะผ่าน Tailscale โดยไม่ต้องติดตั้ง VPN บนมือถือ
2. **Tailscale Serve (ส่วนตัว)** — เปิดเฉพาะใน tailnet ของเจ้าของ ต้องล็อกอิน Tailscale ก่อนเข้าถึง
3. **Cloudflare Tunnel (Named Tunnel + Access)** — ใช้โดเมนส่วนตัว เปิด Protect with Access ใน connector ให้ตรวจ
   audience ของ Access app และบังคับ HTTPS ที่ edge. ส่ง Host ของโดเมนเดิมถึง Orca Console.
   [Cloudflare origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/#access)
4. **ปิด (เฉพาะคอมหลัก)** — ปิดประตูระยะไกลและปฏิเสธคำขอผ่าน proxy

แอปจะปิดประตูเดิมและยืนยันว่าปิดจริงก่อนเปิดประตูใหม่เสมอ หากตรวจสถานะประตูไม่ได้จะไม่รายงานว่าปิดแล้ว
และไม่เปิดประตูใหม่

## จับคู่มือถือ (Phone Pairing)

1. บนคอมหลัก เปิด **การตั้งค่า → จับคู่มือถือ** แล้วสแกน QR หรือคัดลอกรหัสจับคู่
2. รหัสมีอายุ 10 นาที ใช้ได้ครั้งเดียว และเก็บเฉพาะ hash บนเครื่อง
3. มือถือที่จับคู่จะได้ per-device pass (เก็บเฉพาะ SHA-256 hash ใน `devices.json`). การออกจากระบบเพิกถอน pass ทันที.
4. คอมหลักเพิกถอนอุปกรณ์รายเครื่องหรือทั้งหมดได้. มือถือที่ใช้ per-device pass เพิกถอนเครื่องของตนเองได้.
5. ใช้รหัสผ่านสำรองพร้อมตัวเลือก "จำ 30 วัน" ได้เช่นกัน

เมื่อเปลี่ยนรหัสผ่านพร้อมตัวเลือก "ออกจากระบบทุกเครื่องที่จับคู่ไว้ด้วย" การเปลี่ยนแปลงจะเป็นแบบ
all-or-nothing: ถ้าขั้นใดล้มเหลว ระบบจะกู้รหัสผ่านเดิมและรายการอุปกรณ์ที่ยังไม่ถูกเพิกถอนคืน
ตัวเลือกนี้ยังออกจากระบบทุกเครื่อง**รวมเครื่องที่กำลังใช้งานอยู่** และนำกลับไปที่หน้าเข้าสู่ระบบ
โดยไม่มีการออกเซสชันใหม่และไม่ส่ง token คืนใน response

## ความปลอดภัยและข้อมูล

- เซิร์ฟเวอร์ฟังเฉพาะ `127.0.0.1`; endpoint ทั้งหมดต้องล็อกอิน ยกเว้นหน้าล็อกอิน,
  `GET /api/auth-state`, `POST /api/login` และ `POST /api/pairing/redeem`
- ตัวเลือก **“ต้องใช้รหัสผ่านเมื่อเปิดบนเครื่องคอมหลัก”** เปิดเป็นค่าเริ่มต้น (`ON`) — เจ้าของเลือกปิดได้เฉพาะบนคอมหลักเมื่อมีรหัสผ่านอยู่แล้วและยืนยันรหัสผ่านปัจจุบัน (ส่วนมือถือและช่องทางระยะไกลบังคับยืนยันตัวตนเสมอ และ Gate 0–3 ยังทำงานครบ 100%)
- **รีเซ็ตรหัสผ่านบนเครื่องคอมหลักเท่านั้น:** ไม่มี HTTP endpoint หรือคำสั่งจากหน้าเว็บสำหรับรีเซ็ตรหัสผ่าน ทำได้เฉพาะผ่านเมนู System Tray **“รีเซ็ตรหัสผ่าน…”** (รุ่น Windows — หยุดและรีสตาร์ตเซิร์ฟเวอร์บนพอร์ตเดิมให้อัตโนมัติ) หรือคำสั่ง `npm run reset-password` ใน Terminal (รุ่น Web — ต้องหยุดเซิร์ฟเวอร์ก่อนรัน มิฉะนั้นจะออกด้วย exit code `6`) — การรีเซ็ตจะยืนยันล้างเซสชันรหัสผ่านและรหัสจับคู่ที่ค้างอยู่ทั้งหมด คืนค่าบังคับรหัสผ่านบนคอมหลัก และ **คงอุปกรณ์มือถือที่จับคู่ไว้ตามเดิม** (หากเกิดข้อผิดพลาดระหว่างเขียนไฟล์จะย้อนกลับและรายงานผลตามจริง)
- `/api/setup`, `/api/auth/pc-policy`, การสร้างรหัสจับคู่ และการสลับโหมดระยะไกล ใช้ได้เฉพาะ direct loopback บนคอมหลัก
- มี rate limiting, progressive delay และ temporary lockout ทั้งบนล็อกอิน, แลกรหัสจับคู่, เปลี่ยนรหัสผ่าน และการปิดรหัสผ่านบนคอมหลัก
- Cookie เป็น `HttpOnly; SameSite=Strict` และเป็น `Secure` เมื่อเข้าผ่าน HTTPS
- อ่านไฟล์ภายนอกได้เฉพาะ path ที่อนุญาต (ปฏิเสธ UNC, device path และ symlink escape)

ข้อมูลผู้ใช้:

- Web จากซอร์ส: `data/` (ไม่ถูกติดตามด้วย Git)
- โปรแกรม Windows: `%USERPROFILE%\.orca\console-data\`
- ไฟล์สำคัญ: `settings.json`, `profiles/`, `active-profile.json`, `sessions.json`, `devices.json`, `security-audit.jsonl`

ไฟล์สำรองตัด `sessions.json`, `devices.json` และ `security-audit.jsonl` ออก. การนำเข้าไฟล์สำรองคงรหัสผ่าน โหมดประตูระยะไกล และนโยบายรหัสผ่านบนคอมหลักของเครื่องนี้ไว้เสมอ. เส้นทางแหล่งข้อมูลแสดงและแก้ไขได้บนคอมหลัก
และจะถูกตัดออกจาก state และไฟล์สำรองที่เปิดจากระยะไกล.

## Owner: signing a release

ทำใน PowerShell ที่ repo root และเก็บ private key **นอก repo** เสมอ:

1. `$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key"`
2. `$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '<passphrase>'`
3. `$env:RUSTFLAGS = "--remap-path-prefix=$env:USERPROFILE=/build"` (ถ้ารันผ่าน `npm run tauri:build` สคริปต์ตั้งค่านี้ให้แล้ว)
4. `npm run build`
5. `cargo tauri build` (หรือ `npm run tauri:build` ซึ่งเปิด `createUpdaterArtifacts`)
6. ไฟล์ผลลัพธ์อยู่ใน `src-tauri/target/release/bundle/nsis/`: `Orca Console_<version>_x64-setup.exe` และ `Orca Console_<version>_x64-setup.exe.sig`
   (Tauri v2 เซ็นไฟล์ `.exe` โดยตรง จึง **ไม่มี** `.nsis.zip`) — อย่าแก้/ย้ายไฟล์ต้นฉบับ ให้ **คัดลอก** ไปโฟลเดอร์ staging นอก repo
7. **ชื่อ asset:** GitHub เปลี่ยนช่องว่างในชื่อไฟล์ที่อัปโหลดเป็นจุด (`Orca Console_…` → `Orca.Console_…`) ดังนั้นให้ตั้งชื่อสำเนาแบบไม่มีช่องว่าง
   `Orca-Console_<version>_x64-setup.exe` และ `Orca-Console_<version>_x64-setup.exe.sig` แล้วตรวจ SHA-256 ของสำเนาให้ตรงกับต้นฉบับ
   (`gh release upload "<file>#<label>"` เปลี่ยนแค่ป้ายแสดงผล ไม่เปลี่ยนชื่อ asset จึงไม่ใช้วิธีนั้น)
8. สร้าง `latest.json` ใน staging ในรูปแบบ (แอปอ่านรูปแบบ static manifest ของ Tauri v2 และหา key `windows-x86_64`):
   `{ "version": "<version>", "notes": "<notes>", "pub_date": "<ISO-8601 UTC>", "platforms": { "windows-x86_64": { "signature": "<เนื้อหาในไฟล์ .sig>", "url": "https://github.com/<owner>/<repo>/releases/download/v<version>/Orca-Console_<version>_x64-setup.exe" } } }`
   - `signature` คือ **เนื้อหา** ของไฟล์ `.sig` (ข้อความ base64 ไม่ใช่ URL และไม่ใช่ path)
   - `url` ชี้ไปที่ asset `…-setup.exe` โดยตรง
9. **รันจากโฟลเดอร์ staging** (นอก checkout เช่น `C:\Users\<you>\orca\release\orca-console-<version>`) เพราะใช้ชื่อไฟล์เปล่า:
   `gh release create v<version> -R 4ek-1/orca-console Orca-Console_<version>_x64-setup.exe Orca-Console_<version>_x64-setup.exe.sig latest.json`
   — อัปโหลด 3 ไฟล์นี้เข้า Release `v<version>` (แอปตรวจ endpoint `https://github.com/4ek-1/orca-console/releases/latest/download/latest.json` ตาม `tauri.conf.json`)
10. ทดสอบ H5-5 (อัปเดตจากรุ่นที่เซ็นแล้วไปรุ่นที่เซ็นแล้วต้องไม่ลบ `console-data` และไฟล์ที่ถูกดัดแปลงหรือลายเซ็นผิดต้องถูกปฏิเสธ)
    ต้องมีรุ่นใหม่กว่าให้อัปเดต จึง **ยังทดสอบไม่ได้จนกว่าจะมี 2.0.1** — ทำตอน release ถัดไป
    สำหรับ 2.0.0 เจ้าของตรวจเพียงว่า “Check for updates” แสดงว่าเป็นรุ่นล่าสุดแล้ว

build ท้องถิ่นที่ไม่ต้องใช้ key ใช้ `npm run tauri:build:unsigned` (ตั้ง `createUpdaterArtifacts: false`)

> **ตรวจก่อนปล่อยทุกครั้ง:** เจ้าของต้องตรวจว่า public key id ของ updater ใน `src-tauri/tauri.conf.json`
> ตรงกับไฟล์ `.pub` ของ keypair ที่ใช้เซ็นจริง

## License

MIT — ดู [LICENSE](./LICENSE)
