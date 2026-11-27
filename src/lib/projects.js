import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { detectAll } from '../targets/index.js';
import { readSettings } from './settings.js';
import { mergeProfiles, detectLanguage, readProjectInfo } from './languages.js';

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

async function readPkgSafe(dir) {
  try {
    return await readPackageJson(dir);
  } catch {
    return null;
  }
}

/** 语言档案的指纹：改了档案，扫描缓存就得失效 */
export function languagesSignature(languages) {
  try {
    return JSON.stringify(languages || {});
  } catch {
    return '';
  }
}

function summarize(dir, pkg, profile, info) {
  const ctx = {
    dir,
    name: info.name || pkg?.name || path.basename(dir),
    pkg,
    git: null,
    lang: profile ? { id: profile.id, title: profile.title, short: profile.short, color: profile.color } : null,
  };
  const badges = detectAll(ctx);
  const name = info.name || pkg?.name || path.basename(dir);
  return {
    dir,
    name,
    displayName: (profile?.id === 'node' ? pkg?.productName : '') || name,
    version: info.version || (pkg?.version ? String(pkg.version) : ''),
    description: info.description || (typeof pkg?.description === 'string' ? pkg.description : ''),
    private: pkg?.private === true,
    keywords: Array.isArray(pkg?.keywords) ? pkg.keywords.filter((k) => typeof k === 'string') : [],
    langId: profile?.id || '',
    langTitle: profile?.title || '未识别',
    langShort: profile?.short || '',
    langColor: profile?.color || '',
    langFile: info.file ? path.relative(dir, info.file) || path.basename(info.file) : '',
    badges,
    publishable: badges.some((b) => b.ok),
  };
}

async function statSafe(file) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

async function readEntry(dir, profiles, signature, options = {}) {
  try {
    const hit = await detectLanguage(dir, profiles, options);
    const profile = hit?.profile || null;
    if (!profile) {
      // 不是任何已知语言：只要是个 git 仓库也列出来（可以只发源码 Release）
      const dotGit = await statSafe(path.join(dir, '.git'));
      if (!dotGit) return null;
    }

    const stamp = await Promise.all(
      ['.git', 'package.json'].map(async (name) => {
        const info = await statSafe(path.join(dir, name));
        return info ? info.mtimeMs : 0;
      }),
    );
    const mtimeMs = `${stamp.join(':')}|${signature}`;
    const cached = cache.get(dir);
    if (cached && cached.mtimeMs === mtimeMs && Date.now() - cached.at < CACHE_TTL) return cached.entry;

    const pkg = await readPkgSafe(dir);
    const info = await readProjectInfo(dir, profile, {});
    const entry = summarize(dir, pkg, profile, info);
    cache.set(dir, { mtimeMs, at: Date.now(), entry });
    return entry;
  } catch {
    return null;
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
  const settings = await readSettings();
  const profiles = mergeProfiles(settings.languages);
  const signature = languagesSignature(settings.languages);

  const dirs = await collectDirs(root, depth);
  const entries = [];
  const queue = dirs.slice();
  const workers = Array.from({ length: Math.min(8, queue.length) }, async () => {
    while (queue.length) {
      const dir = queue.shift();
      // 扫描根目录自己只认浅规则，避免根下的深层 *.csproj 把根当成一个项目
      const entry = await readEntry(dir, profiles, signature, { deep: dir !== root });
      if (entry) entries.push(entry);
    }
  });
  await Promise.all(workers);
  entries.sort((a, b) => {
    if (a.publishable !== b.publishable) return a.publishable ? -1 : 1;
    // 不用 localeCompare：这台机器的 ICU 没有中文排序规则，结果反而更乱
    const left = a.name.toLowerCase();
    const right = b.name.toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  result.projects = entries;
  return result;
}

/**
 * 单个目录的项目摘要（手动打开项目时用，不做整棵目录扫描）。
 *
 * 认不出来的目录也要给出一行——扫描时可以跳过无关目录，但用户自己点进来的
 * 项目如果从左侧凭空消失，看起来就像「打开一下就没了」。所以这里返回带 error
 * 的占位条目，让界面能把原因写出来。
 */
export async function summarizeProject(dir) {
  const settings = await readSettings();
  const profiles = mergeProfiles(settings.languages);
  const signature = languagesSignature(settings.languages);
  const entry = await readEntry(dir, profiles, signature, { deep: true });
  if (entry) return entry;

  const stat = await statSafe(dir);
  const pkg = stat ? await readPkgSafe(dir) : null;
  const info = stat ? await readProjectInfo(dir, null, {}) : { name: path.basename(dir) };
  const base = summarize(dir, pkg, null, info);
  const error = stat ? '没认出是什么项目：没有匹配的语言档案，也不是 git 仓库' : '这个目录不存在了';
  return { ...base, badges: [], publishable: false, error };
}

export async function scanRoots(roots, depth = 1) {
  return Promise.all(roots.map((root) => scanRoot(root, depth)));
}

export function clearProjectCache() {
  cache.clear();
}
