import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 回滚用的数据目录要指到临时目录，别动真实的 .data/
const DATA = await mkdtemp(path.join(tmpdir(), 'publish-tools-rb-'));
process.env.PUBLISH_TOOLS_DATA = DATA;

const { default: githubRelease } = await import('../src/targets/github-release.js');
const { default: pushTarget } = await import('../src/targets/push.js');
const { default: npmTarget } = await import('../src/targets/npm.js');
const { default: marketTarget } = await import('../src/targets/market.js');
const { default: buildTarget } = await import('../src/targets/build.js');
const { versionRollbackSpec } = await import('../src/lib/rollback.js');
const { planRollback, rollbackRun } = await import('../src/lib/runner.js');
const { RUNS_DIR } = await import('../src/lib/paths.js');

const ctx = { git: { github: { owner: 'LijunTong', repo: 'Something' } }, dir: 'E:\\demo', lang: null };

test.after(async () => {
  await rm(DATA, { recursive: true, force: true });
});

test('GitHub Release：只自动删自己建的那个 Release', () => {
  const spec = githubRelease.rollback({
    ctx,
    records: [{ kind: 'release', owner: 'LijunTong', repo: 'Something', id: 12, tag: 'v1.0.5', created: true }],
  });
  assert.equal(spec.canAuto, true);
  assert.equal(spec.auto.length, 1);
  assert.match(spec.auto[0].label, /Release v1\.0\.5/);
  assert.equal(spec.manual.length, 0);
});

test('推代码：远端 tag / 本地 tag 自动删，分支推送只给命令', () => {
  const spec = pushTarget.rollback({
    ctx,
    records: [
      { kind: 'remote-tag', tag: 'v1.0.5' },
      { kind: 'tag', tag: 'v1.0.5' },
      { kind: 'branch-push', branch: 'master', from: 'abcdef0123456789' },
    ],
  });
  assert.equal(spec.canAuto, true);
  assert.equal(spec.auto.length, 2);
  assert.equal(spec.manual.length, 1);
  assert.match(spec.manual[0], /git push origin abcdef0:master --force/);
});

test('npm：只能手动 unpublish，不自动执行', () => {
  const spec = npmTarget.rollback({ records: [{ kind: 'npm-publish', name: 'demo', version: '1.0.1' }] });
  assert.equal(spec.canAuto, false);
  assert.equal(spec.auto.length, 0);
  assert.ok(spec.manual.some((line) => line.includes('npm unpublish demo@1.0.1')));
});

test('插件市场：有 PR 编号就自动关，没有就只给地址', () => {
  const withNumber = marketTarget.rollback({ records: [{ kind: 'pr', number: 33, url: 'https://x/33', branch: 'plugin/demo', fork: 'me/awesome' }] });
  assert.equal(withNumber.canAuto, true);
  assert.equal(withNumber.auto.length, 1);
  assert.ok(withNumber.manual.some((line) => line.includes('--delete plugin/demo')));

  const noNumber = marketTarget.rollback({ records: [{ kind: 'pr', number: 0, url: 'https://x/pr' }] });
  assert.equal(noNumber.canAuto, false);
  assert.ok(noNumber.manual[0].includes('https://x/pr'));
});

test('打包：删掉平台目录里的产物', async () => {
  const dir = path.join(DATA, 'build-out');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'a.txt'), 'x');
  const spec = buildTarget.rollback({ records: [{ kind: 'build-dir', dir }] });
  assert.equal(spec.canAuto, true);
  await spec.auto[0].run({});
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(dir), false);
});

test('版本号：把文件改回去（这里只验证计划），没记录时不假装能回滚', () => {
  const spec = versionRollbackSpec(
    { git: { isRepo: true, head: 'aaa', dirty: false }, lang: null, dir: 'E:\\demo' },
    [{ kind: 'version-file', file: 'E:\\demo\\package.json', previous: '1.0.0', next: '1.0.1', commit: 'aaa', prevHead: 'bbb' }],
  );
  assert.equal(spec.canAuto, true);
  assert.match(spec.auto[0].label, /1\.0\.1.*1\.0\.0/);

  const empty = versionRollbackSpec({ git: null, lang: null }, []);
  assert.equal(empty.canAuto, false);
});

test('运行器：按记录回滚，回滚结果写进运行档案', async () => {
  const project = path.join(DATA, 'proj');
  const outDir = path.join(DATA, 'out');
  await mkdir(project, { recursive: true });
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, 'keep.txt'), 'x');

  const id = 'rollbacktest00000001';
  await mkdir(RUNS_DIR, { recursive: true });
  await writeFile(
    path.join(RUNS_DIR, `${id}.json`),
    JSON.stringify({
      id,
      dir: project,
      name: 'proj',
      version: '1.0.0',
      bump: 'none',
      targetIds: ['build'],
      status: 'failed',
      error: '测试用',
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      links: [],
      steps: [],
      ctxState: {},
      percent: 0,
      undo: { build: [{ kind: 'build-dir', dir: outDir }] },
      rollbacks: {},
    }),
    'utf8',
  );

  const plan = await planRollback(id);
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].id, 'build');
  assert.equal(plan.items[0].canAuto, true);

  const run = await rollbackRun(id, ['build']);
  assert.equal(run.rollbacks.build.status, 'done');
  assert.equal(run.rollbacks.build.items[0].status, 'done');

  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(outDir), false);
});
