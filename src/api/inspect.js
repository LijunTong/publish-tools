import { existsSync } from 'node:fs';
import path from 'node:path';
import { buildContext } from '../lib/context.js';
import { targets, resolveFields, withDefaults } from '../targets/index.js';

function safeDetect(target, ctx) {
  try {
    const result = target.detect(ctx) || {};
    return { ok: result.ok === true, reason: result.reason || '', partial: result.partial === true };
  } catch (err) {
    return { ok: false, reason: `检查失败：${err?.message || String(err)}`, partial: false };
  }
}

/** 版本号建议：当前版本已打过 tag 就默认 patch，否则保持原版本 */
function suggestBump(ctx) {
  const version = String(ctx.pkg?.version || '');
  if (!version) {
    return { value: 'none', reason: 'package.json 里没有 version，先补上版本号' };
  }
  const last = String(ctx.git?.lastTag || '').replace(/^[^\d]*/, '');
  if (last && last === version) {
    return { value: 'patch', reason: `${version} 已经发过，建议升一个补丁版本` };
  }
  return { value: 'none', reason: `当前版本 ${version} 还没发过，不用升` };
}

async function inspectTarget(target, ctx, givenOptions) {
  const detect = safeDetect(target, ctx);
  let fields = [];
  let items = [];
  let ready = false;
  let options = {};
  let error = '';
  try {
    fields = await resolveFields(target, ctx);
    options = withDefaults(fields, givenOptions?.[target.id]);
  } catch (err) {
    error = err?.message || String(err);
  }
  if (detect.ok && !error) {
    try {
      const result = await target.inspect(ctx, options);
      items = Array.isArray(result?.items) ? result.items : [];
      ready = result?.ready === true;
      options = result?.options || options;
    } catch (err) {
      error = err?.message || String(err);
    }
  }
  const blocked = items.some((item) => item.level === 'block');
  return {
    id: target.id,
    title: target.title,
    blurb: target.blurb,
    requires: target.requires || [],
    detect,
    fields,
    options,
    items,
    ready,
    blocked,
    error,
    // 能选就默认选上：检测通过且没有阻塞项
    enabled: detect.ok && ready && !blocked,
  };
}

/** 选中一个项目后的详情：三个目标卡各自需要什么、缺什么 */
export async function inspectProject({ dir, options } = {}) {
  const target = String(dir || '').trim();
  if (!target) throw new Error('没有选择项目目录');
  if (!existsSync(target)) throw new Error(`目录不存在：${target}`);
  if (!existsSync(path.join(target, 'package.json'))) throw new Error('这个目录里没有 package.json');

  const ctx = await buildContext(target);
  const cards = await Promise.all(targets.map((item) => inspectTarget(item, ctx, options || {})));
  const bump = suggestBump(ctx);

  return {
    project: {
      dir: ctx.dir,
      name: ctx.name,
      pkgName: ctx.pkgName,
      version: String(ctx.pkg?.version || ''),
      description: String(ctx.pkg?.description || ''),
      private: ctx.pkg?.private === true,
      iconFile: ctx.iconFile || '',
    },
    git: ctx.git
      ? {
          isRepo: ctx.git.isRepo === true,
          slug: ctx.git.github?.slug || '',
          branch: ctx.git.branch || '',
          defaultBranch: ctx.git.defaultBranch || '',
          dirty: ctx.git.dirty === true,
          dirtyCount: ctx.git.dirtyCount || 0,
          behind: ctx.git.behind || 0,
          lastTag: ctx.git.lastTag || '',
        }
      : null,
    bump,
    targets: cards,
    credentials: ctx.credentials || null,
  };
}
