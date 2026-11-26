import path from 'node:path';
import { readPackageJson } from './projects.js';
import { readGit } from './git.js';
import { findIconFile } from './credentials.js';

/** 完整上下文：选中项目 / 开始发布时构建一次，传给所有适配器 */
export async function buildContext(dir) {
  const pkg = await readPackageJson(dir);
  const git = await readGit(dir);
  return {
    dir,
    name: pkg.productName || pkg.name || path.basename(dir),
    pkgName: pkg.name || path.basename(dir),
    pkg,
    git,
    iconFile: findIconFile(dir),
    env: {
      node: process.version,
      platform: process.platform,
    },
  };
}
