import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { detectAll } from '../targets/index.js';

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'release',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'bin',
  'obj',
  'temp',
  'tmp',
  'logs',
]);

const CACHE_TTL = 60_000;
const cache = new Map();

export async function readPackageJson(dir) {
  const file = path.join(dir, 'package.json');
  const text = await readFile(file, 'utf8');
  const data = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!data || typeof data !== 'object') throw new Error('package.json 不是对象');
  return data;
}

function summarize(dir, pkg) {
  const ctx = { dir, name: pkg.name || path.basename(dir), pkg, git: null };
  const badges = detectAll(ctx);
  return {
    dir,
    name: pkg.name || path.basename(dir),
    displayName: pkg.productName || pkg.name || path.basename(dir),
    version: typeof pkg.version === 'string' ? pkg.version : '',
    description: typeof pkg.description === 'string' ? pkg.description : '',
    private: pkg.private === true,
    keywords: Array.isArray(pkg.keywords) ? pkg.keywords.filter((k) => typeof k === 'string') : [],
    badges,
    publishable: badges.some((b) => b.ok),
  };
}

async function readEntry(dir) {
  const file = path.join(dir, 'package.json');
  const cachedEntry = cache.get(dir);
  try {
    const { mtimeMs } = await statSafe(file);
    if (cachedEntry && cachedEntry.mtimeMs === mtimeMs && Date.now() - cachedEntry.at < CACHE_TTL) {
      return cachedEntry.entry;
    }
    const pkg = await readPackageJson(dir);
    const entry = summarize(dir, pkg);
    cache.set(dir, { mtimeMs, at: Date.now(), entry });
    return entry;
  } catch {
    return null;
  }
}

async function statSafe(file) {
  const { stat } = await import('node:fs/promises');
  try {
    return await stat(file);
  } catch {
    return { mtimeMs: -1 };
  }
}

async function collectDirs(root, depth) {
  const dirs = [root];
  if (depth <= 0) return dirs;
  let frontier = [root];
  for (let level = 1; level <= depth; level += 1) {
    const next = [];
    for (const parent of frontier) {
      let entries;
      try {
        entries = await readdir(parent, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.')) continue;
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        const full = path.join(parent, entry.name);
        dirs.push(full);
        next.push(full);
      }
    }
    frontier = next;
  }
  return dirs;
}

export async function scanRoot(root, depth = 1) {
  const result = { path: root, name: path.basename(root) || root, ok: false, error: '', projects: [] };
  try {
    const { stat } = await import('node:fs/promises');
    const info = await stat(root);
    if (!info.isDirectory()) {
      result.error = '不是一个目录';
      return result;
    }
  } catch (err) {
    result.error = err?.code === 'ENOENT' ? '目录不存在' : err?.message || '无法访问';
    return result;
  }

  result.ok = true;
  const dirs = await collectDirs(root, depth);
  const entries = [];
  const queue = dirs.slice();
  const workers = Array.from({ length: Math.min(8, queue.length) }, async () => {
    while (queue.length) {
      const dir = queue.shift();
      const entry = await readEntry(dir);
      if (entry) entries.push(entry);
    }
  });
  await Promise.all(workers);
  entries.sort((a, b) => {
    if (a.publishable !== b.publishable) return a.publishable ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
  result.projects = entries;
  return result;
}

export async function scanRoots(roots, depth = 1) {
  return Promise.all(roots.map((root) => scanRoot(root, depth)));
}

export function clearProjectCache() {
  cache.clear();
}
