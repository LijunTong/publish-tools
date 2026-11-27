import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createApp } from '../src/server.js';
import { DATA_DIR } from '../src/lib/paths.js';
import { logInfo, logError, flushLogs, logFileFor } from '../src/lib/log.js';

const HOST = '127.0.0.1';
const MAX_TRIES = 20;

const C = {
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  reset: '\x1b[0m',
};

/** 读 `--port 5300` / `--port=5300` 这种参数 */
function argValue(name) {
  const prefix = `--${name}=`;
  for (let i = 0; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === `--${name}`) return process.argv[i + 1];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`
  发布台

  用法：
    start.cmd                     启动（端口被占会自动顺延，已在运行就直接打开那个窗口）
    start.cmd --port 5300         换一个起始端口
    start.cmd --no-open           不自动打开浏览器
    start.cmd --force             端口上已经有一份也照样再起一份（调试用）
    stop.cmd                      停掉正在运行的发布台

  环境变量（和上面参数等价）：
    PUBLISH_TOOLS_PORT            起始端口，默认 5180
    PUBLISH_TOOLS_NO_OPEN=1       不自动打开浏览器
    PUBLISH_TOOLS_DATA=<目录>     换数据目录，默认项目里的 .data/
`);
  process.exit(0);
}

const BASE_PORT = Number(argValue('port') || process.env.PUBLISH_TOOLS_PORT || 5180);
const NO_OPEN = process.argv.includes('--no-open') || process.env.PUBLISH_TOOLS_NO_OPEN === '1';
const ALLOW_MULTI = process.argv.includes('--force') || process.env.PUBLISH_TOOLS_ALLOW_MULTI === '1';

if (!Number.isInteger(BASE_PORT) || BASE_PORT < 1 || BASE_PORT > 65535) {
  console.error(`${C.red}端口不对：${argValue('port') || process.env.PUBLISH_TOOLS_PORT}${C.reset}`);
  process.exit(1);
}

function listenOnce(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* 打不开浏览器不算失败，URL 已经打印出来 */
  }
}

/** 这个端口上跑的是不是发布台：先打轻量的 /api/ping，再核对一次 /api/state 的形状 */
async function probeExisting(port) {
  const base = `http://${HOST}:${port}`;
  try {
    const ping = await fetch(`${base}/api/ping`, { signal: AbortSignal.timeout(600) });
    if (ping.ok) {
      const info = await ping.json();
      if (info?.app !== 'publish-tools') return null;
    } else if (ping.status !== 404) {
      // 老版本没有 /api/ping（404）：退回用 /api/state 的返回形状判断
      return null;
    }
    const res = await fetch(`${base}/api/state`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const body = await res.json();
    return Array.isArray(body?.targets) && body?.settings ? body : null;
  } catch {
    return null;
  }
}

// 已经在跑就直接把窗口带过去：不要起第二个实例，否则端口顺延、两个窗口各改各的配置
if (!ALLOW_MULTI) {
  const ports = Array.from({ length: MAX_TRIES }, (_, i) => BASE_PORT + i);
  const probes = await Promise.all(ports.map((port) => probeExisting(port).then((hit) => (hit ? port : null))));
  const runningPort = probes.find((port) => port !== null);
  if (runningPort !== undefined && runningPort !== null) {
    const url = `http://${HOST}:${runningPort}`;
    console.log('');
    console.log(`  ${C.green}发布台已经在运行${C.reset} ${C.dim}· 直接打开这个窗口就好${C.reset}`);
    console.log('');
    console.log(`  ${C.cyan}${url}${C.reset}`);
    console.log('');
    if (!NO_OPEN) openBrowser(url);
    process.exit(0);
  }
}

const server = createServer(createApp());

let port = BASE_PORT;
let lastError = null;
for (let i = 0; i < MAX_TRIES; i += 1) {
  try {
    await listenOnce(server, BASE_PORT + i);
    port = BASE_PORT + i;
    lastError = null;
    break;
  } catch (err) {
    lastError = err;
    if (err?.code !== 'EADDRINUSE') break;
  }
}

if (lastError) {
  // EADDRINUSE 走完 20 次都失败，说明端口段被别的程序占着
  const busy = lastError.code === 'EADDRINUSE';
  console.error('');
  console.error(`  ${C.red}启动失败：${busy ? `${BASE_PORT}~${BASE_PORT + MAX_TRIES} 这些端口都被别的程序占了` : lastError.message}${C.reset}`);
  if (busy) console.error(`  ${C.dim}换一段端口再试：start.cmd --port 5300${C.reset}`);
  console.error('');
  process.exit(1);
}

server.on('error', (err) => {
  console.error(`${C.yellow}服务异常：${err.message}${C.reset}`);
});

const url = `http://${HOST}:${port}`;
if (port !== BASE_PORT) {
  console.log(`${C.dim}端口 ${BASE_PORT} 被占用，已顺延到 ${port}${C.reset}`);
  logInfo('server', `端口 ${BASE_PORT} 被占用，顺延到 ${port}`);
}

console.log('');
console.log(`  ${C.bold}${C.green}publish-tools${C.reset} ${C.dim}· 统一发布平台${C.reset}`);
console.log('');
console.log(`  ${C.cyan}${url}${C.reset}`);
console.log('');
console.log(`  ${C.dim}按 Ctrl+C 停止，或双击 stop.cmd；数据在 ${DATA_DIR}${C.reset}`);
console.log(`  ${C.dim}Node ${process.versions.node}${C.reset}`);
console.log(`  ${C.dim}日志 ${logFileFor()}${C.reset}`);
console.log('');
logInfo('server', `启动成功 ${url}`, { node: process.versions.node, dataDir: DATA_DIR, pid: process.pid });

if (!NO_OPEN) openBrowser(url);

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n${C.dim}收到 ${signal}，正在关闭…${C.reset}`);
  logInfo('server', `收到 ${signal}，关闭中`);
  const bye = () => flushLogs().then(() => process.exit(0));
  server.close(() => bye());
  setTimeout(() => bye(), 1500).unref?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
