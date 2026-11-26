import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createApp } from '../src/server.js';

const HOST = '127.0.0.1';
const BASE_PORT = Number(process.env.PUBLISH_TOOLS_PORT || 5180);
const MAX_TRIES = 20;

const C = {
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  reset: '\x1b[0m',
};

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
  console.error(`\n${C.yellow}启动失败：${lastError.message}${C.reset}\n`);
  process.exit(1);
}

server.on('error', (err) => {
  console.error(`${C.yellow}服务异常：${err.message}${C.reset}`);
});

const url = `http://${HOST}:${port}`;
if (port !== BASE_PORT) {
  console.log(`${C.dim}端口 ${BASE_PORT} 被占用，已顺延到 ${port}${C.reset}`);
}
console.log('');
console.log(`  ${C.bold}${C.green}publish-tools${C.reset} ${C.dim}· 统一发布平台${C.reset}`);
console.log('');
console.log(`  ${C.cyan}${url}${C.reset}`);
console.log('');
console.log(`  ${C.dim}按 Ctrl+C 停止；数据在 .data/，不会写入你的项目${C.reset}`);
console.log('');

if (process.env.PUBLISH_TOOLS_NO_OPEN !== '1') openBrowser(url);

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n${C.dim}收到 ${signal}，正在关闭…${C.reset}`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
