import { execText } from '../lib/proc.js';

/**
 * 打开系统目录选择框（Windows 用 FolderBrowserDialog，其余平台尝试 zenity）。
 * 取消或失败返回 {path:''}。
 */
export async function pickFolder() {
  if (process.platform === 'win32') return pickWindows();
  if (process.platform === 'darwin') return pickMac();
  return pickLinux();
}

async function pickWindows() {
  const script = [
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$dialog.Description = '选择工作区根目录（包含多个项目的那一层）'",
    '$dialog.ShowNewFolderButton = $true',
    'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }',
  ].join('; ');

  const res = await execText(
    'powershell',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeoutMs: 180000 },
  );
  const picked = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || '';
  return { path: picked, cancelled: !picked, error: res.ok || picked ? '' : res.stderr };
}

async function pickMac() {
  const res = await execText(
    'osascript',
    ['-e', 'POSIX path of (choose folder with prompt "选择工作区根目录")'],
    { timeoutMs: 180000 },
  );
  const picked = res.ok ? res.stdout.replace(/[\\/]+$/, '') : '';
  return { path: picked, cancelled: !picked, error: res.ok ? '' : '已取消' };
}

async function pickLinux() {
  const res = await execText('zenity', ['--file-selection', '--directory', '--title=选择工作区根目录'], {
    timeoutMs: 180000,
  });
  const picked = res.ok ? res.stdout.trim() : '';
  return { path: picked, cancelled: !picked, error: res.ok ? '' : '已取消（需要 zenity）' };
}
