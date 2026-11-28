import readline from 'node:readline';
import { Store, defaultDataDir } from './store';
import { SettingsCorruptError, type ResetPasswordResult } from './types';

function askConfirmation(promptText: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function printResult(jsonMode: boolean, payload: Record<string, unknown>, humanMessage: string, isError = false): void {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    return;
  }
  const stream = isError ? process.stderr : process.stdout;
  stream.write(`${humanMessage}\n`);
}

function exitCodeForError(result: Extract<ResetPasswordResult, { ok: false }>): number {
  switch (result.code) {
    case 'SETTINGS_CORRUPT':
      return 3;
    case 'RESET_RATE_LIMITED':
      return 4;
    case 'PASSWORD_NOT_SET':
      return 5;
    case 'BACKEND_RUNNING':
      return 6;
    default:
      return 1;
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const physicalConfirm = args.has('--yes-physical-confirm');
  const jsonMode = args.has('--json');

  if (args.has('--help') || args.has('-h')) {
    process.stdout.write(
      'Orca Console — รีเซ็ตรหัสผ่านแบบออฟไลน์บนเครื่องคอมหลัก\n\n' +
      'วิธีใช้: npm run reset-password [-- --json]\n' +
      'เงื่อนไข:\n' +
      '• ต้องหยุดเซิร์ฟเวอร์ Orca Console ก่อนรัน (ปิด npm start หรือออกจากโปรแกรมที่ System Tray)\n' +
      '• ใช้โฟลเดอร์ข้อมูลตามลำดับ DATA_DIR > ORCA_CONSOLE_DATA_DIR > ./data (ตรงกับ npm start)\n' +
      '• ล้างเซสชันรหัสผ่าน (sessions.json) และรหัสจับคู่ค้างทั้งหมด คืนค่าบังคับรหัสบนคอมเป็นเปิด และคงอุปกรณ์มือถือที่จับคู่ไว้\n' +
      '• รหัสสถานะ: 0=สำเร็จ, 1=ข้อผิดพลาดระบบ/audit, 2=ยกเลิก/ไม่มี TTY, 3=settings เสีย, 4=ติด cooldown/rate limit, 5=ยังไม่ตั้งรหัส, 6=เซิร์ฟเวอร์ยังทำงานอยู่\n',
    );
    process.exitCode = 0;
    return;
  }

  if (!physicalConfirm) {
    if (!process.stdin.isTTY) {
      const message = 'ต้องยืนยันการรีเซ็ตรหัสผ่านจากหน้าเครื่องคอมหลักแบบ interactive terminal (ไม่พบ TTY)';
      printResult(jsonMode, { ok: false, code: 'CONFIRMATION_REQUIRED', message }, message, true);
      process.exitCode = 2;
      return;
    }
    process.stdout.write(
      '\nคำเตือน: กำลังจะรีเซ็ตรหัสผ่านของ Orca Console บนเครื่องนี้ (ต้องหยุดเซิร์ฟเวอร์ก่อน)\n' +
      '• ระบบจะลบรหัสผ่านเดิมและคืนค่าบังคับใช้รหัสผ่านบนคอมหลัก\n' +
      '• เซสชันที่ล็อกอินด้วยรหัสผ่านและรหัสจับคู่ค้างทั้งหมดจะถูกยกเลิกทันที\n' +
      '• อุปกรณ์มือถือที่จับคู่ไว้แล้วจะไม่ถูกเพิกถอน (จัดการแยกได้ในหน้าตั้งค่า)\n\n',
    );
    const answer = (await askConfirmation('พิมพ์ RESET เพื่อยืนยัน (หรือกด Enter เพื่อยกเลิก): ')).trim();
    if (answer !== 'RESET') {
      const message = 'ยกเลิกการรีเซ็ตรหัสผ่านแล้ว ไม่มีการเปลี่ยนแปลงข้อมูล';
      printResult(jsonMode, { ok: false, code: 'CANCELLED', message }, message, true);
      process.exitCode = 2;
      return;
    }
  }

  const store = new Store(defaultDataDir());
  const releaseOffline = await store.acquireOfflineResetOwnership().catch(() => null);
  if (!releaseOffline) {
    const message =
      'เซิร์ฟเวอร์ Orca Console กำลังทำงานอยู่ กรุณาหยุดเซิร์ฟเวอร์ (ปิด npm start หรือออกจากโปรแกรมที่ System Tray) ก่อนรัน npm run reset-password';
    printResult(jsonMode, { ok: false, code: 'BACKEND_RUNNING', message }, message, true);
    process.exitCode = 6;
    return;
  }

  let result: ResetPasswordResult;
  try {
    result = await store.resetPassword({
      trigger: physicalConfirm ? 'tray-dialog' : 'local-cli',
    });
  } catch (error) {
    if (error instanceof SettingsCorruptError) {
      printResult(
        jsonMode,
        { ok: false, code: 'SETTINGS_CORRUPT', message: error.message },
        error.message,
        true,
      );
      process.exitCode = 3;
      return;
    }
    const message = 'เกิดข้อผิดพลาดระหว่างรีเซ็ตรหัสผ่าน กรุณาตรวจสอบไฟล์ตั้งค่า';
    printResult(jsonMode, { ok: false, code: 'SETTINGS_WRITE_FAILED', message }, message, true);
    process.exitCode = 1;
    return;
  } finally {
    await releaseOffline();
  }

  if (result.ok) {
    const message =
      `รีเซ็ตรหัสผ่านสำเร็จแล้ว (ล้างเซสชันรหัสผ่าน ${result.revokedSessionCount} รายการ, ` +
      'คงอุปกรณ์มือถือที่จับคู่ไว้ตามเดิม) — เปิด Orca Console บนคอมหลักเพื่อตั้งรหัสผ่านใหม่';
    printResult(jsonMode, result as unknown as Record<string, unknown>, message, false);
    process.exitCode = 0;
    return;
  }

  printResult(jsonMode, result as unknown as Record<string, unknown>, result.message, true);
  process.exitCode = exitCodeForError(result);
}

void main();
