import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PUBLIC_DIR } from './lib/paths.js';
import { sendJson, readJsonBody, sendText, str } from './lib/http.js';
import { getState } from './api/state.js';
import { patchSettings } from './api/settings.js';
import { browseDirs } from './api/browse.js';
import { openProject, closeProject, readProjectScript, saveProjectScript, previewProjectScript } from './api/projects.js';
import { inspectProject } from './api/inspect.js';
import { startRun, getRunSnapshot, cancelRun, resumeRun, attachEvents, planRollback, rollbackRun, setRunChoice } from './api/run.js';
import { listHistory } from './api/history.js';
import { listLanguagesPayload, saveLanguage, resetLanguage, toggleLanguage, testLanguage } from './api/languages.js';
import { logInfo, logWarn, logError, tailLog } from './lib/log.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

export function createApp() {
  return async function handler(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendText(res, 400, 'bad request');
      return;
    }
    const startedAt = Date.now();
    res.on('finish', () => {
      const cost = Date.now() - startedAt;
      const line = `${req.method} ${url.pathname}${url.search ? '?' + url.searchParams.toString().slice(0, 200) : ''} → ${res.statusCode} ${cost}ms`;
      if (res.statusCode >= 500) logError('server', line);
      else if (res.statusCode >= 400) logWarn('server', line);
      else logInfo('server', line);
    });
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      await serveStatic(req, res, url);
    } catch (err) {
      const message = err?.message || String(err);
      logError('server', `请求处理失败：${req.method} ${url.pathname}：${message}`, { stack: String(err?.stack || '').split('\n').slice(0, 6) });
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      } else {
        sendJson(res, 500, { error: message });
      }
    }
  };
}

async function handleApi(req, res, url) {
  const method = (req.method || 'GET').toUpperCase();
  const pathname = url.pathname;

  if (pathname === '/api/logs' && method === 'GET') {
    const lines = Number(url.searchParams.get('lines') || 200);
    const level = String(url.searchParams.get('level') || '').toLowerCase();
    const payload = await tailLog({ lines, level });
    if (String(url.searchParams.get('format') || '') === 'text') {
      return sendText(res, 200, payload.lines.join('\n') + '\n');
    }
    return sendJson(res, 200, payload);
  }
  // 轻量探活：启动脚本用它判断「是不是已经有一份在跑」，不走凭据检测，毫秒级返回
  if (pathname === '/api/ping' && method === 'GET') {
    return sendJson(res, 200, { app: 'publish-tools', pid: process.pid, at: new Date().toISOString() });
  }
  if (pathname === '/api/state' && method === 'GET') {
    return sendJson(res, 200, await getState());
  }
  if (pathname === '/api/settings' && method === 'POST') {
    return sendJson(res, 200, await patchSettings(await readJsonBody(req)));
  }
  if (pathname === '/api/fs/browse' && method === 'GET') {
    return sendJson(res, 200, browseDirs(url.searchParams.get('path') || ''));
  }
  if (pathname === '/api/projects/open' && method === 'POST') {
    return sendJson(res, 200, await openProject(await readJsonBody(req)));
  }
  if (pathname === '/api/projects/close' && method === 'POST') {
    return sendJson(res, 200, await closeProject(await readJsonBody(req)));
  }
  if (pathname === '/api/projects/script' && method === 'GET') {
    return sendJson(res, 200, await readProjectScript({ dir: url.searchParams.get('dir') || '', recipeId: url.searchParams.get('recipe') || '' }));
  }
  if (pathname === '/api/projects/script' && method === 'POST') {
    return sendJson(res, 200, await saveProjectScript(await readJsonBody(req)));
  }
  if (pathname === '/api/build/preview' && method === 'POST') {
    return sendJson(res, 200, await previewProjectScript(await readJsonBody(req)));
  }
  if (pathname === '/api/inspect' && method === 'POST') {
    const body = await readJsonBody(req);
    // bump 必须有：卡片要按选中的版本号算预览（发布说明标题、tag、产物文件名）
    return sendJson(
      res,
      200,
      await inspectProject({
        dir: str(body.dir, 1024),
        bump: body.bump === undefined || body.bump === null ? undefined : str(body.bump, 16),
        options: body.options || {},
      }),
    );
  }
  if (pathname === '/api/languages' && method === 'GET') {
    return sendJson(res, 200, listLanguagesPayload());
  }
  if (pathname === '/api/languages/save' && method === 'POST') {
    const result = saveLanguage(await readJsonBody(req));
    return sendJson(res, result.ok ? 200 : 400, result);
  }
  if (pathname === '/api/languages/reset' && method === 'POST') {
    return sendJson(res, 200, resetLanguage(await readJsonBody(req)));
  }
  if (pathname === '/api/languages/toggle' && method === 'POST') {
    return sendJson(res, 200, toggleLanguage(await readJsonBody(req)));
  }
  if (pathname === '/api/languages/test' && method === 'POST') {
    const result = await testLanguage(await readJsonBody(req));
    return sendJson(res, result.ok ? 200 : 400, result);
  }
  if (pathname === '/api/history' && method === 'GET') {
    return sendJson(res, 200, await listHistory());
  }
  if (pathname === '/api/run' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, await startRun(body));
  }

  const runMatch = /^\/api\/run\/([A-Za-z0-9_-]{4,64})(\/[a-z]+)?$/.exec(pathname);
  if (runMatch) {
    const runId = runMatch[1];
    const action = runMatch[2] || '';
    if (action === '' && method === 'GET') {
      return sendJson(res, 200, await getRunSnapshot(runId));
    }
    if (action === '/events' && method === 'GET') {
      return attachEvents(runId, req, res);
    }
    if (action === '/cancel' && method === 'POST') {
      return sendJson(res, 200, await cancelRun(runId));
    }
    if (action === '/resume' && method === 'POST') {
      return sendJson(res, 200, await resumeRun(runId));
    }
    if (action === '/rollback' && method === 'GET') {
      return sendJson(res, 200, (await planRollback(runId)) || { items: [], undo: [] });
    }
    if (action === '/choice' && method === 'POST') {
      // 请求体坏了不能当成「一个都不选」，否则会静悄悄按只发源码走
      const body = await readJsonBody(req).catch(() => null);
      if (!body || !Array.isArray(body.artifacts)) {
        return sendJson(res, 400, { ok: false, error: '要上传的文件列表没传对（artifacts 要是数组）' });
      }
      return sendJson(res, 200, await setRunChoice(runId, body));
    }
    if (action === '/rollback' && method === 'POST') {
      const body = await readJsonBody(req).catch(() => ({}));
      return sendJson(res, 200, { ok: true, run: await rollbackRun(runId, body.targets || []) });
    }
  }

  sendJson(res, 404, { error: `未知接口 ${method} ${pathname}` });
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!target.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, 'forbidden');
    return;
  }
  let data;
  try {
    data = await readFile(target);
  } catch {
    sendText(res, 404, 'not found');
    return;
  }
  const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'content-type': type,
    'content-length': data.length,
    'cache-control': 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else res.end(data);
}

export { createServer };
