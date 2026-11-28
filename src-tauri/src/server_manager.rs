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
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// ข้อความ Dialog ภาษาไทยมาตรฐานเมื่อไม่พบ Node.js หรือเวอร์ชันต่ำกว่า 22 LTS
pub const NODE_MISSING_MESSAGE: &str = "ไม่พบ Node.js 22 LTS ขึ้นไปในโฟลเดอร์ติดตั้งมาตรฐาน กรุณาใช้ตัวติดตั้งจาก https://nodejs.org/ เลือกตำแหน่งเริ่มต้น แล้วเปิดโปรแกรมใหม่อีกครั้ง";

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

#[cfg(windows)]
fn candidate_node_paths() -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use std::ptr::null_mut;
    use windows_sys::Win32::UI::Shell::{SHGetFolderPathW, CSIDL_PROGRAM_FILES};

    let mut buffer = [0u16; 260];
    // Ask Windows for its standard Program Files directory, independent of
    // PATH, the working directory and caller-supplied environment variables.
    let result = unsafe {
        SHGetFolderPathW(
            null_mut(),
            CSIDL_PROGRAM_FILES as i32,
            null_mut(),
            0,
            buffer.as_mut_ptr(),
        )
    };
    if result < 0 {
        return Vec::new();
    }
    let end = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    let program_files = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..end]));
    vec![program_files.join("nodejs").join("node.exe")]
}

#[cfg(not(windows))]
fn candidate_node_paths() -> Vec<PathBuf> {
    vec![
        PathBuf::from("/usr/bin/node"),
        PathBuf::from("/usr/local/bin/node"),
    ]
}

fn node_command(program: &Path) -> Command {
    let mut command = Command::new(program);
    // Inherited Node/OpenSSL options can load code before the bundled entry.
    for (name, _) in env::vars_os() {
        let normalized = name.to_string_lossy().to_ascii_uppercase();
        if normalized.starts_with("NODE_") || normalized.starts_with("OPENSSL_") {
            command.env_remove(name);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn query_node_version(program: &Path) -> Option<String> {
    let mut command = node_command(program);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stderr(Stdio::null());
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
        if !candidate.is_absolute() || !candidate.is_file() {
            continue;
        }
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

    let mode =
        string_field(&settings, &["remoteAccess", "mode"]).unwrap_or_else(|| "off".to_string());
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

fn backend_entry(root: &Path) -> Option<PathBuf> {
    let entry = root.join("dist").join("server.js");
    (root.is_absolute()
        && entry.is_file()
        && root.join("public").join("index.html").is_file()
        && root.join("package.json").is_file())
    .then(|| simplify_path(&entry))
}

#[cfg(any(not(dev), test))]
fn bundled_server_entry(resource_dir: Option<&Path>) -> Option<PathBuf> {
    backend_entry(&resource_dir?.join("server"))
}

/// A packaged build contains only the resource lookup. Dev uses its compiled-in checkout.
pub fn resolve_server_entry(_resource_dir: Option<&Path>) -> Option<PathBuf> {
    #[cfg(dev)]
    {
        backend_entry(Path::new(env!("CARGO_MANIFEST_DIR")).parent()?)
    }
    #[cfg(not(dev))]
    {
        bundled_server_entry(_resource_dir)
    }
}

/// Tauri's `resource_dir()` คืน path แบบ verbatim (`\\?\C:\...`) ซึ่ง Node.js เปิดไฟล์ไม่ได้
/// (EISDIR) จึงต้องตัด prefix ก่อนส่งให้ `node.exe` ทุกครั้ง
pub fn simplify_path(path: &Path) -> PathBuf {
    dunce::simplified(path).to_path_buf()
}

/// ตรวจว่าพอร์ต loopback ว่างจริงก่อน spawn node.exe
///
/// ถ้ามีโปรเซสอื่น (เช่น `npm start` ที่ค้างอยู่ หรือ Backend ที่ไม่ได้ปิดสะอาด)
/// ฟังพอร์ตนี้อยู่ ให้ล้มเหลวทันทีด้วย `AddrInUse` แล้วแสดง Dialog
/// "เริ่มเซิร์ฟเวอร์ไม่สำเร็จ" — ห้ามเปิดหน้าต่างไปเกาะเซิร์ฟเวอร์ของคนอื่น
pub fn ensure_port_available(port: u16) -> std::io::Result<()> {
    // PORT=0 คือให้ OS เลือกพอร์ตเอง (ใช้ในเทสต์) จึงไม่มีอะไรต้องตรวจ
    if port == 0 {
        return Ok(());
    }
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    drop(listener);
    Ok(())
}

/// สั่งรัน Node Backend (ไม่เปิดหน้าต่างคอนโซล, ผูกกับ loopback เท่านั้น)
pub fn spawn_server(
    node: &NodeInfo,
    entry: &Path,
    port: u16,
    data_dir: &Path,
) -> std::io::Result<Child> {
    ensure_port_available(port)?;

    let entry = simplify_path(entry);
    if !node.program.is_absolute() || !entry.is_absolute() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Node and backend paths must be absolute",
        ));
    }
    let data_dir = simplify_path(data_dir);
    let work_dir = entry.parent().and_then(Path::parent).ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Backend has no resource directory",
        )
    })?;

    let mut command = node_command(&node.program);
    command
        .arg(&entry)
        .current_dir(work_dir)
        .env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("DATA_DIR", data_dir)
        .env("ORCA_CONSOLE_MODE", "desktop")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    command.spawn()
}

/// ตรวจ JSON ของ /api/health ว่ามาจาก Backend ของเราจริง:
/// - `ok: true`
/// - `port` ตรงกับพอร์ตที่เราตั้ง (กันเซิร์ฟเวอร์แปลกปลอมบนพอร์ตเดียวกัน)
/// - `bindHost` เป็น loopback เท่านั้น
pub fn health_payload_ok(body: &str, expected_port: u16) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
        return false;
    };
    if value.get("ok").and_then(|ok| ok.as_bool()) != Some(true) {
        return false;
    }
    match value.get("port").and_then(|port| port.as_u64()) {
        Some(port) if port == u64::from(expected_port) => {}
        _ => return false,
    }
    match value.get("bindHost").and_then(|host| host.as_str()) {
        Some("127.0.0.1") | Some("::1") => true,
        _ => false,
    }
}

/// ถอดรหัส `Transfer-Encoding: chunked` (Node ใช้เมื่อ `writeHead()` + `end()`)
pub fn decode_chunked(body: &[u8]) -> Option<Vec<u8>> {
    let mut decoded = Vec::new();
    let mut cursor = 0_usize;

    loop {
        let line_end = body
            .get(cursor..)?
            .windows(2)
            .position(|window| window == b"\r\n")?
            + cursor;
        let line = std::str::from_utf8(body.get(cursor..line_end)?).ok()?;
        let size_text = line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16).ok()?;
        cursor = line_end + 2;

        if size == 0 {
            return Some(decoded);
        }
        decoded.extend_from_slice(body.get(cursor..cursor + size)?);
        cursor += size;
        if body.get(cursor..cursor + 2)? != b"\r\n" {
            return None;
        }
        cursor += 2;
    }
}

/// แปลง HTTP response ดิบ (bytes) เป็นผลตรวจสุขภาพของ Backend
pub fn parse_health_response(raw: &[u8], expected_port: u16) -> bool {
    let Some(split) = raw.windows(4).position(|window| window == b"\r\n\r\n") else {
        return false;
    };
    let head = String::from_utf8_lossy(&raw[..split]);
    let mut lines = head.split("\r\n");
    let Some(status_line) = lines.next() else {
        return false;
    };
    let mut parts = status_line.split_whitespace();
    if !matches!(parts.next(), Some("HTTP/1.1") | Some("HTTP/1.0")) {
        return false;
    }
    if parts.next() != Some("200") {
        return false;
    }

    let mut chunked = false;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("transfer-encoding")
                && value.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
        }
    }

    let body_bytes = raw.get(split + 4..).unwrap_or_default();
    let decoded = if chunked {
        match decode_chunked(body_bytes) {
            Some(decoded) => decoded,
            None => return false,
        }
    } else {
        body_bytes.to_vec()
    };

    match std::str::from_utf8(&decoded) {
        Ok(body) => health_payload_ok(body, expected_port),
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

    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response);
    parse_health_response(&response, port)
}

/// ผลการรอ Healthcheck
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HealthWait {
    Ready,
    ChildExited(Option<i32>),
    Timeout,
}

/// เจ้าของพอร์ต loopback ที่กำลังฟังอยู่ (ใช้ยืนยันว่าเป็น child ของเรา ไม่ใช่เซิร์ฟเวอร์อื่น)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortOwner {
    /// มี process PID นี้กำลัง LISTEN อยู่บน 127.0.0.1:<port>
    Owned(u32),
    /// ไม่มีใคร LISTEN อยู่ (ยังไม่ bind)
    Missing,
    /// ตรวจไม่ได้บนแพลตฟอร์มนี้ หรือระบบเรียก API ไม่สำเร็จ
    Unknown,
}

/// หา PID ของโปรเซสที่กำลัง LISTEN บน 127.0.0.1:<port> (Windows: `GetExtendedTcpTable`)
#[cfg(windows)]
pub fn listening_port_owner(port: u16) -> PortOwner {
    use windows_sys::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
    };
    use windows_sys::Win32::Networking::WinSock::AF_INET;

    let mut size = 0_u32;
    // เรียกครั้งแรกเพื่อขอขนาดตาราง (คาดหวัง ERROR_INSUFFICIENT_BUFFER)
    let probe = unsafe {
        GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if probe != ERROR_INSUFFICIENT_BUFFER && probe != NO_ERROR {
        return PortOwner::Unknown;
    }
    if size == 0 {
        return PortOwner::Missing;
    }

    // ใช้ Vec<u32> เพื่อให้ buffer มี alignment เพียงพอสำหรับ MIB_TCPTABLE_OWNER_PID
    let mut buffer = vec![0_u32; size.div_ceil(4) as usize];
    let result = unsafe {
        GetExtendedTcpTable(
            buffer.as_mut_ptr().cast(),
            &mut size,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if result != NO_ERROR {
        return PortOwner::Unknown;
    }

    let table = unsafe { &*(buffer.as_ptr() as *const MIB_TCPTABLE_OWNER_PID) };
    let rows =
        unsafe { std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize) };
    // ต้องตรวจทั้งพอร์ตและ local address: พอร์ตเดียวกันอาจมีแถวของ interface อื่น
    // (เช่น 192.168.x.x) อยู่ก่อนแถว loopback ในตาราง ถ้าดูแค่พอร์ตจะคืน PID ผิด
    const LOOPBACK_V4: u32 = u32::from_ne_bytes([127, 0, 0, 1]);
    const ANY_V4: u32 = 0;
    for row in rows {
        // dwLocalPort เก็บแบบ network byte order ใน 16 บิตล่าง
        let local_port = u16::from_be((row.dwLocalPort & 0xffff) as u16);
        if local_port != port {
            continue;
        }
        // dwLocalAddr ก็เป็น network byte order เช่นกัน (127.0.0.1 -> [127, 0, 0, 1])
        if row.dwLocalAddr != LOOPBACK_V4 && row.dwLocalAddr != ANY_V4 {
            continue;
        }
        return PortOwner::Owned(row.dwOwningPid);
    }
    PortOwner::Missing
}

#[cfg(not(windows))]
pub fn listening_port_owner(_port: u16) -> PortOwner {
    PortOwner::Unknown
}

/// สถานะของ child process ของเรา ณ ขณะหนึ่ง
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChildState {
    Alive(u32),
    Exited(Option<i32>),
    Missing,
}

fn child_state(child: &Mutex<Option<Child>>) -> ChildState {
    let mut guard = child
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match guard.as_mut() {
        Some(child) => match child.try_wait() {
            Ok(Some(status)) => ChildState::Exited(status.code()),
            Ok(None) => ChildState::Alive(child.id()),
            Err(_) => ChildState::Exited(None),
        },
        None => ChildState::Missing,
    }
}

/// จำนวน probe ที่ต้องผ่านติดกันเมื่อตรวจ PID เจ้าของพอร์ตไม่ได้
const HEALTH_CONFIRMING_PROBES: u8 = 2;

/// รอจนกว่า Backend ของเราจะตอบ Healthcheck, ออกก่อนกำหนดถ้า child ตาย หรือครบเวลา
///
/// กันการเปิดหน้าต่างไปเกาะเซิร์ฟเวอร์ของโปรเซสอื่น:
/// - child ของเราต้องยังมีชีวิตอยู่ทั้งก่อนและหลังการยิง health check
/// - ถ้าอ่านตาราง socket ได้ PID ที่ LISTEN บนพอร์ตนี้ต้องเป็น PID ของ child เท่านั้น
///   (`PortOwner::Owned`) ไม่ใช่ของ `npm start`/โปรเซสอื่นที่ยึดพอร์ตไว้ก่อน
pub fn wait_for_backend(child: &Mutex<Option<Child>>, port: u16, timeout: Duration) -> HealthWait {
    let deadline = Instant::now() + timeout;
    let mut confirming_probes = 0_u8;

    loop {
        let child_pid = match child_state(child) {
            ChildState::Alive(pid) => pid,
            ChildState::Exited(code) => return HealthWait::ChildExited(code),
            ChildState::Missing => return HealthWait::ChildExited(None),
        };

        if health_check_once(port) {
            let owned_by_child = match listening_port_owner(port) {
                PortOwner::Owned(pid) => pid == child_pid,
                PortOwner::Missing => false,
                PortOwner::Unknown => {
                    confirming_probes = confirming_probes.saturating_add(1);
                    confirming_probes >= HEALTH_CONFIRMING_PROBES
                }
            };
            // ยืนยันซ้ำว่า child ยังไม่ตายตอนที่รับ health (กัน race ตอน node กำลัง EADDRINUSE)
            if owned_by_child {
                if let ChildState::Alive(_) = child_state(child) {
                    return HealthWait::Ready;
                }
            }
        } else {
            confirming_probes = 0;
        }

        if Instant::now() >= deadline {
            return HealthWait::Timeout;
        }
        std::thread::sleep(HEALTH_POLL_INTERVAL);
    }
}

/// ปิด child process ให้เรียบร้อย (เรียกครั้งเดียวจาก Tray "ออกจากโปรแกรม" หรือตอนแอปปิด)
pub fn stop_child(child: &mut Option<Child>) {
    if let Some(mut child) = child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// เลือกพอร์ตสำหรับรีสตาร์ทหลังรีเซ็ตรหัสผ่าน: คงพอร์ตที่กำลังฟังอยู่เดิมเพื่อไม่ให้หลุดจากอุโมงค์ระยะไกล
pub fn restart_port(existing_port: u16, fallback_port: u16) -> u16 {
    if existing_port > 0 {
        existing_port
    } else if fallback_port > 0 {
        fallback_port
    } else {
        DEFAULT_PORT
    }
}

/// ผลลัพธ์จากการรันตัวช่วยรีเซ็ตรหัสผ่านออฟไลน์ (`dist/reset-password-cli.js`)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResetCliOutcome {
    pub exit_code: i32,
    pub ok: bool,
    pub code: Option<String>,
    pub message: Option<String>,
    pub retry_after_sec: Option<u64>,
    pub revoked_session_count: Option<u64>,
}

/// คืนพาธเต็มของ `reset-password-cli.js` ที่อยู่ข้าง `dist/server.js`
pub fn reset_cli_entry(server_entry: &Path) -> Option<PathBuf> {
    let entry = simplify_path(server_entry);
    if !entry.is_absolute() {
        return None;
    }
    let cli = entry.parent()?.join("reset-password-cli.js");
    cli.is_file().then(|| simplify_path(&cli))
}

/// รัน `node.exe <dist>/reset-password-cli.js --yes-physical-confirm --json` แบบออฟไลน์ไม่ผ่าน shell
pub fn run_reset_password_cli(
    node: &NodeInfo,
    server_entry: &Path,
    data_dir: &Path,
) -> Result<ResetCliOutcome, String> {
    if !node.program.is_absolute() {
        return Err("เส้นทาง Node.js ต้องเป็นพาธเต็ม".to_string());
    }
    let cli_entry = reset_cli_entry(server_entry)
        .ok_or_else(|| "ไม่พบไฟล์ตัวช่วยรีเซ็ตรหัสผ่าน (dist/reset-password-cli.js)".to_string())?;
    let work_dir = cli_entry
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| "ไม่พบโฟลเดอร์หลักของเซิร์ฟเวอร์".to_string())?;
    let data_dir = simplify_path(data_dir);

    let mut command = node_command(&node.program);
    command
        .arg(&cli_entry)
        .arg("--yes-physical-confirm")
        .arg("--json")
        .current_dir(work_dir)
        .env("DATA_DIR", &data_dir)
        .env("ORCA_CONSOLE_DATA_DIR", &data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let output = command
        .output()
        .map_err(|_| "ไม่สามารถเรียกตัวช่วยรีเซ็ตรหัสผ่านได้".to_string())?;
    let exit_code = output.status.code().unwrap_or(1);
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let parsed = serde_json::from_str::<serde_json::Value>(&stdout).ok();

    let ok = parsed
        .as_ref()
        .and_then(|v| v.get("ok"))
        .and_then(|v| v.as_bool())
        .unwrap_or(exit_code == 0);
    let code = parsed
        .as_ref()
        .and_then(|v| v.get("code"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let message = parsed
        .as_ref()
        .and_then(|v| v.get("message"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let retry_after_sec = parsed
        .as_ref()
        .and_then(|v| v.get("retryAfterSec"))
        .and_then(|v| v.as_u64());
    let revoked_session_count = parsed
        .as_ref()
        .and_then(|v| v.get("revokedSessionCount"))
        .and_then(|v| v.as_u64());

    Ok(ResetCliOutcome {
        exit_code,
        ok,
        code,
        message,
        retry_after_sec,
        revoked_session_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::Ordering;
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
    fn packaged_backend_requires_complete_resources_in_the_bundle() {
        let dir = temp_dir("packaged-backend");
        let legacy = dir.join("dist");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("server.js"), "// unbundled").unwrap();
        assert!(bundled_server_entry(Some(&dir)).is_none());
        assert!(bundled_server_entry(None).is_none());

        let bundle = dir.join("server");
        fs::create_dir_all(bundle.join("dist")).unwrap();
        let entry = bundle.join("dist").join("server.js");
        fs::write(&entry, "// bundled").unwrap();
        assert!(bundled_server_entry(Some(&dir)).is_none());
        fs::create_dir_all(bundle.join("public")).unwrap();
        fs::write(bundle.join("public").join("index.html"), "").unwrap();
        fs::write(bundle.join("package.json"), "{}").unwrap();
        assert_eq!(bundled_server_entry(Some(&dir)), Some(entry));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn node_runtime_does_not_spawn_with_relative_executable_paths() {
        assert!(candidate_node_paths()
            .iter()
            .all(|candidate| candidate.is_absolute()));
        let node = NodeInfo {
            program: PathBuf::from("node"),
            version: "v22.0.0".into(),
            major: 22,
        };
        let dir = temp_dir("relative-node-path");
        let entry = dir.join("server.js");
        fs::write(&entry, "").unwrap();
        let error = spawn_server(&node, &entry, 0, &dir).expect_err("relative node path");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
        fs::remove_dir_all(dir).unwrap();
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
        assert_eq!(
            read_remote_access_snapshot(&dir),
            RemoteAccessSnapshot::off()
        );

        fs::write(dir.join("settings.json"), "{not json").expect("write settings");
        assert_eq!(
            read_remote_access_snapshot(&dir),
            RemoteAccessSnapshot::off()
        );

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
    }

    #[test]
    fn health_payload_requires_own_port_and_loopback_host() {
        let good = "{\"ok\":true,\"version\":\"2.0.0\",\"port\":3000,\"bindHost\":\"127.0.0.1\"}";
        assert!(health_payload_ok(good, 3000));

        assert!(!health_payload_ok("{\"ok\":false,\"port\":3000}", 3000));
        assert!(!health_payload_ok("<html>", 3000));
        // เซิร์ฟเวอร์อื่นบนพอร์ตเดียวกัน (port ไม่ตรง หรือ bindHost ไม่ใช่ loopback)
        assert!(!health_payload_ok(good, 3123));
        assert!(!health_payload_ok(
            "{\"ok\":true,\"port\":3000,\"bindHost\":\"0.0.0.0\"}",
            3000
        ));
        // ไม่มีฟิลด์ port/bindHost = ไม่ใช่ Backend ของเรา
        assert!(!health_payload_ok("{\"ok\":true}", 3000));
    }

    #[test]
    fn decodes_chunked_json_body() {
        let body = "{\"ok\":true,\"port\":3000,\"bindHost\":\"127.0.0.1\"}";
        let (first, second) = body.split_at(10);
        let encoded = format!(
            "{:x}\r\n{}\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            first.len(),
            first,
            second.len(),
            second
        );
        let decoded = decode_chunked(encoded.as_bytes()).expect("chunked body");
        let text = String::from_utf8(decoded).expect("utf8");
        assert!(health_payload_ok(&text, 3000));
    }

    #[test]
    fn parses_chunked_health_response() {
        let body = b"{\"ok\":true,\"port\":3000,\"bindHost\":\"127.0.0.1\"}";
        let chunk = format!("{:x}", body.len());
        let mut raw = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
        raw.extend_from_slice(chunk.as_bytes());
        raw.extend_from_slice(b"\r\n");
        raw.extend_from_slice(body);
        raw.extend_from_slice(b"\r\n0\r\n\r\n");
        assert!(parse_health_response(&raw, 3000));
        assert!(!parse_health_response(&raw, 3999));
    }

    #[test]
    fn health_check_accepts_content_length_mock_server() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock");
        let port = listener.local_addr().expect("local addr").port();

        let server = std::thread::spawn(move || {
            for _ in 0..1 {
                let Ok((mut stream, _peer)) = listener.accept() else {
                    return;
                };
                let mut buffer = [0_u8; 1024];
                let _ = stream.read(&mut buffer);
                let body =
                    format!("{{\"ok\":true,\"mode\":\"desktop\",\"port\":{port},\"bindHost\":\"127.0.0.1\"}}");
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });

        assert!(health_check_once(port));
        server.join().ok();
    }

    #[test]
    fn health_check_decodes_real_node_chunked_response() {
        let dir = temp_dir("node-chunked");
        let port_file = dir.join("port.txt");
        let script = "const http=require('http');const fs=require('fs');const s=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,version:'2.0.0',mode:'desktop',port:s.address().port,bindHost:'127.0.0.1'}));});s.listen(0,'127.0.0.1',()=>fs.writeFileSync(process.argv[1],String(s.address().port)));";

        let child = Command::new("node")
            .arg("-e")
            .arg(script)
            .arg(&port_file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        let Ok(child) = child else {
            eprintln!("skip: node not available on PATH");
            return;
        };

        let mut port: Option<u16> = None;
        for _ in 0..100 {
            if let Ok(text) = fs::read_to_string(&port_file) {
                if let Ok(value) = text.trim().parse::<u16>() {
                    port = Some(value);
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        let Some(port) = port else {
            let mut child = child;
            let _ = child.kill();
            let _ = child.wait();
            fs::remove_dir_all(&dir).ok();
            panic!("node did not start the chunked mock backend");
        };

        assert!(
            health_check_once(port),
            "chunked HTTP response from a real Node server must be decoded"
        );

        let slot = Mutex::new(Some(child));
        assert_eq!(
            wait_for_backend(&slot, port, Duration::from_secs(3)),
            HealthWait::Ready
        );

        let mut guard = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        stop_child(&mut guard);
        drop(guard);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn wait_for_backend_reports_child_exit() {
        let child = Command::new(if cfg!(windows) { "cmd" } else { "sh" })
            .arg(if cfg!(windows) { "/C" } else { "-c" })
            .arg("exit 3")
            .spawn()
            .expect("spawn short-lived child");
        let slot = Mutex::new(Some(child));

        let result = wait_for_backend(&slot, 1, Duration::from_secs(2));
        match result {
            HealthWait::ChildExited(code) => assert_eq!(code, Some(3)),
            other => panic!("expected ChildExited, got {other:?}"),
        }
    }

    #[test]
    fn port_check_rejects_a_listening_socket() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback listener");
        let port = listener.local_addr().expect("local addr").port();

        let error = ensure_port_available(port).expect_err("busy port must be rejected");
        assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);

        drop(listener);
        ensure_port_available(port).expect("port must be free after the listener closed");
    }

    #[test]
    fn spawn_server_fails_fast_when_port_is_occupied() {
        // listener แปลกปลอมยึดพอร์ตไว้ก่อน (จำลอง `npm start` ที่ค้างอยู่)
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind foreign listener");
        let port = listener.local_addr().expect("local addr").port();

        let dir = temp_dir("busy-port");
        let node = NodeInfo {
            program: PathBuf::from("definitely-not-a-real-node-binary"),
            version: "v22.0.0".to_string(),
            major: 22,
        };

        // ต้องล้มเหลวก่อนสั่ง spawn (ถ้า spawn ก่อนจะได้ NotFound ไม่ใช่ AddrInUse)
        let error = spawn_server(&node, &dir.join("server.js"), port, &dir)
            .expect_err("spawn must fail on an occupied port");
        assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);

        drop(listener);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    #[cfg(windows)]
    fn listening_port_owner_matches_the_listener_process() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback listener");
        let port = listener.local_addr().expect("local addr").port();

        assert_eq!(
            listening_port_owner(port),
            PortOwner::Owned(std::process::id())
        );
        drop(listener);
    }

    #[test]
    #[cfg(windows)]
    fn listening_port_owner_accepts_wildcard_listener() {
        // 0.0.0.0 คือ wildcard address ที่ต้องถือว่าเป็นเจ้าของพอร์ตได้เช่นกัน
        let listener = TcpListener::bind(("0.0.0.0", 0)).expect("bind wildcard listener");
        let port = listener.local_addr().expect("local addr").port();

        assert_eq!(
            listening_port_owner(port),
            PortOwner::Owned(std::process::id())
        );
        drop(listener);
    }

    /// regression: พอร์ตเดียวกันแต่ผูกกับ interface ที่ไม่ใช่ loopback (เช่น LAN IP)
    /// ต้องไม่ถูกมองว่าเป็นเจ้าของพอร์ต loopback แม้จะอยู่แถวก่อนในตาราง TCP
    #[test]
    #[cfg(windows)]
    fn listening_port_owner_ignores_non_loopback_listeners() {
        // หา IPv4 ของ interface จริงจาก routing table (ไม่ hardcode IP ใดๆ)
        let probe = std::net::UdpSocket::bind("0.0.0.0:0").expect("bind udp probe");
        if probe.connect("192.0.2.1:9").is_err() {
            eprintln!("skip: no route to discover a non-loopback address");
            return;
        }
        let Ok(local) = probe.local_addr() else {
            eprintln!("skip: cannot read local address");
            return;
        };
        let std::net::IpAddr::V4(address) = local.ip() else {
            eprintln!("skip: no non-loopback IPv4 interface");
            return;
        };
        if address.is_loopback() || address.is_unspecified() {
            eprintln!("skip: no non-loopback IPv4 interface");
            return;
        }
        let Ok(listener) = TcpListener::bind((address, 0)) else {
            eprintln!("skip: cannot bind the non-loopback interface");
            return;
        };
        let port = listener.local_addr().expect("local addr").port();

        assert_eq!(
            listening_port_owner(port),
            PortOwner::Missing,
            "a listener on a non-loopback interface must not own the loopback port"
        );
        drop(listener);
    }

    /// regression: เซิร์ฟเวอร์แปลกปลอมยึดพอร์ตและตอบ health ถูกต้อง
    /// แต่ child ของเราตายด้วย EADDRINUSE -> ต้องไม่รายงาน Ready (ห้ามเปิดหน้าต่างไปเกาะ)
    #[test]
    #[cfg(windows)]
    fn foreign_listener_on_port_is_never_accepted() {
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind foreign mock");
        let port = listener.local_addr().expect("local addr").port();
        listener
            .set_nonblocking(true)
            .expect("nonblocking foreign mock");

        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        let server = std::thread::spawn(move || {
            while !stop_flag.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _peer)) => {
                        let mut buffer = [0_u8; 1024];
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
                        let _ = stream.read(&mut buffer);
                        let body = format!(
                            "{{\"ok\":true,\"version\":\"2.0.0\",\"mode\":\"desktop\",\"port\":{port},\"bindHost\":\"127.0.0.1\"}}"
                        );
                        let response = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(response.as_bytes());
                    }
                    Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });

        // เซิร์ฟเวอร์แปลกปลอมตอบ health ได้จริง (payload ถูกต้องครบทุกฟิลด์)
        assert!(health_check_once(port), "foreign mock must answer health");
        // แต่เจ้าของพอร์ตไม่ใช่ process ที่เราจะ spawn
        match listening_port_owner(port) {
            PortOwner::Owned(pid) => assert_eq!(pid, std::process::id()),
            other => panic!("expected the foreign listener owner, got {other:?}"),
        }

        // child ที่ยังไม่ตายทันที แล้ว exit 1 (จำลอง node ที่ชน EADDRINUSE)
        let child = Command::new("cmd")
            .args(["/C", "ping -n 2 127.0.0.1 >nul & exit 1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn short-lived child");
        let slot = Mutex::new(Some(child));

        let result = wait_for_backend(&slot, port, Duration::from_secs(8));
        stop.store(true, Ordering::SeqCst);
        server.join().ok();

        match result {
            HealthWait::ChildExited(code) => assert_eq!(code, Some(1)),
            other => panic!("must not attach to a foreign listener, got {other:?}"),
        }
    }

    #[test]
    #[cfg(windows)]
    fn spawns_node_with_verbatim_script_path() {
        let Ok(node) = find_node() else {
            eprintln!("skip: Node 22+ not available in the standard installation directory");
            return;
        };
        let dir = temp_dir("verbatim");
        let dist = dir.join("dist");
        fs::create_dir_all(&dist).expect("create dist");
        let entry = dist.join("server.js");
        fs::write(
            &entry,
            "require('fs').writeFileSync('probe-ran.txt','ok');setInterval(()=>{},1000);",
        )
        .expect("write probe script");

        let verbatim = PathBuf::from(format!(r"\\?\{}", entry.display()));
        let mut child = spawn_server(&node, &verbatim, 0, &dir).expect("spawn node");
        let marker = dir.join("probe-ran.txt");

        let mut ran = false;
        for _ in 0..60 {
            if marker.exists() {
                ran = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let alive = child.try_wait().ok().flatten().is_none();
        let _ = child.kill();
        let _ = child.wait();

        assert!(
            alive,
            "node exited immediately instead of running the script"
        );
        assert!(ran, "node did not run the verbatim (\\\\?\\) script path");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    #[cfg(windows)]
    fn simplify_path_removes_verbatim_prefix() {
        let verbatim = PathBuf::from(r"\\?\C:\temp\file.txt");
        let simplified = simplify_path(&verbatim);
        assert_eq!(simplified, PathBuf::from(r"C:\temp\file.txt"));
        assert!(!simplified.to_string_lossy().starts_with(r"\\?\"));
    }

    #[test]
    fn reset_cli_entry_rejects_relative_and_missing_paths() {
        assert!(reset_cli_entry(Path::new("dist/server.js")).is_none());
        let dir = temp_dir("reset-cli-missing");
        let server_js = dir.join("dist").join("server.js");
        fs::create_dir_all(server_js.parent().unwrap()).unwrap();
        fs::write(&server_js, "").unwrap();
        assert!(reset_cli_entry(&server_js).is_none());

        let cli_js = dir.join("dist").join("reset-password-cli.js");
        fs::write(&cli_js, "").unwrap();
        assert_eq!(reset_cli_entry(&server_js), Some(simplify_path(&cli_js)));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn run_reset_password_cli_rejects_relative_node_path() {
        let dir = temp_dir("reset-cli-rel-node");
        let dist = dir.join("dist");
        fs::create_dir_all(&dist).unwrap();
        let server_js = dist.join("server.js");
        fs::write(&server_js, "").unwrap();
        fs::write(dist.join("reset-password-cli.js"), "").unwrap();
        let node = NodeInfo {
            program: PathBuf::from("node"),
            version: "v22.0.0".into(),
            major: 22,
        };
        let err = run_reset_password_cli(&node, &server_js, &dir).expect_err("relative node");
        assert!(err.contains("พาธเต็ม"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn run_reset_password_cli_resets_and_enforces_cooldown() {
        let Ok(node) = find_node() else {
            eprintln!("skip: Node 22+ not available in the standard installation directory");
            return;
        };
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let server_js = repo_root.join("dist").join("server.js");
        if reset_cli_entry(&server_js).is_none() {
            eprintln!("skip: dist/reset-password-cli.js not built yet");
            return;
        }
        let dir = temp_dir("reset-cli-e2e");
        let settings = serde_json::json!({
            "schemaVersion": 2,
            "optionsPath": dir.join("options.json"),
            "sundayThresholdsPath": dir.join("thresholds.json"),
            "sundayLatestReadingPath": dir.join("latest.json"),
            "coordinatorProvider": "claude",
            "passwordHash": "a".repeat(128),
            "passwordSalt": "b".repeat(32),
            "auth": { "requirePasswordOnPc": false },
            "server": { "port": 3000, "bindHost": "127.0.0.1" },
            "remoteAccess": {
                "mode": "off",
                "preferredMode": "tailscale-funnel",
                "tailscaleFunnel": { "url": "" },
                "tailscaleServe": { "url": "" },
                "cloudflareTunnel": { "configured": false, "hostname": "", "tunnelName": "", "accessConfigured": false }
            },
            "desktop": { "autoStart": true, "minimizeToTray": true, "autoCheckUpdates": true },
            "globalBlocked": []
        });
        fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
        fs::write(
            dir.join("devices.json"),
            serde_json::json!({
                "schemaVersion": 1,
                "devices": [{
                    "id": "dev-keep",
                    "name": "มือถือ",
                    "tokenHash": "c".repeat(64),
                    "createdAt": "2026-11-28T00:00:00.000Z",
                    "lastUsedAt": "2026-11-28T00:00:00.000Z",
                    "userAgentSummary": "Android"
                }]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            dir.join("sessions.json"),
            serde_json::json!({
                "schemaVersion": 1,
                "sessions": [{
                    "tokenHash": "d".repeat(64),
                    "createdAt": 1000,
                    "expiresAt": 9999999999999_u64,
                    "rememberMe": false,
                    "clientType": "web",
                    "label": "test"
                }]
            })
            .to_string(),
        )
        .unwrap();

        let first = run_reset_password_cli(&node, &server_js, &dir).expect("first reset");
        assert_eq!(first.exit_code, 0);
        assert!(first.ok);
        assert_eq!(first.revoked_session_count, Some(1));

        // ตรวจว่า password ถูกลบ, requirePasswordOnPc กลับเป็น true, sessions ว่าง และ devices อยู่ครบ
        let after_settings: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("settings.json")).unwrap()).unwrap();
        assert!(after_settings.get("passwordHash").is_none());
        assert_eq!(after_settings["auth"]["requirePasswordOnPc"], true);
        let after_devices: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("devices.json")).unwrap()).unwrap();
        assert_eq!(after_devices["devices"].as_array().unwrap().len(), 1);
        let after_sessions: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("sessions.json")).unwrap()).unwrap();
        assert_eq!(after_sessions["sessions"].as_array().unwrap().len(), 0);

        // รีเซ็ตซ้ำทันทีต้องติด cooldown (exit code 4)
        let second = run_reset_password_cli(&node, &server_js, &dir).expect("second reset");
        assert_eq!(second.exit_code, 4);
        assert!(!second.ok);
        assert_eq!(second.code.as_deref(), Some("RESET_RATE_LIMITED"));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn restart_port_preserves_existing_listen_port_over_staged_settings_port() {
        assert_eq!(restart_port(3000, 4567), 3000);
        assert_eq!(restart_port(4123, 3000), 4123);
        assert_eq!(restart_port(0, 4567), 4567);
        assert_eq!(restart_port(0, 0), DEFAULT_PORT);
    }

    #[test]
    fn tray_reset_recovers_stranded_settings_lock_and_restarts_on_existing_port() {
        let Ok(node) = find_node() else {
            eprintln!("skip: Node 22+ not available in the standard installation directory");
            return;
        };
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let server_js = repo_root.join("dist").join("server.js");
        if reset_cli_entry(&server_js).is_none() {
            eprintln!("skip: dist/reset-password-cli.js not built yet");
            return;
        }
        let dir = temp_dir("tray-stale-lock-restart");
        // จองพอร์ต loopback ชั่วคราวแล้วปล่อยเพื่อจำลองพอร์ตที่เซิร์ฟเวอร์เดิมฟังอยู่จริง
        let probe = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral loopback");
        let existing_port = probe.local_addr().expect("local addr").port();
        drop(probe);

        // settings.json มี staged port ต่างจาก existing_port
        let staged_port = if existing_port == 54321 { 54322 } else { 54321 };
        let settings = serde_json::json!({
            "schemaVersion": 2,
            "optionsPath": dir.join("options.json"),
            "sundayThresholdsPath": dir.join("thresholds.json"),
            "sundayLatestReadingPath": dir.join("latest.json"),
            "coordinatorProvider": "claude",
            "passwordHash": "a".repeat(128),
            "passwordSalt": "b".repeat(32),
            "auth": { "requirePasswordOnPc": true },
            "server": { "port": staged_port, "bindHost": "127.0.0.1" },
            "remoteAccess": {
                "mode": "off",
                "preferredMode": "tailscale-funnel",
                "tailscaleFunnel": { "url": "" },
                "tailscaleServe": { "url": "" },
                "cloudflareTunnel": { "configured": false, "hostname": "", "tunnelName": "", "accessConfigured": false }
            },
            "desktop": { "autoStart": true, "minimizeToTray": true, "autoCheckUpdates": true },
            "globalBlocked": []
        });
        fs::write(dir.join("settings.json"), settings.to_string()).unwrap();

        // จำลอง child process ที่กำลังถือ settings.lock แล้วถูก Tray เรียก stop_child ทันที
        let mut child = node_command(&node.program)
            .args(["-e", "setInterval(()=>{}, 1000)"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn lock holder");
        let holder_pid = child.id();
        fs::write(
            dir.join("settings.lock"),
            serde_json::json!({ "pid": holder_pid, "token": "dead-holder", "createdAt": 1000 }).to_string(),
        )
        .unwrap();

        let mut slot = Some(child);
        stop_child(&mut slot);
        assert!(dir.join("settings.lock").exists(), "stranded lockfile remains after forced kill");

        // CLI ต้องกู้คืน stale settings.lock ของ child ที่ตายแล้วได้และรีเซ็ตสำเร็จ (exit 0)
        let outcome = run_reset_password_cli(&node, &server_js, &dir).expect("reset after stop_child");
        assert_eq!(outcome.exit_code, 0);
        assert!(outcome.ok);
        assert!(!dir.join("settings.lock").exists(), "settings.lock cleaned up after reset");

        // รีสตาร์ทต้องใช้พอร์ตเดิม existing_port ไม่ใช่ staged_port ใน settings.json
        let snapshot = read_remote_access_snapshot(&dir);
        assert_eq!(snapshot.port, staged_port);
        let chosen_port = restart_port(existing_port, snapshot.port);
        assert_eq!(chosen_port, existing_port);

        let restarted = spawn_server(&node, &server_js, chosen_port, &dir).expect("restart on existing port");
        let restart_slot = Mutex::new(Some(restarted));
        assert_eq!(
            wait_for_backend(&restart_slot, chosen_port, Duration::from_secs(5)),
            HealthWait::Ready
        );
        let mut guard = restart_slot.lock().unwrap_or_else(|p| p.into_inner());
        stop_child(&mut guard);
        drop(guard);
        fs::remove_dir_all(&dir).ok();
    }
}
