import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { humanDuration } from '../lib/proc.js';
import { buildDirFor, collectArtifacts, existingFiles, readManifest, runCommandStep, writeManifest } from '../lib/build.js';
import { defaultVars, expandPlaceholders, resolveRecipe, resolveRecipeArtifacts, resolveRecipes, scriptRecipe } from '../lib/languages.js';
import { withDefaults } from './shared.js';

/**
 * 打包目标：跟语言无关，只认「语言档案里的 recipe」。
 *
 * 它只干一件事——把项目变成文件，写进 `.data/build/<runId>/manifest.json`；
 * 之后哪个平台要发、发几次、什么时候发，都只读这份 manifest，不再碰打包命令。
 */

function appName(ctx) {
  return ctx.pkg?.productName || ctx.pkg?.name || ctx.name;
}

function recipeLabel(recipe) {
  return recipe?.label || recipe?.id || '打包';
}

/** 项目自己的脚本排在最前（默认就选它），后面才是语言档案里的打包方式 */
async function pickRecipes(ctx) {
  const own = scriptRecipe(ctx.script, ctx);
  const fromProfile = await resolveRecipes(ctx.lang?.profile, ctx);
  return own ? [own, ...fromProfile] : fromProfile;
}

function hasOwnScript(ctx) {
  return Boolean(ctx.script && (ctx.script.commands?.length || ctx.script.artifacts?.length || ctx.script.archive));
}

export default {
  id: 'build',
  title: '打包',
  blurb: '跑这个项目语言档案里的打包命令，产物放进平台目录，所有发布平台共用。',
  requires: [],

  detect(ctx) {
    const profile = ctx.lang?.profile;
    const own = hasOwnScript(ctx);
    if (!profile && !own) {
      return { ok: false, reason: '没有匹配到语言档案，也不知道怎么打包：点这张卡右上角的「编辑脚本」给这个项目写一条命令' };
    }
    if (!own && !profile.recipes?.length) {
      return {
        ok: false,
        reason: `「${profile.title}」档案还没有打包方式：去右上角「语言」里加一条，或者点「编辑脚本」给这个项目单独写`,
      };
    }
    return { ok: true, partial: !profile };
  },

  async fields(ctx) {
    const recipes = await pickRecipes(ctx);
    const first = recipes[0];
    return [
      {
        key: 'recipe',
        label: '打包方式',
        type: 'select',
        default: first?.id || '',
        // 一个都没有时也给个占位项，免得界面出现空下拉
        options: recipes.length
          ? recipes.map((recipe) => ({ value: recipe.id, label: recipeLabel(recipe) }))
          : [{ value: '', label: '（没有可用的打包方式）' }],
        hint: '命令来自语言档案；这个项目自己的脚本排在最前面，用卡片右上角「编辑脚本」改',
      },
      {
        key: 'ask',
        label: '打包完先让我挑要上传的文件',
        type: 'switch',
        default: true,
        hint: '打包出来的文件不一定都要传；关掉就全传',
      },
    ];
  },

  async inspect(ctx, options) {
    const items = [];
    const push = (level, title, detail) => items.push({ level, title, ...(detail ? { detail } : {}) });
    const profile = ctx.lang?.profile;
    const recipes = await pickRecipes(ctx);
    const resolved = withDefaults(await this.fields(ctx), options);
    const recipe = recipes.find((item) => item.id === resolved.recipe) || recipes[0] || null;

    if (recipe) {
      // 只有真的用档案里的打包方式时才提档案，免得「用自己的脚本」旁边又挂一句「按 .NET 档案打包」
      if (!recipe.project && profile) push('ok', `按「${profile.title}」档案打包`);
    } else if (!profile && !hasOwnScript(ctx)) {
      push('block', '没有匹配到语言档案', '去右上角「语言」里加一条识别规则，或者自己写脚本');
    }

    if (!recipes.length) push('block', '没有任何打包方式', '去「语言」里加一条，或者点「编辑脚本」自己写');

    if (recipe) {
      push(
        'ok',
        recipe.project ? '用这个项目自己的打包脚本' : `打包方式：${recipeLabel(recipe)}`,
        `${(recipe.commands || []).length} 条命令${recipe.project ? '，想改就点右上角「改脚本」' : ''}`,
      );
      const version = String(ctx.version || '');
      push(
        version ? 'ok' : 'warn',
        version ? `版本 ${version}` : '没读到版本号',
        version ? '' : '产物名里的 {version} 会是空的，去「语言」里检查版本文件',
      );
      const vars = defaultVars(ctx, { out: buildDirFor('(运行 id)') });
      if (recipe.archive) {
        push('ok', `打包成 ${expandPlaceholders(recipe.archive.name || '{name}-{version}.zip', vars)}`, '压缩后再交给发布平台');
      }
      if (recipe.artifacts?.length) {
        const found = await resolveRecipeArtifacts(recipe, ctx, defaultVars(ctx, { out: buildDirFor('latest') })).catch(() => []);
        push(
          found.length ? 'ok' : 'warn',
          found.length ? `产物已经有 ${found.length} 个` : '产物还没生成',
          found.length ? '' : '点开始发布时会先跑打包命令',
        );
      }
      if (!recipe.artifacts?.length && !recipe.archive) {
        push('warn', '这个打包方式没声明产物', '发布平台会拿不到文件；只发源码可以忽略');
      }
    }

    return { items, ready: !items.some((item) => item.level === 'block'), options: resolved };
  },

  async steps(ctx, options) {
    const recipes = await pickRecipes(ctx);
    const resolved = withDefaults(await this.fields(ctx), options);
    const recipe = recipes.find((item) => item.id === resolved.recipe) || recipes[0] || null;
    // 正常情况走不到这里：detect 已经把没有打包方式的项目拦下了
    if (!recipe) return [];

    const commands = (recipe.commands || []).filter((entry) => (typeof entry === 'string' ? entry : entry?.run));
    const steps = [
      {
        key: 'build/preflight',
        title: '准备打包目录',
        async run(innerCtx, api) {
          const version = String(innerCtx.version || '');
          if (!version) api.log('没读到版本号：{version} 会是空的，产物名可能不对', 'warn');
          api.log(`打包方式：${recipeLabel(recipe)}（${commands.length} 条命令）`);
          api.log(`产物目录：${api.outDir}`);
          api.undo({ kind: 'build-dir', dir: api.outDir });
          // 打包命令常常要求输出目录已经存在（npm pack 就是这样）
          await mkdir(api.outDir, { recursive: true });
          api.progress(100, '目录已就绪');
        },
      },
    ];

    commands.forEach((entry, index) => {
      steps.push({
        key: `build/cmd-${index + 1}`,
        title: commandTitle(entry),
        async run(innerCtx, api) {
          const prepared = await runCommandStep(entry, innerCtx, api.outDir);
          if (prepared.skipped) return { skipped: prepared.skipped };
          api.log(`$ ${prepared.line}`);
          const started = Date.now();
          const res = await api.runLine(prepared.line, { timeoutMs: 3600000 });
          if (res.code !== 0) throw new Error(`命令失败（退出码 ${res.code | 0}）：${prepared.line}`);
          api.log(`用时 ${humanDuration(Date.now() - started)}`);
        },
      });
    });

    steps.push({
      key: 'build/collect',
      title: '收集产物',
      async run(innerCtx, api) {
        const version = String(innerCtx.version || '');
        const { files, zipPath } = await collectArtifacts(recipe, innerCtx, {
          outDir: api.outDir,
          log: (line, level) => api.log(line, level),
        });
        const manifest = {
          runId: String(innerCtx.runId || ''),
          dir: innerCtx.dir,
          name: appName(innerCtx),
          version,
          recipeId: recipe.id,
          recipeLabel: recipeLabel(recipe),
          outDir: api.outDir,
          files,
          zip: zipPath,
          artifactCount: files.length,
          at: new Date().toISOString(),
        };
        const file = await writeManifest(innerCtx.runId, manifest);
        innerCtx.artifacts = files;

        if (!files.length) {
          api.log('没有收集到产物：发布平台会按「只发源码」处理', 'warn');
          api.progress(100, '没有产物');
          return;
        }
        for (const item of files) api.log(`产物：${path.relative(innerCtx.dir, item) || item}`);
        api.log(`清单：${file}`);

        // 后面还有发布平台、用户也没关掉这个开关 → 停下来让他挑，选完再继续
        const willPublish = (innerCtx.targetIds || []).some((id) => id !== 'build');
        if (willPublish && api.options?.ask !== false) {
          api.log('等你挑一下要上传的文件，选完点「继续发布」');
          api.wait({ kind: 'artifacts', files, outDir: api.outDir });
          api.progress(100, `等你挑产物（${files.length} 个）`);
          return;
        }
        api.progress(100, `${files.length} 个文件`);
      },
    });

    return steps;
  },

  /** 回滚：打包只落在平台自己的目录里，删掉就行，不碰用户项目。 */
  rollback({ records = [] }) {
    const auto = [];
    for (const record of records) {
      if (record.kind !== 'build-dir') continue;
      auto.push({
        label: '删掉这次的打包产物目录',
        run: async () => {
          await rm(record.dir, { recursive: true, force: true });
        },
      });
    }
    return {
      canAuto: auto.length > 0,
      auto,
      manual: [],
      note: auto.length ? '产物在平台目录里，删掉不影响项目本身。' : '这次没有需要清理的产物。',
    };
  },
};

/** 命令标题：第一行，去掉明显的占位符噪音，太长就截断 */
function commandTitle(entry) {
  const run = typeof entry === 'string' ? entry : entry?.run || '';
  const head = String(run).split('\n')[0].trim();
  const text = head.length > 26 ? `${head.slice(0, 26)}…` : head;
  return text || '执行命令';
}

// 供别处复用：读已有产物（发布平台判断「这次要不要传附件」时用）
export async function readBuildManifest(runId) {
  const manifest = await readManifest(runId);
  if (!manifest) return null;
  return { ...manifest, files: existingFiles(manifest.files || []) };
}
