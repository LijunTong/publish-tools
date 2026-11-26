import {
  createRun,
  getRunSnapshot,
  openRunIfPresent,
  cancelRun,
  resumeRun,
  attachEvents,
  planRollback,
  rollbackRun,
  setRunChoice,
} from '../lib/runner.js';

/** 开始一次发布：{dir, bump, targets:[id], options:{id:{...}}} */
export async function startRun(body = {}) {
  const run = await createRun({
    dir: body.dir,
    version: body.version,
    bump: body.bump,
    targets: body.targets,
    options: body.options,
  });
  return { runId: run.id, run };
}

export { getRunSnapshot, openRunIfPresent, cancelRun, resumeRun, attachEvents, planRollback, rollbackRun, setRunChoice };
