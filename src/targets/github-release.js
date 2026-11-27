import { statSync } from 'node:fs';

/**
 * 推 git 时容易卡住：凭据弹窗、网络半死、被墙。这里统一处理：
 * - 关掉一切交互式提示，别让进程等人输入；
 * - 慢于 1KB/s 持续 60 秒就让 git 自己失败；
 * - 整条命令最多 5 分钟，超时就杀掉，别让界面无限转圈；
 * - 每 30 秒写一条心跳日志，让人知道它在动还是在等。
 */
const GIT_PUSH_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'Never',
  GIT_ASKPASS: 'echo',
  SSH_ASKPASS: 'echo',
  GIT_HTTP_LOW_SPEED_LIMIT: '1000',
  GIT_HTTP_LOW_SPEED_TIME: '60',
};

const PUSH_TIMEOUT_MS = 300000;

function linesOf(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** stderr 的头两行 + 尾两行：只留尾巴会把 git 真正的那句 fatal 截掉 */
function edgesOf(text, edge = 2) {
  const parts = linesOf(text);
  if (!parts.length) return '';
  if (parts.length <= edge * 2) return parts.join(' ');
  return `${parts.slice(0, edge).join(' ')} … ${parts.slice(-edge).join(' ')}`;
}

/**
 * 推送参数（**不含** push 子命令，push 由 pushWithProgress 统一加）。
 * 早先调用方把 'push' 也放进来了，拼出 `git push --progress push origin HEAD`，
 * git 会把第二个 push 当远程名 → `fatal: 'push' does not appear to be a git repository`。
 * 这两个函数是纯函数，单测直接盯着它们别再把 'push' 塞回来。
 */
export function branchPushArgs(git) {
  return git?.upstream ? ['origin', 'HEAD'] : ['-u', 'origin', String(git?.branch || 'HEAD')];
}

export function tagPushArgs(state, ref) {
  return state?.exists && !state?.isHead ? ['-f', 'origin', ref] : ['origin', ref];
}

async function pushWithProgress(api, args, label) {
  const started = Date.now();
  const beat = setInterval(() => {
    const secs = Math.round((Date.now() - started) / 1000);
    api.log(`还在${label}… 已经 ${secs} 秒（超过 ${PUSH_TIMEOUT_MS / 60000} 分钟会判失败）`, 'warn');
  }, 30000);
  beat.unref?.();
  try {
    return await api.exec('git', ['push', '--progress', ...args], {
      timeoutMs: PUSH_TIMEOUT_MS,
      env: GIT_PUSH_ENV,
    });
  } finally {
    clearInterval(beat);
  }
}

export function pushFailure(res, label) {
  const raw = res.stderr || res.stdout || '';
  const text = edgesOf(raw);
  if (res.killed) return `${label}超时：${PUSH_TIMEOUT_MS / 60000} 分钟没推完，已经中断（网络看起来卡住了）。网络恢复后点「从断点继续」。`;
  if (/does not appear to be a git repository|src refspec .* does not match|No such remote/i.test(raw)) {
    return `${label}失败：发布台的 git 参数拼错了（这是工具自身的问题，不是你的仓库或凭据）：${text}`;
  }
  if (/could not read Username|Authentication failed|Permission denied|403/i.test(raw)) {
    return `${label}失败：这台机器没有可用的 git 凭据（先在终端 gh auth login 或配好 credential manager）。${text}`;
  }
  if (/low speed|Operation timed out|Connection timed out|RPC failed|early EOF|unexpected disconnect/i.test(raw)) {
    return `${label}失败：网络太慢或连接被断开。${text}`;
  }
  return `${label}失败（退出码 ${res.code}）${text ? `：${text}` : ''}`;
}

import path from 'node:path';
import releaseNotes from '../vendor/release/release-notes.cjs';
import { tagState } from '../lib/git.js';
import { createGithub } from '../lib/github.js';
import { tokenFor } from '../lib/credentials.js';
import { humanBytes } from '../lib/proc.js';
import { existingFiles, readManifest } from '../lib/build.js';
import { withDefaults } from './shared.js';

/**
 * 只负责「发布」：打 tag、推分支、建 Release、把产物传上去。
 *
 * 产物不从这里生成——它来自独立的「打包」目标写下的 manifest
 * （`.data/build/<runId>/manifest.json`）。所以这里的代码跟语言、打包命令
 * 一个字都不沾：换语言、换打包方式，这个文件不用改。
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

export function releaseFields(ctx) {
  const version = String(ctx.version || '');
  return [
    {
      key: 'tagPrefix',
      label: 'tag 格式',
      type: 'select',
      default: 'v',
      options: [
        { value: 'v', label: version ? `带 v：v${version}（推荐）` : '带 v（推荐）' },
        { value: '', label: version ? `不带 v：${version}` : '不带 v' },
      ],
      hint: 'Release 名称和 tag 用同一种写法',
    },
    {
      key: 'notes',
      label: '发布说明',
      type: 'textarea',
      default: autoNotes(ctx, version),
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
  blurb: '打 tag、推分支、建 Release，把「打包」产出的文件传上去；没有产物就只发源码。',
  requires: ['github'],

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
      push('block', '没读到版本号', '去右上角「语言」里检查版本文件与正则，或选「不改版本」');
    }

    if (!git.isRepo) {
      push('block', '不是一个 git 仓库', 'Release 需要 git 历史与 tag');
    } else {
      if (!git.isRepoSelf) push('warn', '项目目录不是仓库根目录', `仓库根在 ${git.topLevel}`);
      if (!git.github) {
        push('block', '没有指向 GitHub 的 remote', 'git remote add origin https://github.com/owner/repo.git');
      } else {
        push('ok', `仓库 ${git.github.slug}`);
      }
      if (!git.branch) {
        push('block', '当前处于 detached HEAD', '先 checkout 到一个分支');
      } else if (git.defaultBranch && git.branch !== git.defaultBranch) {
        push('warn', `当前分支 ${git.branch} 不是默认分支 ${git.defaultBranch}`, '发布通常应该在默认分支上');
      } else {
        push('ok', `分支 ${git.branch}`);
      }
      if (git.dirty) {
        push('block', '有未提交的改动', `${git.dirtyCount} 个文件没提交，先提交再发布`);
      } else {
        push('ok', '工作区干净');
      }
      if (git.behind > 0) {
        push('warn', `落后远端 ${git.behind} 个提交`, '先 git pull 再发，否则 release 指向旧代码');
      }
    }

    if (profile?.recipes?.length) {
      push('ok', '产物来自「打包」卡', '这次发布用的文件是打包步骤写下的清单；想只发源码就别勾「打包」');
    } else {
      push('ok', '只发源码', `「${profile?.title || '这个项目'}」没有打包方式，GitHub 会自动附带 Source code (zip) / (tar.gz)`);
    }

    const tag = `${resolved.tagPrefix}${version}`;
    if (git.isRepo && version) {
      const state = await tagState(ctx.dir, tag).catch(() => ({ exists: false }));
      if (state.exists && state.isHead) push('ok', `tag ${tag} 已存在并指向当前提交`);
      else if (state.exists) push('warn', `tag ${tag} 已存在但指向别的提交`, '发布会把 tag 移到当前提交');
      else push('ok', `会新建 tag ${tag}`);
    }

    return { items, ready: !items.some((item) => item.level === 'block'), options: resolved };
  },

  async steps(ctx, options) {
    const resolved = withDefaults(releaseFields(ctx), options);
    const tagOf = (version) => `${resolved.tagPrefix}${version}`;
    const notesOf = (version) => {
      const raw = String(resolved.notes || '').trim();
      if (!raw) return autoNotes(ctx, version);
      // 首行是「名称 v1.2.3」时跟着版本走：升级版本号后说明标题不会停在旧版本
      const lines = raw.split(/\r?\n/);
      const head = (lines[0] || '').trim();
      const freshTag = tagOf(version);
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
          if (git.branch !== git.defaultBranch) {
            api.log(`注意：当前分支 ${git.branch}，默认分支 ${git.defaultBranch}`, 'warn');
          }

          const manifest = await readManifest(innerCtx.runId);
          const files = manifest ? existingFiles(manifest.files || []) : [];
          api.log(`目标：${git.github.slug} · ${tagOf(version)}`);
          if (files.length) api.log(`会用「${manifest.recipeLabel || '打包'}」产出的 ${files.length} 个文件`);
          else if (manifest) api.log('打包没有产出文件，这次只发源码', 'warn');
          else api.log('没有打包产物：这次只发源码');
        },
      },
      {
        key: 'github-release/tag',
        title: '打 tag',
        async run(innerCtx, api) {
          const version = versionOf(innerCtx);
          const tag = tagOf(version);
          const message = notesOf(version).split('\n')[0] || tag;
          const state = await tagState(innerCtx.dir, tag);
          if (state.exists && state.isHead) {
            api.log(`tag ${tag} 已指向当前提交，跳过`);
            return { skipped: 'tag 已存在' };
          }
          const args = state.exists ? ['tag', '-f', '-a', tag, '-m', message] : ['tag', '-a', tag, '-m', message];
          if (state.exists) api.log(`移动已存在的 tag ${tag}`, 'warn');
          const res = await api.exec('git', args);
          if (res.code !== 0) throw new Error(`打 tag 失败（退出码 ${res.code}）`);
          api.log(`tag ${tag} 已创建`);
          // 回滚要用的记录：新建的能直接删；移动过的只能提示手动挪回去
          if (state.exists) api.undo({ kind: 'tag-moved', tag, previous: state.pointsTo || '' });
          else api.undo({ kind: 'tag', tag });
        },
      },
      {
        key: 'github-release/pushBranch',
        title: '推送分支',
        async run(innerCtx, api) {
          const git = innerCtx.git;
          const before = String(git.head || '');
          const res = await pushWithProgress(api, branchPushArgs(git), '推送分支');
          if (res.code !== 0 || res.killed) throw new Error(pushFailure(res, '推送分支'));
          api.undo({ kind: 'branch-push', branch: git.branch, from: before });
        },
      },
      {
        key: 'github-release/pushTag',
        title: '推送 tag',
        async run(innerCtx, api) {
          const tag = tagOf(versionOf(innerCtx));
          const state = await tagState(innerCtx.dir, tag);
          const ref = `refs/tags/${tag}`;
          const res = await pushWithProgress(api, tagPushArgs(state, ref), '推送 tag');
          if (res.code !== 0 || res.killed) throw new Error(pushFailure(res, '推送 tag'));
          api.undo({ kind: 'remote-tag', tag });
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
          const tag = tagOf(version);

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
            name: tag,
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
   * 回滚：把这次动手做的东西撤掉。
   * 能自动做的放进 auto（删 Release / 删远端 tag / 删本地 tag），
   * 会改写远端历史或删别人东西的，只给命令行让人自己决定。
   */
  rollback({ ctx, records = [] }) {
    const gh = ctx.git?.github;
    const auto = [];
    const manual = [];

    for (const record of records) {
      if (record.kind === 'release') {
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
    }

    for (const record of records) {
      if (record.kind === 'remote-tag' && gh) {
        auto.push({
          label: `删掉远端 tag ${record.tag}`,
          run: async ({ client }) => {
            const res = await client.request(
              `/repos/${gh.owner}/${gh.repo}/git/refs/tags/${encodeURIComponent(record.tag)}`,
              { method: 'DELETE' },
            );
            if (!res.ok && res.status !== 404 && res.status !== 422) {
              throw new Error(`删除远端 tag 失败：HTTP ${res.status}`);
            }
          },
        });
      }
    }

    for (const record of records) {
      if (record.kind === 'tag') {
        auto.push({
          label: `删掉本地 tag ${record.tag}`,
          run: async ({ exec }) => {
            const res = await exec('git', ['tag', '-d', record.tag]);
            if (res.code !== 0) throw new Error('删除本地 tag 失败（tag 不存在可以忽略）');
          },
        });
      }
    }

    for (const record of records) {
      if (record.kind === 'tag-moved') {
        manual.push(
          `tag ${record.tag} 原本指向 ${String(record.previous || '').slice(0, 7)}，这次被挪到了新提交。要还原就自己执行：git tag -f ${record.tag} ${
            String(record.previous || '').slice(0, 7) || '<旧提交>'
          } && git push -f origin refs/tags/${record.tag}`,
        );
      }
      if (record.kind === 'branch-push') {
        manual.push(
          `分支 ${record.branch} 已经推到远端（推之前是 ${String(record.from || '').slice(0, 7) || '空'}）。要撤回就自己执行：git push origin ${
            String(record.from || '').slice(0, 7) || '<旧提交>'
          }:${record.branch} --force —— 这会改写远端历史，确认没人拉过再动。`,
        );
      }
    }

    return {
      canAuto: auto.length > 0,
      auto,
      manual,
      note: auto.length
        ? '会自动删掉这次创建的 Release 与 tag；远端分支的改动只给命令，不替你强推。'
        : '这次没有产生能自动撤销的东西，按下面手动处理。',
    };
  },
};

export default target;
