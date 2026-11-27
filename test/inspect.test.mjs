import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** 造一个 .NET 小项目（版本号写在 csproj 里，能算出补丁/次版本/主版本） */
async function makeDotnet() {
  const dir = await mkdtemp(path.join(tmpdir(), 'inspect-'));
  await mkdir(path.join(dir, 'src', 'App'), { recursive: true });
  await writeFile(
    path.join(dir, 'src', 'App', 'App.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <AssemblyName>Demo</AssemblyName>\n    <Version>1.2.3</Version>\n    <Description>示例</Description>\n  </PropertyGroup>\n</Project>\n`,
    'utf8',
  );
  return dir;
}

test('选了版本号档位，卡片按新版本预览', async () => {
  const { inspectProject } = await import('../src/api/inspect.js');
  const dir = await makeDotnet();
  try {
    const none = await inspectProject({ dir, bump: 'none', options: {} });
    assert.equal(none.preview.version, '1.2.3', '不改版本时预览就是当前版本');

    const patch = await inspectProject({ dir, bump: 'patch', options: {} });
    assert.equal(patch.preview.bump, 'patch');
    assert.equal(patch.preview.version, '1.2.4', '补丁档位预览 1.2.4');

    const minor = await inspectProject({ dir, bump: 'minor', options: {} });
    assert.equal(minor.preview.version, '1.3.0');

    // 打包卡的检查项里写着这次要发的版本，用户能提前看到
    const build = patch.targets.find((card) => card.id === 'build');
    const versionItems = (build?.items || []).map((item) => item.title).filter((title) => /版本/.test(title));
    assert.ok(versionItems.some((title) => title.includes('1.2.4')), `打包卡要写新版本，实际：${versionItems.join(' / ')}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('版本号只有一个档位时（没有可升的版本）预览回到当前版本', async () => {
  const { inspectProject } = await import('../src/api/inspect.js');
  const dir = await makeDotnet();
  try {
    const info = await inspectProject({ dir, bump: 'major', options: {} });
    assert.equal(info.preview.bump, 'major');
    assert.equal(info.preview.version, '2.0.0');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
