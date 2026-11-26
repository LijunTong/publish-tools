import { readSettings } from '../lib/settings.js';
import { summarizeProject } from '../lib/projects.js';
import { credentialStatus } from '../lib/credentials.js';
import { targets } from '../targets/index.js';
import { samePath } from '../lib/git.js';

/**
 * 首屏状态：设置 + 用户手动打开的项目 + 凭据 + 目标清单。
 * 不再扫描目录树：左侧列表就是用户自己挑进来的项目，开几个算几个。
 */
export async function getState() {
  const settings = await readSettings();
  const dirs = settings.projects || [];
  const summaries = [];
  // 并发 4：项目多了也不至于把首屏拖太久
  const queue = [...dirs];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (;;) {
      const dir = queue.shift();
      if (!dir) return;
      const entry = await summarizeProject(dir).catch((error) => ({ dir, name: dir, ok: false, error: error.message }));
      if (entry) summaries.push(entry);
    }
  });
  await Promise.all(workers);
  const order = new Map(dirs.map((dir, index) => [dir.toLowerCase(), index]));
  summaries.sort((a, b) => (order.get(String(a.dir).toLowerCase()) ?? 0) - (order.get(String(b.dir).toLowerCase()) ?? 0));

  return {
    settings: {
      projects: settings.projects,
      // 旧字段留着，老配置读进来不会报错
      roots: settings.roots,
      activeRoot: settings.activeRoot,
      depth: settings.depth,
    },
    projects: summaries,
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
