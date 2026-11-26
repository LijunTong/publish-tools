import path from 'node:path';
import { createClient as createBaseClient, apiError } from '../vendor/market/github.js';
import releaseProc from '../vendor/release/release-proc.cjs';

/**
 * 在 vendor 那份极简 REST 客户端之上补两件事：
 * - 附件上传（带进度，流式，不把安装包整个读进内存）
 * - 统一的错误信息
 */
export function createGithub(token = '', options = {}) {
  const base = createBaseClient({ ...options, token });

  async function uploadAsset(uploadUrl, file, { onProgress } = {}) {
    const url = `${String(uploadUrl).replace(/\{.*\}$/, '')}?name=${encodeURIComponent(path.basename(file))}`;
    const res = await releaseProc.uploadFile(
      url,
      file,
      {
        authorization: `Bearer ${token}`,
        'user-agent': 'publish-tools',
        accept: 'application/vnd.github+json',
        'content-type': 'application/octet-stream',
      },
      { onProgress },
    );
    if (res.status !== 201 && res.status !== 200) {
      throw new Error(`上传 ${path.basename(file)} 失败：HTTP ${res.status} ${String(res.text).slice(0, 300)}`);
    }
    try {
      return JSON.parse(res.text);
    } catch {
      return { name: path.basename(file), size: 0 };
    }
  }

  return { ...base, uploadAsset };
}

export { apiError };
