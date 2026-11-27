import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, DEFAULT_ROOT, SETTINGS_FILE } from './paths.js';

const DEFAULTS = {
  // roots/depth 是「扫描目录」时代的字段，保留只为读旧配置不报错；界面已经改成手动打开项目
  roots: [],
  activeRoot: '',
  depth: 1,
  // 用户手动打开的项目（左侧列表就是这些），不再扫描整棵目录树
  projects: [],
  // 每个项目自己的打包脚本（覆盖语言档案里的 recipe）
  projectScripts: {},
  recent: [],
  // 语言档案的改动：overrides 覆盖内置预设，custom 是自定义语言，disabled 是关掉的
  languages: { overrides: {}, custom: [], disabled: [] },
  // 发布顺序的偏好（拖动卡片改的就是它）。依赖仍然是硬的：这里只是「同层谁先」。
  flow: { order: [] },
};

export function normalizeFlow(input) {
  const value = input && typeof input === 'object' ? input : {};
  const order = Array.isArray(value.order)
    ? value.order
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean)
    : [];
  return { order: [...new Set(order)] };
}

export function normalizeRoot(input) {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    return path.resolve(trimmed);
  } catch {
    return '';
  }
}

function rootKey(root) {
  return process.platform === 'win32' ? root.toLowerCase() : root;
}

export function dedupeRoots(roots) {
  const seen = new Set();
  const out = [];
  for (const raw of roots || []) {
    const root = normalizeRoot(raw);
    if (!root) continue;
    const key = rootKey(root);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(root);
  }
  return out;
}

export function normalizeScript(input) {
  const value = input && typeof input === 'object' ? input : null;
  if (!value) return null;
  const commands = Array.isArray(value.commands)
    ? value.commands
        .map((item) => (typeof item === 'string' ? item : item?.run))
        .map((item) => String(item || '').trim())
        .filter(Boolean)
    : [];
  const artifacts = Array.isArray(value.artifacts)
    ? value.artifacts
        .map((item) => String(item || '').trim())
        .filter(Boolean)
    : [];
  const archiveName = String(value.archive?.name || '').trim();
  const archiveDir = String(value.archive?.dir || '').trim();
  const archive = archiveName && archiveDir ? { name: archiveName, dir: archiveDir } : null;
  if (!commands.length && !artifacts.length && !archive) return null;
  return { commands, artifacts, archive };
}

export function normalizeProjectScripts(input) {
  const value = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const [rawDir, rawScript] of Object.entries(value)) {
    const dir = normalizeRoot(rawDir);
    if (!dir) continue;
    const script = normalizeScript(rawScript);
    if (!script) continue;
    out[dir] = script;
  }
  return out;
}

function normalizeLanguages(input) {
  const value = input && typeof input === 'object' ? input : {};
  const overrides = value.overrides && typeof value.overrides === 'object' ? value.overrides : {};
  const custom = Array.isArray(value.custom) ? value.custom.filter((item) => item && typeof item === 'object' && item.id) : [];
  const disabled = Array.isArray(value.disabled) ? [...new Set(value.disabled.map(String).filter(Boolean))] : [];
  return { overrides, custom, disabled };
}

function normalize(settings) {
  const merged = { ...DEFAULTS, ...(settings || {}) };
  merged.roots = dedupeRoots(merged.roots);
  merged.depth = clampDepth(merged.depth);
  merged.recent = Array.isArray(merged.recent) ? merged.recent.filter(Boolean).slice(0, 8) : [];
  merged.projects = dedupeRoots(merged.projects);
  merged.projectScripts = normalizeProjectScripts(merged.projectScripts);
  merged.languages = normalizeLanguages(merged.languages);
  merged.flow = normalizeFlow(merged.flow);
  if (!merged.roots.some((r) => rootKey(r) === rootKey(merged.activeRoot || ''))) {
    merged.activeRoot = merged.roots[0] || '';
  }
  return merged;
}

export function clampDepth(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(3, Math.max(0, Math.round(n)));
}

// 最后一次成功读到的配置：设置文件万一被写坏，也不拿空配置把用户的项目冲掉
let lastGood = null;

export async function readSettings() {
  try {
    const raw = await readFile(SETTINGS_FILE, 'utf8');
    const normalized = normalize(JSON.parse(raw));
    lastGood = normalized;
    return normalized;
  } catch (error) {
    // 文件坏了（断电、并发写或手工改错）先留个副本，再退回上一份好配置
    if (error?.code !== 'ENOENT') {
      const backup = `${SETTINGS_FILE}.broken-${Date.now()}`;
      await copyFile(SETTINGS_FILE, backup).catch(() => {});
      if (lastGood) return lastGood;
    }
    const fresh = normalize({
      roots: existsSync(DEFAULT_ROOT) ? [DEFAULT_ROOT] : [],
      activeRoot: existsSync(DEFAULT_ROOT) ? DEFAULT_ROOT : '',
    });
    if (!lastGood) {
      lastGood = fresh;
      await writeSettingsNow(fresh).catch(() => {});
    }
    return lastGood;
  }
}

// 所有改设置的入口都排成一队：避免「读整份 → 写整份」互相覆盖，也避免两个写盘抢同一个临时文件
let settingsQueue = Promise.resolve();
let writeSeq = 0;

function withSettingsLock(task) {
  const run = settingsQueue.then(task, task);
  settingsQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// Windows 上有别的句柄正在读这个文件时，rename 会短暂报 EPERM/EBUSY：退让几毫秒再试
async function renameWithRetry(from, to, attempts = 12) {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const retriable = ['EPERM', 'EACCES', 'EBUSY'].includes(error?.code);
      if (!retriable || i === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * i));
    }
  }
}

async function writeSettingsNow(settings) {
  const normalized = normalize(settings);
  await mkdir(DATA_DIR, { recursive: true });
  writeSeq += 1;
  const tmp = `${SETTINGS_FILE}.${process.pid}.${writeSeq}.tmp`;
  await writeFile(tmp, JSON.stringify(normalized, null, 2), 'utf8');
  await renameWithRetry(tmp, SETTINGS_FILE);
  lastGood = normalized;
  return normalized;
}

/** 直接覆盖整份配置（会排队，不会和别的改动打架） */
export function writeSettings(settings) {
  return withSettingsLock(() => writeSettingsNow(settings));
}

/** 支持 {projects} / {addProject} / {removeProject} / {projectScripts} / {recent} 等增量更新 */
export async function applySettingsPatch(body = {}) {
  return withSettingsLock(() => applySettingsPatchNow(body));
}

async function applySettingsPatchNow(body = {}) {
  const current = await readSettings();
  let roots = current.roots;
  let activeRoot = current.activeRoot;

  if (Array.isArray(body.roots)) {
    roots = dedupeRoots(body.roots);
  }
  if (typeof body.addRoot === 'string' && body.addRoot.trim()) {
    const added = normalizeRoot(body.addRoot);
    if (added) {
      roots = dedupeRoots([...roots, added]);
      activeRoot = added;
    }
  }
  if (typeof body.removeRoot === 'string' && body.removeRoot.trim()) {
    const gone = normalizeRoot(body.removeRoot);
    roots = roots.filter((r) => rootKey(r) !== rootKey(gone));
    if (rootKey(activeRoot) === rootKey(gone)) activeRoot = roots[0] || '';
  }
  if (typeof body.activeRoot === 'string' && body.activeRoot.trim()) {
    const wanted = normalizeRoot(body.activeRoot);
    if (roots.some((r) => rootKey(r) === rootKey(wanted))) activeRoot = wanted;
  }

  // 语言档案：整体替换（overrides / custom / disabled 都是白名单字段）
  const languages =
    body.languages === undefined ? current.languages : normalizeLanguages(body.languages);

  // 发布顺序偏好（拖动卡片改的就是它）
  const flow = body.flow === undefined ? current.flow : normalizeFlow(body.flow);

  // 手动打开的项目列表
  let projects = current.projects;
  if (Array.isArray(body.projects)) projects = dedupeRoots(body.projects);
  if (typeof body.addProject === 'string' && body.addProject.trim()) {
    projects = dedupeRoots([...projects, body.addProject]);
  }
  if (typeof body.removeProject === 'string' && body.removeProject.trim()) {
    const gone = normalizeRoot(body.removeProject);
    projects = projects.filter((item) => rootKey(item) !== rootKey(gone));
  }

  // 每个项目自己的打包脚本：整体替换（键是项目目录）
  const projectScripts =
    body.projectScripts === undefined ? current.projectScripts : normalizeProjectScripts(body.projectScripts);
  const cleanedScripts = { ...projectScripts };
  for (const dir of Object.keys(cleanedScripts)) {
    if (!projects.some((item) => rootKey(item) === rootKey(dir))) delete cleanedScripts[dir];
  }

  const next = {
    roots,
    activeRoot,
    depth: body.depth === undefined ? current.depth : clampDepth(body.depth),
    projects,
    projectScripts: cleanedScripts,
    recent: Array.isArray(body.recent) ? body.recent : current.recent,
    languages,
    flow,
  };
  return writeSettingsNow(next);
}

/** 记录一次成功发布，供"最近发布"使用 */
export async function pushRecent(entry) {
  return withSettingsLock(async () => {
    const current = await readSettings();
    const item = {
      dir: entry.dir,
      name: entry.name || path.basename(entry.dir || ''),
      version: entry.version || '',
      targets: Array.isArray(entry.targets) ? entry.targets : [],
      at: entry.at || new Date().toISOString(),
      status: entry.status || 'done',
    };
    const recent = [item, ...current.recent.filter((r) => r.dir !== item.dir)].slice(0, 8);
    return writeSettingsNow({ ...current, recent });
  });
}
