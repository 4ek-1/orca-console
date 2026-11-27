# 5. งานติดตั้งเครื่องมือบนคอมที่ "มันเดย์ (Monday)" ต้องทำ

เฟสนี้ดำเนินการโดยแผนกระบบและเครื่องมือ (**มันเดย์ / Monday**):
- **คนทำ:** OpenCode `deepseek-v4.1-flash-low` (ยกระดับสูงสุด `high`, Swarm ≤ 5)
- **คนตรวจ:** Codex `gpt-6.2-sol` (`medium`)

---

## 5.1 สถานะเครื่องปัจจุบัน (ตรวจจริง ณ วันที่ 2026-11-27)

| เครื่องมือ | สถานะปัจจุบัน | รายละเอียดที่พบ / เกณฑ์ขั้นต่ำ |
|---|---|---|
| Windows OS | มีแล้ว | Windows NT `10.0.26300.0` (Windows 11) |
| **Node.js & npm** | **มีแล้ว (ผ่านขั้นต่ำ, ติด ExecutionPolicy)** | พบ `Node.js v26.7.0`, `npm 11.19.0` — **เกณฑ์ขั้นต่ำของโปรเจกต์: Node.js 22 LTS ขึ้นไป** (ลิงก์ติดตั้งสำหรับเครื่องอื่น: `https://nodejs.org/`) · เรียก `npm.ps1` ถูกบล็อก ต้องปรับ ExecutionPolicy |
| Git & GitHub CLI (`gh`) | มีแล้ว | `git 2.56.0.windows.2`, `gh` อยู่ใน PATH (commit ใช้อีเมล GitHub noreply แล้ว) |
| `winget` | มีแล้ว | พร้อมใช้ติดตั้งโปรแกรม |
| `orca` CLI | มีแล้ว | `%USERPROFILE%\AppData\Local\Programs\orca\resources\bin\orca.exe` |
| **Microsoft Edge WebView2 Runtime** | **มีแล้ว** | เวอร์ชัน `158.0.4370.45` (พร้อมใช้กับ Tauri v2) |
| **Visual Studio C++ Build Tools (MSVC)** | **ยังไม่มี** | `vswhere` ไม่พบ `Microsoft.VisualStudio.Component.VC.Tools.x86.x64` |
| **Rust Toolchain (`rustup`, `rustc`, `cargo`)** | **ยังไม่มี** | ไม่พบใน PATH |
| **Tauri CLI v2** | **ยังไม่มี** | ยังไม่ได้ติดตั้ง |
| **Tailscale (Windows) + `tailscale serve`** | **ยังไม่มี** | ต้องติดตั้งและเปิด HTTPS Serve (ใช้เข้าจากมือถือ **ทั้งใน Wi-Fi บ้านและนอกบ้าน**) |
| **โฟลเดอร์ข้อมูลถาวร `console-data`** | **ต้องสร้าง** | ตำแหน่งที่เจ้าของตัดสินแล้ว: `%USERPROFILE%\.orca\console-data\` |
| **Tauri Updater Signing Keypair** | **ยังไม่มี** | ต้องสร้างและเก็บนอก GitHub ที่ `%USERPROFILE%\.orca\secrets\orca-console\` |

---

## 5.2 รายการงานติดตั้งของมันเดย์ (ทำตามลำดับ)

### รายการที่ 1: ปรับ PowerShell ExecutionPolicy ระดับ CurrentUser และยืนยัน Node.js ขั้นต่ำ (>= 22)
**เหตุผล:** ปัจจุบัน `npm` ใน PowerShell ถูกบล็อก (`PSSecurityException`) และต้องยืนยันว่า `node` ผ่านเวอร์ชันขั้นต่ำ (`>= 22.0.0 LTS`) ตามที่โปรแกรม Windows ต้องการ
- **วิธีทำ:**
  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force
  ```
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  Get-ExecutionPolicy -Scope CurrentUser
  node -v
  npm -v
  node -e "const major = Number(process.versions.node.split('.')[0]); if (major < 22) process.exit(1); console.log('Node OK:', process.version)"
  ```
- **ผลที่คาดหวัง:** แสดง `RemoteSigned`, `npm -v` คืนเลขเวอร์ชัน (`11.x`) โดยไม่ขึ้น error, และ Node ผ่านเกณฑ์ `>= 22`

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
  - ติดตั้ง Tauri CLI v2:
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

### รายการที่ 5: ติดตั้งและตั้งค่า Tailscale + `tailscale serve` (HTTPS ทั้ง Wi-Fi บ้านและนอกบ้าน)
**เหตุผล:** ตามคำตัดสินเจ้าของและผลตรวจความปลอดภัย เซิร์ฟเวอร์จะฟังเฉพาะ `127.0.0.1:3000` และให้มือถือเข้าผ่าน **HTTPS (`tailscale serve`)** เพียงช่องทางเดียวทั้งตอนอยู่ Wi-Fi บ้านและนอกบ้าน โดยไม่วิ่ง HTTP เปล่าบน LAN
- **วิธีทำ:**
  ```powershell
  winget install --id Tailscale.Tailscale --exact --source winget
  ```
  - **ขั้นที่เจ้าของต้องทำเอง (Interactive Login):** กดเปิดแอป Tailscale ที่ System Tray → ล็อกอินบัญชี Tailscale ของเจ้าของ (และลงแอป Tailscale บนมือถือด้วยบัญชีเดียวกัน)
  - เปิด **MagicDNS** และ **HTTPS Certificates** ใน Tailscale Admin Console 1 ครั้ง
  - หลังจากเจ้าของล็อกอินแล้ว รันคำสั่งเปิด HTTPS Serve ชี้มาพอร์ต `127.0.0.1:3000` (ทำครั้งเดียว จะคงอยู่หลังรีสตาร์ท):
    ```powershell
    tailscale serve --bg http://127.0.0.1:3000
    ```
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  tailscale version
  tailscale status
  tailscale serve status
  ```
- **ผลที่คาดหวัง:** แสดงเวอร์ชัน Tailscale, สถานะเครื่องออนไลน์พร้อม IP `100.x.y.z`, และ `tailscale serve status` แสดง URL `https://<machine>.<tailnet>.ts.net` ชี้ไป `http://127.0.0.1:3000`

---

### รายการที่ 6: ยืนยันความปลอดภัยเครือข่าย — ไม่เปิด Windows Firewall พอร์ต 3000 ขาเข้า
**เหตุผล (เปลี่ยนจากรุ่นก่อนตามผลตรวจความปลอดภัย High #1):** เพราะเซิร์ฟเวอร์รุ่นใหม่ฟังเฉพาะ **`127.0.0.1:3000`** และมือถือเข้าผ่าน `tailscale serve` (HTTPS) จึง **ห้ามเปิด Inbound Firewall พอร์ต 3000** เพื่อกันไม่ให้มีทางเข้า HTTP เปล่าจากวง LAN
- **วิธีทำ:**
  - หากเคยสร้างกฎ `"Orca Console (LAN Private)"` ไว้ก่อนหน้า ให้ลบออก:
    ```powershell
    Get-NetFirewallRule -DisplayName "Orca Console (LAN Private)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    ```
- **คำสั่งตรวจยืนยัน:**
  ```powershell
  # ต้องไม่พบกฎ Allow Inbound TCP 3000 สำหรับ Orca Console
  Get-NetFirewallRule -DisplayName "*Orca Console*" -ErrorAction SilentlyContinue
  ```
- **ผลที่คาดหวัง:** ไม่คืนกฎเปิดพอร์ต 3000 ขาเข้า (ว่างเปล่า) และเมื่อเปิดแอปในเฟส 2 พอร์ต 3000 จะฟังเฉพาะ `127.0.0.1:3000`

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
- **คำสั่งตรวจว่าติดตั้งแล้ว:**
  ```powershell
  Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key"
  Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key.pub"
  # ตรวจว่าไม่มี private key หลุดเข้า <โฟลเดอร์โปรเจกต์> (รันจาก root ของ repo)
  Get-ChildItem -Path . -Recurse -Include *.key,*.pem,*.jks,*.keystore -ErrorAction SilentlyContinue
  ```
- **ผลที่คาดหวัง:** พบทั้ง `.key` และ `.key.pub` ใน `%USERPROFILE%\.orca\secrets\orca-console\` และไม่พบไฟล์กุญแจใดๆ ใน `<โฟลเดอร์โปรเจกต์>`

---

### รายการที่ 8: สร้างโฟลเดอร์ข้อมูลถาวร `%USERPROFILE%\.orca\console-data\` และตรวจไฟล์ซันเดย์
**เหตุผล:** เจ้าของตัดสินใจเลือก `%USERPROFILE%\.orca\console-data\` เป็นที่เก็บข้อมูลถาวรของรุ่นโปรแกรม Windows (แยกจาก `<โฟลเดอร์โปรเจกต์>` และไม่ขึ้น GitHub)
- **วิธีทำ:**
  ```powershell
  New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.orca\console-data" | Out-Null
  ```
- **คำสั่งตรวจว่าพร้อม:**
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
มันเดย์จะถือว่าเสร็จเฟส 1 เมื่อคนตรวจรันสคริปต์ตรวจรวมด้านล่างแล้วผ่านทุกข้อ (ยกเว้นขั้นล็อกอิน Tailscale ถ้าเจ้าของยังไม่ได้กดล็อกอิน ให้รายงานสถานะชัดว่ารอเจ้าของล็อกอิน):
```powershell
@(
  @{ Name="Node >= 22"; Cmd={ node -e "const m=Number(process.versions.node.split('.')[0]); if(m<22) throw new Error(process.version); console.log(process.version)" } },
  @{ Name="npm"; Cmd={ npm -v } },
  @{ Name="Rustc"; Cmd={ rustc --version } },
  @{ Name="Cargo"; Cmd={ cargo --version } },
  @{ Name="Tauri CLI"; Cmd={ cargo tauri --version } },
  @{ Name="Tailscale"; Cmd={ tailscale version } },
  @{ Name="Tailscale Serve"; Cmd={ tailscale serve status } },
  @{ Name="No LAN Port 3000 Firewall Rule"; Cmd={ $r = Get-NetFirewallRule -DisplayName "*Orca Console*" -ErrorAction SilentlyContinue; if ($r) { throw "Found unexpected inbound rule" } else { "Clean (no inbound rule)" } } },
  @{ Name="Data Dir"; Cmd={ if (!(Test-Path "$env:USERPROFILE\.orca\console-data")) { throw "Missing" } else { "$env:USERPROFILE\.orca\console-data" } } },
  @{ Name="Updater PubKey"; Cmd={ if (!(Test-Path "$env:USERPROFILE\.orca\secrets\orca-console\tauri-updater.key.pub")) { throw "Missing" } else { "OK" } } }
) | ForEach-Object {
  try { $out = (& $_.Cmd) -join " "; Write-Output "[OK] $($_.Name): $out" }
  catch { Write-Output "[FAIL] $($_.Name): $($_.Exception.Message)" }
}
```

---

## 5.5 สิ่งที่เปลี่ยนจากรุ่นก่อน

1. **ยกเลิกการเปิด Windows Firewall พอร์ต 3000 (รายการที่ 6 เดิม):** เดิมสั่งเปิด Inbound TCP 3000 บน Private LAN เพื่อให้มือถือเข้า HTTP เปล่า → **เปลี่ยนเป็นห้ามเปิดกฎ Firewall พอร์ต 3000** และให้ลบออกหากเคยสร้างไว้ เพราะเซิร์ฟเวอร์รุ่นใหม่ฟังเฉพาะ `127.0.0.1` เพื่อปิดช่องโหว่ความปลอดภัยระดับ High
2. **ยกระดับ `tailscale serve` (รายการที่ 5) เป็นช่องทางหลักทั้งใน Wi-Fi บ้านและนอกบ้าน:** มือถือใช้ HTTPS URL เดียว (`https://<machine>.<tailnet>.ts.net`) ตลอด ไม่ต้องเปิด HTTP LAN และเพิ่มการตรวจ `tailscale serve status` ในสคริปต์ตรวจรับ
3. **ระบุเกณฑ์เวอร์ชัน Node.js ขั้นต่ำชัดเจน (รายการที่ 1 & 5.1):** กำหนดขั้นต่ำ **Node.js 22 LTS ขึ้นไป** (พร้อมลิงก์ `https://nodejs.org/`) และเพิ่มคำสั่งตรวจเวอร์ชัน `major >= 22` ในเช็กลิสต์
4. **สรุปที่เก็บ `data/` ถาวรชัดเจน (รายการที่ 8):** จากเดิมที่ยังเลือกอยู่ระหว่าง 2 ทาง เป็นกำหนดสร้างและตรวจ **`%USERPROFILE%\.orca\console-data\`** ตามคำตัดสินเจ้าของ
5. **ปรับ path ในคำสั่งตรวจกุญแจ (รายการที่ 7):** ลบ path โฟลเดอร์ workspace จริงออก ใช้การตรวจจาก root ของ `<โฟลเดอร์โปรเจกต์>` และตรวจเพิ่มนามสกุล `*.pem`, `*.keystore` ให้ตรงกับนโยบาย Public repo
