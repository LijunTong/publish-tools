import { statSync } from 'node:fs';
import path from 'node:path';
import releaseNotes from '../vendor/release/release-notes.cjs';
import { tagState } from '../lib/git.js';
import { createGithub } from '../lib/github.js';
import { tokenFor } from '../lib/credentials.js';
import { humanBytes } from '../lib/proc.js';
import { existingFiles, readManifest } from '../lib/build.js';
import { withDefaults } from './shared.js';

/**
 * 只负责「建 Release、把产物传上去」。
 *
 * 两件事都不在这里做：
 * - 打包：来自独立的「打包」目标写下的 manifest（`.data/build/<runId>/manifest.json`）；
 * - 推 tag / 推分支：来自独立的「推代码」目标（本目标的 needs 写了它）。
 * 所以这个文件跟语言、打包命令、git 推送都不沾。
 */

function appName(ctx) {
  return ctx.pkg?.productName || ctx.pkg?.name || ctx.name;
}

function autoNotes(ctx, version) {
  try {
    return releaseNotes.build({
      root: ctx.dir,
      version,
      tag: `v${version}`,
      title: appName(ctx),
    });
  } catch {
    return '';
  }
}

/** Release 名称：类型 HTML <title>，默认「项目名 v1.2.3」，跟着版本号走 */
export function releaseTitle(ctx, version) {
  const name = appName(ctx);
  const version2 = String(version || ctx.version || '');
  return version2 ? `${name} ${innerTag(ctx, version2)}` : name;
}

export function releaseFields(ctx) {
  const version = String(ctx.version || '');
  return [
    {
      key: 'title',
      label: 'Release 标题',
      type: 'text',
      default: releaseTitle(ctx, version),
      review: true,
      hint: 'GitHub 页面上显示的名字，默认「项目名 v版本」，可改',
    },
    {
      key: 'notes',
      label: '发布说明',
      type: 'textarea',
      default: autoNotes(ctx, version),
      review: true,
      hint: '按 git 提交自动生成，可直接改；清空则重新生成',
    },
    {
      key: 'prerelease',
      label: '标记为预发布',
      type: 'switch',
      default: false,
      hint: '预发布不会成为 latest',
    },
  ];
}

const target = {
  id: 'github-release',
  title: '发布 GitHub Release',
  blurb: '建 Release，把「打包」挑出来的文件传上去；没有产物就只发源码。',
  requires: ['github'],
  // 依赖「推代码」：tag 得先在远端，Release 才有东西指
  needs: [{ target: 'push', why: 'tag 和分支要先推上去，Release 才有东西指' }],

  detect(ctx) {
    // ctx.git 为 null 表示「还没读 git」，此时只做弱判断（列表里的角标就是这么用的）
    if (ctx.git && !ctx.git.isRepo) return { ok: false, reason: '不是一个 git 仓库' };
    if (ctx.git && !ctx.git.github) return { ok: false, reason: '没有指向 GitHub 的 remote' };
    return { ok: true, partial: !ctx.git || !ctx.version };
  },

  fields(ctx) {
    return releaseFields(ctx);
  },

  async inspect(ctx, options) {
    const resolved = withDefaults(releaseFields(ctx), options);
    const items = [];
    const push = (level, title, detail) => items.push({ level, title, ...(detail ? { detail } : {}) });
    const git = ctx.git || {};
    const version = String(ctx.version || '');
    const profile = ctx.lang?.profile || null;

    if (!version) {
      push('block', '没读到版本号', '去右上角「⋯」→「语言」里检查版本文件与正则，或选「不改版本」');
    }

    if (!git.isRepo) {
      push('block', '不是一个 git 仓库', 'Release 需要 git 历史与 tag');
    } else {
      if (!git.github) {
        push('block', '没有指向 GitHub 的 remote', 'git remote add origin https://github.com/owner/repo.git');
      } else {
        push('ok', `仓库 ${git.github.slug}`);
      }
      if (!git.branch) push('block', '当前处于 detached HEAD', '先 checkout 到一个分支');
      else if (git.defaultBranch && git.branch !== git.defaultBranch) {
        push('warn', `当前分支 ${git.branch} 不是默认分支 ${git.defaultBranch}`, '发布通常应该在默认分支上');
      } else push('ok', `分支 ${git.branch}`);
      if (git.dirty) push('block', '有未提交的改动', `${git.dirtyCount} 个文件没提交，先提交再发布`);
      else push('ok', '工作区干净');
      if (git.behind > 0) push('warn', `落后远端 ${git.behind} 个提交`, '先 git pull 再发，否则 release 指向旧代码');
    }

    if (profile?.recipes?.length) {
      push('ok', '产物来自「打包」卡', '这次发布用的文件是打包步骤写下的清单；想只发源码就别勾「打包」');
    } else {
      push('ok', '只发源码', `「${profile?.title || '这个项目'}」没有打包方式，GitHub 会自动附带 Source code (zip) / (tar.gz)`);
    }

    // tag 前缀现在由「推代码」管，这里只提示它会不会存在
    const tag = String(ctx.tagPreview || `v${version}`);
    if (git.isRepo && version) {
      const state = await tagState(ctx.dir, tag).catch(() => ({ exists: false }));
      if (state.exists) push('ok', `tag ${tag}`);
      else push('ok', `会随「推代码」一起建 tag ${tag}`);
    }

    return { items, ready: !items.some((item) => item.level === 'block'), options: resolved };
  },

  async steps(ctx, options) {
    const resolved = withDefaults(releaseFields(ctx), options);
    const titleOf = (version) => {
      const raw = String(resolved.title || '').trim();
      if (!raw) return releaseTitle(ctx, version);
      // 末尾是版本号（v1.2.3 / 1.2.3）时，升级版本后标题不会停在旧版本
      if (/(?:^|\s)v?\d+\.\d+\.\d+$/.test(raw)) {
        const prefix = raw.replace(/(?:^|\s)v?\d+\.\d+\.\d+$/, '').trim() || appName(ctx);
        return `${prefix} ${innerTag(ctx, version)}`;
      }
      return raw;
    };
    const notesOf = (version) => {
      const raw = String(resolved.notes || '').trim();
      if (!raw) return autoNotes(ctx, version);
      // 首行是「名称 v1.2.3」时跟着版本走：升级版本号后说明标题不会停在旧版本
      const lines = raw.split(/\r?\n/);
      const head = (lines[0] || '').trim();
      const freshTag = innerTag(ctx, version);
      if (head && head.endsWith(freshTag) === false && /(^|\s)v?\d+\.\d+\.\d+$/.test(head)) {
        const prefix = head.replace(/(^|\s)v?\d+\.\d+\.\d+$/, '').trim() || appName(ctx);
        lines[0] = `${prefix} ${freshTag}`;
      }
      return lines.join('\n');
    };
    const versionOf = (innerCtx) => String(innerCtx.version || innerCtx.info?.version || '');

    return [
      {
        key: 'github-release/preflight',
        title: '发布前检查',
        async run(innerCtx, api) {
          const git = innerCtx.git || {};
          if (!git.isRepo) throw new Error('不是一个 git 仓库');
          if (!git.github) throw new Error('没有指向 GitHub 的 remote');
          if (git.dirty) throw new Error(`有 ${git.dirtyCount} 个文件没提交，先提交再发布`);
          if (!git.branch) throw new Error('当前处于 detached HEAD，先切回分支');
          const version = versionOf(innerCtx);
          if (!version) throw new Error('没读到版本号，去「语言」里检查版本文件与正则');

          const tag = innerCtx.tagName || innerTag(ctx, version);
          const state = await tagState(innerCtx.dir, tag).catch(() => ({ exists: false }));
          if (!state.exists) {
            throw new Error(`本地没有 tag ${tag}：勾上「推代码」，它会先打 tag 再推上去`);
          }

          const manifest = await readManifest(innerCtx.runId);
          const files = manifest ? existingFiles(manifest.files || []) : [];
          api.log(`目标：${git.github.slug} · ${tag}`);
          if (files.length) api.log(`会用「${manifest.recipeLabel || '打包'}」产出的 ${files.length} 个文件`);
          else if (manifest) api.log('打包没有产出文件，这次只发源码', 'warn');
          else api.log('没有打包产物：这次只发源码');
        },
      },
      {
        key: 'github-release/release',
        title: '创建 Release 并上传',
        async run(innerCtx, api) {
          const token = await tokenFor('github');
          if (!token) throw new Error('没有 GitHub 凭据：先 gh auth login，或设置 GITHUB_TOKEN');
          const client = createGithub(token);
          const gh = innerCtx.git.github;
          const version = versionOf(innerCtx);
          const tag = innerCtx.tagName || innerTag(ctx, version);

          // 产物只从「打包」写下的清单里拿，这里不跑任何打包命令
          const manifest = await readManifest(innerCtx.runId);
          // 用户在「挑产物」那一步选过的文件优先；没选过（没开开关）就全传
          const selected = Array.isArray(manifest?.selected) ? manifest.selected : null;
          const files = manifest ? existingFiles(selected || manifest.files || []) : [];
          if (manifest && selected && selected.length !== (manifest.files || []).length) {
            api.log(`你挑了 ${files.length} 个文件，清单里一共 ${(manifest.files || []).length} 个`);
          }
          if (files.length) {
            api.log(`使用「${manifest.recipeLabel || '打包'}」的 ${files.length} 个产物`);
          } else {
            api.log('没有打包产物：不上传附件，源码由 GitHub 自动附带');
          }

          const payload = {
            name: titleOf(version),
            body: notesOf(version),
            draft: false,
            prerelease: resolved.prerelease === true,
          };

          const lookup = await client.request(`/repos/${gh.owner}/${gh.repo}/releases/tags/${encodeURIComponent(tag)}`);
          let release = lookup.ok ? lookup.data : null;
          if (release) {
            api.log(`Release 已存在（id=${release.id}），更新说明`);
            const upd = await client.request(`/repos/${gh.owner}/${gh.repo}/releases/${release.id}`, {
              method: 'PATCH',
              body: payload,
            });
            if (!upd.ok) throw new Error(`更新 Release 失败：HTTP ${upd.status}`);
            release = upd.data;
          } else {
            api.log(`创建 Release ${tag}`);
            const created = await client.request(`/repos/${gh.owner}/${gh.repo}/releases`, {
              method: 'POST',
              body: { ...payload, tag_name: tag },
            });
            if (!created.ok) {
              throw new Error(`创建 Release 失败：HTTP ${created.status} ${String(created.data?.message || '')}`);
            }
            release = created.data;
          }

          const wanted = new Set(files.map((file) => path.basename(file)));
          const assets = await client.request(`/repos/${gh.owner}/${gh.repo}/releases/${release.id}/assets`);
          if (assets.ok && Array.isArray(assets.data)) {
            for (const asset of assets.data) {
              if (!wanted.has(asset.name)) continue;
              api.log(`删除同名旧附件 ${asset.name}`);
              await client.request(`/repos/${gh.owner}/${gh.repo}/releases/assets/${asset.id}`, { method: 'DELETE' });
            }
          }

          for (const file of files) {
            const name = path.basename(file);
            const size = statSync(file).size;
            api.log(`上传 ${name} · ${humanBytes(size)}`);
            const asset = await client.uploadAsset(release.upload_url, file, {
              onProgress: (sent, total) => {
                const pct = total > 0 ? Math.round((sent / total) * 100) : 0;
                api.progress(pct, `上传 ${name} ${humanBytes(sent)} / ${humanBytes(total)}`);
              },
            });
            api.log(`已上传 ${asset?.name || name}`);
          }
          api.progress(100, files.length ? 'Release 就绪' : '源码 Release 就绪');
          api.link(release.html_url, '查看 Release');
          api.undo({ kind: 'release', owner: gh.owner, repo: gh.repo, id: release.id, tag, created: !lookup.ok });
        },
      },
    ];
  },

  summary() {
    return 'Release 已发布';
  },

  /**
   * 回滚：只撤这个目标做出来的 Release。
   * tag / 分支的还原归「推代码」目标管。
   */
  rollback({ records = [] }) {
    const auto = [];
    const manual = [];

    for (const record of records) {
      if (record.kind !== 'release') continue;
      auto.push({
        label: `删掉 Release ${record.tag}`,
        run: async ({ client }) => {
          const res = await client.request(`/repos/${record.owner}/${record.repo}/releases/${record.id}`, {
            method: 'DELETE',
          });
          if (!res.ok && res.status !== 404) throw new Error(`删除 Release 失败：HTTP ${res.status}`);
        },
      });
    }

    return {
      canAuto: auto.length > 0,
      auto,
      manual,
      note: auto.length ? '会自动删掉这次创建的 Release；tag 的还原在「推代码」那一组里。' : '这次没有创建 Release，没有可自动撤销的东西。',
    };
  },
};

/** tag 名的兜底：旧运行（没有「推代码」目标）里没有 tagName，就用 v<version> */
function innerTag(ctx, version) {
  return String(ctx?.tagName || `v${version}`);
}

export default target;
