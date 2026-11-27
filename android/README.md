# Orca Console — โครงแอป Android (เฟส 3)

> **สถานะรอบนี้: สเปกเท่านั้น ยังไม่สร้างโค้ดแอป**
> ไฟล์นี้อธิบายสิ่งที่แอป Android ต้องทำเมื่อเริ่มลงมือในเฟสถัดไป โดยใช้ REST API ชุดเดียวกับ
> หน้าเว็บและโปรแกรม Windows (แหล่งข้อมูลเดียวที่ `%USERPROFILE%\.orca\console-data\` บนเครื่องคอม)

## 1. รูปแบบแอป

- **Native Android (Kotlin + WebView)** ฝัง UI จาก Backend ตัวเดียวกับโปรแกรม Windows
- เปิดได้เฉพาะ **HTTPS** เท่านั้น (ห้ามมี `usesCleartextTraffic="true"` และห้ามข้ามการตรวจใบรับรอง TLS)
- ค่าเริ่มต้นคือ **Tailscale Funnel** ซึ่งใช้งานได้ทันทีโดย **ไม่ต้องติดตั้งแอป Tailscale บนมือถือ**
- ไม่มี logic ซ้ำสองภาษา: การจัดการโปรไฟล์/แผนก/โควตา/อุปกรณ์ ทำผ่าน API ของ Backend ทั้งหมด

## 2. ช่องทางเชื่อมต่อ (3 โหมด HTTPS + ปิด)

| โหมด | URL ตัวอย่าง | สิ่งที่ต้องมีบนมือถือ | หมายเหตุ |
|---|---|---|---|
| **Tailscale Funnel** (ค่าเริ่มต้น) | `https://<node>.<tailnet>.ts.net` | ไม่ต้องลงแอป Tailscale | TLS จบที่เครื่องคอม, ลิงก์สาธารณะแต่ทุก endpoint ต้องล็อกอิน/จับคู่ก่อน |
| **Tailscale Serve (ส่วนตัว)** | `https://<node>.<tailnet>.ts.net` | ต้องเปิดแอป Tailscale และล็อกอิน tailnet เดียวกัน | ปลอดภัยสูงสุด เข้าได้เฉพาะใน tailnet |
| **Cloudflare Tunnel (Named + Access)** | `https://orca.<your-domain.example>` | ไม่ต้องลง VPN | ใช้ **Cloudflare Access Service Token** แนบ header `CF-Access-Client-Id` / `CF-Access-Client-Secret` หรือ OAuth ผ่าน Chrome Custom Tabs; **ห้ามใช้ Quick Tunnel (`trycloudflare.com`)** |
| **ปิด (Off)** | `http://127.0.0.1:<port>` บนคอมเท่านั้น | — | แอป Android เชื่อมต่อไม่ได้ (ถูกต้องตามการออกแบบ) |

- แอปต้องอ่าน URL ที่ใช้งานจริงจากหน้าตั้งค่าบนคอม หรือให้ผู้ใช้กรอก/สแกนจาก QR
- ถ้าเลือกโหมด Cloudflare ให้เก็บ Service Token ใน `EncryptedSharedPreferences` และแนบทุกคำขอ
- แสดงข้อความภาษาไทยชัดเจนเมื่อเชื่อมต่อไม่ได้ พร้อมปุ่ม "ตรวจสถานะอีกครั้ง" (ไม่หลุด stack trace)

## 3. การจับคู่มือถือสไตล์ Orca (QR / รหัส ใช้ครั้งเดียว)

### 3.1 สแกน QR หรือวางรหัส
- QR ที่หน้าตั้งค่าบนคอมเข้ารหัส URL รูปแบบ `https://<active-remote-url>/#pair=<CODE>` โดย `<CODE>`
  คือ Crockford Base32 24 ตัว จัดกลุ่ม `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`
- อ่านค่าเฉพาะส่วน `#pair=` แล้ว **ล้าง fragment ออกจาก address ทันที** (อย่าเก็บลง log)
- ผู้ใช้แก้ชื่อเครื่องได้ก่อนยืนยัน (ค่าเริ่มต้น เช่น `Android · <รุ่นเครื่อง>`)

### 3.2 แลกรหัสเป็น per-device pass
```
POST /api/pairing/redeem
Content-Type: application/json

{ "code": "<CODE>", "deviceName": "<ชื่อเครื่องที่ผู้ใช้แก้ได้>" }
```
- สำเร็จ `200`: `{ "ok": true, "token": "<per-device pass>", "device": { ... } }`
  พร้อม cookie `orca_session` (`HttpOnly; SameSite=Strict` และ `Secure` เมื่อเป็น HTTPS)
- ผิด/ถูกใช้แล้ว/หมดอายุ (10 นาที): `401` — แสดงข้อความ
  "รหัสจับคู่ไม่ถูกต้อง ถูกใช้ไปแล้ว หรือหมดอายุ (10 นาที) กรุณาสร้างรหัสใหม่บนเครื่องคอมหลัก"
- ถูกล็อกชั่วคราว: `429` + `Retry-After` — แสดงเวลานับถอยหลังภาษาไทย

### 3.3 เก็บ pass อย่างปลอดภัย
- เก็บ `token` ใน **`EncryptedSharedPreferences`** (MasterKey จาก Android Keystore) เท่านั้น
- ส่งทุกคำขอด้วย `Authorization: Bearer <token>` (หรือให้ `CookieManager` เก็บ cookie ที่ได้จาก redeem)
- **ห้าม log token / รหัสจับคู่ / รหัสผ่าน** และห้ามสำรอง token ลง cloud backup
- ถ้าเจอ `401` (เช่น ถูกเพิกถอนสิทธิ์จากคอม): ลบ token, ล้าง cookie และพากลับหน้าล็อกอินพร้อมข้อความ
  "สิทธิ์ของอุปกรณ์นี้ถูกเพิกถอนแล้ว กรุณาจับคู่ใหม่จากเครื่องคอมหลัก หรือเข้าสู่ระบบด้วยรหัสผ่าน"

## 4. รหัสผ่านสำรอง (30 วัน)

- หน้าล็อกอินต้องมีแท็บ "เข้าสู่ระบบด้วยรหัสผ่าน" คู่กับแท็บจับคู่
- `POST /api/login { "password": "...", "rememberMe": true, "clientType": "android" }`
  → เซสชันอายุ 30 วัน (ไม่ติ๊ก = 7 วัน)
- เก็บ cookie ผ่าน `CookieManager` หรือเก็บ `token` ที่คืนมาใน `EncryptedSharedPreferences`
- ห้ามเก็บรหัสผ่านลงเครื่องทุกกรณี (ใช้ครั้งเดียวแล้วทิ้ง)
- รองรับ `429` lockout (5 ครั้งใน 10 นาที → ล็อก 15 นาที) ด้วยการนับถอยหลังภาษาไทย

## 5. การอัปเดตแอป (APK Updater)

- เช็กไฟล์ `android-latest.json` จาก Public GitHub Releases ของ repo `4ek-1/orca-console`
  (แนบเป็น release asset) โดยตรวจ `versionCode` มากกว่าที่ติดตั้งอยู่
- โครงไฟล์ที่คาดหวัง:
  ```json
  {
    "versionCode": 2,
    "versionName": "2.1.0",
    "apkUrl": "https://github.com/4ek-1/orca-console/releases/download/android-v2.1.0/orca-console.apk",
    "sha256": "<hex sha256 ของไฟล์ APK>",
    "notes": "ข้อความสั้น ๆ ภาษาไทย"
  }
  ```
- ดาวน์โหลด APK → **ตรวจ SHA-256 ให้ตรงก่อนติดตั้งทุกครั้ง** → เปิด `PackageInstaller` (ต้องมีสิทธิ์
  "ติดตั้งแอปที่ไม่รู้จัก" ซึ่งผู้ใช้ต้องอนุญาตเอง)
- ถ้า SHA-256 ไม่ตรง หรือไฟล์เสียหาย ให้ลบไฟล์และแจ้งเตือนภาษาไทย ห้ามติดตั้ง
- การอัปเดตแอป **ต้องไม่ลบข้อมูลจับคู่** ใน `EncryptedSharedPreferences`

## 6. กุญแจเซ็น APK (นอก GitHub)

- สร้าง keystore ครั้งเดียวและเก็บไว้นอก repo ที่
  `%USERPROFILE%\.orca\secrets\orca-console\android-release.jks`
- เก็บ `keystore.properties` (path/alias/รหัส) ไว้นอก repo เช่นกัน และ **ห้าม commit ไฟล์ `.jks`,
  `.keystore`, `keystore.properties` ทุกกรณี** (`.gitignore` กลางกันไว้แล้ว)
- สำรอง keystore + รหัสผ่านไว้นอกเครื่อง เพราะถ้าหายจะอัปเดตทับแอปเดิมไม่ได้

## 7. ข้อกำหนดความปลอดภัยที่ห้ามละเมิด

- ใช้เฉพาะ HTTPS และตรวจใบรับรองมาตรฐานของระบบ (ห้าม trust-all / ห้าม pin แบบหลวม)
- ไม่เรียก endpoint ใดก่อนจับคู่/ล็อกอิน ยกเว้นหน้าล็อกอิน, `GET /api/auth-state`,
  `POST /api/login` และ `POST /api/pairing/redeem`
- การสร้างรหัสจับคู่ (`POST /api/pairing/create`) และการสลับโหมดระยะไกลทำได้เฉพาะบนเครื่องคอมหลัก
  (แอป Android ต้องไม่พยายามเรียก endpoint เหล่านี้)
- แสดงข้อความ error ภาษาไทยที่ไม่เปิดเผย path ภายในเครื่องหรือรายละเอียด stack trace
- ห้ามมี path เครื่องจริง/IP จริง/อีเมลส่วนตัว ฝังในโค้ดหรือไฟล์กำหนดค่า
