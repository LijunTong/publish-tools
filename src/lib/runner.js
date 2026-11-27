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
import { getTarget, needsOf, orderTargets, targets, withDefaults } from '../targets/index.js';
import { pushRecent, readSettings } from './settings.js';
import { undoBuckets, versionRollbackSpec } from './rollback.js';
import { updateManifestSelection } from './build.js';
import { logInfo, logWarn, logError } from './log.js';

const MAX_LOG_LINES = 600;
const MAX_HISTORY = 100;
const runs = new Map();

const BASE_CTX_KEYS = new Set(['dir', 'name', 'pkgName', 'pkg', 'version', 'info', 'projectFile', 'lang', 'git', 'iconFile', 'env', 'runId', 'targetIds']);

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
    // 每个平台做过的副作用（回滚要用），以及已经执行过的回滚结果
    undo: run.undo || {},
    rollbacks: run.rollbacks || {},
    // 打包完等人挑产物：waiting 里有候选文件，choices 里存用户选了什么
    waiting: run.waiting || null,
    choices: run.choices || {},
    // 这次实际执行的顺序（含自动补上的依赖），界面和回放都按它显示
    order: run.order || [],
  };
}

function publicView(run) {
  // settled：档案、历史都已经写完了。前端不用管，测试靠它避免「刚 done 文件还没写完」的假失败
  return { ...serialize(run), cancelled: run.controller.signal.aborted, settled: run.settled === true };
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
      undo: data.undo && typeof data.undo === 'object' ? data.undo : {},
      rollbacks: data.rollbacks && typeof data.rollbacks === 'object' ? data.rollbacks : {},
      waiting: data.waiting && typeof data.waiting === 'object' ? data.waiting : null,
      choices: data.choices && typeof data.choices === 'object' ? data.choices : {},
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
    // 停下来等人做决定（比如打包完让他挑要上传哪些文件）
    wait: (payload) => {
      run.waiting = { ...payload, at: new Date().toISOString() };
      run.dirty = true;
      scheduleSave(run);
      emit(run, { type: 'waiting', waiting: run.waiting });
    },
    // 记下这一步在外部世界做了什么，失败后要回滚就靠这些记录
    undo: (record) => {
      const bucket = step.targetId || 'version';
      if (!run.undo[bucket]) run.undo[bucket] = [];
      const item = { ...record, at: new Date().toISOString() };
      run.undo[bucket].push(item);
      run.dirty = true;
      scheduleSave(run);
      emit(run, { type: 'undo', targetId: bucket, record: item });
    },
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
    // 没有文件可还原，回滚时只剩「删掉 tag」这件事，记一条说明
    api.undo({ kind: 'version-tag', previous: current, next: next.version });
    return { version: next.version, file: '', changed: false };
  }

  const prevHead = ctx.git?.head || '';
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

  let commitSha = '';
  if (ctx.git?.isRepo) {
    const commit = await api.exec('git', ['commit', '-am', `chore(release): v${next.version}`]);
    if (commit.code !== 0) throw new Error('提交版本号失败（git commit）');
    api.log('已提交版本号');
    const head = await api.exec('git', ['rev-parse', 'HEAD']);
    commitSha = head.code === 0 ? head.stdout.trim() : '';
  }

  if (written.changed) {
    // 记下这次改了什么，回滚时把版本文件恢复成原样
    api.undo({
      kind: 'version-file',
      file: written.file,
      previous: current,
      next: next.version,
      commit: commitSha,
      prevHead,
      source: 'file',
    });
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
    await finalize(run);
    return;
  }
  Object.assign(ctx, run.ctxState || {});
  ctx.runId = run.id;
  ctx.targetIds = run.targetIds;
  // 调用方没带版本号时用项目里读到的（否则「不改版本」的运行会显示成 v—）
  if (!run.version) run.version = String(ctx.version || ctx.info?.version || '');

  let plan;
  try {
    plan = await buildPlan(ctx, run);
  } catch (err) {
    run.status = 'failed';
    run.error = err?.message || String(err);
    run.endedAt = new Date().toISOString();
    await finalize(run);
    return;
  }

  // 续跑时保留已完成步骤的结果
  // 只保留做完的、以及自己判断「不用做」的步骤；
  // 因为别人失败被跳过的步骤要重新排队，否则修好后续跑时它们永远不再执行。
  const completed = new Map(
    run.steps.filter((s) => s.status === 'done' || (s.status === 'skipped' && s.skipKind === 'cond')).map((s) => [s.key, s]),
  );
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
        // dep：因为前置/同一组失败才没跑；cond：它自己判断「不用做」。续跑时只有 dep 会重跑
        skipKind: '',
      }
    );
  });
  run.dirty = true;

  const gate = depGate(run, run.order && run.order.length ? run.order : targets.map((t) => t.id));
  for (const step of run.steps) {
    if (step.status === 'done' || step.status === 'skipped') continue;
    if (run.controller.signal.aborted) break;

    // 前置目标没成功：这个目标整组跳过，而不是让它带着错误的假设继续跑
    const blocked = gate.blockedBy(step.targetId);
    if (blocked) {
      const reason = `前置的「${blocked.title}」没成功`;
      step.status = 'skipped';
      step.skipKind = 'dep';
      step.note = reason;
      step.startedAt = Date.now();
      step.endedAt = Date.now();
      pushLog(run, step, `跳过：${reason}`, 'warn');
      gate.markSkipped(step.targetId);
      run.dirty = true;
      emit(run, { type: 'step', step });
      refreshProgress(run);
      scheduleSave(run);
      continue;
    }

    const planStep = plan.find((item) => item.key === step.key);
    step.status = 'running';
    step.startedAt = Date.now();
    step.endedAt = 0;
    step.error = '';
    step.logs = [];
    step.progress = { percent: 0, text: '' };
    run.dirty = true;
    emit(run, { type: 'step', step });

    logInfo('runner', `开始步骤 ${step.key}`, { run: run.id, target: step.targetId });
    const api = makeApi(run, step, ctx, step.options || {});
    try {
      const result = planStep ? await planStep.run(ctx, api) : null;
      if (result && result.skipped) {
        step.status = 'skipped';
        step.skipKind = 'cond';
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
        logError('runner', `步骤失败 ${step.key}：${step.error}`, { run: run.id, target: step.targetId });
      }
    }
    step.endedAt = Date.now();
    if (step.status === 'skipped') logWarn('runner', `步骤跳过 ${step.key}：${step.note || ''}`, { run: run.id });
    else if (step.status === 'done') logInfo('runner', `步骤完成 ${step.key}（${Date.now() - step.startedAt}ms）`, { run: run.id });
    gate.record(step);
    run.ctxState = snapshotCtxState(ctx);
    run.dirty = true;
    emit(run, { type: 'step', step });
    refreshProgress(run);
    scheduleSave(run);

    if (step.status === 'cancelled') break;
    if (step.status === 'failed') {
      // 同一组后面几步没意义了，标成跳过；别的平台照跑（依赖它的由 gate 拦）
      for (const rest of run.steps) {
        if (rest === step || rest.targetId !== step.targetId) continue;
        if (rest.status !== 'pending') continue;
        rest.status = 'skipped';
        rest.skipKind = 'dep';
        rest.note = '同一组前面失败了';
        rest.startedAt = rest.startedAt || Date.now();
        rest.endedAt = Date.now();
        emit(run, { type: 'step', step: rest });
      }
      run.dirty = true;
      scheduleSave(run);
      continue;
    }
    // 有人要挑产物（打包刚写完清单）：先停下，别把没选过的文件直接传上去
    if (run.waiting) break;
  }

  if (run.waiting) {
    run.status = 'waiting';
    run.endedAt = new Date().toISOString();
    await finalize(run);
    return;
  }

  const depSkipped = run.steps.filter((s) => s.status === 'skipped' && s.skipKind === 'dep');
  if (run.controller.signal.aborted) {
    run.status = run.steps.some((s) => s.status === 'failed') ? 'failed' : 'cancelled';
  } else if (run.steps.some((s) => s.status === 'failed')) {
    run.status = 'failed';
    const failed = run.steps.find((s) => s.status === 'failed');
    run.error = failed ? `${failed.title}：${failed.error}` : '有步骤失败';
  } else if (depSkipped.length) {
    // 全组都被前置挡住 = 这次发布其实没做完，不能报「发布完成」
    run.status = 'failed';
    const first = depSkipped[0];
    run.error = `「${first.targetTitle || first.targetId}」没跑：${first.note || '前置没成功'}`;
  } else {
    run.status = 'done';
  }
  run.endedAt = new Date().toISOString();
  await finalize(run);
}

/**
 * 前置门：依赖不是「勾了就行」，得「真的成了」。
 * - record：每一步结束后更新该目标的状态；
 * - blockedBy：拿不到前置就整组跳过，而不是带着错误假设继续跑；
 * - 续跑时用已有步骤推算状态，已完成的前置不会重跑。
 */
function depGate(run, ordered) {
  const known = new Set(ordered);
  const titleOf = (id) => getTarget(id)?.title || id;
  const depsOf = (id) => needsOf(id).filter((need) => known.has(need.target));
  const titleById = new Map(run.steps.map((step) => [step.targetId, step.targetTitle || step.targetId]));
  const state = new Map();

  const settle = (targetId) => {
    const steps = run.steps.filter((step) => step.targetId === targetId);
    if (!steps.length) {
      state.set(targetId, 'done');
      return;
    }
    if (steps.some((step) => step.status === 'failed' || step.status === 'cancelled')) {
      state.set(targetId, 'failed');
      return;
    }
    if (steps.every((step) => step.status === 'done' || step.status === 'skipped')) {
      state.set(targetId, 'done');
      return;
    }
  };

  // 续跑：已完成的组先算出来
  for (const id of ordered) settle(id);

  return {
    blockedBy(targetId) {
      if (!targetId || !known.has(targetId)) return null;
      for (const need of depsOf(targetId)) {
        if (state.get(need.target) === 'done') continue;
        const why = need.why ? `（${need.why}）` : '';
        return { id: need.target, title: titleById.get(need.target) || titleOf(need.target), why };
      }
      return null;
    },
    markSkipped(targetId) {
      if (targetId) state.set(targetId, 'skipped');
    },
    record(step) {
      const targetId = step.targetId;
      if (!targetId) return;
      if (step.status === 'failed' || step.status === 'cancelled') {
        state.set(targetId, 'failed');
        return;
      }
      settle(targetId);
    },
  };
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
  // 执行顺序由依赖决定：打包在最前，市场和 Release 会自动带上「推代码」
  const settings = await readSettings().catch(() => ({ flow: { order: [] } }));
  const ordered = orderTargets(run.targetIds, settings.flow?.order || []);
  run.order = ordered;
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


/* -------------------------------- 回滚 ---------------------------------- */

function rollbackOrder(run, ids = []) {
  const buckets = undoBuckets(run);
  const wanted = Array.isArray(ids) && ids.length ? ids.filter((id) => buckets.includes(id)) : buckets;
  // 平台按注册表顺序倒过来撤；版本号放最后（它要看 git 状态）
  const ordered = targets
    .map((target) => target.id)
    .filter((id) => wanted.includes(id))
    .reverse();
  if (wanted.includes('version')) ordered.push('version');
  return ordered;
}

function rollbackSpecFor(run, ctx, id) {
  const records = [...(run.undo?.[id] || [])];
  if (id === 'version') return versionRollbackSpec(ctx, records);
  const target = getTarget(id);
  if (!target || typeof target.rollback !== 'function') {
    return { canAuto: false, auto: [], manual: ['这个平台没有提供回滚方式。'], note: '' };
  }
  return target.rollback({ ctx, run, records, version: run.version });
}

function rollbackHelpers(run, ctx, token, log, signal) {
  const client = token ? createGithub(token) : null;
  return {
    ctx,
    run,
    client,
    log,
    exec: (command, args = [], opts = {}) =>
      runProcess({
        command,
        args,
        cwd: ctx.dir || run.dir,
        signal,
        timeoutMs: opts.timeoutMs || 600000,
        onLine: (line, stream) => log(line, stream === 'stderr' ? 'warn' : 'out'),
      }),
  };
}

/** 只算不执行：界面据此决定显示「回滚这个平台」还是「手动步骤」。 */
export async function planRollback(runId, ids = []) {
  const run = await openRunIfPresent(runId);
  if (!run) return null;
  const order = rollbackOrder(run, ids);
  let ctx;
  try {
    ctx = await buildContext(run.dir);
  } catch {
    ctx = { dir: run.dir, git: null, lang: null };
  }
  const items = [];
  for (const id of order) {
    const title = id === 'version' ? '版本号' : getTarget(id)?.title || id;
    let spec;
    try {
      spec = await rollbackSpecFor(run, ctx, id);
    } catch (err) {
      spec = { canAuto: false, auto: [], manual: [], note: '', error: err?.message || String(err) };
    }
    items.push({
      id,
      title,
      canAuto: Boolean(spec.canAuto),
      count: (spec.auto || []).length,
      manual: (spec.manual || []).map(String),
      note: spec.note || '',
      error: spec.error || '',
      done: run.rollbacks?.[id]?.status || '',
    });
  }
  return { items, undo: undoBuckets(run) };
}

/** 执行回滚。每个平台单独一段，出错只影响自己那一段。 */
export async function rollbackRun(runId, ids = []) {
  const run = await openRunIfPresent(runId);
  if (!run) return null;
  const order = rollbackOrder(run, ids);
  if (!order.length) throw new Error('这次运行没有记录到可以回滚的改动');
  logWarn('runner', `回滚 ${run.name}：${order.map((item) => item.id).join(',')}`, { run: run.id });
  let ctx;
  try {
    ctx = await buildContext(run.dir);
  } catch {
    ctx = { dir: run.dir, git: null, lang: null };
  }
  const token = await tokenFor('github').catch(() => '');
  // 回滚不跟着原来的取消信号走：已经失败的运行，信号可能已经中止了
  const controller = new AbortController();

  for (const id of order) {
    const title = id === 'version' ? '版本号' : getTarget(id)?.title || id;
    const state = {
      id,
      title,
      status: 'running',
      canAuto: false,
      note: '',
      manual: [],
      items: [],
      logs: [],
      error: '',
      startedAt: new Date().toISOString(),
      endedAt: '',
    };
    if (!run.rollbacks) run.rollbacks = {};
    run.rollbacks[id] = state;
    emit(run, { type: 'rollback', rollback: state });
    saveRunNow(run);

    const log = (text, level = 'info') => {
      const entry = { at: Date.now(), level, text: String(text ?? '') };
      state.logs.push(entry);
      emit(run, { type: 'rollback-log', targetId: id, entry });
    };
    const helpers = rollbackHelpers(run, ctx, token, log, controller.signal);

    let spec;
    try {
      spec = await rollbackSpecFor(run, ctx, id);
    } catch (err) {
      spec = { canAuto: false, auto: [], manual: [], note: '', error: err?.message || String(err) };
    }
    state.canAuto = Boolean(spec.canAuto);
    state.note = spec.note || '';
    state.manual = (spec.manual || []).map(String);
    state.items = (spec.auto || []).map((item) => ({ label: item.label, status: 'pending', error: '' }));
    if (spec.error) {
      state.status = 'failed';
      state.error = spec.error;
      log(spec.error, 'error');
    } else if (!state.items.length) {
      log('没有能自动执行的步骤，按手动步骤处理', 'warn');
    }

    for (let index = 0; index < (spec.auto || []).length && state.status === 'running'; index += 1) {
      const item = state.items[index];
      item.status = 'running';
      emit(run, { type: 'rollback', rollback: state });
      try {
        await spec.auto[index].run(helpers);
        item.status = 'done';
        log(`✓ ${item.label}`);
      } catch (err) {
        item.status = 'failed';
        item.error = err?.message || String(err);
        state.status = 'failed';
        state.error = item.error;
        log(`✗ ${item.label}：${item.error}`, 'error');
      }
      emit(run, { type: 'rollback', rollback: state });
      saveRunNow(run);
    }

    if (state.status === 'running') state.status = 'done';
    state.endedAt = new Date().toISOString();
    emit(run, { type: 'rollback', rollback: state });
    saveRunNow(run);
  }

  return publicView(run);
}

async function finalize(run) {
  run.live = false;
  run.dirty = true;
  // 先落盘再广播：看到 done 的时候档案（和清单）必须已经在磁盘上，
  // 否则关页面/测试读文件会撞上「刚显示完成、文件还没写完」。
  await saveRunNow(run).catch(() => {});
  const summary = { run: run.id, target: run.name, status: run.status, error: run.error || '' };
  if (run.status === 'failed') logError('runner', `运行结束：${run.status} ${run.name}`, summary);
  else logInfo('runner', `运行结束：${run.status} ${run.name}`, summary);
  emit(run, { type: 'snapshot', run: publicView(run) });
  emit(run, { type: 'done', status: run.status, error: run.error || '', links: run.links });

  if (run.status === 'waiting') {
    run.settled = true;
    return;
  }

  const targetsDone = [...new Set(run.steps.filter((s) => s.status === 'done').map((s) => s.targetId).filter(Boolean))];
  const entry = {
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
  };
  await appendHistory(entry).catch(() => {});

  if (run.status === 'done') {
    await pushRecent({ ...entry, status: 'done' }).catch(() => {});
  }
  run.settled = true;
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
    undo: {},
    rollbacks: {},
    waiting: null,
    choices: {},
    order: [],
    emitter: new EventEmitter(),
    controller: new AbortController(),
    dirty: true,
    live: false,
  };

  clearCredentialCache();
  logInfo('runner', `新建运行 ${run.id}：${path.basename(dir)} v${run.version || '?'} 目标 ${selected.join(',')}`, {
    bump: run.bump,
  });
  runs.set(run.id, run);
  scheduleSave(run);
  execute(run).catch(async (err) => {
    run.status = 'failed';
    run.error = err?.message || String(err);
    run.endedAt = new Date().toISOString();
    await finalize(run);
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
  logWarn('runner', `用户取消了运行 ${run.id}`);
  emit(run, { type: 'cancelled' });
  return { ok: true, status: run.status };
}

/** 打包完等人挑产物：记下选中的文件（空数组 = 只发源码），然后接着跑剩下的步骤 */
export async function setRunChoice(id, body = {}) {
  const run = await openRunIfPresent(id);
  if (!run) return { ok: false, error: '找不到这次发布' };
  if (run.live) return { ok: false, error: '这次发布还在跑' };
  if (!run.waiting || run.waiting.kind !== 'artifacts') return { ok: false, error: '这次发布没有等你做选择' };
  logInfo('runner', `挑产物提交 ${run.id}`, { picked: Array.isArray(body.artifacts) ? body.artifacts.length : null });

  const candidates = Array.isArray(run.waiting.files) ? run.waiting.files : [];
  const wanted = Array.isArray(body.artifacts) ? body.artifacts.map((file) => String(file)) : [];
  // 只认清单里的文件，别让人塞进别的路径
  const picked = candidates.filter((file) => wanted.some((item) => item.toLowerCase() === String(file).toLowerCase()));

  run.choices = { ...(run.choices || {}), artifacts: picked };
  run.waiting = null;
  // 清单里也记一份，发布步骤只认清单
  await updateManifestSelection(run.id, picked).catch(() => null);
  run.dirty = true;
  await saveRunNow(run);
  emit(run, { type: 'choice', artifacts: picked });

  const res = await resumeRun(id);
  return { ok: res.ok !== false, error: res.error || '', artifacts: picked };
}

export async function resumeRun(id) {
  const run = await openRunIfPresent(id);
  if (!run) return { ok: false, error: '找不到这次发布' };
  if (run.live) return { ok: false, error: '这次发布还在跑' };
  if (run.status === 'done') return { ok: false, error: '这次发布已经完成了' };
  logInfo('runner', `从断点继续 ${run.id}（上次状态 ${run.status}）`);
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
  execute(run).catch(async (err) => {
    run.status = 'failed';
    run.error = err?.message || String(err);
    await finalize(run);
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
