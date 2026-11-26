import { writeVersion } from './languages.js';

/**
 * 「版本号」这一步的回滚方案。
 *
 * 版本号升级是本地改动：改了版本文件、可能还提交了一次。回滚分两种走法：
 *  - 那个提交还是 HEAD、工作区也干净 → 直接 git reset --hard 回到提交前，最干净；
 *  - 否则（后面又提交了别的东西）→ 把版本文件改回去，再补一个提交，绝不硬重置别人的工作。
 */
export function versionRollbackSpec(ctx, records = []) {
  const reinstalls = records.filter((record) => record.kind === 'version-file');
  const tags = records.filter((record) => record.kind === 'version-tag');
  const auto = [];
  const manual = [];

  for (const record of reinstalls) {
    if (!record.previous || record.previous === record.next) continue;
    auto.push({
      label: `把版本号从 ${record.next} 改回 ${record.previous}`,
      run: async ({ exec }) => {
        const git = ctx.git;
        const head = git?.head || '';
        const clean = git?.isRepo && !git.dirty;
        if (record.commit && head === record.commit && clean && record.prevHead) {
          // 只撤我们自己那一个提交，安全
          const res = await exec('git', ['reset', '--hard', record.prevHead]);
          if (res.code !== 0) throw new Error('撤回版本号提交失败（git reset）');
          return;
        }
        const profile = ctx.lang?.profile;
        if (!profile) throw new Error('没识别出项目语言，不知道版本写在哪，无法还原');
        const written = await writeVersion(ctx.dir, profile, record.previous);
        if (!written.ok) throw new Error(written.reason || '写回版本号失败');
        if (git?.isRepo) {
          const commit = await exec('git', ['commit', '-am', `chore(release): 还原版本号 v${record.previous}`]);
          if (commit.code !== 0) throw new Error('提交版本号还原失败（git commit）');
        }
      },
    });
  }

  for (const record of tags) {
    manual.push(
      `这个项目用 git tag 记版本，文件里没有版本号可改；${
        record.next ? `已升到 ${record.next}，` : ''
      }tag 会随「发布 GitHub Release」的回滚一起删掉，本地不用再动。`,
    );
  }

  if (!auto.length && !manual.length) {
    return { canAuto: false, auto: [], manual: [], note: '这次没有改过版本号。' };
  }

  return {
    canAuto: auto.length > 0,
    auto,
    manual,
    note: auto.length
      ? '会把版本文件改回去；如果那个提交还在 HEAD，就直接撤回提交。'
      : '按下面手动处理。',
  };
}

/** 一条运行里，哪些东西被改过、能不能自动回滚 —— 只算不执行，给界面预览用。 */
export function undoBuckets(run) {
  const undo = run?.undo && typeof run.undo === 'object' ? run.undo : {};
  return Object.keys(undo).filter((key) => Array.isArray(undo[key]) && undo[key].length > 0);
}
