/**
 * 适配器公用的小工具。
 *
 * 单独放一个文件是为了打断循环依赖：适配器要用 withDefaults，
 * 而 index.js 又 import 了所有适配器 —— 放在 index.js 里会成环。
 */

/** 字段定义 → 一份完整选项（缺省值来自适配器，能默认的就不让用户填） */
export function withDefaults(fields, options) {
  const out = {};
  for (const field of fields || []) {
    const given = options?.[field.key];
    out[field.key] = given === undefined || given === null || given === '' ? field.default : given;
  }
  return out;
}
