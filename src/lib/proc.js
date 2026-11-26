import { spawn, execFileSync } from 'node:child_process';

const MAX_CAPTURE = 400_000;

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
  } catch {
    /* 进程可能已退出 */
  }
}

/**
 * 流式执行子进程。
 * @returns {Promise<{code:number|null, stdout:string, stderr:string, killed:boolean, durationMs:number, error?:Error}>}
 */
export function runProcess({
  command,
  args = [],
  cwd,
  env,
  input,
  signal,
  onLine,
  timeoutMs = 0,
  shell = false,
  stdinText,
  verbatim = false,
} = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let killed = false;
    let settled = false;
    let spawnError = null;

    let child;
    // Windows 下 npm/npx 是 .cmd 包装脚本，spawn 必须经过 cmd.exe 才起得来。
    // 这里自己拼命令行（和 Node 的 shell:true 同一种写法），避免 DEP0190 警告。
    const isWin = process.platform === 'win32';
    const autoShell = !shell && isWin && /\.(cmd|bat)$/i.test(String(command));
    try {
      if (autoShell) {
        const quote = (arg) => (/[\s"&|<>^]/.test(String(arg)) ? `"${String(arg)}"` : String(arg));
        const line = [command, ...args.map(quote)].join(' ');
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
          cwd,
          env: { ...process.env, ...(env || {}) },
          windowsHide: true,
          windowsVerbatimArguments: true,
          detached: false,
        });
      } else {
        child = spawn(command, args, {
          cwd,
          env: { ...process.env, ...(env || {}) },
          windowsHide: true,
          shell,
          detached: !isWin,
          windowsVerbatimArguments: verbatim,
        });
      }
    } catch (err) {
      resolve({
        code: null,
        stdout: '',
        stderr: '',
        killed: false,
        durationMs: 0,
        error: err,
      });
      return;
    }

    const emit = (stream, text) => {
      if (!text || !onLine) return;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) onLine(line, stream);
      }
    };

    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        if (stdout.length < MAX_CAPTURE) stdout += chunk;
        emit('stdout', chunk);
      });
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        if (stderr.length < MAX_CAPTURE) stderr += chunk;
        emit('stderr', chunk);
      });
    }

    const stdinPayload = stdinText ?? input;
    if (stdinPayload != null && child.stdin) {
      child.stdin.end(stdinPayload);
    }

    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        killed = true;
        killTree(child.pid);
      }, timeoutMs);
    }

    const onAbort = () => {
      killed = true;
      killTree(child.pid);
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({
        code,
        stdout,
        stderr,
        killed,
        durationMs: Date.now() - started,
        ...(spawnError ? { error: spawnError } : {}),
      });
    };

    child.on('error', (err) => {
      spawnError = err;
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

/** 取一段命令输出（只取 stdout，失败也不抛） */
export async function execText(command, args = [], { cwd, env, timeoutMs = 15000, input } = {}) {
  const result = await runProcess({ command, args, cwd, env, timeoutMs, input });
  return {
    code: result.code,
    ok: result.code === 0,
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
    error: result.error,
  };
}

export function humanBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function humanDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m}m${String(s).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, '0')}m`;
}

/**
 * 执行一整行命令（可以带 && / 管道）。命令来自用户的「语言档案」，所以按 shell 语义跑：
 * Windows 走 cmd.exe /d /s /c "…"，其它平台走 /bin/sh -lc。
 */
export function runCommandLine(line, opts = {}) {
  const isWin = process.platform === 'win32';
  const command = isWin ? process.env.ComSpec || 'cmd.exe' : '/bin/sh';
  const args = isWin ? ['/d', '/s', '/c', `"${String(line)}"`] : ['-lc', String(line)];
  return runProcess({ ...opts, command, args, verbatim: isWin });
}
