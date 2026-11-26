import { existsSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import releaseNotes from '../vendor/release/release-notes.cjs';
import { tagState } from '../lib/git.js';
import { createGithub } from '../lib/github.js';
import { tokenFor } from '../lib/credentials.js';
import { humanBytes } from '../lib/proc.js';
import { withDefaults } from './index.js';

function artifactsDir(ctx) {
  const configured = ctx.pkg?.build?.directories?.output;
  return path.resolve(ctx.dir, configured || 'dist');
}

function autoNotes(ctx, version) {
  try {
    return releaseNotes.build({
      root: ctx.dir,
      version,
      tag: `v${version}`,
      title: ctx.pkg?.productName || ctx.pkg?.name || ctx.name,
    });
  } catch {
    return '';
  }
}

async function findArtifacts(ctx, version) {
  const dir = artifactsDir(ctx);
  let names = [];
  try {
    names = await readdir(dir);
  } catch {
    return { dir, files: [] };
  }
  const exeCandidates = names.filter((n) => /\.exe$/i.test(n));
  const exe =
    exeCandidates.find((n) => version !== '' && n.includes(version)) ||
    exeCandidates.find((n) => /setup/i.test(n)) ||
    exeCandidates[0] ||
    '';
  const files = [];
  if (exe) files.push(path.join(dir, exe));
  const yml = names.find((n) => n === 'latest.yml');
  if (yml) files.push(path.join(dir, yml));
  if (exe) {
    const base = exe.replace(/\.exe$/i, '');
    for (const name of names) {
      if (/\.blockmap$/i.test(name) && name.startsWith(base)) files.push(path.join(dir, name));
    }
  }
  return { dir, files, exeFile: exe ? path.join(dir, exe) : '' };
}

// 发布内容：能打包就给「安装包」，否则默认只发源码（GitHub 自动附带 zip/tar.gz）
function contentOptions(ctx) {
  if (ctx.pkg?.build) {
    return [
      { value: 'installer', label: '安装包 + 源码（打包后上传）' },
      { value: 'source', label: '只发源码（GitHub 自动附带 zip/tar.gz）' },
    ];
  }
  return [{ value: 'source', label: '只发源码（GitHub 自动附带 zip/tar.gz）' }];
}

function defaultContent(ctx) {
  return ctx.pkg?.build ? 'installer' : 'source';
}

export async function releaseFields(ctx) {
  const version = String(ctx.pkg?.version || '');
  return [
    {
      key: 'content',
      label: '发布内容',
      type: 'select',
      default: defaultContent(ctx),
      options: contentOptions(ctx),
      hint: ctx.pkg?.build
        ? '选「只发源码」会跳过打包，直接打 tag 建 Release'
        : '这个项目没有 electron-builder 配置，只能发源码',
    },
    {
      key: 'tagPrefix',
      label: 'tag 格式',
      type: 'select',
      default: 'v',
      options: [
        { value: 'v', label: `带 v：v${ctx.pkg?.version || '1.0.0'}（推荐）` },
        { value: '', label: `不带 v：${ctx.pkg?.version || '1.0.0'}` },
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
  blurb: '打 tag、推分支、建 Release；能打包就上传安装包，没有打包配置就只发源码。',
  requires: ['github'],

  detect(ctx) {
    if (ctx.git && !ctx.git.isRepo) return { ok: false, reason: '不是一个 git 仓库' };
    if (ctx.git && !ctx.git.github) return { ok: false, reason: '没有指向 GitHub 的 remote' };
    return { ok: true, partial: !ctx.git || !ctx.pkg?.version };
  },

  fields(ctx) {
    return releaseFields(ctx);
  },

  async inspect(ctx, options) {
    const resolved = withDefaults(await releaseFields(ctx), options);
    const items = [];
    const push = (level, title, detail) => items.push({ level, title, ...(detail ? { detail } : {}) });
    const pkg = ctx.pkg || {};
    const git = ctx.git || {};
    const version = String(pkg.version || '');

    if (!version) push('block', 'package.json 没有 version', '发布需要版本号');

    if (!git.isRepo) {
      push('block', '不是一个 git 仓库', 'Release 需要 git 历史与 tag');
    } else {
      if (!git.isRepoSelf) {
        push('warn', '项目目录不是仓库根目录', `仓库根在 ${git.topLevel}`);
      }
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

    if (resolved.content === 'installer') {
      if (!pkg.build) {
        push('block', '没有 electron-builder 配置', '选「只发源码」就不需要打包配置');
      } else {
        push('ok', `应用 ${pkg.build.appId || pkg.build.productName || '-'}`);
        const installed =
          existsSync(path.join(ctx.dir, 'node_modules', 'electron-builder')) ||
          Boolean(pkg.devDependencies?.['electron-builder']);
        if (!installed) push('warn', '没有装 electron-builder', '先 npm install');
        if (pkg.scripts?.typecheck) push('ok', '会先跑 typecheck');
        if (pkg.scripts?.build) push('ok', '会先跑 build');
      }
    } else {
      push('ok', '只发源码，不打包', 'GitHub 会给这次 Release 自动附带 Source code (zip) / (tar.gz)');
    }

    const tag = `${resolved.tagPrefix}${version}`;
    if (git.isRepo && version) {
      const state = await tagState(ctx.dir, tag).catch(() => ({ exists: false }));
      if (state.exists && state.isHead) push('ok', `tag ${tag} 已存在并指向当前提交`);
      else if (state.exists) push('warn', `tag ${tag} 已存在但指向别的提交`, '发布会把 tag 移到当前提交');
      else push('ok', `会新建 tag ${tag}`);
    }

    const dir = artifactsDir(ctx);
    if (resolved.content === 'installer' && !existsSync(dir)) {
      push('warn', '打包输出目录还不存在', `${dir} 会在打包时创建`);
    }

    return { items, ready: !items.some((item) => item.level === 'block'), options: resolved };
  },

  async steps(ctx, options) {
    const resolved = withDefaults(await releaseFields(ctx), options);
    const isWin = process.platform === 'win32';
    const tagOf = (version) => `${resolved.tagPrefix}${version}`;
    const notesOf = (version) => {
      const raw = String(resolved.notes || '').trim();
      if (!raw) return autoNotes(ctx, version);
      // 首行是「名称 v1.2.3」时跟着版本走：升级版本号后说明标题不会停在旧版本
      const lines = raw.split(/\r?\n/);
      const head = (lines[0] || '').trim();
      const freshTag = tagOf(version);
      if (head && head.endsWith(freshTag) === false && /(^|\s)v?\d+\.\d+\.\d+$/.test(head)) {
        const prefix = head.replace(/(^|\s)v?\d+\.\d+\.\d+$/, '').trim() || String(ctx.pkg?.productName || ctx.pkg?.name || ctx.name);
        lines[0] = `${prefix} ${freshTag}`;
      }
      return lines.join('\n');
    };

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
          if (!innerCtx.pkg?.version) throw new Error('package.json 没有 version');
          if (git.branch !== git.defaultBranch) {
            api.log(`注意：当前分支 ${git.branch}，默认分支 ${git.defaultBranch}`, 'warn');
          }
          api.log(`目标：${git.github.slug} · ${tagOf(innerCtx.pkg.version)}`);
          api.log(resolved.content === 'source' ? '模式：只发源码（不打包）' : '模式：安装包 + 源码');
        },
      },
      {
        key: 'github-release/typecheck',
        packaging: true,
        title: '类型检查',
        async run(innerCtx, api) {
          if (!innerCtx.pkg?.scripts?.typecheck) return { skipped: '没有 typecheck 脚本' };
          const res = await api.exec(isWin ? 'npm.cmd' : 'npm', ['run', 'typecheck'], { timeoutMs: 600000 });
          if (res.code !== 0) throw new Error(`typecheck 失败（退出码 ${res.code}）`);
        },
      },
      {
        key: 'github-release/build',
        packaging: true,
        title: '构建产物',
        async run(innerCtx, api) {
          if (!innerCtx.pkg?.scripts?.build) return { skipped: '没有 build 脚本' };
          const res = await api.exec(isWin ? 'npm.cmd' : 'npm', ['run', 'build'], { timeoutMs: 1800000 });
          if (res.code !== 0) throw new Error(`build 失败（退出码 ${res.code}）`);
        },
      },
      {
        key: 'github-release/package',
        packaging: true,
        title: '打包安装包',
        async run(innerCtx, api) {
          const args = ['electron-builder'];
          if (isWin) args.push('--win', 'nsis');
          args.push('--publish', 'never', '--config.npmRebuild=false');
          api.log(`npx ${args.join(' ')}`);
          const res = await api.exec(isWin ? 'npx.cmd' : 'npx', args, { timeoutMs: 3600000 });
          if (res.code !== 0) throw new Error(`electron-builder 失败（退出码 ${res.code}）`);
          const found = await findArtifacts(innerCtx, String(innerCtx.pkg.version));
          if (!found.exeFile) throw new Error(`打完了但没找到安装包（${found.dir}）`);
          const size = statSync(found.exeFile).size;
          api.log(`安装包 ${path.basename(found.exeFile)} · ${humanBytes(size)}`);
          innerCtx.artifacts = found.files;
        },
      },
      {
        key: 'github-release/tag',
        title: '打 tag',
        async run(innerCtx, api) {
          const version = String(innerCtx.pkg.version);
          const tag = tagOf(version);
          const message = notesOf(version);
          const state = await tagState(innerCtx.dir, tag);
          if (state.exists && state.isHead) {
            api.log(`tag ${tag} 已指向当前提交，跳过`);
            return { skipped: 'tag 已存在' };
          }
          const args = state.exists
            ? ['tag', '-f', '-a', tag, '-m', message]
            : ['tag', '-a', tag, '-m', message];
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
          const tag = tagOf(String(innerCtx.pkg.version));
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
          const version = String(innerCtx.pkg.version);
          const tag = tagOf(version);
          const sourceOnly = resolved.content === 'source';
          const files = sourceOnly
            ? []
            : innerCtx.artifacts && innerCtx.artifacts.length
              ? innerCtx.artifacts
              : (await findArtifacts(innerCtx, version)).files;
          if (!sourceOnly && !files.length) throw new Error(`没有可上传的产物（${artifactsDir(innerCtx)}）`);
          if (sourceOnly) api.log('只发源码：不上传附件，源码由 GitHub 自动附带');

          const payload = {
            name: tag,
            body: notesOf(version),
            draft: false,
            prerelease: resolved.prerelease === true,
          };

          const lookup = await client.request(
            `/repos/${gh.owner}/${gh.repo}/releases/tags/${encodeURIComponent(tag)}`,
          );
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
              await client.request(`/repos/${gh.owner}/${gh.repo}/releases/assets/${asset.id}`, {
                method: 'DELETE',
              });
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
          api.progress(100, sourceOnly ? '源码 Release 就绪' : 'Release 就绪');
          api.link(release.html_url, '查看 Release');
        },
      },
    ];

    // 只发源码时跳过 typecheck / build / package 三步
    return resolved.content === 'source' ? steps.filter((step) => !step.packaging) : steps;
  },

  summary() {
    return 'Release 已发布';
  },
};

export default target;
