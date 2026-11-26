import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  resolveRecipeCommands,
  resolveRecipeArtifacts,
  conditionHolds,
  expandPlaceholders,
} from '../src/lib/languages.js';
import { runCommandLine } from '../src/lib/proc.js';
import { createZip } from '../src/lib/zip.js';

const tempDir = () => mkdtemp(path.join(tmpdir(), 'publish-tools-recipe-'));

test('打包命令里的占位符会被展开', async () => {
  const vars = { dir: 'D:\\p\\demo', project: 'demo', version: '1.2.3', name: 'Demo', out: 'D:\\t\\build\\run1' };
  const lines = await resolveRecipeCommands(
    { commands: ['dotnet publish "{project}.csproj" -o "{out}"', 'echo {version}'] },
    { dir: vars.dir },
    vars,
  );
  assert.equal(lines[0], 'dotnet publish "demo.csproj" -o "D:\\t\\build\\run1"');
  assert.equal(lines[1], 'echo 1.2.3');
  assert.equal(expandPlaceholders('{name}-{version}', vars), 'Demo-1.2.3');
});

test('when 条件：script / file / none', async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'x' } }));
    assert.equal(await conditionHolds({ script: 'build' }, dir, { scripts: { build: 'x' } }), true);
    assert.equal(await conditionHolds({ script: 'release' }, dir, { scripts: { build: 'x' } }), false);
    assert.equal(await conditionHolds({ file: 'package.json' }, dir, null), true);
    assert.equal(await conditionHolds({ file: 'Cargo.toml' }, dir, null), false);
    assert.equal(await conditionHolds(null, dir, null), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('真的跑一条打包命令，再用产物 glob 找到它并压成 zip', async () => {
  const dir = await tempDir();
  const out = path.join(dir, 'build-out');
  try {
    await mkdir(out, { recursive: true });
    const script = `require('fs').writeFileSync(${JSON.stringify(path.join(out, 'app.exe'))}, 'bin')`;
    const result = await runCommandLine(`node -e ${JSON.stringify(script)}`, { cwd: dir, timeoutMs: 30_000 });
    assert.equal(result.code, 0);

    const vars = { dir, name: 'demo', version: '1.0.0', project: 'demo', out };
    const found = await resolveRecipeArtifacts({ artifacts: ['{out}/*.exe'] }, { dir, out }, vars);
    assert.equal(found.length, 1);
    assert.ok(found[0].endsWith('app.exe'));

    const zipPath = path.join(dir, 'pkg-1.0.0.zip');
    const zip = await createZip({ zipPath, dir: out, timeoutMs: 60_000 });
    assert.equal(zip.code, 0, zip.stderr);
    assert.ok((await stat(zipPath)).size > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
