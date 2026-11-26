import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { DETECT_SKIP } from '../lib/glob.js';

/**
 * 目录浏览器：给「添加扫描目录」用。
 *
 * 为什么不用系统弹窗：Windows 上 FolderBrowserDialog 要交互式 STA 桌面，
 * 服务是后台进程，弹窗可能开在别的地方甚至永不返回（前端就表现为「点了没反应」）。
 * 这里改成服务端列目录 + 网页里点选，能跑、可测、还能顺手标出哪些子目录像项目。
 */

const PROJECT_FILES = new Set([
  'package.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'pyproject.toml',
  'setup.py',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
  'composer.json',
  'Gemfile',
  'CMakeLists.txt',
  'pubspec.yaml',
  'build.bat',
  'build.sh',
]);

const PROJECT_SUFFIX = ['.csproj', '.sln', '.slnx', '.fsproj', '.vbproj'];

const HIDDEN = new Set(['$recycle.bin', 'system volume information', 'recovery', 'perflogs']);

function looksLikeProject(dir) {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) {
        if (PROJECT_FILES.has(entry.name)) return true;
        if (PROJECT_SUFFIX.some((suffix) => entry.name.toLowerCase().endsWith(suffix))) return true;
      }
    }
  } catch {
    /* 没权限就当不是项目 */
  }
  return false;
}

function safeChildren(dir) {
  const out = [];
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    if (DETECT_SKIP.has(entry.name)) continue;
    if (HIDDEN.has(entry.name.toLowerCase())) continue;
    const full = path.join(dir, entry.name);
    let childCount = 0;
    try {
      childCount = readdirSync(full, { withFileTypes: true }).filter((item) => item.isDirectory()).length;
    } catch {
      childCount = 0;
    }
    out.push({
      name: entry.name,
      path: full,
      isProject: looksLikeProject(full),
      isRepo: existsSync(path.join(full, '.git')),
      hasChildren: childCount > 0,
    });
  }
  out.sort((a, b) => {
    if (a.isProject !== b.isProject) return a.isProject ? -1 : 1;
    const left = a.name.toLowerCase();
    const right = b.name.toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return out.slice(0, 400);
}

export function listDrives() {
  if (process.platform !== 'win32') return [{ name: '/', path: '/' }];
  const drives = [];
  for (let code = 65; code <= 90; code += 1) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (existsSync(root)) drives.push({ name: `${String.fromCharCode(code)}:`, path: root });
    } catch {
      /* 光驱/未挂载的盘会抛错，跳过 */
    }
  }
  return drives;
}

/** `path` 为空 → 列出盘符；否则列出它的子目录（以及自己在不在项目里） */
export function browseDirs(input) {
  const drives = listDrives();
  const raw = String(input || '').trim();
  if (!raw) {
    return { path: '', parent: null, name: '', isProject: false, isRepo: false, items: [], drives };
  }
  const dir = path.resolve(raw);
  let stat = null;
  try {
    stat = statSync(dir);
  } catch {
    return { path: dir, parent: path.dirname(dir), name: path.basename(dir), isProject: false, isRepo: false, items: [], drives, error: '目录不存在' };
  }
  if (!stat.isDirectory()) {
    return { path: dir, parent: path.dirname(dir), name: path.basename(dir), isProject: false, isRepo: false, items: [], drives, error: '不是目录' };
  }
  const parent = path.dirname(dir);
  return {
    path: dir,
    parent: parent === dir ? null : parent,
    name: path.basename(dir) || dir,
    isProject: looksLikeProject(dir),
    isRepo: existsSync(path.join(dir, '.git')),
    items: safeChildren(dir),
    drives,
  };
}
