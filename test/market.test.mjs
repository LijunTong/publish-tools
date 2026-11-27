import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { detectAdmission } from '../src/lib/admission.js';
import { entryTexts, marketFields, marketInspect } from '../src/targets/market.js';

async function makePlugin(body) {
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-tools-market-'));
  await mkdir(path.join(dir, 'lib'), { recursive: true });
  await writeFile(path.join(dir, 'cordis.patch.yml'), 'x: 1\n', 'utf8');
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'demo-plugin',
        version: '0.1.0',
        description: 'A demo plugin.',
        keywords: ['dsh-plugin'],
        dsh: { bundle: { patch: './cordis.patch.yml' }, client: {} },
      },
      null,
      2,
    ),
    'utf8',
  );
  await writeFile(path.join(dir, 'lib', 'index.js'), body, 'utf8');
  return dir;
}

const ROUTES_ONLY = `
export function apply(ctx, webServer) {
  ctx.effect(() => webServer.register({ path: '/state', handler: async () => {} }));
  ctx.effect(() => webServer.register({ path: '/delete', handler: async () => {} }));
}
`;

const WITH_GATE = `
export function apply(ctx, webServer, connection) {
  const gate = connection.requestRejection;
  ctx.effect(() => webServer.register({ path: '/state', handler: async (req, res) => {
    const rejected = gate?.(req);
    if (rejected) return res.writeHead(rejected).end();
  } }));
}
`;

test('扫代码：只有 webServer.register 时算「没走准入」，用了 requestRejection 才算有', async () => {
  const bare = await makePlugin(ROUTES_ONLY);
  const gated = await makePlugin(WITH_GATE);
  try {
    const a = detectAdmission(bare);
    assert.equal(a.hasRoutes, true);
    assert.equal(a.hasGate, false);

    const b = detectAdmission(gated);
    assert.equal(b.hasRoutes, true);
    assert.equal(b.hasGate, true);
  } finally {
    await rm(bare, { recursive: true, force: true });
    await rm(gated, { recursive: true, force: true });
  }
});

test('市场卡：中文描述必填，准入答案按代码默认', async () => {
  const dir = await makePlugin(ROUTES_ONLY);
  const { buildContext } = await import('../src/lib/context.js');
  try {
    const ctx = await buildContext(dir);
    const fields = marketFields(ctx);
    const zh = fields.find((field) => field.key === 'zh');
    const admission = fields.find((field) => field.key === 'admission');
    assert.equal(zh.required, true, '中文描述要标成必填');
    assert.equal(admission.default, 'no', '代码里没准入接口，默认「没有走」');

    const empty = await marketInspect(ctx, { en: 'A demo plugin.', zh: '' });
    assert.ok(empty.items.some((item) => item.level === 'block' && /没有中文描述/.test(item.title)));
    assert.equal(empty.ready, false);

    const filled = await marketInspect(ctx, { en: 'A demo plugin.', zh: '一个示例插件。' });
    const zhBlock = filled.items.filter((item) => /没有中文描述/.test(item.title));
    assert.equal(zhBlock.length, 0);
    assert.ok(filled.items.some((item) => /没有 DSH 的访问检查/.test(item.title)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('条目文本：没走准入时两段描述各补一句，走准入就不加，且不会重复加', () => {
  const base = { en: 'A demo plugin.', zh: '一个示例插件。' };

  const noGate = entryTexts({ ...base, admission: 'no' });
  assert.match(noGate.en, /no DSH access check/);
  assert.match(noGate.zh, /没有 DSH 的访问检查/);
  assert.ok(noGate.en.startsWith('A demo plugin.'), '原文要保留在前面');

  const gated = entryTexts({ ...base, admission: 'yes' });
  assert.equal(gated.en, 'A demo plugin.');
  assert.equal(gated.zh, '一个示例插件。');

  const twice = entryTexts({ en: noGate.en, zh: noGate.zh, admission: 'no' });
  assert.equal(twice.en, noGate.en, '已经写过就别再加一遍');
  assert.equal(twice.zh, noGate.zh);
});

test('中文描述优先取 package.json 的 description-zh', async () => {
  const dir = await makePlugin('');
  const { buildContext } = await import('../src/lib/context.js');
  try {
    const pkgFile = path.join(dir, 'package.json');
    const pkg = JSON.parse(await (await import('node:fs/promises')).readFile(pkgFile, 'utf8'));
    pkg.description = 'A demo plugin.';
    pkg['description-zh'] = '一个示例插件';
    await writeFile(pkgFile, JSON.stringify(pkg, null, 2), 'utf8');

    const ctx = await buildContext(dir);
    const zh = marketFields(ctx).find((field) => field.key === 'zh');
    assert.equal(zh.default, '一个示例插件。', '要读 description-zh，并补上句号');

    const inspect = await marketInspect(ctx, { en: 'A demo plugin.', zh: zh.default });
    assert.ok(
      inspect.items.some((item) => /description-zh/.test(item.title)),
      '检查项里要说明这句是从 description-zh 取的',
    );
    assert.equal(
      inspect.items.filter((item) => /没有中文描述/.test(item.title)).length,
      0,
      '中文有了就不该再拦这一项',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('PR 标题和内容：默认稿能预填，改过就用改过的', async () => {
  const dir = await makePlugin(ROUTES_ONLY);
  try {
    const { buildContext } = await import('../src/lib/context.js');
    const ctx = await buildContext(dir);
    const fields = marketFields(ctx);
    const title = fields.find((field) => field.key === 'prTitle');
    const body = fields.find((field) => field.key === 'prBody');
    assert.ok(title && body, 'PR 标题和内容应该是可改的字段');
    assert.equal(title.default, `Add ${ctx.pkgName}`);
    assert.match(body.default, /Adds \*\*/);
    assert.equal(body.type, 'textarea');

    const received = {};
    const client = {
      token: 'x',
      async orThrow(path) {
        if (path === '/user') return { login: 'me' };
        if (path.includes('/git/ref/heads/main')) return { object: { sha: 'abc' } };
        return {};
      },
      async request(path, init) {
        if (path.endsWith('/pulls') && init?.method === 'POST') {
          received.title = init.body.title;
          received.body = init.body.body;
          return { ok: true, data: { html_url: 'https://github.com/x/y/pull/1' } };
        }
        if (path.startsWith('/repos/me/awesome-dsh-plugin?')) return { ok: true, data: {} };
        if (path.endsWith('/git/ref/heads/add-demo-plugin')) return { ok: false, status: 404 };
        if (path.includes('/contents/')) return { ok: false, status: 404 };
        return { ok: true, data: {} };
      },
    };
    const { submitEntry } = await import('../src/vendor/market/submit.js');
    await submitEntry({
      client,
      repo: 'me/demo-plugin',
      category: 'tools',
      entry: 'name: demo\n',
      entryPath: 'data/plugins/me__demo-plugin.yml',
      notes: [],
      title: '我自己写的标题',
      body: '我自己写的说明。',
      sleep: async () => {},
      forkAttempts: 1,
    });
    assert.equal(received.title, '我自己写的标题');
    assert.equal(received.body, '我自己写的说明。');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('PR 标题和内容会进「提交前确认」清单（review 标记）', async () => {
  const dir = await makePlugin(ROUTES_ONLY);
  try {
    const { buildContext } = await import('../src/lib/context.js');
    const ctx = await buildContext(dir);
    const fields = marketFields(ctx);
    const reviewed = fields.filter((field) => field.review === true).map((field) => field.key);
    assert.deepEqual(reviewed, ['prTitle', 'prBody']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
