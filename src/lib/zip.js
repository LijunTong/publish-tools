import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { runCommandLine } from './proc.js';

/**
 * 打 zip：Windows 用 PowerShell 的 Compress-Archive，其它平台用 zip 命令。
 * 目标目录会被打成「里面内容在最外层」的结构（解压即得目录内容）。
 */
export async function createZip({ zipPath, dir, exclude = [], onLine, timeoutMs = 900000 }) {
  await mkdir(path.dirname(zipPath), { recursive: true });
  const isWin = process.platform === 'win32';
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

  if (isWin) {
    const excludeArg = exclude.length ? ` -Exclude ${exclude.map(quote).join(',')}` : '';
    const line = `powershell -NoProfile -NonInteractive -Command "Compress-Archive -Path ${quote(path.join(dir, '*'))} -DestinationPath ${quote(zipPath)} -Force${excludeArg}"`;
    return runCommandLine(line, { cwd: dir, timeoutMs, onLine });
  }
  const excludeArg = exclude.map((item) => `-x ${quote(item)} ${quote(`${item}/**`)}`).join(' ');
  const line = `zip -rq ${quote(zipPath)} . ${excludeArg}`.trim();
  return runCommandLine(line, { cwd: dir, timeoutMs, onLine });
}
