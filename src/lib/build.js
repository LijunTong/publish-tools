import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { createZip } from './zip.js';
import { conditionHolds, defaultVars, expandPlaceholders, resolveArtifactCandidates } from './languages.js';

/**
 * 打包与发布的分界线：打包产物 + manifest 落在这里，发布平台只读 manifest。
 * 任何语言、任何平台都走这一份，平台适配器里不再出现打包命令。
 */

export function buildDirFor(runId) {
  return path.join(DATA_DIR, 'build', String(runId));
}

export function manifestFileFor(runId) {
  return path.join(buildDirFor(runId), 'manifest.json');
}

/** 读不到或坏了都当没有产物 */
export async function readManifest(runId) {
  try {
    const text = await readFile(manifestFileFor(runId), 'utf8');
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export async function writeManifest(runId, manifest) {
  const file = manifestFileFor(runId);
  await mkdir(path.dirname(file), { recursive: true });
  const data = { at: new Date().toISOString(), ...manifest };
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return file;
}

export async function removeManifest(runId) {
  const file = manifestFileFor(runId);
  try {
    await rm(file, { force: true });
  } catch {
    /* 没有就算了 */
  }
}

/** 只留真实存在的文件，去重 */
export function existingFiles(files) {
  const out = [];
  for (const file of files || []) {
    if (!file || out.includes(file)) continue;
    try {
      if (statSync(file).isFile()) out.push(file);
    } catch {
      /* 不存在就跳过 */
    }
  }
  return out;
}

/** 命令行的占位符变量（打包与发布共用一套） */
export function varsFor(ctx, outDir) {
  return defaultVars(ctx, { out: outDir });
}

/**
 * 跑一条打包命令：条件不满足时返回 skipped，由调用方记成「跳过」。
 * 命令本身用 api.runLine（整行 shell），所以 `&&`、管道都能用。
 */
export async function runCommandStep(entry, ctx, outDir) {
  const run = typeof entry === 'string' ? entry : entry?.run;
  if (!run) return { skipped: '命令是空的' };
  const when = typeof entry === 'string' ? null : entry.when;
  const ok = await conditionHolds(when, ctx.dir, ctx.pkg);
  if (!ok) return { skipped: '条件不满足，跳过' };
  const line = expandPlaceholders(run, varsFor(ctx, outDir));
  return { line };
}

/** 产物收集：先按 glob 找，recipe 要求打 zip 就再压一个 */
export async function collectArtifacts(recipe, ctx, { outDir, log } = {}) {
  const vars = varsFor(ctx, outDir);
  const files = [];
  let zipPath = '';

  if (recipe?.archive) {
    const zipName = expandPlaceholders(recipe.archive.name || '{name}-{version}.zip', vars);
    const sourceDir = expandPlaceholders(recipe.archive.dir || '{out}', vars);
    zipPath = path.isAbsolute(zipName) ? zipName : path.join(outDir, zipName);
    log?.(`打包成 ${zipPath}`);
    const res = await createZip({
      zipPath,
      dir: sourceDir,
      // 压缩目录里可能含着 zip 自己（archive.dir 就是 {out} 时），顺手排除掉
      exclude: [...(recipe.archive.exclude || []), path.basename(zipPath)],
      onLine: (line) => log?.(line, 'out'),
    });
    if (res.code !== 0) throw new Error(`打 zip 失败（退出码 ${res.code}）`);
    files.push(zipPath);
  }

  if (recipe?.artifacts?.length) {
    const { files: found, dropped } = await resolveArtifactCandidates(recipe, ctx, vars);
    if (dropped.length) {
      const names = dropped.slice(0, 3).map((file) => path.basename(file)).join('、');
      log?.(
        `跳过 ${dropped.length} 个不是 ${vars.version || '当前'} 版本的旧产物：${names}${dropped.length > 3 ? ' 等' : ''}`,
        'warn',
      );
    }
    const zipKey = zipPath ? zipPath.toLowerCase() : '';
    for (const file of found) {
      // zip 自己不该被当成产物再列一遍
      if (zipKey && file.toLowerCase() === zipKey) continue;
      if (!files.includes(file)) files.push(file);
    }
  }

  return { files: existingFiles(files), zipPath, outDir };
}

/** 用户挑完产物后写回清单：`selected` 是这次真正要上传的几个文件 */
export async function updateManifestSelection(runId, files) {
  const manifest = await readManifest(runId);
  if (!manifest) return null;
  const next = { ...manifest, selected: Array.isArray(files) ? files : [] };
  await writeManifest(runId, next);
  return next;
}

