# Orca Console — Release and signing

Index: [`docs/HANDBOOK.md`](../HANDBOOK.md) · Build steps: [`setup-run-test-build.md`](./setup-run-test-build.md)

---

## Build ก่อนเซ็น

```sh
npm run tauri:build:unsigned   # ทดสอบ build ท้องถิ่น ไม่ต้องมี key
npm run tauri:build            # release build เปิด updater artifacts
```

`tauri:build` จะหยุดทันทีถ้าไม่มี `TAURI_SIGNING_PRIVATE_KEY` และ script จะ remap path ของ home
ออกจากไบนารีให้อัตโนมัติ ผลลัพธ์อยู่ใน `src-tauri/target/release/bundle/nsis/`

Installer ต้องรวม [`THIRD_PARTY_NOTICES.txt`](../../THIRD_PARTY_NOTICES.txt) ไว้ใน resource root
และ header เดียวกันอยู่ที่ต้น `public/components/qr-svg.js` สำหรับ QR Code generator ของ Project Nayuki.

## เซ็นและ publish

ทำตามหัวข้อ **“Owner: signing a release” ใน `README.md`** เท่านั้น (ไม่คัดลอก secret มาที่นี่):

- ตั้ง `TAURI_SIGNING_PRIVATE_KEY` และ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` จาก key ที่เก็บ **นอก repo**
- build ได้ `Orca Console_<version>_x64-setup.exe` + `….exe.sig` (Tauri v2 เซ็น `.exe` โดยตรง **ไม่มี `.nsis.zip`**); ห้ามแก้/ย้ายต้นฉบับ
- GitHub แทนช่องว่างในชื่อ asset ด้วยจุด จึงคัดลอกเป็น `Orca-Console_<version>_x64-setup.exe` (+ `.sig`) ที่ไม่มีช่องว่าง ตรวจ SHA-256 ตรงต้นฉบับ แล้วใช้ชื่อนี้ใน URL
  (`#label` ของ `gh release upload` เปลี่ยนแค่ป้ายแสดงผล ไม่ใช่ชื่อ asset)
- สร้าง `latest.json` (static manifest: `version`, `notes`, `pub_date`, `platforms["windows-x86_64"].{signature,url}`);
  `signature` = **เนื้อหา** ไฟล์ `.sig`, `url` = `https://github.com/4ek-1/orca-console/releases/download/v<version>/Orca-Console_<version>_x64-setup.exe`
- รัน `gh release create v<version> -R 4ek-1/orca-console <3 ไฟล์>` **จากโฟลเดอร์ staging** (ใช้ชื่อไฟล์เปล่า; ไม่ใช่จาก checkout) อัปโหลด 3 ไฟล์ (setup.exe, .sig, latest.json) เข้า Release `v<version>`
  — endpoint ใน `tauri.conf.json` คือ `https://github.com/4ek-1/orca-console/releases/latest/download/latest.json`
- ทดสอบ H5-5 (เซ็นแล้ว→เซ็นแล้ว และไฟล์ถูกแก้/ลายเซ็นผิดถูกปฏิเสธ) **ทำไม่ได้จนกว่าจะมี 2.0.1** จึงทำตอน release ถัดไป;
  สำหรับ 2.0.0 เจ้าของตรวจเพียงว่า “Check for updates” แสดงว่าเป็นรุ่นล่าสุด
- staging (สำเนา + `latest.json`) อยู่นอก repo เช่น `orca-console-<version>` ใต้โฟลเดอร์ release ส่วนตัวของเจ้าของ
- ตรวจ public key id ใน `src-tauri/tauri.conf.json` กับไฟล์ `.pub` ของ keypair จริงก่อนปล่อยทุกครั้ง

ห้ามเก็บ private key, passphrase หรือไฟล์ `.sig` ที่ยังไม่ publish ลง repo

> หลังปล่อย release แล้ว ให้ตรวจว่าข้อความใน `README.md` และเอกสารชุดนี้ยังตรงกับขั้นตอนจริง
> ถ้าเปลี่ยนวิธีเซ็น/ชื่อ artifact/รูปแบบ `latest.json` ต้องอัปเดตทั้งสองที่
