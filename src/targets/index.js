import build from './build.js';
import market from './market.js';
import npm from './npm.js';
import githubRelease from './github-release.js';

/**
 * 发布目标注册表 —— 数组顺序就是界面上的顺序，也是执行顺序。
 *
 * 打包必须排在所有发布平台前面：它写 manifest，平台读 manifest。
 * 新增一个平台：写一个实现契约的模块，在这里 import 并加进数组即可，
 * 前端、执行器、历史与存档都不需要改。契约见 ./README.md。
 */
export const targets = [build, market, npm, githubRelease];

export function getTarget(id) {
  return targets.find((t) => t.id === id) || null;
}

function safeDetect(target, ctx) {
  try {
    const result = target.detect(ctx) || {};
    return {
      ok: result.ok === true,
      reason: typeof result.reason === 'string' ? result.reason : '',
      partial: result.partial === true,
    };
  } catch (err) {
    return { ok: false, reason: `检查失败：${err?.message || String(err)}`, partial: false };
  }
}

/** 列表页用的轻量探测（ctx.git 为 null，适配器需容忍） */
export function detectAll(ctx) {
  return targets.map((target) => ({ id: target.id, title: target.title, ...safeDetect(target, ctx) }));
}

/** 字段定义 → 一份完整选项（缺省值来自适配器） */
export function withDefaults(fields, options) {
  const out = {};
  for (const field of fields || []) {
    const given = options?.[field.key];
    out[field.key] = given === undefined || given === null || given === '' ? field.default : given;
  }
  return out;
}

export async function resolveFields(target, ctx) {
  const fields = await target.fields(ctx);
  return Array.isArray(fields) ? fields : [];
}

export async function resolveSteps(target, ctx, options) {
  const steps = await target.steps(ctx, options);
  return Array.isArray(steps) ? steps : [];
}
