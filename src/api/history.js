import { readFile } from 'node:fs/promises';
import { HISTORY_FILE } from '../lib/paths.js';

/** 发布历史（最新在前，最多 40 条） */
export async function listHistory() {
  let items = [];
  try {
    const parsed = JSON.parse(await readFile(HISTORY_FILE, 'utf8'));
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }
  return {
    items: items.slice(0, 40).map((item) => ({
      id: String(item.id || ''),
      dir: String(item.dir || ''),
      name: String(item.name || ''),
      version: String(item.version || ''),
      targets: Array.isArray(item.targets) ? item.targets : [],
      status: String(item.status || ''),
      startedAt: item.startedAt || '',
      endedAt: item.endedAt || '',
      links: Array.isArray(item.links) ? item.links : [],
      error: String(item.error || ''),
    })),
  };
}
