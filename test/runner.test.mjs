import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 测试数据写到临时目录，别碰真实 .data
const dataDir = await mkdtemp(path.join(tmpdir(), 'publish-tools-data-'));
process.env.PUBLISH_TOOLS_DATA = dataDir;

const { targets } = await import('../src/targets/index.js');
const runner = await import('../src/lib/runner.js');

// 一个只在测试里用的适配器：两条步骤，第二条可以按需失败
const fake = {
  id: 'fake',
  title: '测试目标',
  blurb: '只在自动化测试里出现',
  detect: () => ({ ok: true }),
  fields: () => [
    { key: 'mode', label: '模式', type: 'select', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
  ],
  inspect: async () => ({ items: [], ready: true, blocked: false }),
  steps: () => [
    {
      key: 'fake/one',
      title: '第一步',
      run: async (ctx, api) => {
        api.log('第一步开始');
        ctx.fakeState = { fromFirstStep: true };
        api.progress(50, '一半');
      },
    },
    {
      key: 'fake/two',
      title: '第二步',
      run: async (ctx, api) => {
        if (ctx.fakeState?.fail) throw new Error('第二步故意失败');
        api.log(`第一步留下了：${JSON.stringify(ctx.fakeState || null)}`);
        api.link('https://example.com/x', '示例链接');
      },
    },
  ],
};
targets.push(fake);

async function makeProject() {
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-tools-proj-'));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fake-app', version: '0.0.1', description: 'Fake.' }), 'utf8');
  return dir;
}

async function waitEnd(id, timeoutMs = 20000) {
  const started = Date.now();
  for (;;) {
    const run = await runner.getRunSnapshot(id);
    // settled 也要等：状态先变成 done，档案和历史可能还差一个写盘
    if (run && run.settled && run.status !== 'running' && run.status !== 'pending') return run;
    if (Date.now() - started > timeoutMs) throw new Error('等待运行结束超时');
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

test('跑通一次运行：步骤完成、日志、链接、存档与历史都写上', async () => {
  const dir = await makeProject();
  try {
    const created = await runner.createRun({ dir, version: '0.0.1', bump: 'none', targets: ['fake'], options: {} });
    const run = await waitEnd(created.id);

    assert.equal(run.status, 'done');
    assert.equal(run.steps.length, 2);
    assert.deepEqual(run.steps.map((s) => s.status), ['done', 'done']);
    assert.ok(run.steps[0].logs.some((line) => line.text.includes('第一步开始')));
    assert.ok(run.steps[1].logs.some((line) => line.text.includes('fromFirstStep')), '前一步塞进 ctx 的数据要能传下去');
    assert.equal(run.links.length, 1);
    assert.equal(run.percent, 100);

    const saved = JSON.parse(await readFile(path.join(dataDir, 'runs', `${run.id}.json`), 'utf8'));
    assert.equal(saved.status, 'done');
    const history = JSON.parse(await readFile(path.join(dataDir, 'history.json'), 'utf8'));
    assert.ok(history.some((item) => item.id === run.id), '成功运行要进历史');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('步骤失败：状态 failed、错误外露，续跑后能跑到 done', async () => {
  const dir = await makeProject();
  try {
    const created = await runner.createRun({ dir, version: '0.0.1', bump: 'none', targets: ['fake'], options: {} });
    const run0 = await runner.getRunSnapshot(created.id);
    assert.ok(run0);

    // 换成一条「第二步必失败」的步骤表，验证失败路径
    fake.steps = () => [
      { key: 'fake/one', title: '第一步', run: async (ctx, api) => { api.log('开跑'); } },
      { key: 'fake/two', title: '第二步', run: async () => { throw new Error('故意失败'); } },
    ];
    const created2 = await runner.createRun({ dir, version: '0.0.1', bump: 'none', targets: ['fake'], options: {} });
    const run = await waitEnd(created2.id);
    assert.equal(run.status, 'failed');
    assert.match(run.error, /故意失败/);
    assert.equal(run.steps[0].status, 'done');
    assert.equal(run.steps[1].status, 'failed');
    assert.match(run.steps[1].error, /故意失败/);

    // 修好之后从断点继续：只补没完成的那一步
    fake.steps = () => [
      { key: 'fake/one', title: '第一步', run: async () => { throw new Error('不应该再跑第一步'); } },
      { key: 'fake/two', title: '第二步', run: async (ctx, api) => { api.log('修好了'); } },
    ];
    const resumed = await runner.resumeRun(run.id);
    assert.equal(resumed.ok, true);
    const after = await waitEnd(run.id);
    assert.equal(after.status, 'done');
    assert.deepEqual(after.steps.map((s) => s.status), ['done', 'done']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('因别人失败被跳过的步骤，续跑时会重新跑（不能永远停在那里）', async () => {
  const dir = await makeProject();
  const created = await runner.createRun({ dir, version: '0.0.1', bump: 'none', targets: ['fake'], options: {} });
  try {
    let failSecond = true;
    fake.steps = () => [
      { key: 'fake/one', title: '第一步', run: async () => {} },
      {
        key: 'fake/two',
        title: '第二步',
        run: async () => {
          if (failSecond) throw new Error('故意失败');
        },
      },
      { key: 'fake/three', title: '第三步', run: async () => {} },
    ];
    const first = await waitEnd(created.id);
    assert.equal(first.status, 'failed');
    const three = first.steps.find((step) => step.key === 'fake/three');
    assert.equal(three.status, 'skipped');
    assert.equal(three.skipKind, 'dep');

    failSecond = false;
    await runner.resumeRun(created.id);
    const second = await waitEnd(created.id);
    assert.equal(second.status, 'done', '修好后续跑要能真的做完');
    const threeAfter = second.steps.find((step) => step.key === 'fake/three');
    assert.equal(threeAfter.status, 'done', '被跳过的那步要重新跑，不能沿用上次的 skipped');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('未知目标与空目标直接报错', async () => {
  const dir = await makeProject();
  try {
    await assert.rejects(() => runner.createRun({ dir, targets: ['nope'] }), /未知的发布目标/);
    await assert.rejects(() => runner.createRun({ dir, targets: [] }), /至少选一个发布目标/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('打包完后暂停等用户挑产物：选完再继续，没在等时给明确报错', async () => {
  const dir = await makeProject();
  try {
    const files = [path.join(dir, 'a.tgz'), path.join(dir, 'b.tgz')];
    for (const file of files) await writeFile(file, 'x', 'utf8');
    let picked = null;
    fake.steps = () => [
      {
        key: 'fake/pause',
        title: '先停一下',
        run: async (ctx, api) => {
          api.log('等你挑文件');
          api.wait({ kind: 'artifacts', files });
        },
      },
      {
        key: 'fake/after',
        title: '接着发',
        run: async (ctx, api) => {
          picked = ctx.wanted;
          api.log('继续跑');
        },
      },
    ];
    const created = await runner.createRun({ dir, version: '0.0.1', bump: 'none', targets: ['fake'], options: {} });
    const paused = await waitEnd(created.id);
    assert.equal(paused.status, 'waiting');
    assert.equal(paused.waiting.kind, 'artifacts');
    assert.equal(paused.waiting.files.length, 2);
    assert.deepEqual(paused.choices, {});

    // 清单外的路径要被过滤掉
    const res = await runner.setRunChoice(created.id, { artifacts: [files[0], 'C:\\nope\\x.tgz'] });
    assert.equal(res.ok, true);
    assert.deepEqual(res.artifacts, [files[0]]);
    const after = await waitEnd(created.id);
    assert.equal(after.status, 'done');
    assert.deepEqual(after.choices.artifacts, [files[0]]);

    // 已经跑完的运行没有在等选择：返回 ok:false，不抛异常
    const late = await runner.setRunChoice(created.id, { artifacts: [] });
    assert.equal(late.ok, false);
    assert.match(late.error, /没有等你做选择/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
