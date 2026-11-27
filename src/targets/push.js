import { tagState } from '../lib/git.js';
import { withDefaults } from './shared.js';

/**
 * 推代码：把这次的提交和 tag 推到 GitHub。
 *
 * 单独成一步，因为它被别处依赖：插件市场读的是远端默认分支上的
 * `dsh.bundle.patch`，Release 的 tag 也得先存在远端。把它抽出来以后，
 * 市场不用再借道 Release，也不会出现「只发 npm 却被迫建一个 Release」。
 */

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
  if (res.killed) return `${label}超时：${PUSH_TIMEOUT_MS / 60000} 分钟没推完，已经中断（网络看起来卡住了）。网络恢复后点「重试没成功的」。`;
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

export function pushFields(ctx) {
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
      hint: 'Release 名称也用这个写法',
    },
  ];
}

const target = {
  id: 'push',
  title: '推代码',
  blurb: '把这次的提交和 tag 推到 GitHub。市场和 Release 都靠它，勾了它们会自动带上这一步。',
  requires: ['github'],
  needs: [],
  // 不在界面上单独出现：勾了市场 / Release 时由执行器自动补上
  auto: true,

  detect(ctx) {
    // ctx.git 为 null 表示「还没读 git」，此时只做弱判断（列表里的角标就是这么用的）
    if (ctx.git && !ctx.git.isRepo) return { ok: false, reason: '不是一个 git 仓库' };
    if (ctx.git && !ctx.git.github) return { ok: false, reason: '没有指向 GitHub 的 remote' };
    return { ok: true, partial: !ctx.git || !ctx.version };
  },

  fields(ctx) {
    return pushFields(ctx);
  },

  async inspect(ctx, options) {
    const resolved = withDefaults(pushFields(ctx), options);
    const items = [];
    const push = (level, title, detail) => items.push({ level, title, ...(detail ? { detail } : {}) });
    const git = ctx.git || {};
    const version = String(ctx.version || '');

    if (!version) push('block', '没读到版本号', '去右上角「语言」里检查版本文件与正则，或选「不改版本」');

    if (!git.isRepo) {
      push('block', '不是一个 git 仓库', '推代码需要 git 历史');
    } else {
      if (!git.isRepoSelf) push('warn', '项目目录不是仓库根目录', `仓库根在 ${git.topLevel}`);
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
      if (git.behind > 0) push('warn', `落后远端 ${git.behind} 个提交`, '先 git pull 再推，否则会推不上去');
    }

    const tag = `${resolved.tagPrefix}${version}`;
    if (git.isRepo && version) {
      const state = await tagState(ctx.dir, tag).catch(() => ({ exists: false }));
      if (state.exists && state.isHead) push('ok', `tag ${tag} 已存在并指向当前提交`);
      else if (state.exists) push('warn', `tag ${tag} 已存在但指向别的提交`, '会先把本地 tag 移到当前提交');
      else push('ok', `会打 tag ${tag} 并推上去`);
    }

    return { items, ready: !items.some((item) => item.level === 'block'), options: resolved };
  },

  async steps(ctx, options) {
    const resolved = withDefaults(pushFields(ctx), options);
    const tagOf = (version) => `${resolved.tagPrefix}${version}`;
    const versionOf = (innerCtx) => String(innerCtx.version || innerCtx.info?.version || '');

    return [
      {
        key: 'push/preflight',
        title: '推之前检查',
        async run(innerCtx, api) {
          const git = innerCtx.git || {};
          if (!git.isRepo) throw new Error('不是一个 git 仓库');
          if (!git.github) throw new Error('没有指向 GitHub 的 remote');
          if (git.dirty) throw new Error(`有 ${git.dirtyCount} 个文件没提交，先提交再推`);
          if (!git.branch) throw new Error('当前处于 detached HEAD，先切回分支');
          const version = versionOf(innerCtx);
          if (!version) throw new Error('没读到版本号，去「语言」里检查版本文件与正则');
          if (git.branch !== git.defaultBranch) {
            api.log(`注意：当前分支 ${git.branch}，默认分支 ${git.defaultBranch}`, 'warn');
          }
          api.log(`目标：${git.github.slug} · ${tagOf(version)}`);
        },
      },
      {
        key: 'push/tag',
        title: '打 tag',
        async run(innerCtx, api) {
          const version = versionOf(innerCtx);
          const tag = tagOf(version);
          if (!version) throw new Error('没有版本号，没法打 tag');
          const state = await tagState(innerCtx.dir, tag);
          innerCtx.tagName = tag;
          if (state.exists && state.isHead) {
            api.log(`tag ${tag} 已指向当前提交，跳过`);
            return { skipped: 'tag 已存在' };
          }
          const args = ['tag', '-a', tag, '-m', tag];
          if (state.exists) {
            api.log(`把已存在的 tag ${tag} 移到当前提交`, 'warn');
            args.splice(1, 0, '-f');
          }
          const res = await api.exec('git', args);
          if (res.code !== 0) throw new Error(`打 tag 失败（退出码 ${res.code}）`);
          api.log(`tag ${tag} 已创建`);
          if (state.exists) api.undo({ kind: 'tag-moved', tag, previous: state.pointsTo || '' });
          else api.undo({ kind: 'tag', tag });
        },
      },
      {
        key: 'push/branch',
        title: '推送分支',
        async run(innerCtx, api) {
          const git = innerCtx.git;
          const before = String(git.head || '');
          const res = await pushWithProgress(api, branchPushArgs(git), '推送分支');
          if (res.code !== 0 || res.killed) throw new Error(pushFailure(res, '推送分支'));
          api.log(`分支 ${git.branch || 'HEAD'} 已推上去`);
          api.undo({ kind: 'branch-push', branch: git.branch, from: before });
        },
      },
      {
        key: 'push/tagRemote',
        title: '推送 tag',
        async run(innerCtx, api) {
          const tag = innerCtx.tagName || tagOf(versionOf(innerCtx));
          const state = await tagState(innerCtx.dir, tag);
          const ref = `refs/tags/${tag}`;
          const res = await pushWithProgress(api, tagPushArgs(state, ref), '推送 tag');
          if (res.code !== 0 || res.killed) throw new Error(pushFailure(res, '推送 tag'));
          api.log(`tag ${tag} 已推到远端`);
          api.undo({ kind: 'remote-tag', tag });
        },
      },
    ];
  },

  summary() {
    return '代码已推上去';
  },

  /**
   * 回滚：远端 tag 能安全删；分支的改动会改写历史，只给命令。
   */
  rollback({ ctx, records = [] }) {
    const gh = ctx.git?.github;
    const auto = [];
    const manual = [];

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
          `tag ${record.tag} 原本指向 ${String(record.previous || '').slice(0, 7)}，这次被挪到了新提交。要还原就自己执行：git tag -f ${
            record.tag
          } ${String(record.previous || '').slice(0, 7) || '<旧提交>'} && git push -f origin refs/tags/${record.tag}`,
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
        ? '会自动删掉这次推上去的 tag；远端分支的改动只给命令，不替你强推。'
        : '这次没有产生能自动撤销的东西，按下面手动处理。',
    };
  },
};

export default target;
