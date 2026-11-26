import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

async function makeDotnetProject() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'publish-tools-cs-'));
  await mkdir(path.join(dir, 'src', 'App'), { recursive: true });
  await writeFile(
    path.join(dir, 'src', 'App', 'App.csproj'),
    `<?xml version="1.0" encoding="utf-8"?>
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>WinExe</OutputType>
    <AssemblyName>TrayDemo</AssemblyName>
    <Version>1.4.2.0</Version>
    <FileVersion>1.4.2.0</FileVersion>
    <Description>托盘小程序</Description>
  </PropertyGroup>
</Project>
`,
    'utf8',
  );
  return dir;
}

test('.NET 项目：识别为 dotnet、读到版本、给出打包方式与 zip 归档', async () => {
  const { buildContext } = await import('../src/lib/context.js');
  const { getTarget } = await import('../src/targets/index.js');
  const dir = await makeDotnetProject();
  try {
    const ctx = await buildContext(dir);
    assert.equal(ctx.lang?.id, 'dotnet');
    assert.equal(ctx.version, '1.4.2.0', '要从 csproj 的 <Version> 读出来');
    assert.equal(ctx.name, 'TrayDemo', '名称取 AssemblyName');
    assert.equal(path.basename(ctx.projectFile), 'App.csproj');

    const release = getTarget('github-release');
    const fields = await release.fields(ctx);
    const recipe = fields.find((field) => field.key === 'recipe');
    assert.ok(recipe.options.some((option) => option.value === 'portable'), '应该有 dotnet publish 打包方式');
    assert.equal(recipe.default, 'portable', '默认选便携版 zip');

    const steps = await release.steps(ctx, { recipe: 'portable' });
    const keys = steps.map((step) => step.key);
    assert.deepEqual(keys.slice(0, 3), [
      'github-release/preflight',
      'github-release/cmd-1',
      'github-release/archive',
    ]);
    assert.ok(keys.includes('github-release/release'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('.NET 项目：改版本只动 csproj 里的数字，不动别的字段', async () => {
  const { buildContext } = await import('../src/lib/context.js');
  const { readFile } = await import('node:fs/promises');
  const { writeVersion, bumpVersionString } = await import('../src/lib/languages.js');
  const dir = await makeDotnetProject();
  try {
    const ctx = await buildContext(dir);
    const bumped = bumpVersionString(ctx.version, 'minor');
    assert.equal(bumped.ok, true);
    assert.equal(bumped.version, '1.5.0.0', '四段版本号升第 3 段');
    const res = await writeVersion(ctx.dir, ctx.lang.profile, bumped.version);
    assert.equal(res.ok, true);
    const text = await readFile(ctx.projectFile, 'utf8');
    assert.equal(text.includes('<Version>1.5.0.0</Version>'), true);
    assert.equal(text.includes('<FileVersion>1.4.2.0</FileVersion>'), true, 'FileVersion 不该被改');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('陌生目录：没有语言命中但含 .git 时仍列出（只发源码也能用）', async () => {
  const { scanRoot } = await import('../src/lib/projects.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'publish-tools-unknown-'));
  try {
    await mkdir(path.join(dir, 'mystery'), { recursive: true });
    await mkdir(path.join(dir, 'mystery', '.git'), { recursive: true });
    const res = await scanRoot(dir, 1);
    const entry = res.projects.find((item) => item.name === 'mystery');
    assert.ok(entry, '含 .git 的目录要列出来');
    assert.equal(entry.langId, '', '没命中语言时 langId 是空字符串');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
