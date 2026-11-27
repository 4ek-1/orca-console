# 5. งานติดตั้งเครื่องมือบนคอมที่ "มันเดย์ (Monday)" ต้องทำ

เฟสนี้ดำเนินการโดยแผนกระบบและเครื่องมือ (**มันเดย์ / Monday**):
- **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5)
- **คนตรวจ:** Codex `gpt-6.2-sol` (`medium`)

---

## 5.1 สถานะเครื่องปัจจุบัน (ตรวจจริง ณ วันที่ 2026-11-27)

| เครื่องมือ | สถานะปัจจุบัน | รายละเอียดที่พบ |
|---|---|---|
| Windows OS | มีแล้ว | Windows NT `10.0.26300.0` (Windows 11) |
| Node.js & npm | มีแล้ว (ติด ExecutionPolicy) | `Node.js v26.7.0`, `npm 11.19.0` (เรียก `npm.ps1` ถูกบล็อก ต้องใช้ `npm.cmd` หรือปรับ ExecutionPolicy) |
| Git & GitHub CLI (`gh`) | มีแล้ว | `git 2.56.0.windows.2`, `gh` อยู่ใน PATH |
| `winget` | มีแล้ว | พร้อมใช้ติดตั้งโปรแกรม |
| `orca` CLI | มีแล้ว | `%USERPROFILE%\AppData\Local\Programs\orca\resources\bin\orca.exe` |
| **Microsoft Edge WebView2 Runtime** | **มีแล้ว** | เวอร์ชัน `158.0.4370.45` (พร้อมใช้กับ Tauri v2) |
| **Visual Studio C++ Build Tools (MSVC)** | **ยังไม่มี** | `vswhere` ไม่พบ `Microsoft.VisualStudio.Component.VC.Tools.x86.x64` |
| **Rust Toolchain (`rustup`, `rustc`, `cargo`)** | **ยังไม่มี** | ไม่พบใน PATH |
| **Tauri CLI** | **ยังไม่มี** | ยังไม่ได้ติดตั้ง |
| **Tailscale (Windows)** | **ยังไม่มี** | ไม่พบใน PATH |
| **Tauri Updater Signing Keypair** | **ยังไม่มี** | ต้องสร้างและเก็บนอก GitHub |

---

## 5.2 รายการงานติดตั้งของมันเดย์ (ทำตามลำดับ)

### รายการที่ 1: ปรับ PowerShell ExecutionPolicy ระดับ CurrentUser
**เหตุผล:** ปัจจุบัน `npm` ใน PowerShell ถูกบล็อก (`PSSecurityException`) ทำให้สคริปต์และบอทพัฒนาสะดุด
- **วิธีทำ:**
  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force
  ```
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  Get-ExecutionPolicy -Scope CurrentUser
  npm -v
  ```
- **ผลที่คาดหวัง:** แสดง `RemoteSigned` และ `npm -v` คืนเลขเวอร์ชัน (`11.x`) โดยไม่ขึ้น error

---

### รายการที่ 2: ติดตั้ง Visual Studio C++ Build Tools (MSVC + Windows SDK)
**เหตุผล:** Rust บน Windows (`x86_64-pc-windows-msvc`) และ Tauri v2 ต้องใช้ linker (`link.exe`) และ Windows SDK จาก C++ Build Tools
- **วิธีทำ:**
  ```powershell
  winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --source winget --override "--quiet --wait --norestart --nocache --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
  ```
  *(หมายเหตุ: ต้องใช้สิทธิ์ Administrator / UAC — หากไม่สามารถกด UAC อัตโนมัติได้ ให้แจ้งเจ้าของกดอนุญาต)*
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property displayName -property installationVersion
  ```
- **ผลที่คาดหวัง:** แสดงชื่อ `Visual Studio Build Tools 2022` และเลขเวอร์ชัน (ไม่ว่างเปล่า)

---

### รายการที่ 3: ติดตั้ง Rust Toolchain (`rustup`, `rustc`, `cargo`)
**เหตุผล:** ใช้คอมไพล์เปลือกแอป Windows (`src-tauri/`) ของ Tauri v2
- **วิธีทำ:**
  ```powershell
  winget install --id Rustlang.Rustup --exact --source winget
  # เปิด shell ใหม่หรือเพิ่ม %USERPROFILE%\.cargo\bin เข้า PATH แล้วตั้ง default toolchain:
  rustup default stable-x86_64-pc-windows-msvc
  ```
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  rustc --version
  cargo --version
  rustup show active-toolchain
  ```
- **ผลที่คาดหวัง:** `rustc 1.xx.x`, `cargo 1.xx.x`, active toolchain เป็น `stable-x86_64-pc-windows-msvc`

---

### รายการที่ 4: ยืนยัน WebView2 Runtime และติดตั้ง Tauri CLI v2
**เหตุผล:** ยืนยันว่า WebView2 พร้อมใช้งาน และเตรียม Tauri CLI สำหรับ build/dev/signer
- **วิธีทำ:**
  - WebView2 มีอยู่แล้ว (`158.0.4370.45`) ไม่ต้องลงใหม่
  - ติดตั้ง Tauri CLI v2 (เลือกแบบ cargo global เพื่อให้ใช้คำสั่ง `cargo tauri` ได้ทุก worktree, และโปรเจกต์จะมี `@tauri-apps/cli` ใน `devDependencies` ด้วย):
    ```powershell
    cargo install tauri-cli --version "^2" --locked
    ```
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  Get-ItemProperty "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" | Select-Object name, pv
  cargo tauri --version
  ```
- **ผลที่คาดหวัง:** WebView2 แสดงเวอร์ชัน `>= 120`, `cargo tauri --version` แสดง `tauri-cli 2.x.x`

---

### รายการที่ 5: ติดตั้งและตั้งค่า Tailscale (สำหรับการเข้าถึงนอกบ้าน)
**เหตุผล:** ให้มือถือ/แอป Android เข้าถึง Orca Console จากนอกบ้านได้อย่างปลอดภัยผ่าน HTTPS โดยไม่ต้องเปิดพอร์ต Router
- **วิธีทำ:**
  ```powershell
  winget install --id Tailscale.Tailscale --exact --source winget
  ```
  - **ขั้นที่เจ้าของต้องทำเอง (Interactive Login):** กดเปิดแอป Tailscale ที่ System Tray → ล็อกอินบัญชี Tailscale ของเจ้าของ (และลงแอป Tailscale บนมือถือด้วยบัญชีเดียวกัน)
  - หลังจากเจ้าของล็อกอินแล้ว รันคำสั่งเปิด HTTPS Serve ชี้มาพอร์ต 3000 (ทำครั้งเดียว):
    ```powershell
    tailscale serve --bg http://127.0.0.1:3000
    ```
    *(หมายเหตุ: ต้องเปิด MagicDNS และ HTTPS Certificates ใน Tailscale Admin Console ของเจ้าของ 1 ครั้ง — **ต้องค้นเพิ่ม/ตรวจหน้า Tailscale Admin Console** หากขึ้นข้อความให้กดเปิดสิทธิ์ `tailscale serve`)*
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  tailscale version
  tailscale status
  tailscale serve status
  ```
- **ผลที่คาดหวัง:** แสดงเวอร์ชัน Tailscale, สถานะเครื่องออนไลน์พร้อม IP `100.x.y.z`, และ `tailscale serve status` แสดง URL `https://<machine>.<tailnet>.ts.net` ชี้ไป `http://127.0.0.1:3000`

---

### รายการที่ 6: ตั้งค่า Windows Firewall Rule (เฉพาะ Private Network)
**เหตุผล:** อนุญาตให้มือถือใน Wi-Fi บ้านเข้า `http://<LAN-IP>:3000` ได้ แต่ **ไม่อนุญาต** ในเครือข่าย Public (เช่น Wi-Fi ร้านกาแฟ)
- **วิธีทำ (ต้องใช้สิทธิ์ Administrator):**
  ```powershell
  New-NetFirewallRule -DisplayName "Orca Console (LAN Private)" `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 `
    -Profile Private
  ```
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  Get-NetFirewallRule -DisplayName "Orca Console (LAN Private)" | Select-Object DisplayName, Enabled, Profile, Direction, Action
  ```
- **ผลที่คาดหวัง:** `Enabled: True`, `Profile: Private`, `Action: Allow`

---

### รายการที่ 7: สร้างกุญแจเซ็นอัปเดต Tauri Updater (Minisign Keypair) นอก GitHub
**เหตุผล:** `tauri-plugin-updater` บังคับให้ไฟล์ติดตั้งทุกรุ่นมีลายเซ็นดิจิทัล ป้องกันการปลอมแปลงไฟล์อัปเดต
- **วิธีทำ:**
  ```powershell
  New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.orca\secrets\orca-console" | Out-Null
  cargo tauri signer generate -w "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key"
  ```
  - ตั้งรหัสผ่าน (passphrase) ให้กุญแจ และ **บันทึกสำรองทั้งไฟล์ `.key` และ passphrase นอกเครื่อง/นอก GitHub**
  - คัดลอกเฉพาะ **Public Key** (`tauri-updater.key.pub`) ส่งให้ทิวส์เดย์ไปใส่ใน `src-tauri/tauri.conf.json`
  - **ห้าม** คัดลอกไฟล์ `.key` (Private key) เข้าไปในโฟลเดอร์ repo `orca-console` เด็ดขาด!
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key"
  Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key.pub"
  # ตรวจว่าไม่มี private key หลุดเข้า repo
  Get-ChildItem -Path "$env:USERPROFILE\orca\workspaces\orca-console" -Recurse -Include *.key,*.jks -ErrorAction SilentlyContinue
  ```
- **ผลที่คาดหวัง:** พบทั้ง `.key` และ `.key.pub` ใน `%USERPROFILE%\.orca\secrets\orca-console\` และไม่พบไฟล์กุญแจใดๆ ใน repo

---

### รายการที่ 8: เตรียมโฟลเดอร์ข้อมูลถาวร (ตามข้อตัดสินใจเจ้าของ)
- สร้างโฟลเดอร์ `DATA_DIR` ถาวร (เช่น `%USERPROFILE%\.orca\console-data\` หรือ `%APPDATA%\orca-console\data\`) และตรวจสอบสิทธิ์อ่านไฟล์ซันเดย์:
- **คำสั่งตรวจว่าพร้อม:**
  ```powershell
  Test-Path "$env:USERPROFILE\.orca\bots\sunday\data\departments.json"
  Test-Path "$env:USERPROFILE\.orca\bots\sunday\data\thresholds.json"
  Test-Path "$env:USERPROFILE\.orca\bots\sunday\data\readings\latest.json"
  ```
- **ผลที่คาดหวัง:** คืน `True` ทั้ง 3 ไฟล์

---

## 5.3 รายการสำหรับเฟสถัดไป (Android — ยังไม่ต้องติดตั้งในรอบนี้)
บันทึกไว้เพื่อเตรียมการเมื่อเข้าเฟสสร้างแอป Android:
- JDK 17 (`winget install EclipseAdoptium.Temurin.17.JDK`)
- Android Command-line Tools / SDK (API 34+)
- Android Signing Keystore (`keytool -genkeypair ...` เก็บที่ `%USERPROFILE%\.orca\secrets\orca-console\android-release.jks` นอก GitHub)

---

## 5.4 เช็กลิสต์ตรวจรับของ Codex `gpt-6.2-sol medium` (จบเฟส 1)
มันเดย์จะถือว่าเสร็จเฟส 1 เมื่อคนตรวจรันสคริปต์ตรวจรวมด้านล่างแล้วผ่านทุกข้อ (ยกเว้นขั้นล็อกอิน Tailscale ถ้าเจ้าของยังไม่ได้กดล็อกอิน ให้รายงานสถานะชัดว่ารอเจ้าของล็อกอิน):
```powershell
@(
  @{ Name="Node"; Cmd={ node -v } },
  @{ Name="npm"; Cmd={ npm -v } },
  @{ Name="Rustc"; Cmd={ rustc --version } },
  @{ Name="Cargo"; Cmd={ cargo --version } },
  @{ Name="Tauri CLI"; Cmd={ cargo tauri --version } },
  @{ Name="Tailscale"; Cmd={ tailscale version } },
  @{ Name="Firewall Private"; Cmd={ (Get-NetFirewallRule -DisplayName "Orca Console (LAN Private)" -ErrorAction Stop).Enabled } },
  @{ Name="Updater PubKey"; Cmd={ Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key.pub" } }
) | ForEach-Object {
  try { $out = (& $_.Cmd) -join " "; Write-Output "[OK] $($_.Name): $out" }
  catch { Write-Output "[FAIL] $($_.Name): $($_.Exception.Message)" }
}
```
