use std::path::PathBuf;

fn main() {
    ensure_placeholder_server_entry();
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_version",
            "desktop_autostart_get",
            "desktop_autostart_set",
            "desktop_check_update",
            "desktop_install_update",
            "desktop_prompt_update_check",
            "desktop_open_data_dir",
        ]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}

/// `bundle.resources` ของ Tauri ต้องพบไฟล์จริงตั้งแต่ตอน compile จึงทำให้ `cargo check`
/// บนเครื่องที่ยังไม่เคยรัน `npm run build` ล้มเหลวได้ build script นี้จึงสร้างไฟล์ stub
/// ของ `dist/server.js` ไว้เฉพาะเมื่อยังไม่มีเท่านั้น (ของจริงจาก `tsc` จะทับภายหลัง)
fn ensure_placeholder_server_entry() {
    let Some(manifest_dir) = std::env::var_os("CARGO_MANIFEST_DIR").map(PathBuf::from) else {
        return;
    };
    let dist_dir = manifest_dir.join("..").join("dist");
    let server_entry = dist_dir.join("server.js");
    if server_entry.exists() {
        return;
    }
    if std::fs::create_dir_all(&dist_dir).is_err() {
        return;
    }
    let placeholder = "// Orca Console: ไฟล์นี้เป็น stub จาก src-tauri/build.rs\n\
// กรุณารัน `npm run build` เพื่อสร้าง Backend จริงก่อนใช้งาน\n\
console.error('Orca Console: ยังไม่ได้ build Backend (dist/server.js) กรุณารัน npm run build');\n\
process.exit(1);\n";
    let _ = std::fs::write(server_entry, placeholder);
}
