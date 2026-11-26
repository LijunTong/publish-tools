import test from 'node:test';
import assert from 'node:assert/strict';
import { pushFailure } from '../src/targets/github-release.js';

// 推送卡住/失败时，必须给一句能看懂的话，而不是一直转圈
test('推送被中断：明确说是超时卡住了，并指向断点继续', () => {
  const text = pushFailure({ killed: true, code: null, stderr: '' }, '推送分支');
  assert.match(text, /推送分支/);
  assert.match(text, /没推完|卡住/);
  assert.match(text, /从断点继续/);
});

test('推送失败：凭据问题和网络问题分开说', () => {
  const auth = pushFailure({ code: 128, stderr: "fatal: could not read Username for 'https://github.com': terminal prompts disabled" }, '推送 tag');
  assert.match(auth, /凭据|token|登录/);

  const net = pushFailure({ code: 128, stderr: 'error: RPC failed; curl 92 HTTP/2 stream 0 was not closed cleanly' }, '推送分支');
  assert.match(net, /网络/);

  const other = pushFailure({ code: 7, stderr: 'fatal: something odd happened\nsecond line' }, '推送分支');
  assert.match(other, /退出码 7/);
  assert.match(other, /second line/);
});
