import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { targets, detectAll, resolveFields, resolveSteps } from '../src/targets/index.js';
import { buildContext } from '../src/lib/context.js';

async function makeProject(pkg) {
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-tools-target-'));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');
  return dir;
}

test('每个适配器都实现了契约里的字段', () => {
  assert.ok(targets.length >= 3, '至少注册 3 个平台');
  const ids = new Set();
  for (const target of targets) {
    assert.equal(typeof target.id, 'string');
    assert.ok(target.id, 'id 不能为空');
    assert.ok(!ids.has(target.id), `id 重复：${target.id}`);
    ids.add(target.id);
    assert.equal(typeof target.title, 'string');
    assert.equal(typeof target.blurb, 'string');
    assert.equal(typeof target.detect, 'function');
    assert.equal(typeof target.fields, 'function');
    assert.equal(typeof target.inspect, 'function');
    assert.equal(typeof target.steps, 'function');
  }
});

test('字段声明完整：key/label/type 齐全，select 有 options，text 默认是字符串', async () => {
  const dir = await makeProject({
    name: 'demo-plugin',
    version: '1.2.3',
    description: 'List things in the DSH sidebar.',
    keywords: ['dsh-plugin', 'git'],
  });
  try {
    const ctx = await buildContext(dir);
    for (const target of targets.filter((item) => item.detect(ctx).ok === true)) {
      const fields = await resolveFields(target, ctx);
      const keys = new Set();
      for (const field of fields) {
        assert.equal(typeof field.key, 'string', `${target.id} 字段缺 key`);
        assert.ok(!keys.has(field.key), `${target.id} 字段 key 重复：${field.key}`);
        keys.add(field.key);
        assert.equal(typeof field.label, 'string', `${target.id}/${field.key} 缺 label`);
        assert.ok(
          ['select', 'text', 'textarea', 'url', 'switch'].includes(field.type),
          `${target.id}/${field.key} type 不认识：${field.type}`,
        );
        if (field.type === 'select') {
          assert.ok(Array.isArray(field.options) && field.options.length, `${target.id}/${field.key} 缺 options`);
          for (const option of field.options) {
            assert.equal(typeof option.value, 'string');
            assert.equal(typeof option.label, 'string');
          }
          assert.ok(
            field.options.some((option) => option.value === field.default),
            `${target.id}/${field.key} 的默认值 ${field.default} 不在 options 里`,
          );
        }
        if (field.type === 'text' || field.type === 'url' || field.type === 'textarea') {
          assert.equal(typeof field.default, 'string', `${target.id}/${field.key} 默认值应为字符串`);
        }
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('步骤 key 全局唯一且带标题', async () => {
  const dir = await makeProject({ name: 'demo-plugin', version: '1.0.0', description: 'Demo plugin.' });
  try {
    const ctx = await buildContext(dir);
    const keys = new Set();
    for (const target of targets.filter((item) => item.detect(ctx).ok === true)) {
      const steps = await resolveSteps(target, ctx, {});
      assert.ok(steps.length >= 2, `${target.id} 至少要有 preflight + 动手两步`);
      for (const step of steps) {
        assert.equal(typeof step.key, 'string');
        assert.equal(typeof step.title, 'string');
        assert.equal(typeof step.run, 'function', `${target.id}/${step.key} 缺 run`);
        assert.ok(!keys.has(step.key), `步骤 key 重复：${step.key}`);
        keys.add(step.key);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('detectAll 对没有 dsh.bundle.patch 的项目不会挑中市场', async () => {
  const dir = await makeProject({ name: 'plain-app', version: '1.0.0', description: 'Plain app.' });
  try {
    const ctx = await buildContext(dir);
    const result = detectAll(ctx);
    const market = result.find((item) => item.id === 'market');
    const npm = result.find((item) => item.id === 'npm');
    assert.equal(market.ok, false);
    assert.equal(npm.ok, true, '有 package.json 就能发 npm');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('打包：按语言档案的打包方式出步骤，产物交给发布平台', async () => {
  const { getTarget } = await import('../src/targets/index.js');
  const build = getTarget('build');
  const dir = await makeProject({ name: 'desk-app', version: '2.0.0', description: 'Desk app.', build: { appId: 'com.demo.desk' } });
  try {
    const ctx = await buildContext(dir);
    assert.equal(ctx.lang?.id, 'node');
    assert.equal(build.detect(ctx).ok, true);
    const fields = await build.fields(ctx);
    const recipe = fields.find((field) => field.key === 'recipe');
    assert.ok(recipe.options.some((option) => option.value === 'electron'), 'node 项目要有 electron 打包方式');
    const ask = fields.find((field) => field.key === 'ask');
    assert.ok(ask, '打包卡要有「先让我挑要上传的文件」开关');
    assert.equal(ask.type, 'switch');
    assert.equal(ask.default, true);
    const keys = (await build.steps(ctx, { recipe: 'electron' })).map((step) => step.key);
    assert.equal(keys[0], 'build/preflight');
    assert.ok(keys.includes('build/cmd-1'), '每条命令一步');
    assert.equal(keys[keys.length - 1], 'build/collect', '最后一步写 manifest');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('打包：认不出语言时给出去改档案的提示', async () => {
  const { getTarget } = await import('../src/targets/index.js');
  const build = getTarget('build');
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-tools-unknown-'));
  try {
    const ctx = await buildContext(dir);
    assert.equal(ctx.lang, null);
    const detect = build.detect(ctx);
    assert.equal(detect.ok, false);
    assert.match(detect.reason, /没有匹配到语言档案/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('GitHub Release：只管建 Release，推代码与打包都不在它这里', async () => {
  const { getTarget } = await import('../src/targets/index.js');
  const release = getTarget('github-release');
  const dir = await makeProject({ name: 'plain-app', version: '1.2.0', description: 'Plain app.' });
  try {
    const ctx = await buildContext(dir);
    // 临时目录不是 git 仓库：detect 拦下的是「没有仓库」
    const detect = release.detect(ctx);
    assert.equal(detect.ok, false);
    assert.match(detect.reason, /不是一个 git 仓库/);

    const fields = await release.fields(ctx);
    assert.deepEqual(fields.map((field) => field.key), ['title', 'notes', 'prerelease']);
    const title = fields.find((field) => field.key === 'title');
    assert.equal(title.type, 'text');
    assert.match(title.default, / v?\d+\.\d+\.\d+$/);

    const keys = (await release.steps(ctx, {})).map((step) => step.key);
    assert.deepEqual(keys, ['github-release/preflight', 'github-release/release']);

    // 依赖声明成数据：Release 需要先推代码，界面不出现这个开关
    const { needsOf, orderTargets } = await import('../src/targets/index.js');
    assert.deepEqual(needsOf('github-release').map((need) => need.target), ['push']);
    assert.deepEqual(orderTargets(['build', 'github-release']), ['build', 'push', 'github-release']);
    // 勾市场会自动带上推代码；只勾 npm 不牵连 push
    assert.deepEqual(orderTargets(['market']), ['push', 'market']);
    assert.deepEqual(orderTargets(['npm']), ['npm']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('打包：项目自己的脚本排在最前，没认出语言也能用', async () => {
  const { getTarget } = await import('../src/targets/index.js');
  const build = getTarget('build');
  const dir = await makeProject({ name: 'tiny', version: '1.0.0', description: 'Tiny app.' });
  try {
    const base = await buildContext(dir);
    const script = { commands: ['npm pack --pack-destination "{out}"'], artifacts: ['{out}/*.tgz'], archive: null };
    const ctx = { ...base, script };

    const fields = await build.fields(ctx);
    const recipeField = fields.find((field) => field.key === 'recipe');
    assert.equal(recipeField.default, 'project', '有项目脚本时默认选它');
    assert.equal(recipeField.options[0].value, 'project', '项目脚本排在最前面');

    const keys = (await build.steps(ctx, { recipe: 'project' })).map((step) => step.key);
    assert.deepEqual(keys, ['build/preflight', 'build/cmd-1', 'build/collect']);

    // 没有语言档案、只有项目脚本：也要能打包
    const bare = { ...ctx, lang: null };
    assert.equal(build.detect(bare).ok, true);
    assert.equal(build.detect({ ...ctx, script: null, lang: null }).ok, false, '两样都没有就该拦下');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Release 标题：默认「项目名 v版本」，也能手改', async () => {
  const { releaseTitle } = await import('../src/targets/github-release.js');
  const ctx = { name: 'demo', pkg: null, version: '1.2.3', tagName: 'v1.2.3' };
  assert.equal(releaseTitle(ctx, '1.2.3'), 'demo v1.2.3');
  assert.equal(releaseTitle({ ...ctx, tagName: '' }, '2.0.0'), 'demo v2.0.0');
  assert.equal(releaseTitle({ name: 'demo', pkg: null, version: '' }, ''), 'demo');
});

test('Release 标题和说明也会进「提交前确认」清单', async () => {
  const { getTarget } = await import('../src/targets/index.js');
  const release = getTarget('github-release');
  const fields = await release.fields({ name: 'demo', pkg: null, version: '1.0.0', tagName: 'v1.0.0' });
  const reviewed = fields.filter((field) => field.review === true).map((field) => field.key);
  assert.deepEqual(reviewed, ['title', 'notes']);
});
