//! เมนู System Tray ภาษาไทย
//!
//! แสดง: เปิดโปรแกรม, สถานะโหมดระยะไกลที่เปิดอยู่ + พอร์ต, คัดลอกลิงก์สำหรับมือถือ,
//! ตรวจหาอัปเดต, สวิตช์เปิดอัตโนมัติพร้อม Windows และออกจากโปรแกรม

use std::time::Duration;

use tauri::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::server_manager;

pub const TRAY_ID: &str = "orca-console-tray";

/// ค่าคงที่ของ id เมนู
pub const MENU_OPEN: &str = "open";
pub const MENU_STATUS: &str = "status";
pub const MENU_COPY_LINK: &str = "copy-link";
pub const MENU_CHECK_UPDATE: &str = "check-update";
pub const MENU_AUTOSTART: &str = "autostart";
pub const MENU_RESET_PASSWORD: &str = "reset-password";
pub const MENU_QUIT: &str = "quit";

/// ที่จับเมนูที่ต้องอัปเดตข้อความระหว่างทำงาน
pub struct TrayHandles {
    status: MenuItem<tauri::Wry>,
    copy: MenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
}

/// ชื่อโหมดระยะไกลภาษาไทยที่แสดงบน Tray
pub fn mode_label(mode: &str) -> &'static str {
    match mode {
        "tailscale-funnel" => "Tailscale Funnel",
        "tailscale-serve" => "Tailscale ส่วนตัว",
        "cloudflare-tunnel" => "Cloudflare Tunnel",
        _ => "เฉพาะเครื่องนี้",
    }
}

/// บรรทัดสถานะบน Tray เช่น `● กำลังทำงาน · 127.0.0.1:3000 · Tailscale Funnel`
pub fn format_status(port: u16, mode: &str) -> String {
    format!("● กำลังทำงาน · 127.0.0.1:{port} · {}", mode_label(mode))
}

/// ข้อความรายการคัดลอกลิงก์ (ปิดใช้งานเมื่อโหมดเป็น Off หรือยังไม่มี URL)
pub fn copy_link_label(has_url: bool) -> &'static str {
    if has_url {
        "คัดลอกลิงก์สำหรับมือถือ"
    } else {
        "คัดลอกลิงก์สำหรับมือถือ (เปิดโหมดระยะไกลก่อน)"
    }
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    if app.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }

    let icon = match app.default_window_icon().cloned() {
        Some(icon) => icon,
        None => {
            let decoded = image::load_from_memory(include_bytes!("../icons/icon.png"))
                .map_err(|error| tauri::Error::AssetNotFound(error.to_string()))?
                .to_rgba8();
            let (width, height) = decoded.dimensions();
            tauri::image::Image::new_owned(decoded.into_raw(), width, height)
        }
    };

    let open_item = MenuItem::with_id(app, MENU_OPEN, "เปิด Orca Console", true, None::<&str>)?;
    let status_item = MenuItem::with_id(
        app,
        MENU_STATUS,
        format_status(server_manager::DEFAULT_PORT, "off"),
        false,
        None::<&str>,
    )?;
    let copy_item = MenuItem::with_id(
        app,
        MENU_COPY_LINK,
        copy_link_label(false),
        false,
        None::<&str>,
    )?;
    let update_item = MenuItem::with_id(
        app,
        MENU_CHECK_UPDATE,
        format!("ตรวจหาอัปเดต (v{})", env!("CARGO_PKG_VERSION")),
        true,
        None::<&str>,
    )?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART,
        "เปิดอัตโนมัติพร้อม Windows",
        true,
        false,
        None::<&str>,
    )?;
    let reset_password_item = MenuItem::with_id(
        app,
        MENU_RESET_PASSWORD,
        "รีเซ็ตรหัสผ่าน…",
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "ออกจากโปรแกรม", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &status_item,
            &copy_item,
            &update_item,
            &PredefinedMenuItem::separator(app)?,
            &autostart_item,
            &PredefinedMenuItem::separator(app)?,
            &reset_password_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    app.manage(TrayHandles {
        status: status_item,
        copy: copy_item,
        autostart: autostart_item,
    });

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("Orca Console")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| handle_menu_event(app, &event))
        .on_tray_icon_event(|tray, event| {
            if let tauri::tray::TrayIconEvent::Click {
                button: tauri::tray::MouseButton::Left,
                button_state: tauri::tray::MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    refresh(app);
    start_status_updater(app.clone());
    Ok(())
}

/// อัปเดตข้อความสถานะและ URL ล่าสุดจาก settings.json (อ่านเท่านั้น)
pub fn refresh(app: &AppHandle) {
    let Some(handles) = app.try_state::<TrayHandles>() else {
        return;
    };

    let snapshot = server_manager::read_remote_access_snapshot(&server_manager::resolve_data_dir());
    let has_url = snapshot.active_url.is_some();
    let running_port = app
        .try_state::<crate::AppState>()
        .map(|state| state.port.load(std::sync::atomic::Ordering::SeqCst))
        .unwrap_or(0);
    let port = server_manager::restart_port(running_port, snapshot.port);

    let _ = handles
        .status
        .set_text(format_status(port, &snapshot.mode));
    let _ = handles.copy.set_enabled(has_url);
    let _ = handles.copy.set_text(copy_link_label(has_url));

    if let Ok(enabled) = app.autolaunch().is_enabled() {
        let _ = handles.autostart.set_checked(enabled);
    }
}

/// เริ่ม thread อัปเดตสถานะ Tray ทุก 5 วินาที
pub fn start_status_updater(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        refresh(&app);
    });
}

pub fn handle_menu_event(app: &AppHandle, event: &MenuEvent) {
    match event.id().as_ref() {
        MENU_OPEN => show_main_window(app),
        MENU_COPY_LINK => copy_active_link(app),
        MENU_CHECK_UPDATE => crate::prompt_update_check(app.clone()),
        MENU_AUTOSTART => toggle_autostart(app),
        MENU_RESET_PASSWORD => crate::prompt_password_reset(app.clone()),
        MENU_QUIT => {
            crate::shutdown_backend(app);
            app.exit(0);
        }
        _ => {}
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn copy_active_link(app: &AppHandle) {
    let snapshot = server_manager::read_remote_access_snapshot(&server_manager::resolve_data_dir());
    if let Some(url) = snapshot.active_url {
        if let Err(error) = app.clipboard().write_text(url) {
            eprintln!("cannot copy remote link: {error}");
        }
    }
    refresh(app);
}

fn toggle_autostart(app: &AppHandle) {
    let currently_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let result = if currently_enabled {
        app.autolaunch().disable()
    } else {
        app.autolaunch().enable()
    };
    if let Err(error) = result {
        eprintln!("cannot toggle autostart: {error}");
    }
    refresh(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_every_remote_mode_in_thai() {
        assert_eq!(mode_label("off"), "เฉพาะเครื่องนี้");
        assert_eq!(mode_label("tailscale-funnel"), "Tailscale Funnel");
        assert_eq!(mode_label("tailscale-serve"), "Tailscale ส่วนตัว");
        assert_eq!(mode_label("cloudflare-tunnel"), "Cloudflare Tunnel");
        assert_eq!(mode_label("unknown"), "เฉพาะเครื่องนี้");
    }

    #[test]
    fn status_line_contains_loopback_port_and_mode() {
        let line = format_status(3000, "tailscale-funnel");
        assert!(line.contains("127.0.0.1:3000"));
        assert!(line.contains("Tailscale Funnel"));
        assert!(line.starts_with("● กำลังทำงาน"));
    }

    #[test]
    fn copy_link_disabled_without_url() {
        assert_eq!(copy_link_label(true), "คัดลอกลิงก์สำหรับมือถือ");
        assert!(copy_link_label(false).contains("เปิดโหมดระยะไกลก่อน"));
    }

    #[test]
    fn exposes_reset_password_tray_menu_id() {
        assert_eq!(MENU_RESET_PASSWORD, "reset-password");
    }
}
