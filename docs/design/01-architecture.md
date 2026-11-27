# 1. โครงสร้างระบบ (Architecture, Security, Folders, Data Schemas & Integrations)

## 1.1 ภาพรวมสถาปัตยกรรม (System Architecture)

Orca Console รุ่น Windows ใช้สถาปัตยกรรม **Desktop Shell (Tauri v2) ห่อ Local Web/API Server (Node.js + TypeScript)** เดิม เพื่อรักษาความเข้ากันได้กับรุ่นหน้าเว็บ (`web-v1`) และรองรับการเข้าถึงพร้อมกันจากหลายอุปกรณ์ (หน้าต่างบน Windows, มือถือ/แท็บเล็ตทั้งใน Wi-Fi บ้านและนอกบ้านผ่าน Tailscale HTTPS, และแอป Android ในเฟสถัดไป) โดยใช้แหล่งข้อมูลเดียวคือโฟลเดอร์ข้อมูลถาวร `%USERPROFILE%\.orca\console-data\`

```text
                        ┌──────────────────────────────────────────────────────┐
                        │             เครื่องคอม Windows ของเจ้าของ              │
                        │                                                      │
  ┌───────────────────┐ │  ┌────────────────────────────────────────────────┐  │
  │  System Tray Icon │◄┼──┤        Tauri v2 Desktop Shell (Rust)           │  │
  │  Autostart / Menu │ │  │  • WebView2 แสดง UI จาก http://127.0.0.1:3000  │  │
  └───────────────────┘ │  │  • ตรวจ Node.js >= 22 (ไม่พบแสดงข้อความไทย)     │  │
                        │  │  • คุมวงจรชีวิต Node Backend (เปิด/ปิด/รีสตาร์ท)  │  │
                        │  │  • Auto-updater (GitHub Releases + Minisign)   │  │
                        │  └───────────────────────┬────────────────────────┘  │
                        │                          │ spawn / healthcheck       │
                        │                          ▼                           │
                        │  ┌────────────────────────────────────────────────┐  │
                        │  │   Orca Console Backend (Node.js + TypeScript)  │  │
                        │  │   • HTTP Server ฟังเฉพาะ 127.0.0.1:3000 (ค่าเริ่ม)│  │
                        │  │   • เสิร์ฟ Static UI (public/) + REST API       │  │
                        │  │   • Auth (async scrypt + Persistent 7d / 30d)  │  │
                        │  │   • Loopback-only Atomic Setup + Fail-closed   │  │
                        │  │   • Policy / Warnings / Auto-pick Engine       │  │
                        │  └──────┬───────────────────┬─────────────────────┘  │
                        │         │ Read/Write        │ Read-only (Allowed     │
                        │         ▼                   │ Roots เท่านั้น ห้าม UNC)│
                        │  ┌──────────────┐   ┌───────▼──────────────────────┐ │
                        │  │ console-data │   │ แหล่งข้อมูลภายนอก (อ่านอย่างเดียว) │ │
                        │  │ (%USERPROFILE│   │ • %USERPROFILE%\.orca\bots\  │ │
                        │  │  \.orca\...) │   │   sunday\data\departments.json│ │
                        │  │ • settings   │   │ • sunday\data\thresholds.json│ │
                        │  │ • profiles/  │   │ • sunday\data\readings\latest│ │
                        │  │ • active-    │   │ • CLI: orca bot list --json  │ │
                        │  │   profile    │   │ • CLI: orca account list     │ │
                        │  │ • depts-cfg  │   └──────────────────────────────┘ │
                        │  │ • sessions   │                                    │
                        │  └──────┬───────┘                                    │
                        │         │            ┌─────────────────────────────┐ │
                        │         │            │ tailscale serve (HTTPS TLS) │ │
                        │         │            │ ชี้มาที่ http://127.0.0.1:3000│ │
                        │         │            └──────────────▲──────────────┘ │
                        └─────────┼───────────────────────────┼────────────────┘
                                  │ อ่านตรง (JSON)             │ WireGuard + HTTPS
                                  ▼                           │
                     ┌──────────────────────────┐             │
                     │ บอทใน Orca (Friday,      │             │
                     │ หัวหน้าแผนก, Sunday)     │             │
                     └──────────────────────────┘             │
                                                              │
        การเข้าถึงทุกช่องทาง (ขณะคอมเปิด — ไม่มี HTTP เปล่าออก LAN):
        ├─ หน้าต่างบนคอม:              WebView2 -> http://127.0.0.1:3000 (loopback)
        ├─ มือถือใน Wi-Fi บ้าน:        https://<machine>.<tailnet>.ts.net
        │                              (ผ่าน Tailscale — วิ่งตรงในวง LAN เอง + เข้ารหัส HTTPS)
        └─ มือถือนอกบ้าน / แอป Android: https://<machine>.<tailnet>.ts.net (URL เดียวกัน)
```

### หลักการทำงานสำคัญของสถาปัตยกรรมนี้
1. **Single Source of Truth:** ทั้งหน้าต่าง Windows (WebView2), เบราว์เซอร์มือถือ, และแอป Android เรียกใช้ UI และ API จาก Node.js Backend ตัวเดียวกัน จึงไม่มีการเขียน logic ซ้ำสองภาษา (Rust vs TypeScript)
2. **รันเบื้องหลัง (Background & Tray):** เมื่อกดปุ่มกากบาท (`X`) ปิดหน้าต่าง โปรแกรมจะ **ซ่อนหน้าต่างลง System Tray** แทนการปิดโปรแกรม เพื่อให้ Backend ยังทำงานต่อสำหรับมือถือและบอท จะปิดโปรแกรมจริงเมื่อเลือก **"ออกจากโปรแกรม"** จากเมนู Tray เท่านั้น
3. **เปิดเองตอนเปิดเครื่อง (Autostart):** ใช้ `tauri-plugin-autostart` (เขียนค่าใน Windows Registry `HKCU\...\Run`) พร้อม argument `--minimized` เพื่อเปิดทำงานเงียบๆ ที่ System Tray โดยไม่เด้งหน้าต่างบังหน้าจอตอนเปิดคอม
4. **ใช้ Node.js บนเครื่องพร้อมแจ้งเตือนชัดเจน:** Tauri เรียก `node.exe` ที่ติดตั้งบนเครื่อง (ขั้นต่ำ **Node.js 22 LTS** ขึ้นไป) หากไม่พบ Node หรือเวอร์ชันต่ำกว่าเกณฑ์ โปรแกรมจะแสดง **หน้าต่างแจ้งเตือนภาษาไทยพร้อมลิงก์ติดตั้ง (`https://nodejs.org/`)** และ **ห้ามปิดตัวเองเงียบๆ**
5. **รุ่นหน้าเว็บเดิมยังใช้ได้:** รัน `npm start` (หรือ `node dist/server.js`) ได้ตามปกติโดยไม่ต้องเปิด Tauri (และค่าเริ่มต้นฟัง `127.0.0.1:3000` เช่นเดียวกันเพื่อความปลอดภัย)

---

## 1.1.1 สถาปัตยกรรมความปลอดภัย (Security Architecture — จากผลตรวจก่อนเปิด Public)

มาตรการต่อไปนี้เป็นข้อบังคับในแบบและต้องทดสอบผ่านทั้งฝ่ายลงมือและฝ่ายพิจารณา:

1. **ฟังเฉพาะ Loopback (`127.0.0.1`) + HTTPS ทุกการเชื่อมต่อจากภายนอก:**
   - ค่าเริ่มต้น `HOST` / `server.bindHost` คือ **`127.0.0.1`** เท่านั้น ห้าม bind `0.0.0.0` เป็นค่าเริ่มต้น และไม่ต้องเปิดพอร์ต 3000 ขาเข้าใน Windows Firewall
   - การเข้าจากมือถือทั้งใน **Wi-Fi บ้าน** และ **นอกบ้าน** ใช้ URL เดียวผ่าน **`tailscale serve`** (`https://<machine>.<tailnet>.ts.net`) ซึ่งห่อ HTTPS TLS ให้บนเครื่องแล้วส่งต่อเข้า `http://127.0.0.1:3000` (ตอนอยู่ Wi-Fi บ้าน Tailscale จะเชื่อมตรงแบบ peer-to-peer ในวง LAN ให้เอง จึงเร็วเท่า LAN เดิมแต่ไม่วิ่ง HTTP เปล่า)
   - Cookie `orca_session` ตั้ง **`HttpOnly; SameSite=Strict; Path=/`** เสมอ และตั้ง **`Secure`** เมื่อรับส่งผ่าน HTTPS โดยเซิร์ฟเวอร์จะเชื่อ header `X-Forwarded-Proto: https` **เฉพาะเมื่อ TCP socket ต้นทางเป็น loopback (`127.0.0.1` / `::1` / `::ffff:127.0.0.1`) เท่านั้น** เพื่อกันการปลอม header จากเครื่องอื่น
2. **การตั้งรหัสผ่านครั้งแรก (First-time Setup) และ Fail-closed:**
   - `POST /api/setup` อนุญาตเฉพาะคำขอที่มาจาก **loopback โดยตรงบนเครื่องคอมหลัก** และ **ไม่มี proxy headers** (`X-Forwarded-For`, `X-Forwarded-Proto`, `Forwarded`, `Tailscale-User-Login`) หากมาจากมือถือหรือผ่าน Tailscale ให้ปฏิเสธด้วย `403 Forbidden`
   - ขั้นตอนตั้งรหัสครั้งแรกต้องทำงานแบบ **Atomic** (ใช้ mutex ในโปรเซส + exclusive lock file `wx` + atomic write) เพื่อกันคำขอพร้อมกัน 2 ตัวผ่านเงื่อนไขสร้างรหัสซ้ำ (คำขอที่มาทีหลังต้องได้ `409 Conflict`)
   - **Fail-closed:** หากไฟล์ `settings.json` มีอยู่แล้วแต่เปิดอ่านไม่ได้หรือ JSON เสียหาย ระบบ **ห้าม** ถอยกลับไปเป็นสภาพไม่มีรหัส (`needsSetup: true`) และห้ามเขียนทับไฟล์เดิม ให้คืนสถานะ `settingsError: true` (และตอบ `503` ที่ `/api/setup` และ `/api/login`) พร้อมข้อความไทยให้เจ้าของกู้คืนจาก `backups/` บนเครื่อง
3. **จำกัดขอบเขตการอ่านไฟล์ตาม Path (ห้าม UNC / Device Path / Symlink Escape):**
   - ทุก path ไฟล์ JSON ภายนอกที่ตั้งใน `settings.json` (`optionsPath`, `sundayThresholdsPath`, `sundayLatestReadingPath`) ต้องผ่านตัวตรวจ `validateAllowedReadPath(p, allowedRoots)` ทั้งตอนบันทึก (`POST /api/settings`) และตอนอ่านไฟล์จริง
   - **ปฏิเสธก่อนเรียก filesystem:** path ว่าง, null byte (`\0`), **UNC path** (`\\server\share`, `//server/share` — เพื่อกัน Windows เปิดการเชื่อมต่อ SMB ออกนอกเครื่อง), **Windows device/extended path** (`\\?\...`, `\\.\...`), และไฟล์ที่ไม่ใช่นามสกุล `.json`
   - **ตรวจ Canonical Path (`fs.realpathSync`):** ไฟล์จริง (หลังคลี่ symlink/junction/reparse point) ต้องอยู่ภายในโฟลเดอร์ที่อนุญาตเท่านั้น ค่าเริ่มต้นคือ `%USERPROFILE%\.orca\` และ `<DATA_DIR>` (ปรับเพิ่มได้เฉพาะผ่านตัวแปรสภาพแวดล้อม `ORCA_CONSOLE_ALLOWED_READ_ROOTS`)
   - การส่งข้อมูลจาก `departments.json` กลับไปให้ UI ต้องกรองเฉพาะฟิลด์ตาม schema ที่ UI ต้องใช้ (`optionsByProvider`, `departments`) ไม่โยน JSON ดิบทั้งก้อนโดยไม่ตรวจ และ static server ของ `public/` ใช้ `realpathSync` ตรวจขอบเขตเช่นเดียวกัน
4. **ป้องกันการใช้หน่วยความจำและ CPU เกินขอบเขตก่อนล็อกอิน:**
   - อ่าน request body แบบ streaming พร้อมตัดการเชื่อมต่อทันทีที่จำนวนไบต์เกินกำหนด (`16 KB` สำหรับ `/api/login` และ `/api/setup`, `1 MB` สำหรับ endpoint ข้อมูล/สำรองข้อมูล) → ตอบ `413 Payload Too Large`
   - จำกัดความยาวรหัสผ่าน `8..128` ตัวอักษร (ตรวจก่อน hash)
   - ตรวจ rate limit ราย IP (ผิด 5 ครั้ง ล็อก 1 นาที) **ก่อน** เรียก `scrypt`
   - เปลี่ยนจาก `scryptSync` เป็น **`crypto.scrypt` แบบ async** และจำกัดจำนวนงาน hash พร้อมกันด้วย semaphore (สูงสุด **2 งานพร้อมกัน**; เกินกว่านั้นตอบ `429 Too Many Requests` ทันที) เพื่อไม่ให้ event loop ค้าง
5. **ความพร้อมก่อนเปิด Public Repo และปล่อย Release:**
   - เพิ่มไฟล์ **`LICENSE` (MIT)** และขยาย `.gitignore` ให้ครอบคลุม `.env`, `.env.*`, `.npmrc`, `*.key`, `*.pem`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `keystore.properties`, `src-tauri/target/`
   - กุญแจเซ็น (Tauri Minisign private key และ Android keystore) เก็บ **นอก repo** ที่ `%USERPROFILE%\.orca\secrets\orca-console\` เท่านั้น ใส่เฉพาะ public key ใน `tauri.conf.json` และทดสอบว่าตัวอัปเดตปฏิเสธไฟล์ที่ถูกดัดแปลงหรือมีลายเซ็นผิด
   - ห้ามมี path เครื่องจริง, IP จริง, หรืออีเมลส่วนตัวในโค้ด/เอกสาร/ประวัติที่จะเผยแพร่ (commit ใช้อีเมล GitHub noreply แล้ว) และมีขั้นตอน secret scan ก่อน merge/push

---

## 1.2 โครงสร้างโฟลเดอร์ (Repository vs Data Directory)

### โครงสร้างใน Git Repository (`4ek-1/orca-console` — Public, MIT License)
```text
orca-console/
├── LICENSE                     # ใบอนุญาต MIT License
├── .gitignore                  # กัน node_modules/, dist/, data/, src-tauri/target/, .env, .env.*, .npmrc, *.key, *.pem, *.p12, *.pfx, *.jks, *.keystore, keystore.properties
├── package.json                # สคริปต์ build, start, test, tauri:dev, tauri:build + engines.node >= 22.0.0
├── tsconfig.json
├── README.md                   # บอก Node.js ขั้นต่ำ (>= 22 LTS) + ลิงก์ติดตั้ง, วิธีรัน Web/Windows, Tailscale HTTPS
├── docs/
│   └── design/                 # เอกสารออกแบบชุดนี้ (ปลอดข้อมูลส่วนตัว/path เครื่องจริง)
├── src/                        # TypeScript Backend (แชร์ทั้งรุ่น Web และ Windows)
│   ├── app.ts                  # Entry/re-export สำหรับ backward compatibility
│   ├── types.ts                # TypeScript interfaces กลางทั้งหมด (Schema v1/v2)
│   ├── migration.ts            # แปลงข้อมูล v1 -> v2 อัตโนมัติแบบไม่ทำลายของเดิม
│   ├── store.ts                # อ่าน/เขียน atomic files ใน data/, fail-closed settings, atomic setup, async scrypt, sessions
│   ├── policy.ts               # กฎห้ามซ้ำ, รายการห้ามใช้, คำเตือน, validate escalation/swarm, validateAllowedReadPath (ห้าม UNC/ออกนอกขอบเขต)
│   ├── routes.ts               # REST API route handlers ทั้งหมด
│   ├── server.ts               # Entrypoint เชื่อม server-v2 + adapters
│   ├── server-v2.ts            # HTTP server (default 127.0.0.1), trusted proxy, streaming body limit, pre-hash rate limit & scrypt semaphore, loopback-only setup, static files
│   ├── adapters/
│   │   ├── orca-cli.ts         # เรียก `orca bot list --json`, `orca account list --json`, `tailscale serve status --json` (read-only, execFile)
│   │   ├── departments.ts      # รวมรายชื่อบอทจาก Orca + departments.json + override ใน data/
│   │   ├── quota.ts            # อ่านโควตาจาก Sunday latest.json (ตรวจ allowed path) + fallback CLI + cache
│   │   └── autopick.ts         # อัลกอริทึม Auto-pick (จัดลำดับอัตโนมัติตามโควตา) ที่ไม่ขัดกฎโควตาสำรองผู้ประสาน
│   ├── app.test.ts             # เทสต์เดิม (คงไว้ให้ผ่าน 100%)
│   ├── store.test.ts           # เทสต์ Schema v2, migration, policy, path guard, fail-closed, atomic setup, async scrypt, sessions
│   ├── server-v2.test.ts       # เทสต์ API v2, security (127.0.0.1, loopback setup, 413/429/503, Secure cookie, UNC rejection), 30d session
│   └── adapters/
│       └── adapters.test.ts    # เทสต์ parser ของ bot list, quota, Antigravity pools, Auto-pick
├── public/                     # Frontend UI (HTML/CSS/JS — ไม่พึ่ง CDN ภายนอกแม้แต่ชิ้นเดียว)
│   ├── index.html
│   ├── style.css               # Responsive Desktop + Mobile, system font stack (ไม่มี @import Google Fonts)
│   ├── app.js                  # State management, routing แท็บ, API client
│   └── components/
│       ├── department-card.js  # การ์ดแผนก (คนทำ, คนตรวจ, ยกระดับ, Swarm, Auto-pick, รายการห้ามใช้เฉพาะแผนก)
│       ├── choice-list.js      # รายการหลัก+สำรอง (เริ่ม 1+2, เพิ่มได้ถึง 10, เลื่อนลำดับ, กันซ้ำ)
│       ├── blocked-panel.js    # จัดการรายการห้ามใช้ส่วนกลาง (+ สรุปกฎเฉพาะแผนก)
│       ├── departments-panel.js# จัดการรายชื่อแผนกอัตโนมัติ (ซ่อน/แสดง/เพิ่มเอง)
│       ├── settings-panel.js   # ตั้งค่า, ลิงก์ Tailscale HTTPS + ปุ่มคัดลอก + QR Code ในเครื่อง, สำรองข้อมูล, อัปเดต
│       ├── qr-svg.js           # ตัวสร้าง SVG QR Code แบบ Offline ในเครื่อง (ไม่ส่งข้อมูลออก ไม่ใช้ CDN)
│       └── quota-strip.js      # แถบแสดงโควตาปัจจุบัน + ตัวอย่างผล Auto-pick
├── src-tauri/                  # เปลือกโปรแกรม Windows (Tauri v2 / Rust)
│   ├── Cargo.toml
│   ├── build.rs
│   ├── tauri.conf.json         # ตั้งค่า window, bundle (NSIS), updater (GitHub Releases 4ek-1/orca-console + Minisign pubkey)
│   ├── capabilities/
│   │   └── default.json        # สิทธิ์ขั้นต่ำ (autostart, updater, dialog, opener)
│   ├── icons/                  # ไอคอนแอปและ System Tray (.ico, .png)
│   └── src/
│       ├── main.rs
│       ├── lib.rs              # ประกอบ app, autostart, updater command, window close-to-tray, Node check dialog
│       ├── tray.rs             # เมนู System Tray (ภาษาไทย)
│       └── server_manager.rs   # ตรวจ Node >= 22 (แจ้งข้อความไทยถ้าไม่พบ), สั่งรัน/ตรวจสุขภาพ/ปิด Node Backend (127.0.0.1)
└── android/                    # เตรียมโครงแอป Android (เฟส 3 — รอบนี้มีเฉพาะ README + spec)
    └── README.md               # สเปกโครงสร้างโปรเจกต์ Kotlin WebView (Tailscale HTTPS), signing, auto-update
```

### โครงสร้างโฟลเดอร์ข้อมูล `data/` (อยู่บนคอมเท่านั้น ห้ามขึ้น GitHub)

ตำแหน่งโฟลเดอร์ข้อมูลกำหนดด้วยลำดับความสำคัญ (ตามคำตัดสินเจ้าของ ข้อ 1):
1. ตัวแปรสภาพแวดล้อม `ORCA_CONSOLE_DATA_DIR` หรือ `DATA_DIR` (ใช้ได้ในโหมด Dev, Test, หรือกรณีเจ้าของย้ายที่เก็บ)
2. เมื่อรันเป็นโปรแกรม Windows (Tauri): ค่าเริ่มต้นที่ตัดสินแล้วคือ **`%USERPROFILE%\.orca\console-data\`**
3. เมื่อรันด้วย `npm start` (โหมดเว็บเดิม): ค่าเริ่มต้นคือ `./data/` ใน `<โฟลเดอร์โปรเจกต์>` เหมือน `web-v1`

```text
<DATA_DIR>/   (ค่าเริ่มต้นบนโปรแกรม Windows: %USERPROFILE%\.orca\console-data\)
├── settings.json               # การตั้งค่าระบบ (path ต่างๆ, ค่ายผู้ประสาน, hash รหัสผ่าน, พอร์ต, bindHost, globalBlocked)
├── departments-config.json     # รายชื่อแผนกที่ซ่อน/เปลี่ยนชื่อ/เพิ่มเอง + cache ล่าสุดจาก orca bot list
├── sessions.json               # เซสชันล็อกอินที่ยังใช้งานได้ (เก็บเฉพาะ SHA-256 hash ของ token)
├── active-profile.json         # ★ ไฟล์โปรไฟล์ที่ใช้งานจริง (บอทอ่านไฟล์นี้ตรงได้เลย!)
├── profiles/
│   ├── <slug>-<id8>.json       # โปรไฟล์แต่ละชุด (Schema v2)
│   └── ...
└── backups/                    # สำรองอัตโนมัติก่อน migration v1->v2 หรือเมื่อกดปุ่มสำรอง
    └── backup-YYYYMMDD-HHMMSS/
```

**การสำรองแยก (Backup Policy):**
- ทุกครั้งที่มีการ migrate จาก v1 → v2 ระบบคัดลอกไฟล์เดิมลง `backups/` อัตโนมัติก่อนเขียนทับ
- มีปุ่ม **"ส่งออกข้อมูลสำรอง (.json)"** และ **"นำเข้าข้อมูลสำรอง"** ในหน้าตั้งค่า (ยกเว้น `sessions.json` เพื่อความปลอดภัย) เพื่อให้เจ้าของคัดลอกไปเก็บในไดรฟ์สำรอง/คลาวด์ส่วนตัวนอก GitHub ได้สะดวก

---

## 1.3 Schema ข้อมูลทั้งหมด (Data Schemas)

### 1.3.1 ไฟล์ตัวเลือกจากซันเดย์ (`departments.json` — อ่านอย่างเดียว)
อ้างอิงโครงสร้างจริงจาก `%USERPROFILE%\.orca\bots\sunday\data\departments.json`:
- `optionsByProvider[providerId]`: `{ label: string, agentIds: string[], models: Array<{ id: string, efforts?: string[], defaultEffort?: string, slugPattern?: string }>, note?: string }`
- `departments[deptKey]`: `{ label: string, bot: string, selected: { agent, model, effort }, notes: string }`

> **ข้อสังเกตสำคัญจากไฟล์จริง:**
> - `opencodeGo` มีบางโมเดลที่ **ไม่มี** ฟิลด์ `efforts` เลย (เช่น `opencode-go/kimi-k2.7-code`) → ค่า `effort` ต้องเป็น `""` (สตริงว่าง)
> - `opencodeGo` มี `slugPattern` เช่น `opencode-go/deepseek-v4.1-flash-{effort}` และ `antigravity` มี `slugPattern` เช่น `claude-opus-5-5-{effort}` → ส่งผ่านเป็น `resolvedSlug` ใน `active-profile.json` เพื่อให้บอทประกอบชื่อ model slug ตอนเรียก `orca orchestration worker-start` ได้ถูกต้องไม่พลาด

### 1.3.2 `settings.json`
```json
{
  "schemaVersion": 2,
  "optionsPath": "%USERPROFILE%\\.orca\\bots\\sunday\\data\\departments.json",
  "sundayThresholdsPath": "%USERPROFILE%\\.orca\\bots\\sunday\\data\\thresholds.json",
  "sundayLatestReadingPath": "%USERPROFILE%\\.orca\\bots\\sunday\\data\\readings\\latest.json",
  "coordinatorProvider": "claude",
  "passwordHash": "<scrypt-hex>",
  "passwordSalt": "<16-byte-hex>",
  "server": {
    "port": 3000,
    "bindHost": "127.0.0.1",
    "tailscaleUrl": ""
  },
  "desktop": {
    "autoStart": true,
    "minimizeToTray": true,
    "autoCheckUpdates": true
  },
  "globalBlocked": [
    {
      "id": "blk-codex-ultra",
      "provider": "codex",
      "model": "*",
      "effort": "ultra",
      "reason": "AI Harness ห้ามใช้ ultra"
    }
  ]
}
```
*หมายเหตุ:*
- `server.bindHost` ค่าเริ่มต้นคือ `"127.0.0.1"` เสมอ (เพื่อไม่ให้เปิด HTTP เปล่าออก LAN)
- `server.tailscaleUrl` เป็นค่าที่ดึงอัตโนมัติจาก `tailscale serve status --json` / `tailscale status --json` (read-only) หรือให้เจ้าของกรอกเอง เพื่อแสดงปุ่มคัดลอกลิงก์และสร้าง QR Code ในเครื่อง
- ในไฟล์จริงบนดิสก์ ค่า path เก็บเป็น path ที่ขยาย `%USERPROFILE%` แล้ว (ตอนตรวจสิทธิ์จะเทียบกับ allowed roots ที่ขยายแล้วเช่นกัน)

### 1.3.3 `departments-config.json` (รายชื่อแผนกอัตโนมัติ + แก้ไขเอง)
```json
{
  "schemaVersion": 1,
  "lastSyncedAt": "2026-11-27T07:05:00.000Z",
  "hiddenKeys": ["friday"],
  "overrides": {
    "development": {
      "label": "แผนกพัฒนา",
      "order": 1
    }
  },
  "customDepartments": [
    {
      "key": "qa-custom",
      "label": "แผนกทดสอบพิเศษ",
      "botName": null,
      "order": 99
    }
  ],
  "discoveredBotsCache": [
    {
      "botId": "f2026fa4-702a-44a5-a6ac-8c5e9b69d193",
      "name": "Tuesday",
      "key": "development",
      "label": "แผนกพัฒนา",
      "agent": "claude",
      "paused": false,
      "specialty": "Tuesday (ทิวส์เดย์) heads the Development department..."
    }
  ]
}
```

#### กฎการสร้างรายชื่อแผนกอัตโนมัติ (No Hardcoded Departments)
1. รัน `orca bot list --json` (read-only ผ่าน `execFile`, timeout 5 วิ, มี cache ลง `discoveredBotsCache` กรณี Orca ยังไม่พร้อม)
2. อ่าน `result.bots[]` แต่ละตัว:
   - พยายามจับคู่ `bot.name` (ไม่สนตัวพิมพ์ใหญ่/เล็ก) กับ `departments[key].bot` ใน `departments.json` ของซันเดย์
     - ถ้าจับคู่ได้ (เช่น `Tuesday` → `development`): ใช้ `key = "development"` และ `label = departments.development.label` (`"แผนกพัฒนา"`) เพื่อคง key เดิมกับโปรไฟล์ v1
     - ถ้าเป็น **บอทใหม่** ที่ยังไม่อยู่ใน `departments.json`: สร้าง `key = slugify(bot.name)` (เช่น `thursday`) และ `label = bot.name` (แสดง `specialty` เป็นคำอธิบายย่อย) → **บอทใหม่จะขึ้นในแอปเองโดยไม่ต้องแก้โค้ด**
   - บอทที่เป็นผู้ประสานหลัก (ตรวจสอบจาก `specialty` ที่มีคำว่า coordinator/ผู้ประสาน หรือชื่อ `Friday` เมื่อสร้าง config ครั้งแรก): ใส่ป้าย `isCoordinator: true` และตั้งค่าเริ่มต้นใน `hiddenKeys` (ผู้ใช้กด "แสดง" คืนได้ตลอดเวลา)
3. นำ `customDepartments` มารวมต่อท้าย และนำ `overrides` มาทับชื่อ/ลำดับ และกรองตาม `hiddenKeys` (หน้าหลักซ่อนไว้ ส่วนหน้า "จัดการแผนก" เห็นทั้งหมดเพื่อเปิด/ปิดได้)

### 1.3.4 `profiles/<slug>-<id8>.json` (Schema v2)
```json
{
  "schemaVersion": 2,
  "id": "2b0671eb-e285-4af6-8e91-497fb87fcbd6",
  "name": "โปรไฟล์ทำงานปกติ",
  "savedAt": "2026-11-27T07:10:00.000Z",
  "blocked": [],
  "departments": {
    "development": {
      "workers": [
        { "provider": "opencodeGo", "agent": "opencode", "model": "opencode-go/deepseek-v4.1-flash", "effort": "low" },
        { "provider": "codex", "agent": "codex", "model": "gpt-6.2-sol", "effort": "low" },
        { "provider": "antigravity", "agent": "antigravity", "model": "gemini-4-carbon", "effort": "medium" }
      ],
      "reviewersEnabled": true,
      "reviewers": [
        { "provider": "antigravity", "agent": "antigravity", "model": "claude-opus-5-5", "effort": "medium" },
        { "provider": "codex", "agent": "codex", "model": "gpt-6.2-sol", "effort": "medium" }
      ],
      "escalation": {
        "enabled": true,
        "failThreshold": 2,
        "strategy": "increase_effort",
        "maxEffort": "high",
        "escalationWorkers": [],
        "returnToDesignOnFailure": true
      },
      "coordinatorFallback": false,
      "swarm": {
        "enabled": false,
        "maxWorkers": 3,
        "reviewerRatio": "1:1",
        "quotaGuardMinRemainingPercent": 30
      },
      "autoPick": {
        "enabled": false
      },
      "blocked": []
    }
  }
}
```

#### ค่าเริ่มต้น (Defaults) และขอบเขตของแต่ละฟิลด์
| ฟิลด์ | ค่าเริ่มต้น | ขอบเขต / กฎตรวจสอบ |
|---|---|---|
| `workers` / `reviewers` / `escalation.escalationWorkers` | UI สร้างช่องว่างเริ่มต้น **3 ช่อง (หลัก 1 + สำรอง 2)** | กดเพิ่มได้สูงสุด **10 ตัวสำรอง** (รวมสูงสุด **11 รายการ**: หลัก 1 + สำรอง 10); ห้ามซ้ำภายในรายการเดียวกัน; ตอนบันทึกตัดช่องที่ยังไม่ได้เลือกออก |
| `reviewersEnabled` | `false` | เปิด/ปิดต่อแผนก |
| `escalation.enabled` | `true` | เปิด/ปิด การยกระดับคนทำ |
| `escalation.failThreshold` | `2` | จำนวนเต็ม `1..10` (จำนวนรอบไม่ผ่านก่อนยกระดับ) |
| `escalation.strategy` | `"increase_effort"` | `"increase_effort"` \| `"fallback_list"` (ถ้าเลือก `"fallback_list"` แต่ `escalationWorkers` ว่าง ให้ fallback ใช้ `"increase_effort"` อัตโนมัติ) |
| `escalation.maxEffort` | `"high"` | ต้องเป็นค่าที่มีในรายการ `efforts` ของโมเดลหลัก (แสดงเฉพาะระดับที่โมเดลมีจริง) |
| `escalation.returnToDesignOnFailure` | `true` | `true` = ส่งกลับแก้แบบเมื่อยกระดับแล้วยังไม่ผ่าน; `false` = วนแก้ต่อ |
| `coordinatorFallback` | `false` | `true` = อนุญาตให้ผู้ประสานตัดสินเลือกเองเมื่อทุกตัวในรายการใช้ไม่ได้ (ยังต้องเคารพ `globalBlocked` และ `dept.blocked`!) |
| `swarm.enabled` | `false` | เปิด/ปิด Swarm mode |
| `swarm.maxWorkers` | `3` | จำนวนเต็ม `2..5` (ค่าเริ่มต้น 3, สูงสุด 5) |
| `swarm.reviewerRatio` | `"1:1"` | ค่าคงที่ `"1:1"` (คนตรวจ 1:1 กับคนทำ ตามนโยบาย) |
| `swarm.quotaGuardMinRemainingPercent` | `30` | จำนวนเต็ม `0..90` (คำตัดสินข้อ 7: ไม่เปิด Swarm เมื่อโควตาค่ายนั้นเหลือต่ำกว่า 30%, ปรับต่อแผนกได้, `0` = ปิดเกณฑ์เสริม) |
| `autoPick.enabled` | `false` | เปิด/ปิด **Auto-pick (จัดลำดับอัตโนมัติตามโควตา)** |
| `globalBlocked` (ใน `settings.json`) + `dept.blocked` (ในแผนก) | `[]` | คำตัดสินข้อ 5: มีทั้ง **รายการห้ามใช้ส่วนกลาง** และ **เฉพาะแผนก** (`{ id, provider, model, effort, reason? }`, รองรับ `"*"`); คงฟิลด์ `profile.blocked: []` ใน schema เพื่อความเข้ากันได้ |

### 1.3.5 `active-profile.json` (★ ไฟล์ที่บอทอ่านตรงได้)
ไฟล์นี้ถูกเขียนแบบ atomic ทุกครั้งที่ผู้ใช้กด **"ใช้โปรไฟล์นี้"** หรือบันทึกทับโปรไฟล์ที่กำลังใช้งานอยู่ หรือแก้ `settings.json` (เช่นเปลี่ยน `coordinatorProvider` หรือ `globalBlocked`) เพื่อไม่ให้บอทได้ข้อมูลค้างเก่า

```json
{
  "schemaVersion": 2,
  "id": "2b0671eb-e285-4af6-8e91-497fb87fcbd6",
  "name": "โปรไฟล์ทำงานปกติ",
  "savedAt": "2026-11-27T07:10:00.000Z",
  "activatedAt": "2026-11-27T07:12:00.000Z",
  "coordinatorProvider": "claude",
  "sources": {
    "optionsPath": "%USERPROFILE%\\.orca\\bots\\sunday\\data\\departments.json",
    "sundayLatestReadingPath": "%USERPROFILE%\\.orca\\bots\\sunday\\data\\readings\\latest.json"
  },
  "globalBlocked": [
    { "id": "blk-codex-ultra", "provider": "codex", "model": "*", "effort": "ultra", "reason": "AI Harness ห้ามใช้ ultra" }
  ],
  "blocked": [],
  "departments": {
    "development": {
      "botName": "Tuesday",
      "label": "แผนกพัฒนา",
      "workers": [
        {
          "provider": "opencodeGo",
          "agent": "opencode",
          "model": "opencode-go/deepseek-v4.1-flash",
          "effort": "low",
          "resolvedSlug": "opencode-go/deepseek-v4.1-flash-low"
        }
      ],
      "reviewersEnabled": true,
      "reviewers": [
        {
          "provider": "antigravity",
          "agent": "antigravity",
          "model": "claude-opus-5-5",
          "effort": "medium",
          "resolvedSlug": "claude-opus-5-5-medium"
        }
      ],
      "escalation": {
        "enabled": true,
        "failThreshold": 2,
        "strategy": "increase_effort",
        "effectiveStrategy": "increase_effort",
        "maxEffort": "high",
        "escalationWorkers": [],
        "returnToDesignOnFailure": true
      },
      "coordinatorFallback": false,
      "swarm": {
        "enabled": false,
        "maxWorkers": 3,
        "reviewerRatio": "1:1",
        "quotaGuardMinRemainingPercent": 30
      },
      "autoPick": {
        "enabled": false
      },
      "blocked": []
    }
  }
}
```
> **ความเข้ากันได้กับบอท:**
> - คงโครงสร้างเดิม `departments[key].workers`, `reviewersEnabled`, `reviewers` ครบทุกฟิลด์ (เพิ่ม `resolvedSlug` เพื่อช่วยให้บอทส่งชื่อโมเดลให้ `orca orchestration worker-start --model` ได้ทันทีสำหรับ OpenCode Go และ Antigravity)
> - มี `effectiveStrategy` คำนวณไว้ให้เสร็จ (ถ้า `strategy === "fallback_list"` แต่ `escalationWorkers.length === 0` ค่า `effectiveStrategy` จะเป็น `"increase_effort"`)
> - บอทอ่านเฉพาะไฟล์ `%USERPROFILE%\.orca\console-data\active-profile.json` ไฟล์เดียวก็ได้ครบทั้ง `coordinatorProvider`, `globalBlocked`, `dept.blocked`, `escalation`, `swarm`, `autoPick`

### 1.3.6 `sessions.json` (รองรับรีสตาร์ทแอปและจำล็อกอิน 30 วัน)
```json
{
  "schemaVersion": 1,
  "sessions": [
    {
      "tokenHash": "<sha256-hex-of-raw-token>",
      "createdAt": 1795763000000,
      "expiresAt": 1798355000000,
      "rememberMe": true,
      "clientType": "mobile-web",
      "label": "Mobile Browser"
    }
  ]
}
```
- **ห้ามเก็บ raw token** ในไฟล์ เก็บเฉพาะ `SHA-256(token)`
- ใช้ **รหัสผ่านเดียวกันทุกช่องทาง** (คำตัดสินข้อ 8): อายุเซสชันปกติ **7 วัน** (`604800` วินาที), เมื่อติ๊ก **"จำการเข้าสู่ระบบ 30 วัน"** = **30 วัน** (`2592000` วินาที)
- เมื่อเปลี่ยนรหัสผ่านหรือกด "ออกจากระบบทุกอุปกรณ์" ให้ล้าง `sessions.json` ทันที

---

## 1.4 การออกแบบ Auto-pick (จัดลำดับอัตโนมัติตามโควตา)

> ชื่อแสดงบนหน้าจอตามคำตัดสินข้อ 4: **`Auto-pick (จัดลำดับอัตโนมัติตามโควตา)`** · คีย์ใน JSON: `autoPick`

### 1.4.1 แหล่งข้อมูลโควตาและการดึงข้อมูล (Read-only ภายใต้ขอบเขตที่อนุญาต)
1. **แหล่งหลัก:** ตรวจ `sundayLatestReadingPath` และ `sundayThresholdsPath` ผ่าน `validateAllowedReadPath` ก่อนอ่านไฟล์ `%USERPROFILE%\.orca\bots\sunday\data\readings\latest.json` (และ `thresholds.json`)
   - ข้อดี: เร็ว (<5ms), มีข้อมูลผ่านการตีความ pool ของ Antigravity (`flash` / `argon`) และเกณฑ์ `reserveProvider` จากซันเดย์แล้ว
   - ตรวจอายุข้อมูล: ดู `runAtUtc` เทียบกับ `maxCacheAgeMinutes` (15 นาทีใน `thresholds.json`)
2. **แหล่งสำรอง (Fallback):** ถ้าไฟล์ไม่มี อ่านไม่ได้ หรือเก่ากว่า 15 นาที
   - รันคำสั่ง `orca account list --json` แบบ read-only ผ่าน `execFile` (timeout 10 วินาที)
   - แปลง `result.rateLimits` (`claude`, `codex`, `opencodeGo`, `antigravity`, ...) เป็นโครงสร้าง `QuotaSnapshot` เดียวกับซันเดย์
   - เก็บ cache ในหน่วยความจำอย่างน้อย **60 วินาที** เพื่อไม่ให้การเปิดหน้าเว็บ/รีเฟรชถี่ๆ ไปยิง CLI ซ้ำ
   - ถ้า CLI เรียกไม่ได้ด้วย ให้คืนสถานะ `unavailable` และ **คงลำดับเดิมของเจ้าของไว้ทั้งหมด** (ไม่เปลี่ยนลำดับมั่ว)

### 1.4.2 กฎการจัดลำดับ (Deterministic Algorithm)
Auto-pick จะทำงานเฉพาะกับรายการตัวเลือกที่ผู้ใช้ใส่ไว้ในแผนกนั้น (`workers`, `reviewers`, `escalationWorkers`) โดย **ไม่มีสิทธิ์เพิ่มโมเดลใหม่นอกรายการ**:

1. **ตรวจรายการห้ามใช้ (`blocked`):** ตัวเลือกใดตรงกับ `globalBlocked` ∪ `profile.blocked` ∪ `dept.blocked` → ถูกตัดออกจากกลุ่มพร้อมใช้ (ดันไปท้ายสุดพร้อมธง `blocked: true`)
2. **ผูกตัวเลือกเข้ากับหน่วยโควตา (`QuotaUnit`):**
   - `claude`, `codex`, `opencodeGo` → ใช้ `windows.fiveHour` และ `windows.weekly` ของค่ายนั้น
   - `antigravity` → แยกตาม pool ใน `buckets[]`:
     - โมเดลขึ้นต้นด้วย `gemini-` → pool `"Gemini Models"` (`flash`)
     - โมเดลขึ้นต้นด้วย `claude-` หรือ `gpt-` → pool `"Claude and GPT models"` (`argon`)
   - **กฎกันตัวเลขหลอก (ตามซันเดย์):** ถ้า `usedPercent === 0` แต่ `resetsAt === null || resetsAt === 0` → ถือว่าสถานะ `unreadable` ไม่ใช่ "เหลือ 100%"
3. **จัดกลุ่มความพร้อม (Tier) เพื่อไม่ขัดกฎโควตาสำรองผู้ประสาน:**
   - **Tier 1 (ค่ายปกติที่พร้อมใช้):** `provider !== coordinatorProvider` และ `status === "ready"` (`fiveHour.usedPercent < 90` และ `weekly.usedPercent < 95`)
   - **Tier 2 (ค่ายผู้ประสานที่ยังต่ำกว่าเกณฑ์สำรอง):** `provider === coordinatorProvider` และ `fiveHour.usedPercent < 65` และ `weekly.usedPercent < 75`
     - *กฎพิเศษ:* ถ้า **อันดับ 1 เดิมของเจ้าของไม่ใช่ค่ายผู้ประสาน** และยังมีตัวเลือกใน Tier 1 อยู่ อย่างน้อย 1 ตัว → **ห้ามนำ Tier 2 ขึ้นแซง Tier 1 เด็ดขาด** (ปกป้องโควตาผู้ประสาน)
   - **Tier 3 (อ่านโควตาไม่ได้ / ค้าง cache):** คงลำดับเดิมของผู้ใช้
   - **Tier 4 (ค่ายใกล้เต็ม / เกินเกณฑ์ reserve / wait / critical / blocked):** อยู่ท้ายสุด (คงลำดับเดิม)
4. **การเรียงลำดับภายใน Tier 1 ("ใกล้รีเซ็ตแต่ยังเหลือเยอะมาก่อน"):**
   - สำหรับแต่ละตัวเลือกใน Tier 1 พิจารณาหน้าต่างที่ยังมีโควตาเหลือ (ดูทั้ง `fiveHour` และ `weekly` ที่มี `resetsAt > now`):
     - คำนวณ `remaining = 100 - usedPercent`
     - คำนวณ `hoursToReset = max(0.25, (resetsAt - now) / 3600000)`
     - เลือกหน้าต่างที่มีค่า **`burnUrgency = remaining / hoursToReset`** สูงที่สุด (แต่ต้องมี `remaining >= 20%` เพื่อไม่ดันค่ายที่เกือบหมดขึ้นมา)
     - หมายเหตุ: ค่ายที่เหลือ 98% และจะรีเซ็ตใน 3 ชั่วโมง (`98 / 3 = 32.7`) จะได้คะแนนสูงกว่าค่ายที่เหลือ 95% แต่รีเซ็ตใน 100 ชั่วโมง (`95 / 100 = 0.95`) → ดึงโควตาที่กำลังจะรีเซ็ตมาใช้ให้คุ้มก่อน
   - เรียงจาก `burnUrgency` มากไปน้อย; ถ้าต่างกันน้อยกว่า `1.0` (ถือว่าใกล้เคียงกัน) หรืออยู่ค่ายเดียวกัน ให้คงลำดับเดิมที่เจ้าของเรียงไว้
5. **ผลลัพธ์:** คืน `{ ordered, changed, reasons }` เพื่อแสดงบน UI (ปุ่ม "ดูลำดับที่ Auto-pick เลือกตอนนี้") และให้บอทเรียก endpoint `POST /api/autopick/preview` หรือใช้สูตรเดียวกันตอนเริ่มงานได้

---

## 1.5 การออกแบบ Swarm Mode ใน Orca Console

อ้างอิงจากรายงานวิจัยของแซทเทอร์เดย์ (`%USERPROFILE%\.orca\bots\saturday\reports\2026-11-27-swarm-mode.md`) และคำตัดสินเจ้าของข้อ 7:
- **บทบาทของ Orca Console:** เป็นจุดตั้งค่านโยบาย (Policy) ต่อแผนก แล้วเขียนลง `active-profile.json` เพื่อให้ **Friday** และ **หัวหน้าแผนก** อ่านไปปฏิบัติ เนื่องจาก `orca orchestration` ยังไม่มี flag `--swarm` ในตัว CLI
- **กฎที่บังคับใน schema และ UI:**
  - เปิด/ปิด ต่อแผนก (ค่าเริ่มต้น **ปิด**)
  - จำนวน Worker สูงสุดพร้อมกัน: ค่าเริ่มต้น **3**, ช่วงที่เลือกได้ **2–5** (UI แสดงหมายเหตุว่าคู่มือ Orca แนะนำเริ่ม batch ละ ~4 ตัว และเมื่อเปิด 5 ตัวพร้อมคนตรวจ 1:1 อาจมีเซสชันหมุนพร้อมกันสูงสุด 5–10 ตัว)
  - **คนตรวจ 1:1 กับคนทำ:** แสดงเป็นกฎระบบอัตโนมัติ (ถ้าเปิด Swarm ในแผนกที่ปิด "คนตรวจ" ไว้ ให้แสดงคำเตือนแจ้งเจ้าของว่าแผนกนี้ปิดคนตรวจอยู่)
  - **Quota Guard (ตัดสินแล้ว):** ไม่เปิด Swarm เมื่อโควตาค่ายนั้นคงเหลือต่ำกว่า **`quotaGuardMinRemainingPercent`** (ค่าเริ่มต้น **30%**, ปรับต่อแผนกได้ `0..90`, ใส่ **`0` = ปิด**) หากต่ำกว่าเกณฑ์ให้ลดโหมดลงเป็นทำทีละตัว (Sequential)

---

## 1.6 การเตรียมโครงแอป Android (เฟส 3 — งานแยกภายหลัง)

รอบนี้ยัง **ไม่สร้างโค้ดแอป Android** แต่เตรียมโครงสร้างและ API ฝั่งเซิร์ฟเวอร์ให้พร้อมตั้งแต่วันนี้:

### สถาปัตยกรรมที่เตรียมไว้สำหรับ Android
- **รูปแบบ:** แอป Android Native แบบบาง (Kotlin + Android WebView) ทำหน้าที่เป็นตัวห่อหน้าเว็บจากเครื่องคอม Windows
- **การเชื่อมต่อ (HTTPS ล้วน ไม่มี cleartext HTTP):**
  - ใช้ **Tailscale HTTPS URL เดียว** (`https://<machine>.<tailnet>.ts.net`) ทั้งตอนอยู่ Wi-Fi บ้านและนอกบ้าน (เมื่ออยู่ Wi-Fi เดียวกัน Tailscale เชื่อมตรงในวง LAN เอง)
  - ไม่ต้องเปิดข้อยกเว้น `usesCleartextTraffic` ใน Android Manifest และใช้ `Secure` cookie ได้เต็มรูปแบบ
- **จำล็อกอิน 30 วัน:**
  - Backend (รอบนี้ทำรองรับไว้เลย) เพิ่มพารามิเตอร์ `rememberMe: true` ใน `POST /api/login` → ออก session อายุ **30 วัน** บันทึกลง `sessions.json` พร้อมรองรับทั้ง Cookie และ Header `Authorization: Bearer <token>` (สำหรับกรณี Android WebView ต้องการเก็บ token ใน `EncryptedSharedPreferences` และ inject header หรือ sync cookie)
  - Endpoint `GET /api/auth-state` คืน `expiresAt` เพื่อให้แอปแสดงวันหมดอายุและขอต่ออายุได้
- **อัปเดตตัวเองจากในแอป Android:**
  - GitHub Releases ของ Public repo `4ek-1/orca-console` ปล่อยไฟล์ `android-latest.json` (`{ versionCode, versionName, apkUrl, sha256, releaseNotes }`)
  - แอป Android เช็กเวอร์ชันตอนเปิดแอป → ดาวน์โหลด APK → ตรวจค่า `sha256` → เปิดระบบติดตั้ง APK ของ Android (`FileProvider` + สิทธิ์ `REQUEST_INSTALL_PACKAGES`)
- **กุญแจเซ็นแอป (Signing Keystore):**
  - สร้างไฟล์ `android-release.jks` เก็บไว้ **นอก GitHub** (ที่ `%USERPROFILE%\.orca\secrets\orca-console\` + สำรองแยกในที่ปลอดภัยของเจ้าของ)
  - ใส่ `*.jks`, `*.keystore`, `keystore.properties` ใน `.gitignore` ตั้งแต่รอบนี้เพื่อกันเผลอ commit

### สิ่งที่ต้องทำในรอบนี้เพื่อรองรับ Android ล่วงหน้า
1. Backend มี `GET /api/health` (ไม่ต้องล็อกอิน, คืน `{ ok: true, version, mode }`)
2. `POST /api/login` รองรับ `{ password, rememberMe: boolean, clientType?: string }` และรองรับ `Authorization: Bearer <token>` ควบคู่กับ Cookie
3. `public/` UI ออกแบบให้รองรับ Mobile viewport, Safe Area (`env(safe-area-inset-*)`), และปุ่มแตะขนาด ≥44px ตั้งแต่วันนี้ โดยไม่พึ่ง CDN
4. สร้าง `android/README.md` เก็บสเปกและโครงโฟลเดอร์ไว้ใน repo (และเพิ่ม rule กัน keystore/secrets ใน `.gitignore`)
