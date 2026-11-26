import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, DEFAULT_ROOT, SETTINGS_FILE } from './paths.js';

const DEFAULTS = {
  roots: [],
  activeRoot: '',
  depth: 1,
  recent: [],
  // 语言档案的改动：overrides 覆盖内置预设，custom 是自定义语言，disabled 是关掉的
  languages: { overrides: {}, custom: [], disabled: [] },
};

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
  merged.languages = normalizeLanguages(merged.languages);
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

export async function readSettings() {
  try {
    const raw = await readFile(SETTINGS_FILE, 'utf8');
    return normalize(JSON.parse(raw));
  } catch {
    const fresh = normalize({
      roots: existsSync(DEFAULT_ROOT) ? [DEFAULT_ROOT] : [],
      activeRoot: existsSync(DEFAULT_ROOT) ? DEFAULT_ROOT : '',
    });
    await writeSettings(fresh).catch(() => {});
    return fresh;
  }
}

export async function writeSettings(settings) {
  const normalized = normalize(settings);
  await mkdir(DATA_DIR, { recursive: true });
  const tmp = `${SETTINGS_FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(normalized, null, 2), 'utf8');
  await rename(tmp, SETTINGS_FILE);
  return normalized;
}

/** 支持 {roots} / {addRoot} / {removeRoot} / {activeRoot} / {depth} / {recent} 的增量更新 */
export async function applySettingsPatch(body = {}) {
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

  const next = {
    roots,
    activeRoot,
    depth: body.depth === undefined ? current.depth : clampDepth(body.depth),
    recent: Array.isArray(body.recent) ? body.recent : current.recent,
    languages,
  };
  return writeSettings(next);
}

/** 记录一次成功发布，供"最近发布"使用 */
export async function pushRecent(entry) {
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
  return writeSettings({ ...current, recent });
}
