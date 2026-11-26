import { statSync } from 'node:fs';
import path from 'node:path';
import releaseNotes from '../vendor/release/release-notes.cjs';
import { tagState } from '../lib/git.js';
import { createGithub } from '../lib/github.js';
import { tokenFor } from '../lib/credentials.js';
import { humanBytes } from '../lib/proc.js';
import { createZip } from '../lib/zip.js';
import {
  conditionHolds,
  defaultVars,
  expandPlaceholders,
  resolveRecipe,
  resolveRecipeArtifacts,
  resolveRecipes,
} from '../lib/languages.js';
import { withDefaults } from './index.js';

const SOURCE_ONLY = 'source';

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

/** 打包方式下拉：第一项永远是「只发源码」，后面是这个项目能用的打包方式 */
export async function releaseFields(ctx) {
  const recipes = await resolveRecipes(ctx.lang?.profile, ctx);
  const options = [
    { value: SOURCE_ONLY, label: '只发源码（不打包，GitHub 自动附带 zip/tar.gz）' },
    ...recipes.map((recipe) => ({ value: recipe.id, label: recipe.label || recipe.id })),
  ];
  const version = String(ctx.version || '');

  return [
    {
      key: 'recipe',
      label: '打包方式',
      type: 'select',
      default: recipes[0]?.id || SOURCE_ONLY,
      options,
      hint: recipes.length
        ? '命令来自「语言档案」，可以在右上角「语言」里改'
        : '这个项目没有匹配到打包方式，只能发源码；也可以去「语言」里加一个',
    },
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
      default: autoNotes(ctx, String(ctx.version || '')),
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

function commandTitle(entry, index) {
  const line = typeof entry === 'string' ? entry : String(entry?.run || '');
  const short = line.length > 26 ? `${line.slice(0, 26)}…` : line;
  return `${index + 1}. ${short || '命令'}`;
}

const target = {
  id: 'github-release',
  title: '发布 GitHub Release',
  blurb: '打 tag、推分支、建 Release；能打包就上传产物，也可以只发源码。',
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
    const resolved = withDefaults(await releaseFields(ctx), options);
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

    if (profile) push('ok', `按「${profile.title}」档案打包`, profile.recipes?.length ? `能用的打包方式：${profile.recipes.map((r) => r.label || r.id).join('、')}` : '这个档案没有打包方式');

    if (resolved.recipe === SOURCE_ONLY) {
      push('ok', '只发源码，不打包', 'GitHub 会给这次 Release 自动附带 Source code (zip) / (tar.gz)');
    } else {
      const recipe = await resolveRecipe(profile, ctx, resolved.recipe);
      if (!recipe) {
        push('block', '这个打包方式当前不可用', '换一个打包方式，或去「语言」里改条件');
      } else {
        push('ok', `打包方式：${recipe.label || recipe.id}`, `${(recipe.commands || []).length} 条命令`);
        const vars = defaultVars(ctx, { out: '' });
        const existing = await resolveRecipeArtifacts(recipe, ctx, vars).catch(() => []);
        if (recipe.archive) {
          push('ok', `打包成 ${expandPlaceholders(recipe.archive.name, { name: appName(ctx), version })}`, '压缩后上传');
        }
        if (recipe.artifacts?.length) {
          if (existing.length) push('ok', `已经找到 ${existing.length} 个产物`, existing.map((f) => path.basename(f)).slice(0, 3).join('、'));
          else push('warn', '产物还没生成', '会在打包命令跑完后上传');
        } else if (!recipe.archive) {
          push('block', '这个打包方式没有声明产物', '去「语言」里给它加一条产物 glob，或选「只发源码」');
        }
      }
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
    const resolved = withDefaults(await releaseFields(ctx), options);
    const profile = ctx.lang?.profile || null;
    const recipe = resolved.recipe === SOURCE_ONLY ? null : await resolveRecipe(profile, ctx, resolved.recipe);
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
    const varsOf = (innerCtx, api) => defaultVars(innerCtx, { out: api.outDir });

    const steps = [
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
          api.log(`目标：${git.github.slug} · ${tagOf(version)}`);
          api.log(recipe ? `模式：${recipe.label || recipe.id}` : '模式：只发源码（不打包）');
          if (recipe) api.log(`打包目录：${api.outDir}`);
        },
      },
    ];

    for (const entry of recipe?.commands || []) {
      const index = steps.length;
      steps.push({
        key: `github-release/cmd-${index}`,
        title: commandTitle(entry, index - 1),
        async run(innerCtx, api) {
          const run = typeof entry === 'string' ? entry : String(entry?.run || '');
          if (!run) return { skipped: '空命令' };
          const when = typeof entry === 'string' ? null : entry.when;
          if (!(await conditionHolds(when, innerCtx.dir, innerCtx.pkg))) {
            return { skipped: '条件不满足，跳过' };
          }
          const line = expandPlaceholders(run, varsOf(innerCtx, api));
          api.log(`$ ${line}`);
          const res = await api.runLine(line, { timeoutMs: 3600000 });
          if (res.code !== 0) throw new Error(`命令失败（退出码 ${res.code}）：${line}`);
        },
      });
    }

    if (recipe?.archive) {
      steps.push({
        key: 'github-release/archive',
        title: '打包成 zip',
        async run(innerCtx, api) {
          const vars = varsOf(innerCtx, api);
          const zipName = expandPlaceholders(recipe.archive.name || '{name}-{version}.zip', vars);
          const zipPath = path.join(api.outDir, path.basename(zipName));
          const sourceDir = expandPlaceholders(recipe.archive.dir || '{out}', vars);
          api.log(`压缩 ${sourceDir} → ${zipPath}`);
          const res = await createZip({
            zipPath,
            dir: sourceDir,
            exclude: recipe.archive.exclude || [],
            onLine: (line) => api.log(line, 'out'),
          });
          if (res.code !== 0) throw new Error(`压缩失败（退出码 ${res.code}）`);
          const size = statSync(zipPath).size;
          api.log(`已生成 ${path.basename(zipPath)} · ${humanBytes(size)}`);
          innerCtx.artifacts = [...(innerCtx.artifacts || []), zipPath];
          innerCtx.archivePath = zipPath;
        },
      });
    }

    steps.push(
      {
        key: 'github-release/tag',
        title: '打 tag',
        async run(innerCtx, api) {
          const version = versionOf(innerCtx);
          const tag = tagOf(version);
          const message = notesOf(version);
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
        },
      },
      {
        key: 'github-release/pushBranch',
        title: '推送分支',
        async run(innerCtx, api) {
          const git = innerCtx.git;
          const args = git.upstream ? ['push', 'origin', 'HEAD'] : ['push', '-u', 'origin', git.branch];
          const res = await api.exec('git', args, { timeoutMs: 600000 });
          if (res.code !== 0) throw new Error(`推送分支失败（退出码 ${res.code}）`);
        },
      },
      {
        key: 'github-release/pushTag',
        title: '推送 tag',
        async run(innerCtx, api) {
          const tag = tagOf(versionOf(innerCtx));
          const state = await tagState(innerCtx.dir, tag);
          const ref = `refs/tags/${tag}`;
          const args = state.exists && !state.isHead ? ['push', '-f', 'origin', ref] : ['push', 'origin', ref];
          const res = await api.exec('git', args, { timeoutMs: 600000 });
          if (res.code !== 0) throw new Error(`推送 tag 失败（退出码 ${res.code}）`);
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
          const vars = varsOf(innerCtx, api);

          let files = [];
          if (recipe) {
            files = innerCtx.artifacts?.length
              ? innerCtx.artifacts
              : await resolveRecipeArtifacts(recipe, innerCtx, vars);
            files = [...new Set(files)].filter((file) => {
              try {
                return statSync(file).isFile();
              } catch {
                return false;
              }
            });
            if (!files.length) {
              throw new Error('没有找到产物：检查「语言」里的产物 glob，或改成只发源码');
            }
          } else {
            api.log('只发源码：不上传附件，源码由 GitHub 自动附带');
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
        },
      },
    );

    return steps;
  },

  summary() {
    return 'Release 已发布';
  },
};

export default target;
