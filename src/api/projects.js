import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { buildContext } from '../lib/context.js';
import { buildDirFor } from '../lib/build.js';
import { applySettingsPatch, normalizeScript, readSettings } from '../lib/settings.js';
import { clearProjectCache, summarizeProject } from '../lib/projects.js';
import { conditionHolds, defaultVars, expandPlaceholders, inferArtifacts, resolveRecipe, resolveRecipes, resolveRecipeArtifacts, scriptRecipe } from '../lib/languages.js';
import { getState } from './state.js';
import { inspectProject } from './inspect.js';

/**
 * 「打开项目」相关的接口：列表只放用户自己挑进来的目录，不再扫描整棵目录树。
 * 每个项目还可以有自己的打包脚本（覆盖语言档案里的 recipe）。
 */

function requireDir(dir) {
  const value = String(dir || '').trim();
  if (!value) throw new Error('没有选择目录');
  const resolved = path.resolve(value);
  if (!existsSync(resolved)) throw new Error(`目录不存在：${resolved}`);
  if (!statSync(resolved).isDirectory()) throw new Error(`不是目录：${resolved}`);
  return resolved;
}

/** 打开一个项目：加进左侧列表。已经打开过就只刷新一遍。 */
export async function openProject(body = {}) {
  const dir = requireDir(body.dir);
  const settings = await readSettings();
  const known = settings.projects.some((item) => item.toLowerCase() === dir.toLowerCase());
  if (!known) {
    await applySettingsPatch({ addProject: dir });
    clearProjectCache();
  }
  const project = await summarizeProject(dir);
  const state = await getState();
  return { dir, project, state, already: known };
}

/** 从列表里拿掉（不会删磁盘上的东西；这个项目的自定义脚本也一起清掉） */
export async function closeProject(body = {}) {
  const dir = String(body.dir || '').trim();
  if (!dir) throw new Error('没有指定项目');
  const settings = await readSettings();
  const scripts = { ...settings.projectScripts };
  for (const key of Object.keys(scripts)) {
    if (key.toLowerCase() === path.resolve(dir).toLowerCase()) delete scripts[key];
  }
  await applySettingsPatch({ removeProject: dir, projectScripts: scripts });
  clearProjectCache();
  return { state: await getState() };
}

/** 保存这个项目自己的打包脚本；script 为空 = 删掉脚本，回到语言档案 */
export async function saveProjectScript(body = {}) {
  const dir = requireDir(body.dir);
  const clean = normalizeScript(body.script);
  const settings = await readSettings();
  const scripts = { ...settings.projectScripts };
  for (const key of Object.keys(scripts)) {
    if (key.toLowerCase() === dir.toLowerCase()) delete scripts[key];
  }
  if (clean) scripts[dir] = clean;
  // 保存脚本意味着这个项目要留在列表里
  await applySettingsPatch({ addProject: dir, projectScripts: scripts });
  clearProjectCache();
  const inspect = await inspectProject({ dir }).catch(() => null);
  return {
    ok: true,
    script: clean,
    state: await getState(),
    inspect,
  };
}

/**
 * 试算打包脚本：只展开命令、猜产物、看磁盘上已经有什么，绝不执行命令。
 * 前端在弹窗里边打字边调它，所以必须便宜（不跑子进程）。
 */
export async function previewProjectScript(body = {}) {
  const dir = requireDir(body.dir);
  const ctx = await buildContext(dir);
  const clean = normalizeScript(body.script);
  const out = buildDirFor('preview');
  const vars = defaultVars(ctx, { out });
  const recipe = clean ? scriptRecipe(clean, ctx) : null;

  const commands = [];
  for (const entry of recipe?.commands || []) {
    const raw = typeof entry === 'string' ? entry : entry?.run || '';
    if (!raw) continue;
    const ok = await conditionHolds(typeof entry === 'string' ? null : entry.when, ctx.dir, ctx.pkg);
    commands.push({
      raw,
      expanded: ok ? expandPlaceholders(raw, vars) : '',
      note: ok ? '' : '条件不满足，运行时会跳过',
    });
  }

  const inferred = clean?.artifacts?.length ? clean.artifacts : inferArtifacts(commands.map((item) => item.raw)).patterns;
  const probe = { artifacts: inferred, archive: null, commands: [] };
  const found = inferred.length ? await resolveRecipeArtifacts(probe, ctx, vars).catch(() => []) : [];
  const existing = found
    .map((file) => {
      try {
        return { path: file, size: statSync(file).size };
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  return {
    ok: true,
    dir: ctx.dir,
    out,
    vars,
    commands,
    inferred,
    existing,
    notes: inferArtifacts(commands.map((item) => item.raw)).notes,
  };
}

/**
 * 打开「编辑打包脚本」弹窗时取一次：现在的脚本（可能没有）+ 语言档案推荐的命令。
 * 推荐值用来预填，用户改的是项目自己的副本，不动物业档案。
 */
export async function readProjectScript(body = {}) {
  const dir = requireDir(body.dir);
  const ctx = await buildContext(dir);
  const recipes = await resolveRecipes(ctx.lang?.profile, ctx);
  const recipe =
    (body.recipeId && (await resolveRecipe(ctx.lang?.profile, ctx, body.recipeId))) || recipes[0] || null;
  return {
    ok: true,
    dir: ctx.dir,
    name: ctx.name,
    script: ctx.script || null,
    language: ctx.lang ? { id: ctx.lang.id, title: ctx.lang.title } : null,
    suggested: recipe
      ? {
          recipeId: recipe.id,
          label: recipe.label || recipe.id,
          commands: (recipe.commands || []).map((entry) => (typeof entry === 'string' ? entry : entry?.run || '')).filter(Boolean),
          artifacts: recipe.artifacts || [],
          archive: recipe.archive || null,
        }
      : null,
  };
}
