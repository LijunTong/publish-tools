/**
 * 扫一眼插件代码，看它的 HTTP 路由有没有走 DSH 宿主的准入检查。
 *
 * 背景：插件用 `webServer.register(...)` 挂路由时是裸挂——DSH 自己的 /api 前缀栅栏看不到它，
 * 等于绕过了宿主的 Host/Origin 栅栏和登录校验。要走准入，代码里得用宿主给的
 * `connection.requestRejection` / `connection.admit` / `connection.fetch.register`。
 *
 * 插件自己写的 header/Origin 校验不算宿主准入（它挡得住浏览器里的别的页面，挡不住别的客户端，
 * 也不管登录），所以这里只认上面那三个入口。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROUTE_RE = /webServer\s*\.\s*register\s*\(|(?:^|[^.\w])server\s*\.\s*register\s*\(/m;
const GATE_RE = /requestRejection|connection\s*\.\s*admit|\bfetch\s*\.\s*register/;
const CODE_EXT = /\.(?:js|mjs|cjs|ts|mts|cts)$/;

/** 这些目录里找得到插件代码就够了，不往下挖太深 */
const SCAN_DIRS = ['lib', 'src', 'server', 'client'];
const MAX_FILES = 300;
const MAX_DEPTH = 3;

function collect(dir, depth, out) {
  if (out.length >= MAX_FILES || depth > MAX_DEPTH) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'dist', 'build'].includes(entry.name)) continue;
      collect(abs, depth + 1, out);
    } else if (entry.isFile() && CODE_EXT.test(entry.name)) {
      out.push(abs);
    }
  }
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * @param {string} dir 项目根目录
 * @returns {{ hasRoutes: boolean, hasGate: boolean, routeFiles: string[], gateFiles: string[], scanned: number }}
 */
export function detectAdmission(dir) {
  const files = [];
  for (const name of SCAN_DIRS) {
    const root = join(dir, name);
    if (existsSync(root)) collect(root, 0, files);
  }
  // 没有 lib/src 这种约定目录时，退一步只看根目录的入口文件
  if (files.length === 0) {
    for (const name of ['index.js', 'index.mjs', 'main.js', 'plugin.js']) {
      const file = join(dir, name);
      if (existsSync(file)) files.push(file);
    }
  }

  const routeFiles = [];
  const gateFiles = [];
  let scanned = 0;
  for (const file of files.slice(0, MAX_FILES)) {
    scanned += 1;
    const text = readText(file);
    if (!text) continue;
    if (ROUTE_RE.test(text)) routeFiles.push(file);
    if (GATE_RE.test(text)) gateFiles.push(file);
  }

  return {
    hasRoutes: routeFiles.length > 0,
    hasGate: gateFiles.length > 0,
    routeFiles,
    gateFiles,
    scanned,
  };
}
