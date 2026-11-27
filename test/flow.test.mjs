// 依赖与顺序：needs 自动排序、auto 目标不占卡片、前置失败时下游整组跳过
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

test('orderTargets：打包永远第一，推代码跟在它的下游前面', async () => {
  const { orderTargets, withDeps } = await import('../src/targets/index.js');

  // 默认顺序：打包 → 推代码 → Release
  assert.deepEqual(orderTargets(['build', 'github-release']), ['build', 'push', 'github-release']);
  // 只勾市场：推代码也会自动带上
  assert.deepEqual(orderTargets(['market']), ['push', 'market']);
  // 用户拖过的顺序只改同层：Release 排到市场前面
  assert.deepEqual(orderTargets(['build', 'market', 'github-release'], ['github-release', 'market']), [
    'build',
    'push',
    'github-release',
    'market',
  ]);
  // 拖动不能把打包挤下去
  assert.equal(orderTargets(['build', 'npm'], ['npm', 'build'])[0], 'build');

  const dep = withDeps(['github-release']);
  assert.deepEqual([...dep.ids].sort(), ['github-release', 'push']);
  assert.deepEqual(dep.added, ['push']);
  assert.deepEqual(withDeps(['npm']).added, []);
});

test('推代码失败时，依赖它的 Release 整组标为跳过并写明原因', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pt-flow-'));
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'pt-flow-data-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  try {
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'flow-demo', version: '1.0.0' }, null, 2));
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'index.js'), 'export const ok = true;\n');
    await writeFile(path.join(dir, '.gitignore'), 'node_modules/\n');
    git('init', '-q');
    git('config', 'user.email', 'demo@example.com');
    git('config', 'user.name', 'demo');
    git('add', '-A');
    git('commit', '-qm', 'init');
    // 指向一个不存在的 GitHub remote：push 会很快失败，不用等网络超时
    git('remote', 'add', 'origin', 'https://127.0.0.1:1/demo.git');

    process.env.PUBLISH_TOOLS_DATA = dataDir;
    const { createRun, getRunSnapshot } = await import('../src/lib/runner.js');
    const run = await createRun({ dir, targets: ['github-release'], bump: 'none', options: {} });

    let snapshot = await getRunSnapshot(run.id);
    for (let i = 0; i < 120 && snapshot && !['done', 'failed', 'cancelled'].includes(snapshot.status); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      snapshot = await getRunSnapshot(run.id);
    }

    const pushSteps = snapshot.steps.filter((step) => step.targetId === 'push');
    const releaseSteps = snapshot.steps.filter((step) => step.targetId === 'github-release');
    assert.equal(snapshot.status, 'failed', '推不上去，整体算失败');
    assert.ok(pushSteps.some((step) => step.status === 'failed'), '推代码那组应该有失败步骤');
    assert.ok(releaseSteps.length > 0, 'Release 组应该有时间线');
    assert.ok(
      releaseSteps.every((step) => step.status === 'skipped'),
      `Release 组应全部跳过，实际：${releaseSteps.map((step) => `${step.key}:${step.status}`).join(',')}`,
    );
    assert.match(releaseSteps[0].note || '', /前置的/, '要写明是前置没成功');
    assert.equal(releaseSteps[0].skipKind, 'dep', '因前置失败而跳过要标成 dep，续跑时才会重跑');
    assert.match(snapshot.error || '', /remote|没跑/, '整个运行要写清楚卡在哪');
  } finally {
    delete process.env.PUBLISH_TOOLS_DATA;
    await rm(dir, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
});
