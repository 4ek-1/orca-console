//! Orca Console — Windows Tauri v2 Shell
//!
//! ลำดับการทำงาน:
//! 1. ตรวจ Node.js >= 22 (ไม่พบ -> Native Dialog ภาษาไทย + ลิงก์ nodejs.org แล้วปิดโปรแกรม)
//! 2. spawn Backend ด้วย `HOST=127.0.0.1` และ `DATA_DIR=%USERPROFILE%\.orca\console-data`
//! 3. poll `GET http://127.0.0.1:<port>/api/health` ทุก 200ms ไม่เกิน 10 วินาที
//! 4. เปิด WebView2 ชี้ไปที่ Backend (เฉพาะ loopback) + System Tray ภาษาไทย
//! 5. กด `X` -> ซ่อนลง Tray, "ออกจากโปรแกรม" จาก Tray -> ปิด node.exe ให้สะอาด

pub mod server_manager;
mod tray;

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartManagerExt};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
#[cfg(not(windows))]
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

/// สถานะร่วมของ Desktop Shell
pub struct AppState {
    /// child process ของ Node Backend (เก็บไว้เพื่อปิดให้สะอาด)
    pub child: Mutex<Option<std::process::Child>>,
    /// พอร์ตที่ Backend ใช้จริงบน loopback
    pub port: AtomicU16,
    /// เปิดโปรแกรมแบบซ่อนหน้าต่าง (autostart ใช้ `--minimized`)
    pub start_minimized: bool,
    /// กันการปิดซ้ำตอนกำลังออกจากโปรแกรม
    pub exiting: AtomicBool,
    /// กันการกดรีเซ็ตรหัสผ่านซ้อนกันหลายครั้งพร้อมกัน
    pub resetting_password: AtomicBool,
}

fn show_dialog(app: &AppHandle, title: &str, message: &str, kind: MessageDialogKind) {
    app.dialog()
        .message(message)
        .title(title)
        .kind(kind)
        .buttons(MessageDialogButtons::Ok)
        .show(|_| {});
}

fn show_node_missing_and_exit(app: &AppHandle) {
    let (sender, receiver) = std::sync::mpsc::channel::<()>();
    app.dialog()
        .message(server_manager::NODE_MISSING_MESSAGE)
        .title("Orca Console • ต้องติดตั้ง Node.js 22 LTS")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .show(move |_| {
            let _ = sender.send(());
        });
    // รอให้ผู้ใช้อ่านข้อความก่อนปิดโปรแกรม (ห้ามปิดเงียบ)
    let _ = receiver.recv_timeout(Duration::from_secs(600));
    app.exit(1);
}

fn show_server_error_and_exit(app: &AppHandle) {
    let (sender, receiver) = std::sync::mpsc::channel::<()>();
    app.dialog()
        .message(server_manager::SERVER_START_FAILED_MESSAGE)
        .title("Orca Console • เริ่มเซิร์ฟเวอร์ไม่สำเร็จ")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .show(move |_| {
            let _ = sender.send(());
        });
    let _ = receiver.recv_timeout(Duration::from_secs(600));
    app.exit(1);
}

/// สคริปต์ที่ฉีดก่อนหน้าเว็บโหลด (W4 ใช้ global เหล่านี้ตรวจว่าเป็นแอป Windows)
fn desktop_init_script() -> String {
    format!(
        r#"(function () {{
  window.__ORCA_DESKTOP__ = true;
  window.__ORCA_APP_VERSION__ = "{version}";
  function orcaInvoke(command) {{
    var internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") {{
      return Promise.reject(new Error("desktop bridge unavailable"));
    }}
    return internals.invoke(command, {{}});
  }}
  window.__ORCA_CHECK_UPDATES__ = function () {{
    orcaInvoke("desktop_prompt_update_check").catch(function () {{}});
  }};
  window.__ORCA_OPEN_DATA_DIR__ = function () {{
    return orcaInvoke("desktop_open_data_dir");
  }};
}})();"#,
        version = env!("CARGO_PKG_VERSION")
    )
}

/// สิทธิ์ขั้นต่ำสำหรับ WebView ที่โหลด UI จาก Backend บน loopback
const REMOTE_PERMISSIONS: &[&str] = &[
    "allow-desktop-autostart-get",
    "allow-desktop-autostart-set",
    "allow-desktop-prompt-update-check",
    "allow-desktop-open-data-dir",
];

/// ให้สิทธิ์ IPC เฉพาะพอร์ตที่ Backend ใช้จริง (ไม่ hardcode 3000)
fn loopback_remote_capability(port: u16) -> CapabilityBuilder {
    let mut capability = CapabilityBuilder::new("loopback-remote")
        .local(false)
        .remote(format!("http://127.0.0.1:{port}/*"))
        .webview("main");
    for permission in REMOTE_PERMISSIONS {
        capability = capability.permission(*permission);
    }
    capability
}

fn grant_loopback_remote_capability(app: &AppHandle, port: u16) {
    if let Err(error) = app.add_capability(loopback_remote_capability(port)) {
        eprintln!("cannot grant loopback remote capability: {error}");
    }
}

#[cfg(test)]
#[test]
fn webview_capability_only_grants_the_ui_wrappers_at_the_backend_origin() {
    use tauri::ipc::{Origin, RuntimeCapability};
    use tauri::utils::acl::capability::CapabilityFile;

    let CapabilityFile::Capability(capability) = loopback_remote_capability(4141).build() else {
        panic!("expected a single capability");
    };
    let capability = serde_json::to_value(capability).expect("serialize capability");
    assert_eq!(capability["local"], false);
    assert_eq!(
        capability["remote"]["urls"],
        serde_json::json!(["http://127.0.0.1:4141/*"])
    );
    assert_eq!(capability["webviews"], serde_json::json!(["main"]));
    assert!(capability
        .get("windows")
        .map_or(true, |windows| windows == &serde_json::json!([])));
    assert_eq!(
        capability["permissions"],
        serde_json::json!([
            "allow-desktop-autostart-get",
            "allow-desktop-autostart-set",
            "allow-desktop-prompt-update-check",
            "allow-desktop-open-data-dir",
        ])
    );

    let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    let authority = context.runtime_authority_mut();
    let remote = |url: &str| Origin::Remote {
        url: url.parse().unwrap(),
    };
    let backend = remote("http://127.0.0.1:4141/");
    assert!(authority
        .resolve_access("desktop_autostart_get", "main", "main", &backend)
        .is_none());
    authority
        .add_capability(loopback_remote_capability(4141))
        .unwrap();
    for name in [
        "desktop_autostart_get",
        "desktop_autostart_set",
        "desktop_prompt_update_check",
        "desktop_open_data_dir",
    ] {
        assert!(authority
            .resolve_access(name, "main", "main", &backend)
            .is_some());
        assert!(authority
            .resolve_access(name, "main", "another-view", &backend)
            .is_none());
        for origin in [
            Origin::Local,
            remote("http://127.0.0.1:4142/"),
            remote("http://localhost:4141/"),
            remote("https://console.example.test/"),
        ] {
            assert!(authority
                .resolve_access(name, "main", "main", &origin)
                .is_none());
        }
    }
    for name in [
        "desktop_install_update",
        "desktop_reset_password",
        "reset_password",
        "password_reset",
        "prompt_password_reset",
        "plugin:updater|install",
        "plugin:opener|open_path",
        "plugin:clipboard-manager|write_text",
        "plugin:dialog|confirm",
    ] {
        assert!(authority
            .resolve_access(name, "main", "main", &backend)
            .is_none());
    }
    assert!(
        REMOTE_PERMISSIONS
            .iter()
            .all(|permission| !permission.contains("reset") && !permission.contains("password")),
        "REMOTE_PERMISSIONS must never include any password reset permission"
    );
}

/// สร้างหน้าต่าง WebView2 หลัง Healthcheck ผ่านแล้วเท่านั้น
fn open_main_window(app: AppHandle, port: u16) {
    let start_minimized = app.state::<AppState>().start_minimized;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let url_text = format!("http://127.0.0.1:{port}");
        let Ok(url) = url_text.parse() else {
            eprintln!("invalid loopback url: {url_text}");
            show_dialog(
                &handle,
                "Orca Console",
                "ที่อยู่ของเซิร์ฟเวอร์ภายในไม่ถูกต้อง กรุณาเปิดโปรแกรมใหม่อีกครั้ง",
                MessageDialogKind::Error,
            );
            return;
        };

        let builder =
            tauri::WebviewWindowBuilder::new(&handle, "main", tauri::WebviewUrl::External(url))
                .title("Orca Console")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 640.0)
                .initialization_script(desktop_init_script())
                .visible(!start_minimized)
                .center();

        match builder.build() {
            Ok(window) => {
                if !start_minimized {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            Err(error) => {
                eprintln!("failed to open main window: {error}");
                show_dialog(
                    &handle,
                    "Orca Console",
                    "ไม่สามารถเปิดหน้าต่างโปรแกรมได้ กรุณาเปิดโปรแกรมใหม่อีกครั้ง",
                    MessageDialogKind::Error,
                );
            }
        }
    });
}

fn bootstrap(app: AppHandle) {
    let node = match server_manager::find_node() {
        Ok(node) => node,
        Err(error) => {
            eprintln!("{error}");
            show_node_missing_and_exit(&app);
            return;
        }
    };

    let data_dir = server_manager::resolve_data_dir();
    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        eprintln!("cannot create data dir: {error}");
    }

    let snapshot = server_manager::read_remote_access_snapshot(&data_dir);
    let port = snapshot.port;

    let resource_dir = app.path().resource_dir().ok();
    let dev = tauri::is_dev();
    let Some(entry) = server_manager::resolve_server_entry(resource_dir.as_deref()) else {
        eprintln!("backend resources missing");
        let message = if dev {
            "ไม่พบไฟล์เซิร์ฟเวอร์สำหรับการพัฒนา กรุณารัน npm run build แล้วเปิดใหม่"
        } else {
            "ไฟล์เซิร์ฟเวอร์ภายในของ Orca Console ไม่ครบ กรุณาติดตั้งโปรแกรมใหม่จาก GitHub Releases"
        };
        let (sender, receiver) = std::sync::mpsc::channel::<()>();
        app.dialog()
            .message(message)
            .title("Orca Console • ไม่พบไฟล์เซิร์ฟเวอร์")
            .kind(MessageDialogKind::Error)
            .buttons(MessageDialogButtons::Ok)
            .show(move |_| {
                let _ = sender.send(());
            });
        let _ = receiver.recv_timeout(Duration::from_secs(600));
        app.exit(1);
        return;
    };

    let child = match server_manager::spawn_server(&node, &entry, port, &data_dir) {
        Ok(child) => child,
        Err(error) => {
            eprintln!("cannot spawn node backend: {error}");
            show_server_error_and_exit(&app);
            return;
        }
    };

    {
        let state = app.state::<AppState>();
        state.port.store(port, Ordering::SeqCst);
        let mut guard = state
            .child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(child);
    }

    let wait_result = {
        let state = app.state::<AppState>();
        server_manager::wait_for_backend(&state.child, port, server_manager::HEALTH_TIMEOUT)
    };

    if wait_result != server_manager::HealthWait::Ready {
        match wait_result {
            server_manager::HealthWait::ChildExited(code) => {
                eprintln!("backend exited before healthcheck (exit code: {code:?})");
            }
            _ => eprintln!("backend healthcheck failed on 127.0.0.1:{port}"),
        }
        {
            let state = app.state::<AppState>();
            let mut guard = state
                .child
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            server_manager::stop_child(&mut guard);
        }
        show_server_error_and_exit(&app);
        return;
    }

    grant_loopback_remote_capability(&app, port);
    tray::refresh(&app);
    open_main_window(app.clone(), port);
}

#[tauri::command]
fn desktop_autostart_get(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn desktop_autostart_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let result = if enabled {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    };
    result.map_err(|error| format!("ปรับ autostart ไม่สำเร็จ: {error}"))?;
    Ok(app.autolaunch().is_enabled().unwrap_or(enabled))
}

#[tauri::command]
fn desktop_prompt_update_check(app: AppHandle) {
    prompt_update_check(app);
}

/// เปิดโฟลเดอร์ข้อมูลด้วย File Explorer
///
/// Windows: ห้ามใช้ `app.opener().open_path()` (tauri-plugin-opener 2.7.3 -> open 5.4.5)
/// เพราะ `shell_open_folder()` เรียก `CoInitialize` + `SHOpenFolderAndSelectItems`
/// บน thread ที่ไม่มี message pump ทำให้ค้างตลอดกาล (>12 วินาที), ไม่เปิด Explorer
/// และกิน blocking thread หนึ่งตัวต่อการกดหนึ่งครั้ง (ดู review round 3 ข้อ 1)
///
/// จึงสั่ง `explorer.exe <โฟลเดอร์>` ตรงๆ แบบไม่รอผล: explorer.exe จะส่งงานให้ shell
/// แล้วจบเอง (ปกติ exit code 1) ถ้าไป `.wait()` จะค้างโดยไม่จำเป็น
#[cfg(windows)]
fn open_directory(_app: &AppHandle, data_dir: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;

    let mut buffer = [0u16; 260];
    let len =
        unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if len == 0 || len >= buffer.len() {
        return Err("ไม่พบโฟลเดอร์ระบบ Windows สำหรับเปิด File Explorer".into());
    }
    let windows = std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer[..len]));
    let dir = server_manager::simplify_path(data_dir);
    std::process::Command::new(windows.join("explorer.exe"))
        .arg(&dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("เปิดโฟลเดอร์ข้อมูลไม่สำเร็จ: {error}"))
}

/// เปิดโฟลเดอร์ข้อมูลด้วยตัวช่วยของ Tauri (เฉพาะแพลตฟอร์มที่ไม่ใช่ Windows)
#[cfg(not(windows))]
fn open_directory(app: &AppHandle, data_dir: &Path) -> Result<(), String> {
    app.opener()
        .open_path(data_dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|error| format!("เปิดโฟลเดอร์ข้อมูลไม่สำเร็จ: {error}"))
}

#[tauri::command]
async fn desktop_open_data_dir(app: AppHandle) -> Result<(), String> {
    // async เพื่อไม่ให้งานนี้กิน main/WebView2 STA thread (ดู review round 2 ข้อ 1)
    let data_dir = server_manager::resolve_data_dir();
    std::fs::create_dir_all(&data_dir)
        .map_err(|error| format!("สร้างโฟลเดอร์ข้อมูลไม่สำเร็จ: {error}"))?;
    open_directory(&app, &data_dir)
}

/// ตรวจหาอัปเดตแบบมี Dialog ภาษาไทย (ใช้จากเมนู System Tray)
pub fn prompt_update_check(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let updater = match app.updater() {
            Ok(updater) => updater,
            Err(error) => {
                eprintln!("updater init failed: {error}");
                show_dialog(
                    &app,
                    "Orca Console • อัปเดตโปรแกรม",
                    "ตรวจหาอัปเดตไม่สำเร็จ กรุณาลองใหม่อีกครั้งภายหลัง",
                    MessageDialogKind::Error,
                );
                return;
            }
        };

        match updater.check().await {
            Ok(Some(update)) => {
                let version = update.version.clone();
                let dialog_app = app.clone();
                let confirmed = tauri::async_runtime::spawn_blocking(move || {
                    dialog_app
                        .dialog()
                        .message(format!(
                            "มี Orca Console รุ่น v{version} พร้อมอัปเดต ต้องการอัปเดตและรีสตาร์ทตอนนี้หรือไม่?"
                        ))
                        .title("Orca Console • อัปเดตโปรแกรม")
                        .buttons(MessageDialogButtons::YesNo)
                        .blocking_show()
                })
                .await
                .unwrap_or(false);

                if !confirmed {
                    return;
                }

                if let Err(error) = update
                    .download_and_install(|_chunk, _total| {}, || {})
                    .await
                {
                    eprintln!("update install failed: {error}");
                    show_dialog(
                        &app,
                        "Orca Console • อัปเดตโปรแกรม",
                        "ติดตั้งอัปเดตไม่สำเร็จ กรุณาลองใหม่อีกครั้งภายหลัง",
                        MessageDialogKind::Error,
                    );
                    return;
                }

                // ปิด node.exe ให้ปล่อยพอร์ต loopback ก่อน binary ใหม่เริ่มทำงาน
                shutdown_backend(&app);
                app.restart();
            }
            Ok(None) => {
                show_dialog(
                    &app,
                    "Orca Console • อัปเดตโปรแกรม",
                    &format!(
                        "คุณใช้ Orca Console รุ่นล่าสุดแล้ว (v{})",
                        env!("CARGO_PKG_VERSION")
                    ),
                    MessageDialogKind::Info,
                );
            }
            Err(error) => {
                eprintln!("update check failed: {error}");
                show_dialog(
                    &app,
                    "Orca Console • อัปเดตโปรแกรม",
                    "ตรวจหาอัปเดตไม่สำเร็จ กรุณาลองใหม่อีกครั้งภายหลัง",
                    MessageDialogKind::Error,
                );
            }
        }
    });
}

/// รีเซ็ตรหัสผ่านผ่าน Native System Tray + Native OS Dialog เท่านั้น (ไม่มี Tauri IPC command)
pub fn prompt_password_reset(app: AppHandle) {
    let state = app.state::<AppState>();
    if state.resetting_password.swap(true, Ordering::SeqCst) {
        return;
    }

    std::thread::spawn(move || {
        struct ResetGuard(AppHandle);
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                self.0
                    .state::<AppState>()
                    .resetting_password
                    .store(false, Ordering::SeqCst);
            }
        }
        let _guard = ResetGuard(app.clone());

        let confirmed = app
            .dialog()
            .message(
                "ต้องการรีเซ็ตรหัสผ่านของ Orca Console หรือไม่?\n\n\
                 • ระบบจะลบรหัสผ่านเดิมและคืนค่าบังคับใช้รหัสผ่านบนคอมหลัก\n\
                 • เซสชันที่ล็อกอินด้วยรหัสผ่านทั้งหมดจะถูกออกจากระบบทันที\n\
                 • อุปกรณ์มือถือที่จับคู่ไว้แล้วจะยังใช้งานต่อได้ตามเดิม (เพิกถอนแยกได้ในหน้าตั้งค่า)",
            )
            .title("Orca Console • รีเซ็ตรหัสผ่าน")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::YesNo)
            .blocking_show();

        if !confirmed {
            return;
        }

        let node = match server_manager::find_node() {
            Ok(node) => node,
            Err(_) => {
                show_dialog(
                    &app,
                    "Orca Console • รีเซ็ตรหัสผ่าน",
                    server_manager::NODE_MISSING_MESSAGE,
                    MessageDialogKind::Error,
                );
                return;
            }
        };

        let resource_dir = app.path().resource_dir().ok();
        let Some(entry) = server_manager::resolve_server_entry(resource_dir.as_deref()) else {
            show_dialog(
                &app,
                "Orca Console • รีเซ็ตรหัสผ่าน",
                "ไม่พบไฟล์เซิร์ฟเวอร์ภายในของ Orca Console กรุณาติดตั้งโปรแกรมใหม่",
                MessageDialogKind::Error,
            );
            return;
        };

        let data_dir = server_manager::resolve_data_dir();
        if let Err(error) = std::fs::create_dir_all(&data_dir) {
            eprintln!("cannot create data dir before reset: {error}");
        }

        // 1. จดจำพอร์ตที่กำลังฟังอยู่จริง แล้วหยุด Node child เดิมเพื่อกันสถานะค้างแข่งกับการรีเซ็ต
        let existing_port = app.state::<AppState>().port.load(Ordering::SeqCst);
        {
            let state = app.state::<AppState>();
            let mut guard = state
                .child
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            server_manager::stop_child(&mut guard);
        }

        // 2. รันตัวช่วยรีเซ็ตออฟไลน์ (ไม่ผ่าน HTTP และไม่แตะ devices.json; กู้ stale settings.lock ได้ถ้า child ถูกหยุดกลางทาง)
        let reset_result = server_manager::run_reset_password_cli(&node, &entry, &data_dir);

        // 3. เริ่ม Node Backend ใหม่บนพอร์ตเดิมที่กำลังฟังอยู่ (ไม่สลับไปพอร์ตที่เพิ่งแก้ใน settings.json เพื่อไม่ให้หลุดจากอุโมงค์ระยะไกล)
        let snapshot = server_manager::read_remote_access_snapshot(&data_dir);
        let port = server_manager::restart_port(existing_port, snapshot.port);
        let restart_ok = match server_manager::spawn_server(&node, &entry, port, &data_dir) {
            Ok(child) => {
                {
                    let state = app.state::<AppState>();
                    state.port.store(port, Ordering::SeqCst);
                    let mut guard = state
                        .child
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    *guard = Some(child);
                }
                let wait_result = {
                    let state = app.state::<AppState>();
                    server_manager::wait_for_backend(
                        &state.child,
                        port,
                        server_manager::HEALTH_TIMEOUT,
                    )
                };
                if wait_result == server_manager::HealthWait::Ready {
                    grant_loopback_remote_capability(&app, port);
                    tray::refresh(&app);
                    true
                } else {
                    let state = app.state::<AppState>();
                    let mut guard = state
                        .child
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    server_manager::stop_child(&mut guard);
                    false
                }
            }
            Err(error) => {
                eprintln!("cannot restart node backend after reset: {error}");
                false
            }
        };

        if !restart_ok {
            show_dialog(
                &app,
                "Orca Console • เริ่มเซิร์ฟเวอร์ไม่สำเร็จ",
                server_manager::SERVER_START_FAILED_MESSAGE,
                MessageDialogKind::Error,
            );
            return;
        }

        match reset_result {
            Ok(outcome) if outcome.exit_code == 0 => {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let url_text = format!("http://127.0.0.1:{port}/");
                    if let Some(window) = handle.get_webview_window("main") {
                        if let Ok(url) = url_text.parse() {
                            let _ = window.navigate(url);
                        }
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    } else {
                        open_main_window(handle.clone(), port);
                    }
                });
                show_dialog(
                    &app,
                    "Orca Console • รีเซ็ตรหัสผ่านสำเร็จ",
                    "รีเซ็ตรหัสผ่านสำเร็จแล้ว กรุณาตั้งรหัสผ่านใหม่ในหน้าต่าง Orca Console\n\
                     (เซสชันรหัสผ่านเดิมทั้งหมดถูกออกจากระบบแล้ว และอุปกรณ์มือถือที่จับคู่ไว้ยังคงใช้งานได้ตามเดิม)",
                    MessageDialogKind::Info,
                );
            }
            Ok(outcome) if outcome.exit_code == 3 => {
                show_dialog(
                    &app,
                    "Orca Console • ไฟล์ตั้งค่าเสียหาย",
                    "ไฟล์ settings.json เสียหายหรืออ่านไม่ได้ จึงไม่สามารถรีเซ็ตรหัสผ่านได้ กรุณากู้คืนจากโฟลเดอร์ backups บนเครื่องคอมหลัก",
                    MessageDialogKind::Error,
                );
            }
            Ok(outcome) if outcome.exit_code == 4 => {
                let message = match outcome.retry_after_sec {
                    Some(sec) => format!(
                        "รีเซ็ตรหัสผ่านถี่เกินกำหนด กรุณารอ {sec} วินาที แล้วลองใหม่อีกครั้ง"
                    ),
                    None => outcome.message.unwrap_or_else(|| {
                        "รีเซ็ตรหัสผ่านถี่เกินกำหนด กรุณารอสักครู่แล้วลองใหม่อีกครั้ง".to_string()
                    }),
                };
                show_dialog(
                    &app,
                    "Orca Console • รีเซ็ตรหัสผ่าน",
                    &message,
                    MessageDialogKind::Warning,
                );
            }
            Ok(outcome) if outcome.exit_code == 5 => {
                show_dialog(
                    &app,
                    "Orca Console • รีเซ็ตรหัสผ่าน",
                    "เครื่องนี้ยังไม่ได้ตั้งรหัสผ่าน กรุณาเปิดหน้าต่าง Orca Console เพื่อตั้งรหัสผ่านครั้งแรก",
                    MessageDialogKind::Info,
                );
            }
            Ok(outcome) if outcome.exit_code == 6 => {
                show_dialog(
                    &app,
                    "Orca Console • เซิร์ฟเวอร์ยังทำงานอยู่",
                    "พบเซิร์ฟเวอร์ Orca Console อื่นกำลังใช้งานโฟลเดอร์ข้อมูลนี้อยู่ กรุณาปิดเซิร์ฟเวอร์นั้นก่อนแล้วลองใหม่อีกครั้ง",
                    MessageDialogKind::Warning,
                );
            }
            Ok(outcome) => {
                let message = outcome.message.unwrap_or_else(|| {
                    "รีเซ็ตรหัสผ่านไม่สำเร็จ กรุณาตรวจสอบไฟล์การตั้งค่าแล้วลองใหม่อีกครั้ง".to_string()
                });
                show_dialog(
                    &app,
                    "Orca Console • รีเซ็ตรหัสผ่านไม่สำเร็จ",
                    &message,
                    MessageDialogKind::Error,
                );
            }
            Err(message) => {
                show_dialog(
                    &app,
                    "Orca Console • รีเซ็ตรหัสผ่านไม่สำเร็จ",
                    &message,
                    MessageDialogKind::Error,
                );
            }
        }
    });
}

/// ปิด Backend ให้สะอาด (เรียกครั้งเดียว)
pub fn shutdown_backend(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.exiting.swap(true, Ordering::SeqCst) {
        return;
    }
    let mut guard = state
        .child
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    server_manager::stop_child(&mut guard);
}

pub fn run() {
    let start_minimized = std::env::args().any(|argument| argument == "--minimized");

    let builder = tauri::Builder::default();
    #[cfg(not(windows))]
    let builder = builder.plugin(tauri_plugin_opener::init());

    builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .manage(AppState {
            child: Mutex::new(None),
            port: AtomicU16::new(server_manager::DEFAULT_PORT),
            start_minimized,
            exiting: AtomicBool::new(false),
            resetting_password: AtomicBool::new(false),
        })
        .invoke_handler(tauri::generate_handler![
            desktop_autostart_get,
            desktop_autostart_set,
            desktop_prompt_update_check,
            desktop_open_data_dir
        ])
        .setup(|app| {
            tray::create_tray(app.handle())?;
            let handle = app.handle().clone();
            std::thread::spawn(move || bootstrap(handle));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // กด X -> ซ่อนลง System Tray (Backend ยังทำงานต่อ)
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Orca Console")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                shutdown_backend(app);
            }
        });
}
