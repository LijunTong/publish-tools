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
