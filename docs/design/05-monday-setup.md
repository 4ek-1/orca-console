# 5. งานติดตั้งเครื่องมือบนคอมที่ "มันเดย์ (Monday)" ต้องทำ

เฟสนี้ดำเนินการโดยแผนกระบบและเครื่องมือ (**มันเดย์ / Monday**):
- **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5)
- **คนตรวจ:** Codex `gpt-6.2-sol` (`medium`)

> **หมายเหตุสำคัญ (รอบที่ 3 — 28 พ.ย.):**
> - อัปเดตสถานะจริงจากการติดตั้งของมันเดย์แล้ว (**VS2022 Build Tools 17.14**, **Rust 1.100**, **tauri-cli 2.12.6**, **Tailscale 1.104.7** ติดตั้งแล้ว)
> - แก้จุดที่พบจากการรันจริง: แยกตั้ง **ExecutionPolicy** ทั้ง Windows PowerShell 5.1 และ PowerShell 7, เรียก **`vswhere`** ทีละ property, แก้บั๊กสคริปต์ 5.4 ให้เก็บชื่อรายการก่อนเข้า `try`, และ **ลบรายการ Firewall ออกทั้งหมด** เพราะแอปฟังเฉพาะ loopback (`127.0.0.1`) ในทุกโหมด
> - เพิ่มงานใหม่ตามคำตัดสิน 28 พ.ย.: ขั้นตอนล็อกอิน/เปิด Funnel ของ Tailscale (ทำเมื่อเจ้าของพร้อม ไม่เปิด Funnel อัตโนมัติตอนติดตั้ง) และการติดตั้ง **`cloudflared`** (ทำ **เฉพาะเมื่อเจ้าของเลือกใช้โหมด Cloudflare Tunnel** เท่านั้น)

---

## 5.1 สถานะเครื่องปัจจุบัน (อัปเดตจากผลติดตั้งจริงของมันเดย์ ณ วันที่ 2026-11-28)

| เครื่องมือ | สถานะปัจจุบัน | รายละเอียดที่พบ / เกณฑ์ขั้นต่ำ |
|---|---|---|
| Windows OS | **มีแล้ว** | Windows NT `10.0.26300.0` (Windows 11) |
| **Node.js & npm** | **มีแล้ว (ผ่านขั้นต่ำ)** | พบ `Node.js v26.7.0`, `npm 11.19.0` — **เกณฑ์ขั้นต่ำของโปรเจกต์: Node.js 22 LTS ขึ้นไป** (`https://nodejs.org/`) · **ต้องตรวจ ExecutionPolicy แยกทั้ง PowerShell 5.1 และ PowerShell 7** |
| Git & GitHub CLI (`gh`) | **มีแล้ว** | `git 2.56.0.windows.2`, `gh` อยู่ใน PATH (commit ใช้อีเมล GitHub noreply แล้ว) |
| `winget` | **มีแล้ว** | พร้อมใช้ติดตั้งโปรแกรม |
| `orca` CLI | **มีแล้ว** | `%USERPROFILE%\AppData\Local\Programs\orca\resources\bin\orca.exe` |
| **Microsoft Edge WebView2 Runtime** | **มีแล้ว** | เวอร์ชัน `158.0.4370.45` (พร้อมใช้กับ Tauri v2) |
| **Visual Studio 2022 Build Tools (MSVC)** | **ติดตั้งแล้ว** | **VS2022 Build Tools `17.14`** (ตรวจด้วย `vswhere` ทีละ property) |
| **Rust Toolchain (`rustup`, `rustc`, `cargo`)** | **ติดตั้งแล้ว** | **Rust `1.100`** (`stable-x86_64-pc-windows-msvc`) |
| **Tauri CLI v2** | **ติดตั้งแล้ว** | **`tauri-cli 2.12.6`** |
| **Tailscale (Windows)** | **ติดตั้งแล้ว (ยังไม่ได้ล็อกอิน)** | **Tailscale `1.104.7`** — ติดตั้งแล้วแต่สถานะ `Logged out.` (Funnel/Serve จะเปิดเมื่อเจ้าของล็อกอินและกดเปิดในหน้าตั้งค่า ไม่เปิดตอนติดตั้ง) |
| **`cloudflared` (Cloudflare Tunnel)** | **ทางเลือก (ยังไม่ลง)** | ติดตั้ง **เฉพาะเมื่อเจ้าของเลือกใช้โหมด Cloudflare Tunnel** (ต้องมีโดเมนส่วนตัว ~$11/ปี) |
| **โฟลเดอร์ข้อมูลถาวร `console-data`** | **ตรวจ/สร้างให้พร้อม** | ตำแหน่งที่เจ้าของตัดสินแล้ว: `%USERPROFILE%\.orca\console-data\` (เก็บ `settings.json`, `devices.json`, `sessions.json`, `profiles/`, `active-profile.json`, `backups/`) |
| **Tauri Updater Signing Keypair** | **ตรวจ/สร้างให้พร้อม** | เก็บนอก GitHub ที่ `%USERPROFILE%\.orca\secrets\orca-console\` |
| **สภาพเครือข่ายบ้าน** | **ยืนยันแล้ว (CGNAT)** | เน็ตบ้านอยู่หลัง ISP NAT / CGNAT → ไม่ทำ Router Port Forwarding และไม่เปิด Windows Firewall พอร์ต 3000 |

---

## 5.2 รายการงานติดตั้งและการตรวจยืนยันของมันเดย์ (ทำตามลำดับ)

### รายการที่ 1: ตั้งค่า ExecutionPolicy แยกทั้ง Windows PowerShell 5.1 และ PowerShell 7 + ยืนยัน Node.js (>= 22)
**เหตุผล (แก้จากการรันจริง):** Windows PowerShell 5.1 (`powershell.exe`) และ PowerShell 7 (`pwsh.exe`) เก็บค่า `CurrentUser` ExecutionPolicy แยกกัน การตั้งค่าในตัวเดียวจะไม่ส่งผลกับอีกตัว ทำให้รัน `npm` ในอีก shell ยังติด `PSSecurityException` ได้ จึงต้องตั้งและตรวจ **ทั้งสองตัวแยกกัน**
- **วิธีทำ:**
  ```powershell
  # 1) ตั้งค่าสำหรับ Windows PowerShell 5.1
  powershell.exe -NoProfile -Command "Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force"

  # 2) ตั้งค่าสำหรับ PowerShell 7 (ถ้าเครื่องติดตั้ง pwsh ไว้)
  if (Get-Command pwsh -ErrorAction SilentlyContinue) {
    pwsh -NoProfile -Command "Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force"
  }
  ```
- **คำสั่งตรวจว่าตั้งค่าครบและ Node ผ่านเกณฑ์:**
  ```powershell
  powershell.exe -NoProfile -Command "Get-ExecutionPolicy -Scope CurrentUser"
  if (Get-Command pwsh -ErrorAction SilentlyContinue) {
    pwsh -NoProfile -Command "Get-ExecutionPolicy -Scope CurrentUser"
  }
  node -v
  npm -v
  node -e "const major = Number(process.versions.node.split('.')[0]); if (major < 22) process.exit(1); console.log('Node OK:', process.version)"
  ```
- **ผลที่คาดหวัง:** ทั้ง PowerShell 5.1 และ PowerShell 7 (ถ้ามี) แสดง `RemoteSigned`, `npm -v` ทำงานได้โดยไม่ติดบล็อก, และ Node ผ่านเกณฑ์ `>= 22`

---

### รายการที่ 2: Visual Studio 2022 Build Tools (MSVC + Windows SDK) — *[สถานะ: ติดตั้งแล้ว 17.14]*
**เหตุผล:** Rust (`x86_64-pc-windows-msvc`) และ Tauri v2 ต้องใช้ linker (`link.exe`) และ Windows SDK
- **วิธีติดตั้ง (สำหรับเครื่องใหม่เท่านั้น — เครื่องนี้ติดตั้งแล้ว):**
  ```powershell
  winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --source winget --override "--quiet --wait --norestart --nocache --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
  ```
- **คำสั่งตรวจยืนยัน (แก้จากการรันจริง — ต้องเรียก `-property` ทีละตัว ห้ามส่ง `-property` ซ้ำในคำสั่งเดียว):**
  ```powershell
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property displayName
  & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationVersion
  ```
- **ผลที่คาดหวัง:** บรรทัดแรกแสดง `Visual Studio Build Tools 2022` และบรรทัดที่สองแสดงเลขเวอร์ชัน (เครื่องนี้คือ `17.14.x`)

---

### รายการที่ 3: Rust Toolchain (`rustup`, `rustc`, `cargo`) — *[สถานะ: ติดตั้งแล้ว 1.100]*
**เหตุผล:** ใช้คอมไพล์เปลือกแอป Windows (`src-tauri/`) ของ Tauri v2
- **วิธีติดตั้ง (สำหรับเครื่องใหม่เท่านั้น — เครื่องนี้ติดตั้งแล้ว):**
  ```powershell
  winget install --id Rustlang.Rustup --exact --source winget
  rustup default stable-x86_64-pc-windows-msvc
  ```
- **คำสั่งตรวจยืนยัน:**
  ```powershell
  rustc --version
  cargo --version
  rustup show active-toolchain
  ```
- **ผลที่คาดหวัง:** `rustc 1.100.x`, `cargo 1.100.x`, active toolchain เป็น `stable-x86_64-pc-windows-msvc`

---

### รายการที่ 4: WebView2 Runtime & Tauri CLI v2 — *[สถานะ: ติดตั้งแล้ว tauri-cli 2.12.6]*
**เหตุผล:** WebView2 แสดง UI ของแอป Windows และ Tauri CLI ใช้ build/dev/signer
- **วิธีติดตั้ง (สำหรับเครื่องใหม่เท่านั้น — เครื่องนี้ติดตั้งแล้ว):**
  ```powershell
  cargo install tauri-cli --version "^2" --locked
  ```
- **คำสั่งตรวจยืนยัน:**
  ```powershell
  Get-ItemProperty "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" | Select-Object name, pv
  cargo tauri --version
  ```
- **ผลที่คาดหวัง:** WebView2 เวอร์ชัน `>= 120` (`158.0.4370.45`), `cargo tauri --version` แสดง `tauri-cli 2.12.6`

---

### รายการที่ 5: Tailscale (`1.104.7` ติดตั้งแล้ว) และขั้นตอนเตรียมล็อกอิน / เปิด Funnel (ทำเมื่อเจ้าของพร้อมใช้งาน)
**เหตุผล:** แอปฟังเฉพาะ `127.0.0.1:<port>` และรองรับทั้ง **Tailscale Funnel (ค่าเริ่มต้น — มือถือไม่ต้องลงแอป)** และ **Tailscale ส่วนตัว (`tailscale serve`)** โดยการเปิด/ปิดจริงจะทำจาก **หน้าตั้งค่าของ Orca Console บนเครื่องคอมหลัก** (ไม่เปิด Funnel ค้างไว้ตั้งแต่ตอนติดตั้ง)
- **สถานะปัจจุบัน:** Tailscale **`1.104.7`** ติดตั้งอยู่แล้วบนเครื่อง แต่ยัง **`Logged out.`**
- **วิธีติดตั้ง (สำหรับเครื่องใหม่เท่านั้น):**
  ```powershell
  winget install --id Tailscale.Tailscale --exact --source winget
  ```
- **ขั้นตอนที่เจ้าของต้องทำเองเมื่อพร้อมเปิดใช้งานระยะไกล (Interactive Login + Tailscale Admin Console):**
  1. **ล็อกอิน Tailscale บนเครื่องคอมนี้:** คลิกไอคอน Tailscale ที่ System Tray → กด **Log in** (หรือรัน `tailscale login`) แล้วล็อกอินบัญชี Tailscale ของเจ้าของในเบราว์เซอร์
  2. **เปิดสิทธิ์ใน Tailscale Admin Console (ทำครั้งเดียวต่อ tailnet):**
     - ไปที่ **DNS** → เปิด **MagicDNS** และเปิด **HTTPS Certificates**
     - สำหรับ **Tailscale Funnel (ค่าเริ่มต้น)**: ไปที่ **Access Controls (ACL)** เพื่ออนุญาตสิทธิ์ `funnel` ให้โหนดของเครื่องนี้ (หรือกดลิงก์ยืนยันที่ Tailscale สร้างให้ตอนสั่งเปิด Funnel ครั้งแรกจากหน้าตั้งค่า Orca Console)
  3. **เปิดใช้งานจากหน้าตั้งค่าในแอป Orca Console:** หลังติดตั้งและตั้งรหัสผ่าน Orca Console บนคอมเสร็จแล้ว ให้เปิดแท็บ **"การตั้งค่า"** → เลือก **`Tailscale Funnel (ค่าเริ่มต้น)`** (หรือ `Tailscale ส่วนตัว`) แล้วกดเปิดใช้งาน — แอปจะสั่ง `tailscale funnel --bg http://127.0.0.1:3000` (หรือ `tailscale serve --bg http://127.0.0.1:3000`) และแสดงลิงก์ + QR Code ให้เอง
  4. *(กรณีเลือกโหมด **Tailscale ส่วนตัว (`serve`)** เท่านั้น)*: ติดตั้งแอป Tailscale บนมือถือและล็อกอินบัญชีเดียวกัน (ถ้าใช้ **Tailscale Funnel** มือถือ **ไม่ต้องลงแอป**)
- **คำสั่งตรวจยืนยันของมันเดย์:**
  ```powershell
  tailscale version
  tailscale status
  ```
- **ผลที่คาดหวัง:** `tailscale version` แสดง `1.104.7` (หรือใหม่กว่า); `tailscale status` แสดงสถานะออนไลน์พร้อม IP `100.x.y.z` (หากยังขึ้น `Logged out.` ให้รายงานว่า **ติดตั้งพร้อมแล้ว รอเจ้าของล็อกอินเมื่อพร้อมเปิด Funnel/Serve** — ไม่ถือว่าติดตั้งล้มเหลว)

---

### รายการที่ 6: ติดตั้ง `cloudflared` (ทางเลือก — ทำ **เฉพาะเมื่อเจ้าของเลือกใช้โหมด Cloudflare Tunnel** เท่านั้น)
**เหตุผล:** ตามคำตัดสิน 28 พ.ย. โหมด **Cloudflare Tunnel (Named Tunnel + Cloudflare Access)** เป็นทางเลือกเสริมในหน้าตั้งค่า (ต้องมีโดเมนส่วนตัว ~$11/ปี; ไม่ใช้ Quick Tunnel ลิงก์สุ่มเป็นทางหลัก) หากเจ้าของยังใช้ Tailscale Funnel/Serve อยู่ **ไม่ต้องติดตั้งขั้นนี้** (ตัวเลือก Cloudflare ในหน้าตั้งค่าจะถูกปิดไว้พร้อมคำแนะนำอัตโนมัติ)
- **เงื่อนไขก่อนทำ:** เจ้าของแจ้งยืนยันว่าต้องการใช้โหมด Cloudflare Tunnel และมีโดเมนที่ผูก DNS กับ Cloudflare แล้ว
- **วิธีติดตั้ง `cloudflared`:**
  ```powershell
  winget install --id Cloudflare.cloudflared --exact --source winget
  ```
- **ขั้นตอนตั้งค่า Named Tunnel + Cloudflare Access (ทำครั้งเดียวเมื่อเจ้าของพร้อม):**
  1. ล็อกอินบัญชี Cloudflare และเลือกโดเมน:
     ```powershell
     cloudflared tunnel login
     ```
  2. สร้าง Named Tunnel ชื่อคงที่ (ตัวอย่าง `orca-console`):
     ```powershell
     cloudflared tunnel create orca-console
     cloudflared tunnel route dns orca-console orca.<your-domain.example>
     ```
  3. สร้างไฟล์ config (เช่น `%USERPROFILE%\.cloudflared\config.yml`) ชี้ `hostname: orca.<your-domain.example>` ไปยัง `service: http://127.0.0.1:3000` (ห้าม commit ไฟล์ credentials `.json` เข้า repo)
  4. ใน **Cloudflare Zero Trust Dashboard** (แผน Free ≤ 50 users): สร้าง **Access Application** ครอบ `orca.<your-domain.example>` พร้อม Policy อนุญาตเฉพาะบัญชีของเจ้าของ (Email OTP / Google / GitHub) เพื่อกั้นคนนอกก่อนถึงเครื่องคอม *(หากใช้แอป Android ในเฟส 3 ให้สร้าง Service Token เพิ่มด้วย)*
  5. เปิด **Protect with Access** ที่ connector ของ hostname นี้ โดยตั้ง `originRequest.access.required: true`
     พร้อม `teamName` และ `audTag` ของ Access application. บังคับ HTTPS ที่ edge และรักษา `Host` ของโดเมนเดิม
     ไปยัง Orca Console. ตั้ง `accessConfigured` หลังตรวจการตั้งค่านี้.
     [Cloudflare origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/#access)
  6. ให้ Orca Console สั่งเริ่ม/หยุด Named Tunnel จากหน้าตั้งค่าบนเครื่องคอมหลัก.
- **คำสั่งตรวจยืนยัน (เมื่อติดตั้งแล้ว):**
  ```powershell
  cloudflared --version
  cloudflared tunnel list
  ```
- **ผลที่คาดหวัง:** แสดงเวอร์ชัน `cloudflared` และรายชื่อ Named Tunnel ที่สร้างไว้

---

### รายการที่ 7: สร้างกุญแจเซ็นอัปเดต Tauri Updater (Minisign Keypair) นอก GitHub
**เหตุผล:** `tauri-plugin-updater` บังคับให้ไฟล์ติดตั้งทุกรุ่นบน Public GitHub Releases (`4ek-1/orca-console`) มีลายเซ็นดิจิทัล ป้องกันการปลอมแปลงไฟล์อัปเดต
- **วิธีทำ:**
  ```powershell
  New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.orca\secrets\orca-console" | Out-Null
  cargo tauri signer generate -w "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key"
  ```
  - ตั้งรหัสผ่าน (passphrase) ให้กุญแจ และ **บันทึกสำรองทั้งไฟล์ `.key` และ passphrase นอกเครื่อง/นอก GitHub**
  - คัดลอกเฉพาะ **Public Key** (`tauri-updater.key.pub`) ส่งให้ทิวส์เดย์ไปใส่ใน `src-tauri/tauri.conf.json`
  - **ห้าม** คัดลอกไฟล์ `.key` (Private key) เข้าไปใน `<โฟลเดอร์โปรเจกต์>` เด็ดขาด
- **คำสั่งตรวจยืนยัน:**
  ```powershell
  Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key"
  Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key.pub"
  # ตรวจว่าไม่มี private key หลุดเข้า <โฟลเดอร์โปรเจกต์> (รันจาก root ของ repo)
  Get-ChildItem -Path . -Recurse -Include *.key,*.pem,*.jks,*.keystore -ErrorAction SilentlyContinue
  ```
- **ผลที่คาดหวัง:** พบทั้ง `.key` และ `.key.pub` ใน `%USERPROFILE%\.orca\secrets\orca-console\` และไม่พบไฟล์กุญแจใดๆ ใน `<โฟลเดอร์โปรเจกต์>`

---

### รายการที่ 8: สร้างโฟลเดอร์ข้อมูลถาวร `%USERPROFILE%\.orca\console-data\` และตรวจไฟล์ซันเดย์
**เหตุผล:** เจ้าของตัดสินใจเลือก `%USERPROFILE%\.orca\console-data\` เป็นที่เก็บข้อมูลถาวรของรุ่นโปรแกรม Windows (เก็บ `settings.json`, `devices.json`, `sessions.json`, `profiles/`, `active-profile.json`, `backups/` แยกจาก `<โฟลเดอร์โปรเจกต์>` และไม่ขึ้น GitHub) และ Auto-pick ต้องอ่านไฟล์ `thresholds.json` และ `readings/latest.json` ของซันเดย์โดยตรง
- **วิธีทำ:**
  ```powershell
  New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.orca\console-data" | Out-Null
  ```
- **คำสั่งตรวจยืนยัน:**
  ```powershell
  Test-Path "$env:USERPROFILE\.orca\console-data"
  Test-Path "$env:USERPROFILE\.orca\bots\sunday\data\departments.json"
  Test-Path "$env:USERPROFILE\.orca\bots\sunday\data\thresholds.json"
  Test-Path "$env:USERPROFILE\.orca\bots\sunday\data\readings\latest.json"
  ```
- **ผลที่คาดหวัง:** คืน `True` ทั้ง 4 รายการ

---

## 5.3 รายการสำหรับเฟสถัดไป (Android — ยังไม่ต้องติดตั้งในรอบนี้)
บันทึกไว้เพื่อเตรียมการเมื่อเข้าเฟสสร้างแอป Android:
- JDK 17 (`winget install EclipseAdoptium.Temurin.17.JDK`)
- Android Command-line Tools / SDK (API 34+)
- Android Signing Keystore (`keytool -genkeypair ...` เก็บที่ `%USERPROFILE%\.orca\secrets\orca-console\android-release.jks` นอก GitHub)

---

## 5.4 เช็กลิสต์ตรวจรับของ Codex `gpt-6.2-sol medium` (จบเฟส 1)
มันเดย์จะถือว่าเสร็จเฟส 1 เมื่อคนตรวจรันสคริปต์ตรวจรวมด้านล่างแล้วผ่านทุกข้อบังคับ *(หมายเหตุ: สคริปต์เก็บ `$name` ก่อนเข้า `try` เพื่อให้บรรทัด `[FAIL]` แสดงชื่อรายการเสมอ, เรียก `vswhere` ทีละ property, ตรวจ ExecutionPolicy ทั้ง PS 5.1 และ PS 7, ไม่มีรายการ Firewall เพราะแอปฟังเฉพาะ loopback, และไม่บังคับให้ Tailscale ต้องล็อกอินหรือลง `cloudflared` ก่อนถึงเวลาใช้งาน)*:

```powershell
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"

@(
  @{ Name="PS 5.1 ExecutionPolicy"; Cmd={ powershell.exe -NoProfile -Command "Get-ExecutionPolicy -Scope CurrentUser" } },
  @{ Name="PS 7 ExecutionPolicy";   Cmd={ if (Get-Command pwsh -ErrorAction SilentlyContinue) { pwsh -NoProfile -Command "Get-ExecutionPolicy -Scope CurrentUser" } else { "Not installed (skip)" } } },
  @{ Name="Node >= 22";             Cmd={ node -e "const m=Number(process.versions.node.split('.')[0]); if(m<22) throw new Error(process.version); console.log(process.version)" } },
  @{ Name="npm";                    Cmd={ npm -v } },
  @{ Name="VS Build Tools Name";    Cmd={ $v = & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property displayName; if (-not $v) { throw "Missing" } else { $v } } },
  @{ Name="VS Build Tools Version"; Cmd={ $v = & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationVersion; if (-not $v) { throw "Missing" } else { $v } } },
  @{ Name="Rustc";                  Cmd={ rustc --version } },
  @{ Name="Cargo";                  Cmd={ cargo --version } },
  @{ Name="Tauri CLI";              Cmd={ cargo tauri --version } },
  @{ Name="Tailscale Installed";    Cmd={ tailscale version } },
  @{ Name="Tailscale Status (info)";Cmd={ $s = (tailscale status 2>&1) -join " "; if ($s -match "Logged out") { "Logged out (รอเจ้าของล็อกอินเมื่อพร้อมเปิด Funnel/Serve)" } else { "Online" } } },
  @{ Name="cloudflared (optional)"; Cmd={ if (Get-Command cloudflared -ErrorAction SilentlyContinue) { cloudflared --version } else { "Not installed (optional — ลงเฉพาะเมื่อเลือก Cloudflare Tunnel)" } } },
  @{ Name="Data Dir";               Cmd={ if (!(Test-Path "$env:USERPROFILE\.orca\console-data")) { throw "Missing" } else { "$env:USERPROFILE\.orca\console-data" } } },
  @{ Name="Sunday Thresholds";      Cmd={ if (!(Test-Path "$env:USERPROFILE\.orca\bots\sunday\data\thresholds.json")) { throw "Missing" } else { "OK" } } },
  @{ Name="Updater PubKey";         Cmd={ if (!(Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key.pub")) { throw "Missing" } else { "OK" } } }
) | ForEach-Object {
  $name = $_.Name
  $cmd  = $_.Cmd
  try {
    $out = (& $cmd) -join " "
    Write-Output "[OK] ${name}: $out"
  } catch {
    Write-Output "[FAIL] ${name}: $($_.Exception.Message)"
  }
}
```

---

## 5.5 สิ่งที่เปลี่ยนจากรุ่นก่อน (อัปเดตรอบที่ 3 — 28 พ.ย.)

1. **อัปเดตสถานะเครื่องมือตามการติดตั้งจริงของมันเดย์ (5.1 & 5.2):** บันทึกสถานะติดตั้งแล้วสำหรับ **VS2022 Build Tools `17.14`**, **Rust `1.100`**, **`tauri-cli 2.12.6`**, และ **Tailscale `1.104.7`** (ยังไม่ได้ล็อกอิน)
2. **แยกตั้งค่า ExecutionPolicy ทั้ง Windows PowerShell 5.1 และ PowerShell 7 (รายการที่ 1 & 5.4):** แก้ปัญหาที่ตั้งค่าใน PowerShell รุ่นเดียวแล้วไม่ครอบคลุมอีกรุ่น
3. **แก้คำสั่ง `vswhere` ให้เรียกทีละ property (รายการที่ 2 & 5.4):** แยกคำสั่ง `-property displayName` และ `-property installationVersion` ออกจากกัน
4. **แก้บั๊กสคริปต์ตรวจรับ 5.4 และลบรายการ Firewall ออกทั้งหมด:** เก็บ `$name = $_.Name` ก่อนเข้า `try` เพื่อให้บรรทัด `[FAIL]` มีชื่อรายการครบถ้วน และลบรายการตรวจ/แก้ Windows Firewall ออกทั้งหมดเพราะแอปฟังเฉพาะ loopback (`127.0.0.1`) ในทุกโหมดการเข้าถึงระยะไกล
5. **ปรับขั้นตอน Tailscale และเพิ่ม `cloudflared` (รายการที่ 5 & 6):** เปลี่ยนจากการสั่ง `tailscale serve --bg` ตอนติดตั้ง เป็นให้เจ้าของล็อกอิน Tailscale + เปิด MagicDNS/HTTPS/Funnel ACL แล้วค่อยเปิด/สลับโหมดจากหน้าตั้งค่าของแอป (ไม่เปิด Funnel ตอนติดตั้ง) และเพิ่มขั้นตอนติดตั้ง `cloudflared` + Named Tunnel + Cloudflare Access เฉพาะเมื่อเจ้าของเลือกใช้โหมด Cloudflare Tunnel
