import { readSettings } from '../lib/settings.js';
import { scanRoot } from '../lib/projects.js';
import { credentialStatus } from '../lib/credentials.js';
import { targets } from '../targets/index.js';
import { samePath } from '../lib/git.js';

/**
 * 首屏状态：设置 + 当前扫描根下的项目 + 凭据 + 目标清单。
 * 只扫当前根，切换根时前端再取一次，避免启动时扫一堆目录。
 */
export async function getState() {
  const settings = await readSettings();
  const active = settings.activeRoot || settings.roots[0] || '';
  let scan = { path: active, name: active, ok: false, error: '', projects: [] };
  if (active) {
    scan = await scanRoot(active, settings.depth);
  }

  return {
    settings: {
      roots: settings.roots,
      activeRoot: active,
      depth: settings.depth,
    },
    root: {
      path: scan.path,
      name: scan.name,
      ok: scan.ok,
      error: scan.error,
      depth: settings.depth,
    },
    projects: scan.projects || [],
    credentials: await credentialStatus(),
    recent: settings.recent || [],
    targets: targets.map((target) => ({
      id: target.id,
      title: target.title,
      blurb: target.blurb,
      requires: target.requires,
    })),
  };
}

export { samePath };
