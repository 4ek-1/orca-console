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
- build, เก็บ `.exe` + `.nsis.zip` + `.sig`
- สร้าง `latest.json` ที่มี `signature` และ URL ของ artifact
- `gh release create v<version> ...` (แอปตรวจ `releases/latest/download/latest.json`)
- ทดสอบอัปเดตจากรุ่นเซ็นแล้วไปรุ่นเซ็นแล้ว และทดสอบว่าไฟล์ที่ถูกแก้/ลายเซ็นผิดถูกปฏิเสธ
- ตรวจ public key id ใน `src-tauri/tauri.conf.json` กับไฟล์ `.pub` ของ keypair จริงก่อนปล่อยทุกครั้ง

ห้ามเก็บ private key, passphrase หรือไฟล์ `.sig` ที่ยังไม่ publish ลง repo

> หลังปล่อย release แล้ว ให้ตรวจว่าข้อความใน `README.md` และเอกสารชุดนี้ยังตรงกับขั้นตอนจริง
> ถ้าเปลี่ยนวิธีเซ็น/ชื่อ artifact/รูปแบบ `latest.json` ต้องอัปเดตทั้งสองที่
