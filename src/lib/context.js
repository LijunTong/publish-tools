import path from 'node:path';
import { readPackageJson } from './projects.js';
import { readGit } from './git.js';
import { findIconFile } from './credentials.js';
import { readSettings } from './settings.js';
import { mergeProfiles, detectLanguage, readProjectInfo } from './languages.js';

function sameKey(a, b) {
  const norm = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  return norm(a) === norm(b);
}

/** projectScripts 的键是规范化后的绝对路径，这里做一次大小写无关的查找 */
function pickProjectScript(scripts, dir) {
  if (!scripts) return null;
  for (const [key, value] of Object.entries(scripts)) {
    if (sameKey(key, dir)) return value;
  }
  return null;
}

async function readPkgSafe(dir) {
  try {
    return await readPackageJson(dir);
  } catch {
    return null;
  }
}

/**
 * 完整上下文：选中项目 / 开始发布时构建一次，传给所有适配器。
 * 语言档案决定「版本写在哪、叫什么、怎么打包」，package.json 只在 Node 项目里有意义。
 */
export async function buildContext(inputDir) {
  const dir = path.resolve(inputDir);
  const settings = await readSettings();
  const profiles = mergeProfiles(settings.languages);
  const pkg = await readPkgSafe(dir);
  const git = await readGit(dir);
  const hit = await detectLanguage(dir, profiles);
  const profile = hit?.profile || null;
  const info = await readProjectInfo(dir, profile, { lastTag: git?.lastTag || '' });

  const version = info.version || (pkg?.version ? String(pkg.version) : '');
  const isNode = profile?.id === 'node';
  const name = (isNode ? pkg?.productName || pkg?.name : info.name) || path.basename(dir);

  return {
    dir,
    name,
    pkgName: pkg?.name || info.name || path.basename(dir),
    version,
    pkg,
    info: { ...info, version },
    projectFile: info.file || '',
    lang: profile
      ? {
          id: profile.id,
          title: profile.title,
          short: profile.short || '',
          color: profile.color || '',
          profile,
        }
      : null,
    git,
    // 这个项目自己的打包脚本（在「打包」卡的「编辑脚本」里写的），优先级高于语言档案
    script: pickProjectScript(settings.projectScripts, dir),
    iconFile: findIconFile(dir),
    env: {
      node: process.version,
      platform: process.platform,
    },
  };
}
