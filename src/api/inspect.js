import { existsSync } from 'node:fs';
import path from 'node:path';
import { buildContext } from '../lib/context.js';
import { bumpVersionString } from '../lib/languages.js';
import { targets, resolveFields, withDefaults } from '../targets/index.js';

function safeDetect(target, ctx) {
  try {
    const result = target.detect(ctx) || {};
    return { ok: result.ok === true, reason: result.reason || '', partial: result.partial === true };
  } catch (err) {
    return { ok: false, reason: `检查失败：${err?.message || String(err)}`, partial: false };
  }
}

/** 版本号选项：具体新版本号由服务端算，前端只负责显示 */
function bumpInfo(ctx) {
  const profile = ctx.lang?.profile;
  const source = String(profile?.version?.source || 'none');
  const current = String(ctx.version || ctx.info?.version || '');
  const file = ctx.info?.file ? path.relative(ctx.dir, ctx.info.file) || path.basename(ctx.info.file) : '';
  const editable = ['json', 'regex', 'git-tag'].includes(source);
  const options = [{ level: 'none', value: current, label: '不改版本' }];
  if (editable && current) {
    const labels = { patch: '补丁', minor: '次版本', major: '主版本' };
    for (const level of ['patch', 'minor', 'major']) {
      const next = bumpVersionString(current, level);
      if (next.ok) options.push({ level, value: next.version, label: `${labels[level]} ${next.version}` });
    }
  }
  const lastTagVersion = String(ctx.git?.lastTag || '').replace(/^[^\d]*/, '');
  const released = Boolean(current) && lastTagVersion === current;
  const value = released && options.length > 1 ? 'patch' : 'none';
  let reason = `当前版本 ${current || '(未知)'} 还没发过，不用升`;
  if (!current) reason = '没读到版本号，先补上版本号或选「不改版本」';
  else if (!editable) reason = source === 'git-tag' ? '这个项目的版本记在 git tag 上，不用改文件' : '这个项目的版本是固定的，不用改';
  else if (released) reason = `${current} 已经发过，建议升一个补丁版本`;
  else if (file) reason = `当前版本 ${current}（写在 ${file}），还没发过，不用升`;
  return { value, reason, source, file, current, released, options };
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
  const ctx = await buildContext(target);
  const cards = await Promise.all(targets.map((item) => inspectTarget(item, ctx, options || {})));
  const bump = bumpInfo(ctx);

  return {
    project: {
      dir: ctx.dir,
      name: ctx.name,
      pkgName: ctx.pkgName,
      version: String(ctx.version || ''),
      description: String(ctx.info?.description || ctx.pkg?.description || ''),
      private: ctx.pkg?.private === true,
      iconFile: ctx.iconFile || '',
      language: ctx.lang ? { id: ctx.lang.id, title: ctx.lang.title, short: ctx.lang.short, color: ctx.lang.color } : null,
      versionFile: ctx.info?.file ? path.relative(ctx.dir, ctx.info.file) || path.basename(ctx.info.file) : '',
      versionSource: ctx.lang?.profile?.version?.source || 'none',
      // 这个项目自己的打包脚本（有的话「打包」卡上会显示「编辑脚本」入口）
      script: ctx.script || null,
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
