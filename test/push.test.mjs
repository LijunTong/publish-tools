// 推送参数的回归测试：曾经拼出 `git push --progress push origin HEAD`，
// git 把第二个 push 当远程名，报 `fatal: 'push' does not appear to be a git repository`。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { branchPushArgs, tagPushArgs, pushFailure } from '../src/targets/github-release.js';
import { runCommandLine } from '../src/lib/proc.js';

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

test('推送分支参数里不再自带 push', () => {
  const withUpstream = branchPushArgs({ upstream: 'origin/master', branch: 'master' });
  assert.deepEqual(withUpstream, ['origin', 'HEAD']);
  assert.equal(withUpstream.includes('push'), false, 'push 由 pushWithProgress 统一加，这里不能再出现');

  const withoutUpstream = branchPushArgs({ upstream: '', branch: 'master' });
  assert.deepEqual(withoutUpstream, ['-u', 'origin', 'master']);
  assert.equal(withoutUpstream.includes('push'), false);

  // 分支名缺失时不能拼出空参数（否则 git 会把它当远程名）
  const noBranch = branchPushArgs({ upstream: '', branch: '' });
  assert.deepEqual(noBranch, ['-u', 'origin', 'HEAD']);
});

test('推送 tag 参数里不再自带 push', () => {
  assert.deepEqual(tagPushArgs({ exists: false, isHead: false }, 'refs/tags/v1.0.0'), ['origin', 'refs/tags/v1.0.0']);
  assert.deepEqual(tagPushArgs({ exists: true, isHead: false }, 'refs/tags/v1.0.0'), ['-f', 'origin', 'refs/tags/v1.0.0']);
  assert.deepEqual(tagPushArgs({ exists: true, isHead: true }, 'refs/tags/v1.0.0'), ['origin', 'refs/tags/v1.0.0']);
});

test('拼出来的命令能真的推到本地远端（旧写法会报 fetch 不到远程）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'push-'));
  const bare = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  try {
    let res = await runCommandLine(`git init -q --bare "${bare}"`);
    assert.equal(res.code, 0, res.stderr);
    res = await runCommandLine(`git init -q -b master "${work}"`);
    assert.equal(res.code, 0, res.stderr);
    await writeFile(path.join(work, 'a.txt'), 'hi\n', 'utf8');
    res = await runCommandLine('git add -A && git -c user.email=a@b -c user.name=a commit -q -m init', { cwd: work });
    assert.equal(res.code, 0, res.stderr);
    res = await runCommandLine(`git remote add origin "${bare}"`, { cwd: work });
    assert.equal(res.code, 0, res.stderr);

    // 现在的写法：git push --progress origin HEAD
    const args = branchPushArgs({ upstream: 'origin/master', branch: 'master' });
    res = await runCommandLine(`git push --progress ${args.join(' ')}`, { cwd: work });
    assert.equal(res.code, 0, `推送应该成功：${res.stderr}`);

    const heads = await runCommandLine('git --git-dir "' + bare + '" rev-parse --verify master');
    assert.equal(heads.code, 0, '远端应该已经有 master 分支');

    // 旧写法：多了个 push，git 会把第二个 push 当远程名 —— 这条守着别再退回去
    const broken = await runCommandLine('git push --progress push origin HEAD', { cwd: work });
    assert.notEqual(broken.code, 0, '多一个 push 必须失败');
    assert.match(broken.stderr, /does not appear to be a git repository|src refspec/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('推送失败时给出能看懂的原因', () => {
  const boom = (stderr, code = 128, killed = false) => ({ code, killed, stderr, stdout: '' });

  assert.match(pushFailure(boom('', 1, true), '推送分支'), /超时/);
  assert.match(
    pushFailure(boom("fatal: 'push' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists."), '推送分支'),
    /发布台的 git 参数拼错了/,
  );
  assert.match(pushFailure(boom('remote: Permission denied to user'), '推送分支'), /凭据/);
  assert.match(pushFailure(boom('fatal: RPC failed; early EOF'), '推送分支'), /网络/);

  const generic = pushFailure(boom('fatal: 第一行\n第二行\n第三行\n第四行 need this', 128), '推送分支');
  assert.match(generic, /退出码 128/);
  assert.match(generic, /第一行/, '头两行要留着，否则看不出 git 到底说了什么');
  assert.match(generic, /need this/, '最后一行也要留着');
});
