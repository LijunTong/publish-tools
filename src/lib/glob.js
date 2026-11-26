import { readdir } from 'node:fs/promises';
import path from 'node:path';

/** 识别规则用的跳过目录：这些目录里的文件不参与「这是什么项目」的判断 */
export const DETECT_SKIP = new Set([
  'node_modules',
  '.git',
  '.data',
  'dist',
  'build',
  'release',
  'out',
  '.output',
  'bin',
  'obj',
  'target',
  'coverage',
  'logs',
  'tmp',
  'temp',
  '.venv',
  'venv',
  '__pycache__',
  '.vs',
  '.idea',
  '.next',
  '.nuxt',
]);

/** 找产物用的跳过目录：只排掉不可能放产物的巨型目录 */
export const ARTIFACT_SKIP = new Set(['node_modules', '.git', '.data', '.vs', '.idea', '__pycache__', '.venv', 'venv']);

export function toPosix(input) {
  return String(input || '').replace(/\\/g, '/');
}

/** 统一写法：去空白、去开头的 ./、反斜杠转正斜杠 */
export function normalizePattern(pattern) {
  let text = toPosix(pattern).trim();
  while (text.startsWith('./')) text = text.slice(2);
  return text.replace(/\/{2,}/g, '/');
}

export function isAbsolutePattern(pattern) {
  const text = normalizePattern(pattern);
  return /^[A-Za-z]:\//.test(text) || text.startsWith('/');
}

function escapeRe(ch) {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/**
 * glob → 正则：`**` 跨目录（`**\/` 可匹配零层），`*` 不跨层，`?` 单字符，`[abc]` 字符组。
 * 大小写不敏感（Windows 文件系统本来就不区分）。
 */
export function globToRegExp(pattern) {
  const text = normalizePattern(pattern);
  let re = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '*') {
      if (text[i + 1] === '*') {
        if (text[i + 2] === '/') {
          re += '(?:[^/]*/)*'; // (?:.*/)? 的等价写法，避免吃到文件名前缀
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '[') {
      const end = text.indexOf(']', i + 1);
      if (end === -1) {
        re += '\\[';
      } else {
        let body = text.slice(i + 1, end);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        re += `[${body}]`;
        i = end;
      }
    } else {
      re += escapeRe(ch);
    }
  }
  return new RegExp(`^${re}$`, 'i');
}

export function matchGlob(relPath, pattern) {
  return globToRegExp(pattern).test(normalizePattern(relPath));
}

/**
 * 遍历目录下的文件（有上限，避免大仓库卡住）。
 * @returns {Promise<Array<{abs:string, rel:string, depth:number, name:string}>>}
 */
export async function walkFiles(root, { maxDepth = 4, skip = DETECT_SKIP, limit = 20000 } = {}) {
  const found = [];
  async function visit(dir, depth) {
    if (found.length >= limit) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const children = [];
    for (const entry of entries) {
      if (found.length >= limit) return;
      if (entry.isDirectory()) {
        if (skip.has(entry.name.toLowerCase())) continue;
        if (depth < maxDepth) children.push(path.join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const abs = path.join(dir, entry.name);
      found.push({ abs, rel: toPosix(path.relative(root, abs)), depth, name: entry.name });
    }
    for (const child of children) {
      if (found.length >= limit) return;
      await visit(child, depth + 1);
    }
  }
  await visit(root, 0);
  return found;
}

/** 绝对路径里最长的无通配前缀目录 */
function staticBaseOf(pattern) {
  const text = normalizePattern(pattern);
  const wildcardAt = text.search(/[*?[]/);
  const prefix = wildcardAt === -1 ? text : text.slice(0, wildcardAt);
  const dir = wildcardAt === -1 ? path.dirname(text) : path.dirname(prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
  return dir || path.parse(text).root || '/';
}

/**
 * 展开 glob 为绝对路径数组；支持 `!` 开头的排除项。
 * 相对路径按项目目录解析，绝对路径直接按全路径匹配。
 */
export async function expandGlobs(root, patterns, opts = {}) {
  const list = (Array.isArray(patterns) ? patterns : [patterns]).filter(
    (item) => typeof item === 'string' && item.trim(),
  );
  const includes = list.filter((item) => !item.trim().startsWith('!'));
  const excludes = list.filter((item) => item.trim().startsWith('!')).map((item) => item.trim().slice(1));

  const result = [];
  const seen = new Set();
  const cache = new Map();

  async function filesFor(base, absolute) {
    const key = `${base}|${absolute}`;
    if (!cache.has(key)) {
      const files = await walkFiles(base, { ...opts, skip: opts.skip || ARTIFACT_SKIP });
      cache.set(key, files);
    }
    return cache.get(key);
  }

  for (const pattern of includes) {
    const absolute = isAbsolutePattern(pattern);
    const base = absolute ? staticBaseOf(pattern) : root;
    const re = globToRegExp(pattern);
    const files = await filesFor(base, absolute);
    for (const file of files) {
      const target = absolute ? toPosix(file.abs) : file.rel;
      if (!re.test(target)) continue;
      if (seen.has(file.abs)) continue;
      if (excludes.some((item) => globToRegExp(item).test(absolute ? toPosix(file.abs) : file.rel))) continue;
      seen.add(file.abs);
      result.push(file.abs);
    }
  }
  return result;
}

/** 第一个命中（最浅的优先，再按字典序），用于「版本文件是哪个」 */
export async function firstMatch(root, patterns, opts = {}) {
  const list = (Array.isArray(patterns) ? patterns : [patterns]).filter((item) => typeof item === 'string' && item.trim());
  for (const pattern of list) {
    const absolute = isAbsolutePattern(pattern);
    const base = absolute ? staticBaseOf(pattern) : root;
    const re = globToRegExp(pattern);
    const files = await walkFiles(base, { ...opts, skip: opts.skip || DETECT_SKIP });
    const hits = files
      .filter((file) => re.test(absolute ? toPosix(file.abs) : file.rel))
      .sort((a, b) => a.depth - b.depth || a.rel.localeCompare(b.rel));
    if (hits.length) return hits[0].abs;
  }
  return '';
}

/** 是否命中任意一个 glob（识别规则用，命中就提前退出） */
export async function anyMatch(root, patterns, opts = {}) {
  const list = (Array.isArray(patterns) ? patterns : [patterns]).filter((item) => typeof item === 'string' && item.trim());
  if (!list.length) return false;
  return Boolean(await firstMatch(root, list, opts));
}

/** 目录里是否有这些条目（只看一层，最快的存在性判断） */
export async function listNames(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.map((entry) => ({ name: entry.name, dir: entry.isDirectory() }));
  } catch {
    return [];
  }
}
