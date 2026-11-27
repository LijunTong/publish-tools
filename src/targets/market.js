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
import { submitEntry, pullRequestBody, UPSTREAM } from '../vendor/market/submit.js';
import { createGithub } from '../lib/github.js';
import { detectAdmission } from '../lib/admission.js';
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

/** 维护者的措辞：条目里要写清楚「HTTP 路由没走宿主准入」 */
const ADMISSION_EN = 'Its HTTP routes have no DSH access check, so a web page open in your browser could call them.';
const ADMISSION_ZH = '它的 HTTP 路由没有 DSH 的访问检查，浏览器里打开的网页可以调用它们。';

const ADMISSION_OPTIONS = [
  { value: 'no', label: '没有走宿主准入（在描述里写明风险）' },
  { value: 'yes', label: '已经走宿主准入（requestRejection / admit / fetch.register）' },
];

/** 扫代码猜一个默认答案，并给出一句能看懂的依据 */
function admissionDefaults(ctx) {
  const found = detectAdmission(ctx.dir);
  const detected = found.hasGate ? 'yes' : 'no';
  let why;
  if (found.hasGate) why = '代码里已经用上宿主准入接口';
  else if (found.hasRoutes) why = `代码里扫到 ${found.routeFiles.length} 个文件用 webServer.register 挂路由，没扫到请求准入的接口`;
  else why = '没扫到 HTTP 路由，默认按「没有走宿主准入」处理';
  return { value: detected, found, why };
}

/** 描述里要不要补那句披露（已经写过就不重复加） */
function withDisclosure(text, sentence) {
  const value = String(text || '').trim();
  if (!value) return value;
  if (value.includes(sentence.slice(0, 24))) return value;
  // 中文之间不要空格，英文照常用一个空格隔开
  const join = /[。！？]$/.test(value) && /^[\u4e00-\u9fff]/.test(sentence) ? '' : ' ';
  return `${value}${join}${sentence}`;
}

/** 真正写进条目的两段描述 */
export function entryTexts(options) {
  const noGate = (options.admission || 'no') === 'no';
  return {
    en: noGate ? withDisclosure(options.en, ADMISSION_EN) : String(options.en || '').trim(),
    zh: noGate ? withDisclosure(options.zh, ADMISSION_ZH) : String(options.zh || '').trim(),
  };
}

/** package.json 里可以写中文描述的几个位置（谁先有就用谁） */
const ZH_KEYS = ['description-zh', 'description_zh', 'descriptionZh'];

/** 项目自己声明的中文描述：先看顶层字段，再看 dsh.description.zh */
function declaredZh(pkg) {
  for (const key of ZH_KEYS) {
    const value = pkg?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const dshZh = pkg?.dsh?.description?.zh ?? pkg?.dsh?.zh;
  if (typeof dshZh === 'string' && dshZh.trim()) return dshZh.trim();
  return '';
}

/**
 * 描述默认值：英文取 `description`，中文**优先**取 `description-zh`（项目自己写好的那句），
 * 没声明时才退回到「description 本身就是中文」的情况。
 */
function descriptionDefaults(pkg) {
  const raw = String(pkg?.description || '').trim();
  const hasCjk = /[\u4e00-\u9fff]/.test(raw);
  const zhDeclared = declaredZh(pkg);
  return {
    en: hasCjk ? '' : withPeriod(raw),
    zh: zhDeclared ? withCjkPeriod(zhDeclared) : hasCjk ? withCjkPeriod(raw) : '',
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

/** 这个仓库在清单里的条目路径（PR 内容里要写出来） */
function entryPathOf(ctx) {
  const repo = ctx.git?.github?.slug || ctx.pkgName || ctx.name;
  return `${ENTRY_DIR}/${entryFileName(repo)}`;
}

/** PR 标题与内容的默认稿：按当前分类生成，用户改过就不覆盖 */
function prDefaults(ctx, category) {
  const repo = ctx.git?.github?.slug || ctx.pkgName || ctx.name;
  const notes = [`category: ${category}`, `repo: ${repo}`];
  return {
    title: `Add ${repo}`,
    body: pullRequestBody({ repo, category, notes, entryPath: entryPathOf(ctx) }),
  };
}

export function marketFields(ctx) {
  const desc = descriptionDefaults(ctx.pkg);
  const admit = admissionDefaults(ctx);
  const category = resolveCategory(undefined, ctx.pkg?.keywords) || 'tools';
  const pr = prDefaults(ctx, category);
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
      required: true,
      hint: '默认取 package.json 的 description-zh；没写才用中文 description。必填，以句号结尾',
    },
    {
      key: 'admission',
      label: 'HTTP 路由有没有走宿主准入',
      type: 'select',
      default: admit.value,
      options: ADMISSION_OPTIONS,
      hint: admit.why,
    },
    {
      key: 'icon',
      label: '图标地址',
      type: 'url',
      default: iconDefault(ctx),
      optional: true,
      hint: '必须是 GitHub 托管的 PNG / JPEG / WebP',
    },
    {
      key: 'prTitle',
      label: 'PR 标题',
      type: 'text',
      default: pr.title,
      review: true,
      hint: '给维护者看的标题，默认就够用',
    },
    {
      key: 'prBody',
      label: 'PR 内容',
      type: 'textarea',
      rows: 9,
      default: pr.body,
      review: true,
      hint: '会自动列上检查过的项目；想补充说明就改这里，改了就不再用默认稿',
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
  const zhText = String(options.zh || '').trim();
  if (!zhText) {
    push('block', '没有中文描述', '市场条目基本都带中文；留空维护者会替你翻一遍，合并会更慢');
  } else {
    const declared = declaredZh(ctx.pkg);
    if (declared && withCjkPeriod(declared) === withCjkPeriod(zhText)) {
      push('ok', '中文描述取自 package.json 的 description-zh');
    }
  }

  const admit = admissionDefaults(ctx);
  if ((options.admission || 'no') === 'no') {
    push('ok', '条目末尾会写一句：HTTP 路由没有 DSH 的访问检查', '维护者这次就是手补的这句；写进条目免得合并时再被改');
    if (admit.found.hasGate) {
      push('warn', '代码里其实扫到了宿主准入接口', '确认一下：如果已经接了 requestRejection / admit / fetch.register，把选项改成「已经走宿主准入」');
    }
  } else {
    push('ok', '已经走宿主准入，不加披露');
    if (!admit.found.hasGate) {
      push('warn', '代码里没扫到 requestRejection / connection.admit / fetch.register', '选项说走了准入但代码里没有，建议再确认一下');
    }
  }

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
  // 市场校验的是远端默认分支上的 package.json，所以得先把提交推上去
  needs: [{ target: 'push', why: '市场读的是远端默认分支上的 dsh.bundle.patch，得先推代码' }],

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
    // 内容没被改过（还是默认稿）时按最终分类重新生成，改过就用用户写的
    const stockBody = prDefaults(ctx, resolveCategory(undefined, ctx.pkg?.keywords) || 'tools').body;
    const prTitle = String(resolved.prTitle || '').trim() || `Add ${repo}`;
    const prBody =
      !String(resolved.prBody || '').trim() || resolved.prBody === stockBody
        ? prDefaults(ctx, resolved.category).body
        : resolved.prBody;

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
          const texts = entryTexts(resolved);
          innerCtx.marketEntry = buildEntry({
            repo,
            category: resolved.category,
            en: texts.en,
            zh: texts.zh,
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
            entryPath: entryPathOf(innerCtx),
            notes: [`category: ${resolved.category}`, `repo: ${repo}`],
            title: prTitle,
            body: prBody,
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
