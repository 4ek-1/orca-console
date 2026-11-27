// ป้องกันหน้าต่างคอนโซลดำ (cmd) เมื่อเปิดโปรแกรมแบบ release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    orca_console_lib::run()
}
