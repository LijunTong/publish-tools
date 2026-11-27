// 平台自己的运行日志：写到 .data/logs/，按天分文件、按大小滚动，出错时先看这里。
// 只记「程序自己发生的事」（启动、请求、每次运行、每一步、回滚），不记业务内容本身。
import { appendFile, mkdir, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { LOGS_DIR } from './paths.js';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const LEVEL_LABEL = { error: 'ERROR', warn: 'WARN ', info: 'INFO ', debug: 'DEBUG' };
const MAX_BYTES = 8 * 1024 * 1024;
const KEEP_DAYS = 7;
const FILE_PREFIX = 'app-';

// 控制台要不要也打 info/debug：默认只打 warn 以上，免得窗口被刷屏
const CONSOLE_LEVEL = process.env.PUBLISH_TOOLS_LOG_CONSOLE
  ? LEVELS[process.env.PUBLISH_TOOLS_LOG_CONSOLE] ?? LEVELS.warn
  : LEVELS.warn;

let prepared = null;
let queue = Promise.resolve();

function dayKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function stamp(date = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${dayKey(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** 今天的日志文件（调用时算，跨天自动换文件） */
export function logFileFor(date = new Date()) {
  return path.join(LOGS_DIR, `${FILE_PREFIX}${dayKey(date)}.log`);
}

/** 干净启动资料夹、顺手清掉太老的日志 */
export function prepareLogs() {
  if (prepared) return prepared;
  prepared = (async () => {
    await mkdir(LOGS_DIR, { recursive: true });
    try {
      const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
      const files = await readdir(LOGS_DIR);
      for (const name of files) {
        if (!name.startsWith(FILE_PREFIX)) continue;
        const full = path.join(LOGS_DIR, name);
        const info = await stat(full).catch(() => null);
        if (info && info.mtimeMs < cutoff) await unlink(full).catch(() => {});
      }
    } catch {
      /* 清旧日志失败不影响写日志 */
    }
  })();
  return prepared;
}

function formatExtra(extra) {
  if (extra == null) return '';
  if (typeof extra === 'string') return ` ${extra}`;
  try {
    const text = JSON.stringify(extra);
    return text && text !== '{}' ? ` ${text}` : '';
  } catch {
    return '';
  }
}

async function rotateIfNeeded(file) {
  const info = await stat(file).catch(() => null);
  if (!info || info.size < MAX_BYTES) return;
  await rename(file, `${file}.1`).catch(() => {});
}

/**
 * 写一行日志。
 * @param {'error'|'warn'|'info'|'debug'} level
 * @param {string} scope 谁写的（server / runner / build …）
 * @param {string} message
 * @param {object|string} [extra] 附加字段，会以 JSON 追加在行尾
 */
export function logLine(level, scope, message, extra) {
  const lv = LEVELS[level] === undefined ? 'info' : level;
  const line = `${stamp()}  ${LEVEL_LABEL[lv]}  [${scope}] ${String(message).replace(/\r?\n/g, ' ⏎ ')}${formatExtra(extra)}\n`;

  if (LEVELS[lv] <= CONSOLE_LEVEL) {
    const stream = lv === 'error' ? process.stderr : process.stdout;
    try {
      stream.write(line);
    } catch {
      /* 控制台写不出去就算了，文件才是准的 */
    }
  }

  // 顺序追加：并发写同一个文件时按调用顺序排队，避免行粘在一起
  queue = queue.then(async () => {
    try {
      await prepareLogs();
      const file = logFileFor();
      await rotateIfNeeded(file);
      await appendFile(file, line, 'utf8');
    } catch {
      /* 写日志失败不能让业务跟着挂 */
    }
  });
  return queue;
}

export const logInfo = (scope, message, extra) => logLine('info', scope, message, extra);
export const logWarn = (scope, message, extra) => logLine('warn', scope, message, extra);
export const logError = (scope, message, extra) => logLine('error', scope, message, extra);
export const logDebug = (scope, message, extra) => logLine('debug', scope, message, extra);

/** 等日志真的落盘（退出前用） */
export function flushLogs() {
  return queue.catch(() => {});
}

/**
 * 读最近的日志（默认今天，行数不够再往前找一天）。
 * @param {{lines?: number, level?: string}} options
 */
export async function tailLog({ lines = 200, level = '' } = {}) {
  await prepareLogs();
  const want = Math.max(1, Math.min(2000, Number(lines) || 200));
  const minLevel = LEVELS[level] ?? -1;
  const collected = [];
  const today = new Date();
  for (let back = 0; back < 2 && collected.length < want; back += 1) {
    const day = new Date(today.getTime() - back * 24 * 60 * 60 * 1000);
    const file = logFileFor(day);
    let text = '';
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    const rows = text.split('\n').filter(Boolean);
    for (let i = rows.length - 1; i >= 0 && collected.length < want; i -= 1) {
      const row = rows[i];
      if (minLevel >= 0) {
        const match = row.match(/\s{2}(ERROR|WARN|INFO|DEBUG)\s+\[/);
        const rowLevel = match ? LEVELS[match[1].toLowerCase()] : LEVELS.info;
        if (rowLevel > minLevel) continue;
      }
      collected.unshift(row);
    }
  }
  return { file: logFileFor(today), lines: collected };
}
