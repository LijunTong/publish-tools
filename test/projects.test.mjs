import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.PUBLISH_TOOLS_DATA = process.env.PUBLISH_TOOLS_DATA || path.join(tmpdir(), `publish-tools-projects-${process.pid}`);

const { summarizeProject, scanRoot } = await import('../src/lib/projects.js');

test('手动打开的项目认不出来也留一行，写清原因（不能凭空消失）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-tools-plain-'));
  try {
    await writeFile(path.join(dir, 'notes.txt'), 'hello\n', 'utf8');
    const entry = await summarizeProject(dir);
    assert.ok(entry, '认不出来也要返回条目');
    assert.equal(entry.name, path.basename(dir));
    assert.match(entry.error, /没认出是什么项目/);
    assert.equal(entry.publishable, false, '认不出来就别标成可发布');
    assert.deepEqual(entry.badges, []);
    assert.equal(entry.langShort, '', '语言标记留空，界面显示「无档案」');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('目录被删掉时也留一行，说明不存在了', async () => {
  const dir = path.join(tmpdir(), `publish-tools-gone-${Date.now()}`);
  const entry = await summarizeProject(dir);
  assert.ok(entry);
  assert.match(entry.error, /不存在/);
});

test('扫描目录时仍然跳过无关目录（只有手动打开的才兜底）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'publish-tools-scan-'));
  try {
    await mkdir(path.join(dir, 'random-folder'), { recursive: true });
    await writeFile(path.join(dir, 'random-folder', 'x.txt'), 'x\n', 'utf8');
    const found = await scanRoot(dir, 1);
    assert.equal(found.projects.length, 0, '扫描不该把无关目录也列出来');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
