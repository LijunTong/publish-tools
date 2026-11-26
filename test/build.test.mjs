import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * manifest 是「打包」和「发布」之间唯一的接口。
 * 这里只测数据契约：写进去、读出来、过期的文件要滤掉。
 */

async function makeDataDir() {
  const root = await mkdtemp(path.join(tmpdir(), 'publish-tools-build-'));
  process.env.PUBLISH_TOOLS_DATA = root;
  return root;
}

test('manifest：写进去再读出来，字段保持原样', async () => {
  const root = await makeDataDir();
  try {
    const { writeManifest, readManifest, buildDirFor } = await import('../src/lib/build.js');
    const manifest = {
      runId: 'run1',
      dir: 'E:\\demo',
      name: 'demo',
      version: '1.2.3',
      recipeId: 'portable',
      recipeLabel: '便携版 zip',
      files: ['E:\\demo\\.data\\a.zip'],
      zip: 'E:\\demo\\.data\\a.zip',
      artifactCount: 1,
    };
    await writeManifest('run1', manifest);
    const back = await readManifest('run1');
    assert.equal(back.runId, 'run1');
    assert.equal(back.recipeLabel, '便携版 zip');
    assert.deepEqual(back.files, manifest.files);
    assert.ok(back.at, '写盘时补上时间戳');
    assert.equal(buildDirFor('run1'), path.join(root, 'build', 'run1'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('manifest：没有产物时读到 null，而不是抛错', async () => {
  const root = await makeDataDir();
  try {
    const { readManifest } = await import('../src/lib/build.js');
    assert.equal(await readManifest('nothing-here'), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('existingFiles：滤掉已经不存在的文件并去重', async () => {
  const root = await makeDataDir();
  try {
    const { existingFiles } = await import('../src/lib/build.js');
    const keep = path.join(root, 'keep.bin');
    await writeFile(keep, 'x');
    const files = existingFiles([keep, keep, path.join(root, 'gone.bin'), '']);
    assert.deepEqual(files, [keep]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('collectArtifacts：按产物 glob 收到文件，目录不存在就返回空', async () => {
  const root = await makeDataDir();
  const project = await mkdtemp(path.join(tmpdir(), 'publish-tools-artifacts-'));
  try {
    const { collectArtifacts } = await import('../src/lib/build.js');
    const ctx = { dir: project, name: 'demo', version: '1.0.0', pkg: null };
    const empty = await collectArtifacts({ id: 'r', artifacts: ['dist/**/*.zip'] }, ctx, {
      outDir: path.join(root, 'build', 'r1'),
    });
    assert.deepEqual(empty.files, []);

    await mkdir(path.join(project, 'dist'), { recursive: true });
    await writeFile(path.join(project, 'dist', 'demo.zip'), 'x');
    const found = await collectArtifacts({ id: 'r', artifacts: ['dist/*.zip'] }, ctx, {
      outDir: path.join(root, 'build', 'r2'),
    });
    assert.equal(found.files.length, 1);
    assert.equal(path.basename(found.files[0]), 'demo.zip');
    const manifestTxt = await readFile(path.join(project, 'dist', 'demo.zip'), 'utf8');
    assert.equal(manifestTxt, 'x');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});
