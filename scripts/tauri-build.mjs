// Build the Windows app with the owner's home directory remapped out of the
// compile paths (release binaries must not embed `%USERPROFILE%`).
//
//   node scripts/tauri-build.mjs             signed release build (updater artifacts on)
//   node scripts/tauri-build.mjs --unsigned  local build (no updater artifacts/keys)
//
// The signed build needs TAURI_SIGNING_PRIVATE_KEY (and its password when set).
import { spawn } from 'node:child_process';
import os from 'node:os';

const unsigned = process.argv.includes('--unsigned');
const home = process.env.USERPROFILE || os.homedir();
const remap = `--remap-path-prefix=${home}=/build`;
// CARGO_ENCODED_RUSTFLAGS separates flags with 0x1f, so paths containing spaces
// survive intact (RUSTFLAGS quoting is passed to rustc literally and never matches).
const inherited = process.env.CARGO_ENCODED_RUSTFLAGS
  || (process.env.RUSTFLAGS || '').split(/\s+/).filter(Boolean).join('\x1f');
const encodedRustflags = [inherited, remap].filter(Boolean).join('\x1f');

if (!unsigned && !process.env.TAURI_SIGNING_PRIVATE_KEY) {
  console.error(
    'ต้องตั้งค่า TAURI_SIGNING_PRIVATE_KEY (และ TAURI_SIGNING_PRIVATE_KEY_PASSWORD ถ้ามี) ก่อนสร้าง release ' +
      'หรือใช้ `npm run tauri:build:unsigned` สำหรับ build ท้องถิ่น',
  );
  process.exit(1);
}

const config = unsigned
  ? '{"bundle":{"createUpdaterArtifacts":false}}'
  : '{"bundle":{"createUpdaterArtifacts":true}}';

const child = spawn('cargo', ['tauri', 'build', '--config', config], {
  stdio: 'inherit',
  env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: encodedRustflags },
  shell: false,
});

child.on('error', (error) => {
  console.error(`เริ่ม cargo tauri build ไม่สำเร็จ: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
