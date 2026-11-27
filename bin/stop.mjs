// 停掉正在运行的发布台：先用 /api/state 确认那个端口上确实是发布台，再从 netstat 找出 PID 结束它。
// 用法：node bin/stop.mjs [--port 5180]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HOST = '127.0.0.1';
const MAX_TRIES = 20;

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
  console.log(`\n  停掉正在运行的发布台\n\n  用法：stop.cmd [--port 5300]   默认从 5180 起找 20 个端口\n`);
  process.exit(0);
}

const BASE_PORT = Number(argValue('port') || process.env.PUBLISH_TOOLS_PORT || 5180);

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

/** 这个端口在监听的是哪个进程（Windows 用 netstat，其他平台用 lsof） */
async function pidOnPort(port) {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('netstat', ['-ano', '-p', 'tcp'], { windowsHide: true });
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.includes(`:${port} `) || !/LISTENING/i.test(line)) continue;
        const parts = line.trim().split(/\s+/);
        const pid = Number(parts[parts.length - 1]);
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
      return null;
    }
    const { stdout } = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
    const pid = Number(stdout.trim().split(/\s+/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

const ports = Array.from({ length: MAX_TRIES }, (_, i) => BASE_PORT + i);
const hits = await Promise.all(ports.map((port) => probeExisting(port).then((running) => (running ? port : null))));
const found = hits.filter((port) => port !== null);

let stopped = null;
for (const port of found) {
  if (stopped) break;
  {
  const pid = await pidOnPort(port);
  if (!pid) {
    console.log(`  端口 ${port} 上确实是发布台，但没找到进程号，只能手动关掉那个窗口。`);
    process.exit(1);
  }
  try {
    if (process.platform === 'win32') await run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(pid, 'SIGTERM');
    stopped = { port, pid };
  } catch (error) {
    console.log(`  结束进程 ${pid} 失败：${error.message}`);
    process.exit(1);
  }
  }
}

if (!stopped) {
  console.log('  发布台没有在运行。');
  process.exit(0);
}

// 等端口真的释放，避免双击太快时看到「已经在运行」的旧实例
for (let i = 0; i < 20; i += 1) {
  if (!(await probeExisting(stopped.port))) break;
  await new Promise((resolve) => setTimeout(resolve, 150));
}

console.log(`  已经停掉发布台（端口 ${stopped.port}，进程 ${stopped.pid}）。`);
