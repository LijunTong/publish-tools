import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CATEGORIES, resolveCategory } from '../vendor/market/categories.js';
import {
  checkPackage,
  checkDescriptions,
  checkIcon,
  checkRepository,
} from '../vendor/market/checks.js';
import { buildEntry, entryFileName, ENTRY_DIR } from '../vendor/market/entry.js';
import { submitEntry, UPSTREAM } from '../vendor/market/submit.js';
import { createGithub } from '../lib/github.js';
import { tokenFor } from '../lib/credentials.js';
import { withDefaults } from './shared.js';

const CATEGORY_LABELS = {
  agi: '通用智能',
  ui: '界面',
  usage: '用量',
  theme: '主题',
  model: '模型',
  identity: '身份',
  session: '会话',
  memory: '记忆',
  tools: '工具',
  wsl: 'WSL',
  browser: '浏览器',
  vision: '视觉',
  voice: '语音',
  docs: '文档',
  skill: '技能',
  workflow: '工作流',
  git: 'Git',
  notify: '通知',
  dev: '开发',
  security: '安全',
  remote: '远程',
  market: '市场',
  fun: '娱乐',
};

function withPeriod(text) {
  const value = String(text || '').trim();
  if (!value) return '';
  return /[.。！!？?]$/.test(value) ? value : `${value}.`;
}

function withCjkPeriod(text) {
  const value = String(text || '').trim();
  if (!value) return '';
  return /[。！？]$/.test(value) ? value : `${value}。`;
}

function descriptionDefaults(pkg) {
  const raw = String(pkg?.description || '').trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(raw);
  return {
    en: hasCjk ? '' : withPeriod(raw),
    zh: hasCjk ? withCjkPeriod(raw) : '',
  };
}

function iconDefault(ctx) {
  const file = ctx.iconFile;
  if (!file || !/\.(png|jpe?g|webp)$/i.test(file)) return '';
  const gh = ctx.git?.github;
  if (!gh) return '';
  const branch = ctx.git.branch || ctx.git.defaultBranch || 'main';
  const encoded = file.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${gh.slug}/${encodeURIComponent(branch)}/${encoded}`;
}

export function marketFields(ctx) {
  const desc = descriptionDefaults(ctx.pkg);
  const category = resolveCategory(undefined, ctx.pkg?.keywords) || 'tools';
  return [
    {
      key: 'category',
      label: '分类',
      type: 'select',
      default: category,
      options: CATEGORIES.map((value) => ({ value, label: CATEGORY_LABELS[value] || value })),
      hint: '默认取自 package.json 的 keywords',
    },
    {
      key: 'en',
      label: '英文描述',
      type: 'text',
      default: desc.en,
      required: true,
      hint: '一句话，以英文句号结尾',
    },
    {
      key: 'zh',
      label: '中文描述',
      type: 'text',
      default: desc.zh,
      optional: true,
      hint: '可留空；填了要以句号结尾',
    },
    {
      key: 'icon',
      label: '图标地址',
      type: 'url',
      default: iconDefault(ctx),
      optional: true,
      hint: '必须是 GitHub 托管的 PNG / JPEG / WebP',
    },
  ];
}

export async function marketInspect(ctx, rawOptions) {
  const options = withDefaults(marketFields(ctx), rawOptions);
  const items = [];
  const push = (level, title, detail) => items.push({ level, title, ...(detail ? { detail } : {}) });

  const local = checkPackage({ dir: ctx.dir, pkg: ctx.pkg });
  for (const issue of local.issues) push('block', issue);
  for (const note of local.notes) push('ok', note);

  for (const issue of checkDescriptions({ en: options.en, zh: options.zh })) push('block', issue);
  if (options.en && !/[^\x00-\x7F]/.test(options.en)) push('ok', '英文描述格式正确');

  for (const issue of checkIcon(options.icon || undefined)) push('block', issue);

  const gh = ctx.git?.github;
  if (!gh) {
    push('block', '没有指向 GitHub 的 remote', '市场按 owner/repo 收录，先给仓库加一个 GitHub remote');
  } else {
    try {
      const client = createGithub('', {});
      const remote = await checkRepository({
        client,
        repo: gh.slug,
        defaultBranch: ctx.git.defaultBranch,
        fetchText: async (url) => {
          const res = await fetch(url);
          return { ok: res.ok, text: res.ok ? await res.text() : '' };
        },
      });
      for (const issue of remote.issues) push('block', issue);
      for (const note of remote.notes) push('ok', note);
    } catch (err) {
      push('warn', '远端检查没做成', err?.message || String(err));
    }
  }

  const ready = !items.some((item) => item.level === 'block');
  return { items, ready, options };
}

const target = {
  id: 'market',
  title: '投稿到 DSH 插件市场',
  blurb: '在 awesome-dsh-plugin 清单里加一行，自动 fork + 开 PR。',
  requires: ['github'],

  detect(ctx) {
    if (!ctx.pkg) return { ok: false, reason: '不是 Node 项目（没有 package.json），插件市场只收 Node 插件' };
    const patch = ctx.pkg.dsh?.bundle?.patch;
    if (typeof patch !== 'string' || patch === '') {
      return { ok: false, reason: 'package.json 没有 dsh.bundle.patch，不是 DSH 插件' };
    }
    if (!existsSync(join(ctx.dir, patch))) {
      return { ok: false, reason: `dsh.bundle.patch 指向的 ${patch} 不存在` };
    }
    if (ctx.git && !ctx.git.github) {
      return { ok: false, reason: '没有指向 GitHub 的 remote' };
    }
    return { ok: true, partial: !ctx.git };
  },

  fields(ctx) {
    return marketFields(ctx);
  },

  inspect(ctx, options) {
    return marketInspect(ctx, options);
  },

  async steps(ctx, options) {
    const resolved = withDefaults(marketFields(ctx), options);
    const gh = ctx.git?.github;
    const repo = gh ? gh.slug : '';

    return [
      {
        key: 'market/preflight',
        title: '核对准入规则',
        async run(innerCtx, api) {
          const result = await marketInspect(innerCtx, resolved);
          for (const item of result.items) {
            api.log(`${item.level === 'block' ? '✗' : item.level === 'warn' ? '!' : '✓'} ${item.title}`, item.level);
          }
          if (!result.ready) {
            const first = result.items.find((item) => item.level === 'block');
            throw new Error(`还不满足准入规则：${first ? first.title : '有阻塞项'}`);
          }
        },
      },
      {
        key: 'market/entry',
        title: '生成清单条目',
        async run(innerCtx, api) {
          innerCtx.marketEntry = buildEntry({
            repo,
            category: resolved.category,
            en: resolved.en,
            zh: resolved.zh,
            icon: resolved.icon ? resolved.icon.trim() : undefined,
          });
          api.log(`${ENTRY_DIR}/${entryFileName(repo)}`);
          api.log(innerCtx.marketEntry);
        },
      },
      {
        key: 'market/pr',
        title: '提交 Pull Request',
        async run(innerCtx, api) {
          const token = await tokenFor('github');
          if (!token) throw new Error('没有 GitHub 凭据：先 gh auth login，或设置 GITHUB_TOKEN');
          const client = createGithub(token);
          const result = await submitEntry({
            client,
            repo,
            category: resolved.category,
            entry: innerCtx.marketEntry || '',
            entryPath: `${ENTRY_DIR}/${entryFileName(repo)}`,
            notes: [`category: ${resolved.category}`, `repo: ${repo}`],
            log: (line) => api.log(line),
          });
          api.link(result.url, '查看 Pull Request');
          api.log(`PR 已创建：${result.url}`);
          const number = Number((/\/pull\/(\d+)/.exec(result.url || '') || [])[1] || 0);
          api.undo({ kind: 'pr', url: result.url, number, fork: result.fork || '', branch: result.branch || '' });
        },
      },
    ];
  },

  /**
   * 回滚：把这次开的 PR 关掉（能自动做）；
   * 分支和 fork 留在你自己的账号下，要不要删只给命令。
   */
  rollback({ records = [] }) {
    const auto = [];
    const manual = [];
    for (const record of records) {
      if (record.kind !== 'pr') continue;
      if (record.number) {
        auto.push({
          label: `关掉 Pull Request #${record.number}`,
          run: async ({ client }) => {
            const res = await client.request(`/repos/${UPSTREAM}/pulls/${record.number}`, {
              method: 'PATCH',
              body: { state: 'closed' },
            });
            if (!res.ok && res.status !== 404) throw new Error(`关闭 PR 失败：HTTP ${res.status}`);
          },
        });
      } else {
        manual.push(`PR 地址：${record.url}（没解析到编号，去网页上手动关掉）`);
      }
      if (record.branch) {
        manual.push(
          `这次用的分支 ${record.branch} 还在你的 fork 上，想清掉就执行：git push ${record.fork || '<你的 fork>'} --delete ${record.branch}`,
        );
      }
    }
    return {
      canAuto: auto.length > 0,
      auto,
      manual,
      note: auto.length ? '自动关闭 PR；fork 和分支留给你自己决定要不要删。' : '没有找到能自动撤销的 PR。',
    };
  },

  summary(result) {
    return result.links.length ? `已提交 PR` : '已提交';
  },

  upstream: UPSTREAM,
};

export default target;
