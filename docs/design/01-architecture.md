# 1. โครงสร้างระบบ (Architecture, Folders, Data Schemas & Integrations)

## 1.1 ภาพรวมสถาปัตยกรรม (System Architecture)

Orca Console รุ่น Windows ใช้สถาปัตยกรรม **Desktop Shell (Tauri v2) ห่อ Local Web/API Server (Node.js + TypeScript)** เดิม เพื่อรักษาความเข้ากันได้กับรุ่นหน้าเว็บ (`web-v1`) และรองรับการเข้าถึงพร้อมกันจากหลายอุปกรณ์ (หน้าต่างบน Windows, เบราว์เซอร์ผ่าน Wi-Fi บ้าน, เบราว์เซอร์/แอป Android ผ่าน Tailscale) โดยใช้แหล่งข้อมูลเดียวคือโฟลเดอร์ `data/`

```text
                        ┌──────────────────────────────────────────────────────┐
                        │             เครื่องคอม Windows ของเจ้าของ              │
                        │                                                      │
  ┌───────────────────┐ │  ┌────────────────────────────────────────────────┐  │
  │  System Tray Icon │◄┼──┤        Tauri v2 Desktop Shell (Rust)           │  │
  │  Autostart / Menu │ │  │  • WebView2 แสดง UI จาก http://127.0.0.1:3000  │  │
  └───────────────────┘ │  │  • คุมวงจรชีวิต Node Backend (เปิด/ปิด/รีสตาร์ท)  │  │
                        │  │  • Auto-updater (tauri-plugin-updater)         │  │
                        │  └───────────────────────┬────────────────────────┘  │
                        │                          │ spawn / healthcheck       │
                        │                          ▼                           │
                        │  ┌────────────────────────────────────────────────┐  │
                        │  │   Orca Console Backend (Node.js + TypeScript)  │  │
                        │  │   • HTTP Server bind 0.0.0.0:3000 (ตั้งค่าได้)   │  │
                        │  │   • เสิร์ฟ Static UI (public/) + REST API       │  │
                        │  │   • Auth + Persistent Sessions (7d / 30d)      │  │
                        │  │   • Policy / Warnings / Auto-pick Engine       │  │
                        │  └──────┬───────────────────┬─────────────────────┘  │
                        │         │ Read/Write        │ Read-only              │
                        │         ▼                   ▼                        │
                        │  ┌──────────────┐   ┌──────────────────────────────┐ │
                        │  │ โฟลเดอร์ data/ │   │ แหล่งข้อมูลภายนอก (อ่านอย่างเดียว) │ │
                        │  │ (นอก GitHub) │   │ • sunday/data/departments.json│ │
                        │  │ • settings   │   │ • sunday/data/thresholds.json│ │
                        │  │ • profiles/  │   │ • sunday/data/readings/latest│ │
                        │  │ • active-    │   │ • CLI: orca bot list --json  │ │
                        │  │   profile    │   │ • CLI: orca account list     │ │
                        │  │ • depts-cfg  │   └──────────────────────────────┘ │
                        │  │ • sessions   │                                    │
                        │  └──────┬───────┘                                    │
                        └─────────┼────────────────────────────────────────────┘
                                  │ อ่านตรง (JSON)
                                  ▼
                     ┌──────────────────────────┐
                     │ บอทใน Orca (Friday,      │
                     │ หัวหน้าแผนก, Sunday)     │
                     └──────────────────────────┘

        การเข้าถึงจากภายนอก (ขณะคอมเปิด):
        ├─ หน้าต่างบนคอม:     WebView2 -> http://127.0.0.1:3000
        ├─ Wi-Fi บ้าน (LAN):  มือถือ/แท็บเล็ต -> http://<LAN-IP>:3000 (HTTP)
        └─ นอกบ้าน (Tailscale): มือถือ/แอป Android -> https://<machine>.<tailnet>.ts.net
                                (ผ่าน tailscale serve ชี้ไป http://127.0.0.1:3000)
```

### หลักการทำงานสำคัญของสถาปัตยกรรมนี้
1. **Single Source of Truth:** ทั้งหน้าต่าง Windows (WebView2), เบราว์เซอร์ใน LAN, และแอป Android เรียกใช้ UI และ API จาก Node.js Backend ตัวเดียวกัน จึงไม่มีการเขียน logic ซ้ำสองภาษา (Rust vs TypeScript)
2. **รันเบื้องหลัง (Background & Tray):** เมื่อกดปุ่มกากบาท (`X`) ปิดหน้าต่าง โปรแกรมจะ **ซ่อนหน้าต่างลง System Tray** แทนการปิดโปรแกรม เพื่อให้ Backend ยังทำงานต่อสำหรับมือถือและบอท จะปิดโปรแกรมจริงเมื่อเลือก **"ออกจากโปรแกรม"** จากเมนู Tray เท่านั้น
3. **เปิดเองตอนเปิดเครื่อง (Autostart):** ใช้ `tauri-plugin-autostart` (เขียนค่าใน Windows Registry `HKCU\...\Run`) พร้อม argument `--minimized` เพื่อเปิดทำงานเงียบๆ ที่ System Tray โดยไม่เด้งหน้าต่างบังหน้าจอตอนเปิดคอม
4. **รุ่นหน้าเว็บเดิมยังใช้ได้:** รัน `npm start` (หรือ `node dist/server.js`) ได้ตามปกติโดยไม่ต้องเปิด Tauri

---

## 1.2 โครงสร้างโฟลเดอร์ (Repository vs Data Directory)

### โครงสร้างใน Git Repository (ขึ้น GitHub)
```text
orca-console/
├── .gitignore                  # กัน node_modules/, dist/, data/, src-tauri/target/, *.key, *.jks
├── package.json                # สคริปต์ build, start, test, tauri:dev, tauri:build
├── tsconfig.json
├── README.md
├── docs/
│   └── design/                 # เอกสารออกแบบชุดนี้
├── src/                        # TypeScript Backend (แชร์ทั้งรุ่น Web และ Windows)
│   ├── app.ts                  # Entry/re-export สำหรับ backward compatibility
│   ├── types.ts                # TypeScript interfaces กลางทั้งหมด (Schema v1/v2)
│   ├── migration.ts            # แปลงข้อมูล v1 -> v2 อัตโนมัติแบบไม่ทำลายของเดิม
│   ├── store.ts                # อ่าน/เขียน atomic files ใน data/ (settings, profiles, active, sessions)
│   ├── policy.ts               # กฎห้ามซ้ำ, รายการห้ามใช้, คำเตือน, validate escalation/swarm
│   ├── routes.ts               # REST API route handlers ทั้งหมด
│   ├── server.ts               # HTTP server bootstrap, auth middleware, rate limit, static files
│   ├── adapters/
│   │   ├── orca-cli.ts         # เรียก `orca bot list --json` และ `orca account list --json` (read-only)
│   │   ├── departments.ts      # รวมรายชื่อบอทจาก Orca + departments.json + override ใน data/
│   │   ├── quota.ts            # อ่านโควตาจาก Sunday latest.json + fallback CLI + cache
│   │   └── autopick.ts         # อัลกอริทึมสลับลำดับตามโควตาที่ไม่ขัดกฎโควตาสำรองผู้ประสาน
│   ├── app.test.ts             # เทสต์เดิม (คงไว้ให้ผ่าน 100%)
│   ├── store.test.ts           # เทสต์ Schema v2, migration, policy, sessions
│   ├── server.test.ts          # เทสต์ API endpoints v2, 30d session, auth
│   └── adapters/
│       └── adapters.test.ts    # เทสต์ parser ของ bot list, quota, Antigravity pools, auto-pick
├── public/                     # Frontend UI (HTML/CSS/JS แบบไม่ต้องพึ่ง bundler หนัก)
│   ├── index.html
│   ├── style.css               # Responsive Desktop + Mobile, ธีมทันสมัย
│   ├── app.js                  # State management, routing แท็บ, API client
│   └── components/
│       ├── department-card.js  # การ์ดแผนก (คนทำ, คนตรวจ, ยกระดับ, Swarm, Auto-pick)
│       ├── choice-list.js      # รายการหลัก+สำรอง (เริ่ม 1+2, เพิ่มได้ถึง 10, เลื่อนลำดับ, กันซ้ำ)
│       ├── blocked-panel.js    # จัดการรายการห้ามใช้
│       ├── departments-panel.js# จัดการรายชื่อแผนกอัตโนมัติ (ซ่อน/แสดง/เพิ่มเอง)
│       ├── settings-panel.js   # ตั้งค่า, เครือข่าย LAN/Tailscale, QR Code, อัปเดต
│       └── quota-strip.js      # แถบแสดงโควตาปัจจุบัน + ตัวอย่างผล Auto-pick
├── src-tauri/                  # เปลือกโปรแกรม Windows (Tauri v2 / Rust)
│   ├── Cargo.toml
│   ├── build.rs
│   ├── tauri.conf.json         # ตั้งค่า window, bundle (NSIS/MSI), updater endpoint & pubkey
│   ├── capabilities/
│   │   └── default.json        # สิทธิ์ขั้นต่ำ (autostart, updater, process, opener)
│   ├── icons/                  # ไอคอนแอปและ System Tray (.ico, .png)
│   └── src/
│       ├── main.rs
│       ├── lib.rs              # ประกอบ app, autostart, updater command, window close-to-tray
│       ├── tray.rs             # เมนู System Tray (ภาษาไทย)
│       └── server_manager.rs   # สั่งรัน/ตรวจสุขภาพ/ปิด Node.js Backend (พร้อม fallback พอร์ต)
└── android/                    # เตรียมโครงแอป Android (เฟส 3 — รอบนี้มีเฉพาะ README + spec)
    └── README.md               # สเปกโครงสร้างโปรเจกต์ Kotlin WebView, signing, auto-update
```

### โครงสร้างโฟลเดอร์ข้อมูล `data/` (อยู่บนคอมเท่านั้น ห้ามขึ้น GitHub)

ตำแหน่งโฟลเดอร์ `data/` กำหนดด้วยลำดับความสำคัญ:
1. ตัวแปรสภาพแวดล้อม `ORCA_CONSOLE_DATA_DIR` หรือ `DATA_DIR` (ใช้ได้ทั้งในโหมด Dev, Test, และกรณีเจ้าของย้ายที่เก็บ)
2. เมื่อรันเป็นโปรแกรม Windows (Tauri): ค่าเริ่มต้นแนะนำคือ **`%USERPROFILE%\.orca\console-data\`** หรือ **`%APPDATA%\orca-console\data\`** *(ดูข้อตัดสินใจข้อ 1 ใน [07-owner-decisions.md](./07-owner-decisions.md))*
3. เมื่อรันด้วย `npm start` (โหมดเว็บเดิม): ค่าเริ่มต้นคือ `./data/` ในโฟลเดอร์โปรเจกต์เหมือน `web-v1`

```text
<DATA_DIR>/
├── settings.json               # การตั้งค่าระบบ (path ต่างๆ, ค่ายผู้ประสาน, hash รหัสผ่าน, พอร์ต, blocked กลาง)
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
> - `opencodeGo` มี `slugPattern` เช่น `opencode-go/deepseek-v4.1-flash-{effort}` และ `antigravity` มี `slugPattern` เช่น `claude-opus-5-5-{effort}` → ควรส่งผ่านหรืออ้างอิงได้ใน `active-profile.json` เพื่อให้บอทประกอบชื่อ model slug ตอนเรียก `orca orchestration worker-start` ได้ถูกต้องไม่พลาด!

### 1.3.2 `data/settings.json`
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
    "bindHost": "0.0.0.0",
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
*หมายเหตุ: `server.tailscaleUrl` เป็นค่าที่ผู้ใช้กรอกเองหรือดึงอัตโนมัติจาก `tailscale status --json` (read-only) เพื่อสร้าง QR Code ให้มือถือสแกน*

### 1.3.3 `data/departments-config.json` (รายชื่อแผนกอัตโนมัติ + แก้ไขเอง)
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
1. รัน `orca bot list --json` (read-only, timeout 5 วิ, มี cache ลง `discoveredBotsCache` กรณี Orca ยังไม่พร้อม)
2. อ่าน `result.bots[]` แต่ละตัว:
   - พยายามจับคู่ `bot.name` (ไม่สนตัวพิมพ์ใหญ่/เล็ก) กับ `departments[key].bot` ใน `departments.json` ของซันเดย์
     - ถ้าจับคู่ได้ (เช่น `Tuesday` → `development`): ใช้ `key = "development"` และ `label = departments.development.label` (`"แผนกพัฒนา"`) เพื่อคง key เดิมกับโปรไฟล์ v1!
     - ถ้าเป็น **บอทใหม่** ที่ยังไม่อยู่ใน `departments.json`: สร้าง `key = slugify(bot.name)` (เช่น `thursday`) และ `label = bot.name` (แสดง `specialty` เป็นคำอธิบายย่อย) → **บอทใหม่จะขึ้นในแอปเองโดยไม่ต้องแก้โค้ด**
   - บอทที่เป็นผู้ประสานหลัก (ตรวจสอบจาก `specialty` ที่มีคำว่า coordinator/ผู้ประสาน หรือชื่อ `Friday` เมื่อสร้าง config ครั้งแรก): ใส่ป้าย `isCoordinator: true` และตั้งค่าเริ่มต้นใน `hiddenKeys` (ผู้ใช้กด "แสดง" คืนได้ตลอดเวลา)
3. นำ `customDepartments` มารวมต่อท้าย และนำ `overrides` มาทับชื่อ/ลำดับ และกรองตาม `hiddenKeys` (หน้าหลักซ่อนไว้ ส่วนหน้า "จัดการแผนก" เห็นทั้งหมดเพื่อเปิด/ปิดได้)

### 1.3.4 `data/profiles/<slug>-<id8>.json` (Schema v2)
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
| `workers` / `reviewers` / `escalation.escalationWorkers` | UI สร้างช่องว่างเริ่มต้น **3 ช่อง (หลัก 1 + สำรอง 2)** | กดเพิ่มได้สูงสุด **10 ตัวสำรอง** (รวมสูงสุด **11 รายการ**: หลัก 1 + สำรอง 10); ห้ามซ้ำภายในรายการเดียวกัน; ตอนบันทึกตัดช่องที่ยังไม่ได้เลือกออก (หรือเตือนถ้ายังเลือกไม่ครบ) |
| `reviewersEnabled` | `false` | เปิด/ปิดต่อแผนก |
| `escalation.enabled` | `true` | เปิด/ปิด การยกระดับคนทำ |
| `escalation.failThreshold` | `2` | จำนวนเต็ม `1..10` (จำนวนรอบไม่ผ่านก่อนยกระดับ) |
| `escalation.strategy` | `"increase_effort"` | `"increase_effort"` \| `"fallback_list"` (ถ้าเลือก `"fallback_list"` แต่ `escalationWorkers` ว่าง ให้ fallback ใช้ `"increase_effort"` อัตโนมัติ) |
| `escalation.maxEffort` | `"high"` | ต้องเป็นค่าที่มีในรายการ `efforts` ของโมเดลหลัก (ถ้าโมเดลไม่มี `high` เลือกระดับสูงสุดที่มีไม่เกิน `high` หรือแสดงให้เลือกเฉพาะที่โมเดลมี) |
| `escalation.returnToDesignOnFailure` | `true` | `true` = ส่งกลับแก้แบบเมื่อยกระดับแล้วยังไม่ผ่าน; `false` = วนแก้ต่อ |
| `coordinatorFallback` | `false` | `true` = อนุญาตให้ผู้ประสานตัดสินเลือกเองเมื่อทุกตัวในรายการใช้ไม่ได้ (ยังต้องเคารพ `blocked`!) |
| `swarm.enabled` | `false` | เปิด/ปิด Swarm mode |
| `swarm.maxWorkers` | `3` | จำนวนเต็ม `2..5` (ค่าเริ่มต้น 3, สูงสุด 5) |
| `swarm.reviewerRatio` | `"1:1"` | ค่าคงที่ `"1:1"` (คนตรวจ 1:1 กับคนทำ ตามนโยบาย) |
| `swarm.quotaGuardMinRemainingPercent` | `30` | จำนวนเต็ม `0..90` (อ้างอิงรายงานแซทเทอร์เดย์; 0 = ปิดเกณฑ์เสริม ใช้เฉพาะเกณฑ์ซันเดย์) |
| `autoPick.enabled` | `false` | เปิด/ปิด การสลับลำดับตามโควตา |
| `blocked` | `[]` | รายการกฎห้ามใช้ `{ id, provider, model, effort, reason? }` โดย `model` และ `effort` ใส่ `"*"` เพื่อห้ามทั้งหมดได้ |

### 1.3.5 `data/active-profile.json` (★ ไฟล์ที่บอทอ่านตรงได้)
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
> - บอทสามารถอ่านเฉพาะไฟล์ `active-profile.json` ไฟล์เดียวก็ได้ครบทั้ง `coordinatorProvider`, `globalBlocked`, `blocked`, `escalation`, `swarm`, `autoPick`

### 1.3.6 `data/sessions.json` (รองรับรีสตาร์ทแอปและจำล็อกอิน 30 วัน)
```json
{
  "schemaVersion": 1,
  "sessions": [
    {
      "tokenHash": "<sha256-hex-of-raw-token>",
      "createdAt": 1795763000000,
      "expiresAt": 1798355000000,
      "rememberMe": true,
      "clientType": "android-webview",
      "label": "Pixel / Android"
    }
  ]
}
```
- **ห้ามเก็บ raw token** ในไฟล์ เก็บเฉพาะ `SHA-256(token)`
- อายุเซสชัน: เว็บปกติ **7 วัน** (`604800` วินาที), เมื่อติ๊ก **"จำการเข้าสู่ระบบ 30 วัน"** (รวมถึงแอป Android) = **30 วัน** (`2592000` วินาที)
- เมื่อเปลี่ยนรหัสผ่านหรือกด "ออกจากระบบทุกเครื่อง" ให้ล้าง `sessions.json` ทันที

---

## 1.4 การออกแบบ Auto-pick (เสนอชื่อใหม่: "สลับค่ายตามโควตา" / `quotaReorder`)

### 1.4.1 แหล่งข้อมูลโควตาและการดึงข้อมูล (Read-only)
1. **แหล่งหลัก:** อ่านไฟล์ `%USERPROFILE%\.orca\bots\sunday\data\readings\latest.json` (และ `thresholds.json`)
   - ข้อดี: เร็ว (<5ms), มีข้อมูลผ่านการตีความ pool ของ Antigravity (`flash` / `argon`) และเกณฑ์ `reserveProvider` จากซันเดย์แล้ว
   - ตรวจอายุข้อมูล: ดู `runAtUtc` เทียบกับ `maxCacheAgeMinutes` (15 นาทีใน `thresholds.json`)
2. **แหล่งสำรอง (Fallback):** ถ้าไฟล์ไม่มี อ่านไม่ได้ หรือเก่ากว่า 15 นาที
   - รันคำสั่ง `orca account list --json` แบบ read-only (timeout 10 วินาที)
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
     - หมายเหตุ: ค่ายที่เหลือ 98% และจะรีเซ็ตใน 3 ชั่วโมง (`98 / 3 = 32.7`) จะได้คะแนนสูงกว่าค่ายที่เหลือ 95% แต่รีเซ็ตใน 100 ชั่วโมง (`95 / 100 = 0.95`) → ดึงโควตาที่กำลังจะรีเซ็ตมาใช้ให้คุ้มก่อน!
   - เรียงจาก `burnUrgency` มากไปน้อย; ถ้าต่างกันน้อยกว่า `1.0` (ถือว่าใกล้เคียงกัน) หรืออยู่ค่ายเดียวกัน ให้คงลำดับเดิมที่เจ้าของเรียงไว้
5. **ผลลัพธ์:** คืน `{ orderedChoices, explanations }` เพื่อแสดงบน UI (ปุ่ม "ดูลำดับที่ Auto-pick เลือกตอนนี้") และให้บอทเรียก endpoint `GET /api/autopick/preview?dept=<key>` หรือใช้สูตรเดียวกันตอนเริ่มงานได้

---

## 1.5 การออกแบบ Swarm Mode ใน Orca Console

อ้างอิงจากรายงานวิจัยของแซทเทอร์เดย์ (`2026-11-27-swarm-mode.md`):
- **บทบาทของ Orca Console:** เป็นจุดตั้งค่านโยบาย (Policy) ต่อแผนก แล้วเขียนลง `active-profile.json` เพื่อให้ **Friday** และ **หัวหน้าแผนก** อ่านไปปฏิบัติ เนื่องจาก `orca orchestration` ยังไม่มี flag `--swarm` ในตัว CLI
- **กฎที่บังคับใน schema และ UI:**
  - เปิด/ปิด ต่อแผนก (ค่าเริ่มต้น **ปิด**)
  - จำนวน Worker สูงสุดพร้อมกัน: ค่าเริ่มต้น **3**, ช่วงที่เลือกได้ **2–5** (UI แสดงหมายเหตุว่าคู่มือ Orca แนะนำเริ่ม batch ละ ~4 ตัว และเมื่อเปิด 5 ตัวพร้อมคนตรวจ 1:1 อาจมีเซสชันหมุนพร้อมกันสูงสุด 5–10 ตัว)
  - **คนตรวจ 1:1 กับคนทำ:** แสดงเป็นกฎระบบอัตโนมัติ (ถ้าเปิด Swarm ในแผนกที่ปิด "คนตรวจ" ไว้ ให้แสดงคำเตือนแจ้งเจ้าของว่าแผนกนี้ปิดคนตรวจอยู่)
  - **Quota Guard:** ก่อนเปิด Swarm ให้หัวหน้าแผนก/Friday ตรวจกับซันเดย์ว่าค่ายหลักมีโควตาคงเหลือไม่ต่ำกว่า `quotaGuardMinRemainingPercent` (ค่าเริ่มต้น 30%) ถ้าต่ำกว่าให้ลดโหมดลงเป็นทำทีละตัว (Sequential)

---

## 1.6 การเตรียมโครงแอป Android (เฟส 3 — งานแยกภายหลัง)

รอบนี้ยัง **ไม่สร้างโค้ดแอป Android** แต่เตรียมโครงสร้างและ API ฝั่งเซิร์ฟเวอร์ให้พร้อมตั้งแต่วันนี้:

### สถาปัตยกรรมที่เตรียมไว้สำหรับ Android
- **รูปแบบ:** แอป Android Native แบบบาง (Kotlin + Android WebView) ทำหน้าที่เป็นตัวห่อหน้าเว็บจากเครื่องคอม Windows
- **การเชื่อมต่อ:**
  - ตั้งค่าได้ 2 URL: `LAN URL` (`http://<LAN-IP>:3000`) และ `Tailscale URL` (`https://<machine>.<tailnet>.ts.net`)
  - สลับอัตโนมัติ: ลอง ping `/api/health` ที่ LAN ก่อน (timeout 1.5 วิ) ถ้าไม่เจอ (อยู่นอกบ้าน) สลับไป Tailscale URL ทันที
- **จำล็อกอิน 30 วัน:**
  - Backend (รอบนี้ทำรองรับไว้เลย) เพิ่มพารามิเตอร์ `rememberMe: true` ใน `POST /api/login` → ออก session อายุ **30 วัน** บันทึกลง `data/sessions.json` พร้อมรองรับทั้ง Cookie และ Header `Authorization: Bearer <token>` (สำหรับกรณี Android WebView ต้องการเก็บ token ใน `EncryptedSharedPreferences` และ inject header หรือ sync cookie)
  - Endpoint `GET /api/auth-state` คืน `expiresAt` เพื่อให้แอปแสดงวันหมดอายุและขอต่ออายุได้
- **อัปเดตตัวเองจากในแอป Android:**
  - Backend/GitHub Releases ปล่อยไฟล์ `android-latest.json` (`{ versionCode, versionName, apkUrl, sha256, releaseNotes }`)
  - แอป Android เช็กเวอร์ชันตอนเปิดแอป → ดาวน์โหลด APK → ตรวจค่า `sha256` → เปิดระบบติดตั้ง APK ของ Android (`FileProvider` + สิทธิ์ `REQUEST_INSTALL_PACKAGES`)
- **กุญแจเซ็นแอป (Signing Keystore):**
  - สร้างไฟล์ `orca-console-release.jks` เก็บไว้ **นอก GitHub** (เช่น `%USERPROFILE%\.orca\secrets\android\` + สำรองแยกในที่ปลอดภัยของเจ้าของ)
  - ใส่ `*.jks`, `*.keystore`, `keystore.properties` ใน `.gitignore` ตั้งแต่รอบนี้เพื่อกันเผลอ commit

### สิ่งที่ต้องทำในรอบนี้เพื่อรองรับ Android ล่วงหน้า
1. Backend มี `GET /api/health` (ไม่ต้องล็อกอิน, คืน `{ ok: true, version, mode }`)
2. `POST /api/login` รองรับ `{ password, rememberMe: boolean, clientType?: string }` และรองรับ `Authorization: Bearer <token>` ควบคู่กับ Cookie
3. `public/` UI ออกแบบให้รองรับ Mobile viewport, Safe Area (`env(safe-area-inset-*)`), และปุ่มแตะขนาด ≥44px ตั้งแต่วันนี้
4. สร้าง `android/README.md` เก็บสเปกและโครงโฟลเดอร์ไว้ใน repo (และเพิ่ม rule กัน keystore ใน `.gitignore`)
