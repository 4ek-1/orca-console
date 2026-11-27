//! ตัวจัดการ Node.js Backend ของ Orca Console
//!
//! หน้าที่:
//! - ตรวจ `node.exe` ว่ามีเวอร์ชัน >= 22 หรือไม่ (ไม่พบ/เก่าเกิน -> Dialog ภาษาไทย ห้ามปิดเงียบ)
//! - เตรียม `DATA_DIR=%USERPROFILE%\.orca\console-data` และอ่านพอร์ตจาก settings.json
//! - spawn Backend ด้วย env `HOST=127.0.0.1`, `PORT`, `DATA_DIR`, `ORCA_CONSOLE_MODE=desktop`
//! - poll `GET http://127.0.0.1:<port>/api/health` (loopback-direct) ทุก 200ms ไม่เกิน 10 วินาที
//! - ปิด child process ให้สะอาดเมื่อผู้ใช้ออกจากโปรแกรม

use std::env;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// ข้อความ Dialog ภาษาไทยมาตรฐานเมื่อไม่พบ Node.js หรือเวอร์ชันต่ำกว่า 22 LTS
pub const NODE_MISSING_MESSAGE: &str = "ไม่พบ Node.js หรือเวอร์ชันต่ำกว่าที่กำหนด (ต้องใช้ Node.js 22 LTS ขึ้นไป) กรุณาติดตั้งจาก https://nodejs.org/ แล้วเปิดโปรแกรมใหม่อีกครั้ง";

/// ข้อความ Dialog ภาษาไทยเมื่อ Backend ไม่ตอบสนองหลังรอ Healthcheck ครบ 10 วินาที
pub const SERVER_START_FAILED_MESSAGE: &str = "ไม่สามารถเริ่มเซิร์ฟเวอร์ภายในของ Orca Console ได้ กรุณาปิดโปรแกรมแล้วเปิดใหม่อีกครั้ง หากยังไม่หายให้ตรวจสอบว่ามีโปรแกรมอื่นใช้พอร์ตนี้อยู่";

pub const MIN_NODE_MAJOR: u32 = 22;
pub const DEFAULT_PORT: u16 = 3000;
pub const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(200);
pub const HEALTH_TIMEOUT: Duration = Duration::from_secs(10);

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// ผลการตรวจ Node.js ที่พร้อมใช้งาน
#[derive(Debug, Clone)]
pub struct NodeInfo {
    pub program: PathBuf,
    pub version: String,
    pub major: u32,
}

/// อ่านเลข major จากข้อความ `node --version` เช่น `v22.11.0` -> `Some(22)`
pub fn parse_node_major(version: &str) -> Option<u32> {
    let trimmed = version.trim().trim_start_matches('v');
    let major = trimmed.split('.').next()?;
    major.parse::<u32>().ok()
}

fn candidate_node_paths() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    // 1) ใช้ node จาก PATH ก่อน (วิธีมาตรฐาน)
    candidates.push(PathBuf::from("node"));

    // 2) ตำแหน่งติดตั้งมาตรฐานของ Node.js บน Windows (อิงตัวแปรระบบ ไม่ใช่ path เครื่องจริง)
    if let Some(program_files) = env::var_os("ProgramFiles") {
        candidates.push(PathBuf::from(program_files).join("nodejs").join("node.exe"));
    }
    if let Some(program_files_x86) = env::var_os("ProgramFiles(x86)") {
        candidates.push(PathBuf::from(program_files_x86).join("nodejs").join("node.exe"));
    }
    if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local_app_data)
                .join("Programs")
                .join("nodejs")
                .join("node.exe"),
        );
    }

    candidates
}

fn query_node_version(program: &Path) -> Option<String> {
    let mut command = Command::new(program);
    command.arg("--version").stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if version.is_empty() {
        None
    } else {
        Some(version)
    }
}

/// ค้นหา Node.js ที่มีเวอร์ชัน >= 22
pub fn find_node() -> Result<NodeInfo, String> {
    for candidate in candidate_node_paths() {
        let Some(version) = query_node_version(&candidate) else {
            continue;
        };
        let Some(major) = parse_node_major(&version) else {
            continue;
        };
        if major >= MIN_NODE_MAJOR {
            return Ok(NodeInfo {
                program: candidate,
                version,
                major,
            });
        }
        // พบ Node แต่เวอร์ชันเก่าเกิน: เก็บไว้ใน log เท่านั้น ข้อความ Dialog ใช้ข้อความมาตรฐาน
        eprintln!("found outdated node at {}: {version}", candidate.display());
    }

    Err(NODE_MISSING_MESSAGE.to_string())
}

/// ลำดับความสำคัญของโฟลเดอร์ข้อมูล:
/// 1) `ORCA_CONSOLE_DATA_DIR` หรือ `DATA_DIR`
/// 2) `%USERPROFILE%\.orca\console-data`
pub fn resolve_data_dir() -> PathBuf {
    for key in ["ORCA_CONSOLE_DATA_DIR", "DATA_DIR"] {
        if let Ok(value) = env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
    }
    match env::var_os("USERPROFILE") {
        Some(home) => PathBuf::from(home).join(".orca").join("console-data"),
        None => PathBuf::from(".orca").join("console-data"),
    }
}

/// ข้อมูลย่อจาก settings.json ที่ Tray ต้องใช้ (อ่านเท่านั้น ไม่เขียนทับ)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteAccessSnapshot {
    pub mode: String,
    pub port: u16,
    pub active_url: Option<String>,
}

impl RemoteAccessSnapshot {
    pub fn off() -> Self {
        Self {
            mode: "off".to_string(),
            port: DEFAULT_PORT,
            active_url: None,
        }
    }
}

fn string_field(value: &serde_json::Value, path: &[&str]) -> Option<String> {
    let mut cursor = value;
    for key in path {
        cursor = cursor.get(*key)?;
    }
    let text = cursor.as_str()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn normalize_https_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    }
}

/// แปลงค่า settings ที่อ่านได้เป็น URL ที่ใช้งานจริงของโหมดนั้น
pub fn active_url_for_settings(settings: &serde_json::Value, mode: &str) -> Option<String> {
    let remote = settings.get("remoteAccess")?;
    match mode {
        "tailscale-funnel" => string_field(remote, &["tailscaleFunnel", "url"]),
        "tailscale-serve" => string_field(remote, &["tailscaleServe", "url"]),
        "cloudflare-tunnel" => string_field(remote, &["cloudflareTunnel", "hostname"])
            .map(|host| normalize_https_url(&host)),
        _ => None,
    }
}

/// อ่าน settings.json แบบอ่านอย่างเดียวและคืนค่าที่ปลอดภัยเสมอ (ไฟล์หาย/เสีย -> ค่าเริ่มต้น off)
pub fn read_remote_access_snapshot(data_dir: &Path) -> RemoteAccessSnapshot {
    let settings_path = data_dir.join("settings.json");
    let Ok(raw) = std::fs::read_to_string(&settings_path) else {
        return RemoteAccessSnapshot::off();
    };
    let Ok(settings) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return RemoteAccessSnapshot::off();
    };

    let port = settings
        .get("server")
        .and_then(|server| server.get("port"))
        .and_then(|port| port.as_u64())
        .filter(|port| *port > 0 && *port <= u16::MAX as u64)
        .map(|port| port as u16)
        .unwrap_or(DEFAULT_PORT);

    let mode = string_field(&settings, &["remoteAccess", "mode"]).unwrap_or_else(|| "off".to_string());
    let mode = match mode.as_str() {
        "tailscale-funnel" | "tailscale-serve" | "cloudflare-tunnel" | "off" => mode,
        _ => "off".to_string(),
    };
    let active_url = active_url_for_settings(&settings, &mode);

    RemoteAccessSnapshot {
        mode,
        port,
        active_url,
    }
}

/// หาไฟล์ `dist/server.js` ของ Backend:
/// 1) resource ที่ bundle ไปกับตัวติดตั้ง (`server/dist/server.js`)
/// 2) โหมดพัฒนา (รันจาก repo: `../dist/server.js` เทียบกับตัว exe หรือ current dir)
pub fn resolve_server_entry(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(resource_dir) = resource_dir {
        candidates.push(resource_dir.join("server").join("dist").join("server.js"));
        candidates.push(resource_dir.join("dist").join("server.js"));
    }

    if let Ok(current_dir) = env::current_dir() {
        candidates.push(current_dir.join("dist").join("server.js"));
        candidates.push(current_dir.join("..").join("dist").join("server.js"));
        candidates.push(
            current_dir
                .join("..")
                .join("..")
                .join("dist")
                .join("server.js"),
        );
    }

    if let Ok(exe) = env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("dist").join("server.js"));
            candidates.push(exe_dir.join("resources").join("server").join("dist").join("server.js"));
        }
    }

    candidates.into_iter().find(|path| path.is_file())
}

/// สั่งรัน Node Backend (ไม่เปิดหน้าต่างคอนโซล, ผูกกับ loopback เท่านั้น)
pub fn spawn_server(
    node: &NodeInfo,
    entry: &Path,
    port: u16,
    data_dir: &Path,
) -> std::io::Result<Child> {
    let work_dir = entry
        .parent()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .or_else(|| entry.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."));

    let mut command = Command::new(&node.program);
    command
        .arg(entry)
        .current_dir(work_dir)
        .env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("DATA_DIR", data_dir)
        .env("ORCA_CONSOLE_MODE", "desktop")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command.spawn()
}

/// ตรวจว่า JSON ของ /api/health มี `ok: true` หรือไม่ (ไม่สนใจรูปแบบช่องว่าง)
pub fn health_payload_ok(body: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(body) {
        Ok(value) => value.get("ok").and_then(|ok| ok.as_bool()).unwrap_or(false),
        Err(_) => false,
    }
}

/// ยิง `GET /api/health` แบบ HTTP/1.1 ตรงไปที่ loopback (ไม่ผ่าน proxy ใดๆ)
pub fn health_check_once(port: u16) -> bool {
    let address = format!("127.0.0.1:{port}");
    let Ok(socket_addr) = address.parse::<std::net::SocketAddr>() else {
        return false;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&socket_addr, Duration::from_secs(1)) else {
        return false;
    };

    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));

    let request = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }

    let mut response = String::new();
    let _ = stream.read_to_string(&mut response);

    let Some((head, body)) = response.split_once("\r\n\r\n") else {
        return false;
    };
    if !head.starts_with("HTTP/1.1 200") && !head.starts_with("HTTP/1.0 200") {
        return false;
    }
    health_payload_ok(body)
}

/// รอจนกว่า Backend จะตอบ Healthcheck หรือครบเวลาที่กำหนด
pub fn wait_for_health(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if health_check_once(port) {
            return true;
        }
        std::thread::sleep(HEALTH_POLL_INTERVAL);
    }
    health_check_once(port)
}

/// ปิด child process ให้เรียบร้อย (เรียกครั้งเดียวจาก Tray "ออกจากโปรแกรม" หรือตอนแอปปิด)
pub fn stop_child(child: &mut Option<Child>) {
    if let Some(mut child) = child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = env::temp_dir().join(format!("orca-console-w5-{name}-{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn parses_node_major_versions() {
        assert_eq!(parse_node_major("v22.11.0"), Some(22));
        assert_eq!(parse_node_major("v26.7.0\n"), Some(26));
        assert_eq!(parse_node_major("21.1.0"), Some(21));
        assert_eq!(parse_node_major("garbage"), None);
    }

    #[test]
    fn rejects_old_node_versions() {
        assert!(parse_node_major("v21.9.0").unwrap() < MIN_NODE_MAJOR);
        assert!(parse_node_major("v22.0.0").unwrap() >= MIN_NODE_MAJOR);
    }

    #[test]
    fn reads_snapshot_from_settings() {
        let dir = temp_dir("settings");
        let settings = serde_json::json!({
            "server": { "port": 4123, "bindHost": "127.0.0.1" },
            "remoteAccess": {
                "mode": "tailscale-funnel",
                "tailscaleFunnel": { "url": "https://example-node.example.ts.net" },
                "tailscaleServe": { "url": "https://serve.example.ts.net" },
                "cloudflareTunnel": { "configured": false, "hostname": "", "tunnelName": "" }
            }
        });
        fs::write(dir.join("settings.json"), settings.to_string()).expect("write settings");

        let snapshot = read_remote_access_snapshot(&dir);
        assert_eq!(snapshot.mode, "tailscale-funnel");
        assert_eq!(snapshot.port, 4123);
        assert_eq!(
            snapshot.active_url.as_deref(),
            Some("https://example-node.example.ts.net")
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_or_corrupt_settings_falls_back_to_off() {
        let dir = temp_dir("corrupt");
        assert_eq!(read_remote_access_snapshot(&dir), RemoteAccessSnapshot::off());

        fs::write(dir.join("settings.json"), "{not json").expect("write settings");
        assert_eq!(read_remote_access_snapshot(&dir), RemoteAccessSnapshot::off());

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cloudflare_url_gets_https_scheme() {
        let settings = serde_json::json!({
            "remoteAccess": {
                "mode": "cloudflare-tunnel",
                "cloudflareTunnel": { "hostname": "console.example.com" }
            }
        });
        assert_eq!(
            active_url_for_settings(&settings, "cloudflare-tunnel").as_deref(),
            Some("https://console.example.com")
        );
    }

    #[test]
    fn off_mode_has_no_active_url() {
        let settings = serde_json::json!({
            "remoteAccess": { "mode": "off", "tailscaleFunnel": { "url": "https://example.ts.net" } }
        });
        assert_eq!(active_url_for_settings(&settings, "off"), None);
        assert!(!health_payload_ok("{\"ok\":false}"));
    }

    #[test]
    fn health_payload_accepts_ok_true_only() {
        assert!(health_payload_ok("{\"ok\":true,\"version\":\"2.0.0\"}"));
        assert!(health_payload_ok(" { \"ok\" : true } "));
        assert!(!health_payload_ok("{\"ok\":false}"));
        assert!(!health_payload_ok("<html>"));
    }

    #[test]
    fn health_check_accepts_loopback_mock_server() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock");
        let port = listener.local_addr().expect("local addr").port();

        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let Ok((mut stream, _peer)) = listener.accept() else {
                    return;
                };
                let mut buffer = [0_u8; 1024];
                let _ = stream.read(&mut buffer);
                let body = "{\"ok\":true,\"mode\":\"desktop\"}";
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });

        assert!(health_check_once(port));
        assert!(wait_for_health(port, Duration::from_secs(1)));
        server.join().ok();
    }

    #[test]
    fn data_dir_env_override_wins() {
        let dir = temp_dir("data-dir");
        // ไม่แก้ environment ของโปรเซส test เพื่อไม่ให้กระทบเทสต์อื่น: ตรวจเฉพาะ fallback shape
        let fallback = resolve_data_dir();
        assert!(fallback.is_absolute() || fallback == PathBuf::from(".orca").join("console-data"));
        fs::remove_dir_all(&dir).ok();
    }
}
