import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 日志写到临时目录，别碰真实 .data
const dataDir = await mkdtemp(path.join(tmpdir(), 'publish-tools-log-'));
process.env.PUBLISH_TOOLS_DATA = dataDir;

const log = await import('../src/lib/log.js');

test('写进去的日志能按时间顺序读出来，带级别、来源和附加字段', async () => {
  await log.logInfo('server', '启动成功 http://127.0.0.1:5180', { pid: 4321 });
  await log.logWarn('runner', '步骤跳过 push/tagRemote：tag 已存在');
  await log.logError('runner', '步骤失败 build/cmd-1：退出码 1');

  const file = log.logFileFor();
  const text = await readFile(file, 'utf8');
  const rows = text.trim().split('\n');
  assert.equal(rows.length, 3);
  assert.match(rows[0], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}  INFO   \[server\] 启动成功/);
  assert.match(rows[0], /"pid":4321\}$/);
  assert.match(rows[1], /WARN   \[runner\] 步骤跳过/);
  assert.match(rows[2], /ERROR  \[runner\] 步骤失败/);

  const tail = await log.tailLog({ lines: 2 });
  assert.equal(tail.lines.length, 2);
  assert.match(tail.lines[1], /步骤失败 build\/cmd-1/);
});

test('按级别过滤：warn 及以上不要 info', async () => {
  const tail = await log.tailLog({ lines: 50, level: 'warn' });
  assert.ok(tail.lines.length >= 2);
  assert.ok(tail.lines.every((line) => !line.includes(' INFO ')));
  assert.ok(tail.lines.some((line) => line.includes('ERROR')));
});

test('多行消息压成一行，别把日志撑散', async () => {
  await log.logInfo('runner', '第一行\n第二行');
  const { lines } = await log.tailLog({ lines: 1 });
  assert.equal(lines[0].includes('\n'), false);
  assert.match(lines[0], /第一行 ⏎ 第二行/);
});

test('日志文件按天命名，目录里只有今天的文件', async () => {
  const file = log.logFileFor(new Date('2026-01-02T03:04:05'));
  assert.equal(path.basename(file), 'app-2026-01-02.log');
  const info = await stat(log.logFileFor());
  assert.ok(info.size > 0);
});

test.after(async () => {
  await rm(dataDir, { recursive: true, force: true });
});
