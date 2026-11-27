import build from './build.js';
import market from './market.js';
import npm from './npm.js';
import push from './push.js';
import githubRelease from './github-release.js';
import { withDefaults } from './shared.js';

/**
 * 发布目标注册表 —— 数组顺序就是界面上的顺序，也是执行顺序。
 *
 * 数组顺序 = 界面顺序，也是「同层」的执行顺序。
 * 真正的执行顺序由依赖决定（见 orderTargets）：适配器用 `needs` 声明
 * 「我要先有谁」。依赖不写在界面里，也不会让用户勾——勾了市场就自动带上推代码。
 * 新增一个平台：写一个实现契约的模块，在这里 import 并加进数组即可，
 * 前端、执行器、历史与存档都不需要改。契约见 ./README.md。
 */
export const targets = [build, push, market, npm, githubRelease];

export function getTarget(id) {
  return targets.find((t) => t.id === id) || null;
}

/** 某个目标声明的依赖：[{ target, why }] */
export function needsOf(id) {
  const target = getTarget(id);
  const needs = Array.isArray(target?.needs) ? target.needs : [];
  return needs
    .filter((need) => need && typeof need.target === 'string')
    .map((need) => ({ target: need.target, why: String(need.why || '') }));
}

/**
 * 把勾选的目标补全成「含依赖」的集合（依赖自动带上，界面不出现开关）。
 * 返回 { ids, added }，added 是自动补上的那些，用来在界面上解释一句。
 */
export function withDeps(ids = []) {
  const picked = ids.filter((id) => getTarget(id));
  const out = [];
  const added = [];
  const visit = (id, chain) => {
    if (!getTarget(id)) return;
    if (chain.includes(id)) throw new Error(`目标依赖成环了：${[...chain, id].join(' → ')}`);
    if (out.includes(id)) return;
    for (const need of needsOf(id)) visit(need.target, [...chain, id]);
    out.push(id);
    if (!picked.includes(id)) added.push(id);
  };
  for (const id of picked) visit(id, []);
  return { ids: out, added };
}

/**
 * 执行顺序：拓扑序；同一层按注册表顺序，保证「打包」永远在最前、稳定可预期。
 */
export function orderTargets(ids = [], preferred = []) {
  const wanted = new Set(withDeps(ids).ids);
  const ordered = [];
  const seen = new Set();
  const visiting = new Set();
  const rank = new Map();
  (Array.isArray(preferred) ? preferred : []).forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index + 1);
  });
  // 打包永远最先（它写 manifest，平台读 manifest）；自动目标（推代码）不参与排位，
  // 由 DFS 放在它的第一个下游前面，「勾了 Release 就自动在它前面」
  rank.set('build', 0);
  // 拖动改的只是「同层谁先」：排位表里靠前的先试，依赖照样先走
  const queue = targets
    .map((target, index) => ({ id: target.id, index }))
    .sort((a, b) => {
      const rankOf = (target) => {
        if (target.auto) return Number.MAX_SAFE_INTEGER; // 自动目标靠 DFS 定位
        return rank.has(target.id) ? rank.get(target.id) : Number.MAX_SAFE_INTEGER - 1;
      };
      return rankOf(a) - rankOf(b) || a.index - b.index;
    });
  const visit = (id) => {
    if (seen.has(id) || !wanted.has(id)) return;
    if (visiting.has(id)) throw new Error(`目标依赖成环了：${id}`);
    visiting.add(id);
    for (const need of needsOf(id)) visit(need.target);
    visiting.delete(id);
    seen.add(id);
    ordered.push(id);
  };
  for (const item of queue) visit(item.id);
  return ordered;
}

/** 每个目标的依赖表（前端用来写「会先推代码」这类说明） */
export function needsMap() {
  const out = {};
  for (const target of targets) {
    const needs = needsOf(target.id);
    if (needs.length) out[target.id] = needs;
  }
  return out;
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

export { withDefaults };

export async function resolveFields(target, ctx) {
  const fields = await target.fields(ctx);
  return Array.isArray(fields) ? fields : [];
}

export async function resolveSteps(target, ctx, options) {
  const steps = await target.steps(ctx, options);
  return Array.isArray(steps) ? steps : [];
}
