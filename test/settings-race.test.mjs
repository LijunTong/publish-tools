import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

// 并发写设置的回归测试：以前「读整份 → 写整份」不加锁，同时打开多个项目会互相覆盖，
// 表现就是「新打开一个项目，之前打开的项目消失了」。
test('并发改设置不会互相覆盖：同时打开 6 个项目，全部都留下', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-settings-race-'));
  process.env.PUBLISH_TOOLS_DATA = tmp;
  try {
    const settings = await import('../src/lib/settings.js');
    const dirs = Array.from({ length: 6 }, (_, i) => path.resolve(tmp, `proj-${i}`));
    for (const dir of dirs) await fs.mkdir(dir, { recursive: true });
    await Promise.all(dirs.map((dir) => settings.applySettingsPatch({ addProject: dir })));
    const after = await settings.readSettings();
    assert.equal(after.projects.length, dirs.length, '项目数量对不上');
    for (const dir of dirs) {
      assert.ok(
        after.projects.some((item) => item.toLowerCase() === dir.toLowerCase()),
        `丢了 ${dir}`,
      );
    }
    // 再并发改别的字段，也不该把项目列表冲掉
    await Promise.all([
      settings.applySettingsPatch({ flow: { order: ['npm'] } }),
      settings.applySettingsPatch({ projectScripts: {} }),
      settings.pushRecent({ dir: dirs[0], name: 'proj-0', status: 'done' }),
    ]);
    const final = await settings.readSettings();
    assert.equal(final.projects.length, dirs.length);
    assert.deepEqual(final.flow.order, ['npm']);
    assert.equal(final.recent.length, 1);
  } finally {
    delete process.env.PUBLISH_TOOLS_DATA;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
