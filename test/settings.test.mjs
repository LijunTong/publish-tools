import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { clampDepth, dedupeRoots, normalizeRoot } from '../src/lib/settings.js';

test('normalizeRoot：去掉首尾空白、补成绝对路径、去掉结尾斜杠', () => {
  const input = '  E:\\AIAgentWorkspace\\Project\\  ';
  const out = normalizeRoot(input);
  assert.equal(out, path.resolve('E:\\AIAgentWorkspace\\Project'));
  assert.ok(!out.endsWith(path.sep), '结尾不应带分隔符');
});

test('normalizeRoot：非字符串与空串返回空字符串', () => {
  assert.equal(normalizeRoot(''), '');
  assert.equal(normalizeRoot('   '), '');
  assert.equal(normalizeRoot(null), '');
  assert.equal(normalizeRoot(42), '');
});

test('dedupeRoots：去重、丢弃空值、保留首次出现的顺序', () => {
  const out = dedupeRoots([
    'E:\\AIAgentWorkspace\\Project',
    'e:\\aiagentworkspace\\project',
    '',
    null,
    'D:\\work',
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0], path.resolve('E:\\AIAgentWorkspace\\Project'));
  assert.equal(out[1], path.resolve('D:\\work'));
});

test('clampDepth：夹在 0..3，非法值回落 1', () => {
  assert.equal(clampDepth(0), 0);
  assert.equal(clampDepth(2), 2);
  assert.equal(clampDepth('3'), 3);
  assert.equal(clampDepth(99), 3);
  assert.equal(clampDepth(-4), 0);
  assert.equal(clampDepth('abc'), 1);
  assert.equal(clampDepth(undefined), 1);
  assert.equal(clampDepth(1.6), 2);
});

test('normalizeScript：命令/产物去空行、zip 选项齐全才算数', async () => {
  const { normalizeScript } = await import('../src/lib/settings.js');
  assert.equal(normalizeScript(null), null);
  assert.equal(normalizeScript({ commands: ['  ', ''], artifacts: [] }), null);

  const script = normalizeScript({
    commands: ['npm run build', '  ', '# 注释也留着'],
    artifacts: [' dist/**/* ', ''],
    archive: { name: 'app.zip', dir: '{out}' },
  });
  assert.deepEqual(script.commands, ['npm run build', '# 注释也留着']);
  assert.deepEqual(script.artifacts, ['dist/**/*']);
  assert.deepEqual(script.archive, { name: 'app.zip', dir: '{out}' });

  // zip 只有一半配置时视为没配
  const half = normalizeScript({ commands: ['x'], archive: { name: 'a.zip', dir: '' } });
  assert.equal(half.archive, null);
});

test('normalizeProjectScripts：键规范成绝对路径，空脚本丢掉', async () => {
  const { normalizeProjectScripts } = await import('../src/lib/settings.js');
  const out = normalizeProjectScripts({
    '  D:\\work\\app  ': { commands: ['make'] },
    '': { commands: ['nope'] },
    'D:\\work\\empty': { commands: [] },
  });
  assert.deepEqual(Object.keys(out), [path.resolve('D:\\work\\app')]);
});
