import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { DATA_DIR, RUNS_DIR, HISTORY_FILE } from './paths.js';
import { buildContext } from './context.js';
import { readPackageJson as readPkg } from './projects.js';
import { bumpVersionString, writeVersion } from './languages.js';
import { runProcess, runCommandLine, humanBytes, humanDuration } from './proc.js';
import { tokenFor, clearCredentialCache } from './credentials.js';
import { createGithub } from './github.js';
import { getTarget, targets, withDefaults } from '../targets/index.js';
import { pushRecent } from './settings.js';

const MAX_LOG_LINES = 600;
const MAX_HISTORY = 100;
const runs = new Map();

const BASE_CTX_KEYS = new Set(['dir', 'name', 'pkgName', 'pkg', 'version', 'info', 'projectFile', 'lang', 'git', 'iconFile', 'env', 'runId']);

/* ---------------------------------- 存档 ---------------------------------- */

function runFile(id) {
  return path.join(RUNS_DIR, `${id}.json`);
}

function serialize(run) {
  return {
    id: run.id,
    dir: run.dir,
    name: run.name,
    version: run.version,
    bump: run.bump,
    targetIds: run.targetIds,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    error: run.error,
    links: run.links,
    steps: run.steps,
    ctxState: run.ctxState,
    percent: run.percent,
  };
}

function publicView(run) {
  return { ...serialize(run), cancelled: run.controller.signal.aborted };
}

let saveTimer = null;

async function saveRunNow(run) {
  run.dirty = false;
  try {
    await mkdir(RUNS_DIR, { recursive: true });
    const file = runFile(run.id);
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(serialize(run), null, 2), 'utf8');
    await rename(tmp, file);
  } catch {
    /* 存档失败不影响发布本身 */
  }
}

function scheduleSave(run) {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    const pending = [...runs.values()].filter((item) => item.dirty);
    for (const item of pending) await saveRunNow(item);
  }, 250);
}

async function loadRun(id) {
  try {
    const raw = await readFile(runFile(id), 'utf8');
    const data = JSON.parse(raw);
    const run = {
      ...data,
      emitter: new EventEmitter(),
      controller: new AbortController(),
      dirty: false,
      live: false,
    };
    runs.set(id, run);
    return run;
  } catch {
    return null;
  }
}

async function appendHistory(entry) {
  let items = [];
  try {
    items = JSON.parse(await readFile(HISTORY_FILE, 'utf8'));
    if (!Array.isArray(items)) items = [];
  } catch {
    items = [];
  }
  items = [entry, ...items.filter((item) => item.id !== entry.id)].slice(0, MAX_HISTORY);
  await mkdir(path.dirname(HISTORY_FILE), { recursive: true });
  const tmp = `${HISTORY_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(items, null, 2), 'utf8');
  await rename(tmp, HISTORY_FILE);
}

/* --------------------------------- 运行器 --------------------------------- */

function emit(run, event) {
  try {
    run.emitter.emit('event', event);
  } catch {
    /* 单个订阅者出错不影响运行 */
  }
}

function pushLog(run, step, text, level = 'info') {
  const entry = { at: Date.now(), level, text: String(text ?? '') };
  step.logs.push(entry);
  if (step.logs.length > MAX_LOG_LINES) step.logs.splice(0, step.logs.length - MAX_LOG_LINES);
  if (level === 'out' && /^\s*$/.test(entry.text)) return;
  emit(run, { type: 'log', step: step.key, entry });
}

function refreshProgress(run) {
  const done = run.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  run.percent = run.steps.length ? Math.round((done / run.steps.length) * 100) : 0;
  emit(run, { type: 'progress', percent: run.percent, done, total: run.steps.length });
}

function makeApi(run, step, ctx, options) {
  return {
    options,
    log: (text, level = 'info') => pushLog(run, step, text, level),
    progress: (percent, text) => {
      step.progress = { percent: Math.max(0, Math.min(100, Number(percent) || 0)), text: String(text || '') };
      emit(run, { type: 'step-progress', step: step.key, progress: step.progress });
    },
    link: (url, label) => {
      if (!url) return;
      // 带上当前步骤属于哪个平台，运行视图里就能把「查看 Release」挂到对应那一组下面
      const link = { url: String(url), label: String(label || url), targetId: step.targetId };
      run.links.push(link);
      emit(run, { type: 'link', link });
    },
    exec: (command, args = [], opts = {}) =>
      runProcess({
        command,
        args,
        cwd: opts.cwd || ctx.dir,
        env: opts.env,
        input: opts.input,
        signal: run.controller.signal,
        timeoutMs: opts.timeoutMs || 900000,
        onLine: (line, stream) => pushLog(run, step, line, stream === 'stderr' ? 'warn' : 'out'),
      }),
    // 用户的「语言档案」里写的是整行命令（可能带 &&），走 shell 执行
    runLine: (line, opts = {}) =>
      runCommandLine(line, {
        cwd: opts.cwd || ctx.dir,
        env: opts.env,
        signal: run.controller.signal,
        timeoutMs: opts.timeoutMs || 3600000,
        onLine: (text, stream) => pushLog(run, step, text, stream === 'stderr' ? 'warn' : 'out'),
      }),
    // 打包输出放平台自己的目录，不弄脏用户项目
    outDir: path.join(DATA_DIR, 'build', run.id),
    token: tokenFor,
    client: (token) => createGithub(token),
  };
}

function snapshotCtxState(ctx) {
  const out = {};
  for (const [key, value] of Object.entries(ctx)) {
    if (BASE_CTX_KEYS.has(key)) continue;
    try {
      JSON.stringify(value);
      out[key] = value;
    } catch {
      /* 不能序列化的东西（句柄等）跳过 */
    }
  }
  return out;
}

function bumpArgFor(level) {
  return ['patch', 'minor', 'major'].includes(level) ? level : '';
}

async function bumpVersion(ctx, run, api) {
  const level = bumpArgFor(run.bump);
  if (!level) return { skipped: '保持当前版本' };
  const profile = ctx.lang?.profile;
  if (!profile) throw new Error('没识别出项目语言，不知道版本写在哪，无法升级版本号');
  const source = String(profile.version?.source || 'none');
  if (source === 'fixed' || source === 'none') {
    throw new Error('这种项目没有可改的版本号，发布时选「不改版本」');
  }
  if (ctx.git?.isRepo && ctx.git.dirty) throw new Error('工作区有未提交改动，先提交再用版本号升级');

  const current = String(ctx.version || ctx.info?.version || '');
  const next = bumpVersionString(current, level);
  if (!next.ok) throw new Error(next.reason);

  if (source === 'git-tag') {
    // 版本记在 git tag 上，文件里没有版本号
    run.version = next.version;
    ctx.version = next.version;
    if (ctx.info) ctx.info.version = next.version;
    api.log(`版本号 → ${next.version}（这个项目用 git tag 记版本，不改文件）`);
    return { version: next.version, file: '', changed: false };
  }

  const written = await writeVersion(ctx.dir, profile, next.version);
  if (!written.ok) throw new Error(written.reason);
  ctx.version = next.version;
  if (ctx.info) ctx.info.version = next.version;
  run.version = next.version;
  try {
    ctx.pkg = await readPkg(ctx.dir);
  } catch {
    /* 非 Node 项目保持原样 */
  }
  const shown = written.file ? path.relative(ctx.dir, written.file) || path.basename(written.file) : '';
  api.log(`版本号 ${current || '(空)'} → ${next.version}${shown ? `（改了 ${shown}）` : ''}`);

  if (ctx.git?.isRepo) {
    const commit = await api.exec('git', ['commit', '-am', `chore(release): v${next.version}`]);
    if (commit.code !== 0) throw new Error('提交版本号失败（git commit）');
    api.log('已提交版本号');
  }
  return { version: next.version, file: written.file, changed: written.changed };
}

async function execute(run) {
  run.status = 'running';
  run.live = true;
  run.dirty = true;
  emit(run, { type: 'snapshot', run: publicView(run) });
  refreshProgress(run);

  let ctx;
  try {
    ctx = await buildContext(run.dir);
  } catch (err) {
    run.status = 'failed';
    run.error = `读取项目失败：${err?.message || String(err)}`;
    run.endedAt = new Date().toISOString();
    finalize(run);
    return;
  }
  Object.assign(ctx, run.ctxState || {});
  ctx.runId = run.id;
  // 调用方没带版本号时用项目里读到的（否则「不改版本」的运行会显示成 v—）
  if (!run.version) run.version = String(ctx.version || ctx.info?.version || '');

  let plan;
  try {
    plan = await buildPlan(ctx, run);
  } catch (err) {
    run.status = 'failed';
    run.error = err?.message || String(err);
    run.endedAt = new Date().toISOString();
    finalize(run);
    return;
  }

  // 续跑时保留已完成步骤的结果
  const completed = new Map(run.steps.filter((s) => s.status === 'done' || s.status === 'skipped').map((s) => [s.key, s]));
  run.steps = plan.map((step) => {
    const prior = completed.get(step.key);
    return (
      prior || {
        key: step.key,
        title: step.title,
        targetId: step.targetId || '',
        targetTitle: step.targetTitle || '',
        status: 'pending',
        startedAt: 0,
        endedAt: 0,
        logs: [],
        error: '',
        progress: { percent: 0, text: '' },
      }
    );
  });
  run.dirty = true;

  for (const step of run.steps) {
    if (step.status === 'done' || step.status === 'skipped') continue;
    if (run.controller.signal.aborted) break;

    const planStep = plan.find((item) => item.key === step.key);
    step.status = 'running';
    step.startedAt = Date.now();
    step.endedAt = 0;
    step.error = '';
    step.logs = [];
    step.progress = { percent: 0, text: '' };
    run.dirty = true;
    emit(run, { type: 'step', step });

    const api = makeApi(run, step, ctx, step.options || {});
    try {
      const result = planStep ? await planStep.run(ctx, api) : null;
      if (result && result.skipped) {
        step.status = 'skipped';
        step.note = String(result.skipped);
        pushLog(run, step, `跳过：${result.skipped}`, 'warn');
      } else {
        step.status = 'done';
        step.progress = { percent: 100, text: step.progress.text || '完成' };
      }
    } catch (err) {
      if (run.controller.signal.aborted) {
        step.status = 'cancelled';
        step.error = '已取消';
      } else {
        step.status = 'failed';
        step.error = err?.message || String(err);
        pushLog(run, step, step.error, 'error');
      }
    }
    step.endedAt = Date.now();
    run.ctxState = snapshotCtxState(ctx);
    run.dirty = true;
    emit(run, { type: 'step', step });
    refreshProgress(run);
    scheduleSave(run);

    if (step.status === 'failed' || step.status === 'cancelled') break;
  }

  if (run.controller.signal.aborted) {
    run.status = run.steps.some((s) => s.status === 'failed') ? 'failed' : 'cancelled';
  } else if (run.steps.some((s) => s.status === 'failed')) {
    run.status = 'failed';
    const failed = run.steps.find((s) => s.status === 'failed');
    run.error = failed ? `${failed.title}：${failed.error}` : '有步骤失败';
  } else {
    run.status = 'done';
  }
  run.endedAt = new Date().toISOString();
  finalize(run);
}

async function buildPlan(ctx, run) {
  const plan = [];
  const bumpLevel = bumpArgFor(run.bump);
  if (bumpLevel) {
    plan.push({
      key: 'bump',
      title: `升级版本号（${bumpLevel}）`,
      targetId: '',
      run: (innerCtx, api) => bumpVersion(innerCtx, run, api),
    });
  }
  // 按注册表顺序执行：打包排在前面，发布平台读它写下的 manifest
  const ordered = targets.map((t) => t.id).filter((id) => run.targetIds.includes(id));
  for (const id of ordered) {
    const target = getTarget(id);
    if (!target) throw new Error(`未知的发布目标：${id}`);
    const detect = target.detect(ctx) || {};
    if (detect.ok !== true) {
      // 一个平台不可用不该拖住别的平台：给它一个「不可用」的步骤，时间线上看得见原因
      const reason = detect.reason || '不满足条件';
      plan.push({
        key: `${id}/unavailable`,
        title: '检查是否可用',
        targetId: id,
        targetTitle: target.title,
        run: async () => {
          throw new Error(reason);
        },
      });
      continue;
    }
    let fields;
    let options;
    let steps;
    try {
      fields = await target.fields(ctx);
      options = withDefaults(fields, run.targetOptions?.[id]);
      steps = await target.steps(ctx, options);
    } catch (err) {
      const reason = err?.message || String(err);
      plan.push({
        key: `${id}/unavailable`,
        title: '检查是否可用',
        targetId: id,
        targetTitle: target.title,
        run: async () => {
          throw new Error(`建不出发布计划：${reason}`);
        },
      });
      continue;
    }
    for (const step of steps) {
      if (plan.some((item) => item.key === step.key)) {
        throw new Error(`步骤 key 重复：${step.key}（${target.title}）`);
      }
      plan.push({ ...step, targetId: id, targetTitle: target.title, options });
    }
  }
  return plan;
}

function finalize(run) {
  run.live = false;
  run.dirty = true;
  // 结束的这一刻立刻落盘，避免关掉页面就丢记录
  saveRunNow(run);
  emit(run, { type: 'snapshot', run: publicView(run) });
  emit(run, { type: 'done', status: run.status, error: run.error || '', links: run.links });

  const targetsDone = [...new Set(run.steps.filter((s) => s.status === 'done').map((s) => s.targetId).filter(Boolean))];
  appendHistory({
    id: run.id,
    dir: run.dir,
    name: run.name,
    version: run.version,
    targets: targetsDone,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    links: run.links,
    error: run.error || '',
  }).catch(() => {});

  if (run.status === 'done') {
    pushRecent({
      dir: run.dir,
      name: run.name,
      version: run.version,
      targets: targetsDone,
      status: 'done',
    }).catch(() => {});
  }
}

/* ---------------------------------- 对外 ---------------------------------- */

export async function createRun(body = {}) {
  const dir = String(body.dir || '').trim();
  if (!dir || !existsSync(dir)) throw new Error('项目目录不存在：' + (dir || '(空)'));
  const selected = Array.isArray(body.targets) ? body.targets.map((item) => String(item)).filter(Boolean) : [];
  const known = new Set(targets.map((t) => t.id));
  for (const id of selected) {
    if (!known.has(id)) throw new Error(`未知的发布目标：${id}`);
  }
  if (!selected.length) throw new Error('至少选一个发布目标');

  const run = {
    id: randomUUID().replace(/-/g, '').slice(0, 20),
    dir,
    name: path.basename(dir),
    version: String(body.version || ''),
    bump: String(body.bump || 'none'),
    targetIds: selected,
    targetOptions: body.options && typeof body.options === 'object' ? body.options : {},
    status: 'pending',
    startedAt: new Date().toISOString(),
    endedAt: '',
    error: '',
    links: [],
    steps: [],
    ctxState: {},
    percent: 0,
    emitter: new EventEmitter(),
    controller: new AbortController(),
    dirty: true,
    live: false,
  };

  clearCredentialCache();
  runs.set(run.id, run);
  scheduleSave(run);
  execute(run).catch((err) => {
    run.status = 'failed';
    run.error = err?.message || String(err);
    run.endedAt = new Date().toISOString();
    finalize(run);
  });
  return publicView(run);
}

export async function getRunSnapshot(id) {
  const run = runs.get(id) || (await loadRun(id));
  if (!run) return null;
  return publicView(run);
}

export async function openRunIfPresent(id) {
  return runs.get(id) || (await loadRun(id));
}

export async function cancelRun(id) {
  const run = await openRunIfPresent(id);
  if (!run) return { ok: false, error: '找不到这次发布' };
  if (!run.live) return { ok: false, error: '这次发布已经结束了' };
  run.controller.abort();
  emit(run, { type: 'cancelled' });
  return { ok: true, status: run.status };
}

export async function resumeRun(id) {
  const run = await openRunIfPresent(id);
  if (!run) return { ok: false, error: '找不到这次发布' };
  if (run.live) return { ok: false, error: '这次发布还在跑' };
  if (run.status === 'done') return { ok: false, error: '这次发布已经完成了' };
  run.controller = new AbortController();
  run.error = '';
  run.steps = run.steps.map((step) =>
    step.status === 'failed' || step.status === 'cancelled'
      ? { ...step, status: 'pending', error: '' }
      : step,
  );
  run.status = 'pending';
  run.dirty = true;
  clearCredentialCache();
  execute(run).catch((err) => {
    run.status = 'failed';
    run.error = err?.message || String(err);
    finalize(run);
  });
  return { ok: true, runId: run.id };
}

export async function attachEvents(id, req, res) {
  const run = await openRunIfPresent(id);
  if (!run) {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '找不到这次发布' }));
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(`retry: 2000\n\n`);

  const write = (event) => {
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      /* 连接已断开 */
    }
  };
  write({ type: 'snapshot', run: publicView(run) });

  const listener = (event) => write(event);
  run.emitter.on('event', listener);
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* ignore */
    }
  }, 15000);

  const cleanup = () => {
    clearInterval(heartbeat);
    run.emitter.off('event', listener);
    try {
      res.end();
    } catch {
      /* ignore */
    }
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
}

export { humanBytes, humanDuration };
