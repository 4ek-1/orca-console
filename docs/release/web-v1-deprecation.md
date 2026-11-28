# Deprecation Notice for `web-v1` (Legacy Web Baseline)

> **Use this text when annotating or publishing release notes for tag `web-v1` (`e39f48e`).**
> Do **not** expose `web-v1` to a LAN or public network.

---

## ประกาศยกเลิกการใช้งาน `web-v1` (ภาษาไทย)

**คำเตือนด้านความปลอดภัย — ห้ามเปิดใช้งาน `web-v1` บนเครือข่าย LAN หรืออินเทอร์เน็ตเด็ดขาด**

แท็ก `web-v1` (commit `e39f48e`) เป็นเวอร์ชันต้นแบบก่อนการยกเครื่องความปลอดภัยใน v2.0.0 และ **ยุติการสนับสนุนแล้ว (Deprecated)**:

- เซิร์ฟเวอร์ผูกพอร์ตที่ `0.0.0.0` ผ่าน **HTTP เปล่า (ไม่มี TLS/HTTPS)** บนเครือข่าย LAN ทำให้รหัสผ่านและคุกกี้เซสชันถูกดักอ่านได้บนเครือข่ายเดียวกัน
- เซสชันเก็บในหน่วยความจำแบบไม่แฮช และไม่มีกลไกป้องกันครบชุด (ไม่มี Gate 0–3 Host/Origin/Sec-Fetch-Site/Content-Type, ไม่มีระบบจับคู่มือถือแบบ per-device hash, ไม่มี proxy trust boundary)

**คำแนะนำ:** ให้อัปเกรดไปใช้ **Orca Console v2.0.0 ขึ้นไป** ซึ่งฟังเฉพาะ `127.0.0.1` เสมอ, บังคับ Gate 0–3, เก็บเฉพาะ SHA-256 hash ของเซสชันและอุปกรณ์ที่จับคู่, และเข้าถึงจากมือถือผ่านช่องทาง HTTPS ระยะไกล (Tailscale Funnel/Serve หรือ Cloudflare Named Tunnel + Access) เท่านั้น

---

## Deprecation Notice for `web-v1` (English)

**Security Warning — Never expose `web-v1` to a LAN or public network**

The `web-v1` tag (commit `e39f48e`) is an archived pre-v2 baseline and is **deprecated**:

- It binds `0.0.0.0` over **unencrypted HTTP** on the LAN, exposing passwords and session cookies to anyone on the same network.
- It lacks the v2 security architecture (Gate 0–3 Host/Origin/Sec-Fetch-Site/Content-Type checks, SHA-256 hashed sessions and per-device pairing passes, fail-closed settings handling, and verified HTTPS remote-access doors).

**Action required:** Upgrade to **Orca Console v2.0.0 or later**, which binds strictly to `127.0.0.1` and routes remote mobile access exclusively through HTTPS tunnels (Tailscale Funnel, Tailscale Serve, or Cloudflare Named Tunnel with Access).
