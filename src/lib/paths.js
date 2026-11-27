import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根目录（src/lib 往上两层） */
export const ROOT_DIR = path.dirname(path.dirname(here));
/** src 目录 */
export const SRC_DIR = path.join(ROOT_DIR, 'src');
/** 前端静态资源 */
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
/** 平台自身数据（不进用户项目；测试时可用 PUBLISH_TOOLS_DATA 指到临时目录） */
export const DATA_DIR = process.env.PUBLISH_TOOLS_DATA || path.join(ROOT_DIR, '.data');
export const RUNS_DIR = path.join(DATA_DIR, 'runs');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
export const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
/** 平台自己的日志（排错先看这里） */
export const LOGS_DIR = path.join(DATA_DIR, 'logs');

/** 首次运行时预填的工作区根 */
export const DEFAULT_ROOT = 'E:\\AIAgentWorkspace\\Project';
