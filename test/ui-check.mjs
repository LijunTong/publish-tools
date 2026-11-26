// 用 Chrome DevTools Protocol 驱动无头浏览器，真点一遍界面（无第三方依赖，Node 26 自带 WebSocket）
import { spawn } from 'node:child_process';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9333;
const BASE = process.env.BASE || 'http://127.0.0.1:5180';

const child = spawn(
  CHROME,
  ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, '--window-size=1500,1200', 'about:blank'],
  { stdio: 'ignore', detached: false },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`);
      const list = await res.json();
      const page = list.find((item) => item.type === 'page');
      if (page) return page;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  throw new Error('浏览器没起来');
}

let id = 0;
function evaluate(ws, expression) {
  return new Promise((resolve, reject) => {
    const msgId = ++id;
    const onMessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.id !== msgId) return;
      ws.removeEventListener('message', onMessage);
      if (data.error) reject(new Error(JSON.stringify(data.error)));
      else resolve(data.result?.result?.value);
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id: msgId, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
}

const page = await targets();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

const dir = 'E:\\AIAgentWorkspace\\Project\\Rf4Assistant';
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/?dir=${encodeURIComponent(dir)}`)}; true`);
await sleep(3500);

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// 1) 卡片上有「重新检测这张卡」按钮
const recheckCount = await evaluate(ws, `document.querySelectorAll('[data-card-recheck]').length`);
check('每张卡都有单独的重算按钮', recheckCount >= 3, `找到 ${recheckCount} 个`);

// 2) 点单卡重算：这张卡的检查项会重新渲染，其他卡不受影响（对比勾选状态与标题）
const single = await evaluate(
  ws,
  `(async () => {
    const article = document.querySelector('[data-card-id="build"]');
    const before = article.querySelectorAll('.check').length;
    const other = document.querySelector('[data-card-id="github-release"]');
    other.dataset.probe = 'keep';
    article.querySelector('[data-card-recheck]').click();
    await new Promise((r) => setTimeout(r, 1200));
    const after = document.querySelector('[data-card-id="build"]').querySelectorAll('.check').length;
    const others = document.querySelector('[data-card-id="github-release"]');
    return { before, after, otherKept: others?.dataset.probe === 'keep' };
  })()`,
);
check('单卡重算有结果', single && single.after > 0, `检查项 ${single?.before} → ${single?.after}`);
check('单卡重算不动其他卡', single?.otherKept === true);

// 3) 改打包方式 → 检查项跟着变（不刷新页面）
const changed = await evaluate(
  ws,
  `(async () => {
    const select = document.querySelector('[data-card-id="build"] select[data-opt]');
    if (!select) return { ok: false, reason: '没有打包方式下拉' };
    const options = [...select.options].map((o) => o.value);
    const before = document.querySelector('[data-card-id="build"] .checks')?.innerText || '';
    if (options.length < 2) return { ok: false, reason: '只有一种打包方式', options };
    select.value = options[options.length - 1];
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 1500));
    const after = document.querySelector('[data-card-id="build"] .checks')?.innerText || '';
    return { ok: true, options, before, after, selection: select.value };
  })()`,
);
check('改字段后检查项重算', changed?.ok && changed.before !== changed.after, `${changed?.reason || `${changed?.options?.length} 种方式`}`);

// 4) 点「添加扫描目录」真的会打开浏览器弹窗，且能进到子目录
const browse = await evaluate(
  ws,
  `(async () => {
    document.querySelector('#add-root').click();
    await new Promise((r) => setTimeout(r, 1200));
    const modal = document.querySelector('#modal');
    const rows = modal.querySelectorAll('.dir-row').length;
    const firstRow = modal.querySelector('.dir-row');
    const crumbBefore = modal.querySelector('.crumb-bar')?.innerText?.trim();
    if (firstRow) {
      firstRow.click();
      await new Promise((r) => setTimeout(r, 1200));
    }
    const crumbAfter = document.querySelector('#modal .crumb-bar')?.innerText?.trim();
    return { visible: !modal.hidden, rows, crumbBefore, crumbAfter, hasPick: !!document.querySelector('[data-pick-dir]') };
  })()`,
);
check('点「添加扫描目录」弹出选择器', browse?.visible === true && browse.rows >= 0, `${browse?.rows} 行，路径 ${browse?.crumbBefore}`);
check('能点进子目录', browse?.crumbBefore !== browse?.crumbAfter, `${browse?.crumbBefore} → ${browse?.crumbAfter}`);
check('有「选这个目录」按钮', browse?.hasPick === true);

// 5) 底部条只写勾选项：关掉「打包」后不该再出现「打包 + N 个平台」
const bar = await evaluate(
  ws,
  `(async () => {
    const beforeChecked = [...document.querySelectorAll('[data-target]:checked')].map((el) => el.dataset.target);
    const buildSwitch = document.querySelector('[data-target="build"]');
    if (buildSwitch?.checked) {
      buildSwitch.click();
      await new Promise((r) => setTimeout(r, 400));
    }
    // 再勾一个平台，看看底部条是不是只写它
    const pick = [...document.querySelectorAll('[data-target]')].find((el) => el.dataset.target !== 'build' && !el.disabled && !el.checked);
    if (pick) {
      pick.click();
      await new Promise((r) => setTimeout(r, 400));
    }
    const strong = document.querySelector('.action-bar strong')?.innerText?.trim() || '';
    const sub = document.querySelector('.action-bar span')?.innerText?.trim() || '';
    const checked = [...document.querySelectorAll('[data-target]:checked')].map((el) => el.dataset.target);
    return { strong, sub, checked, beforeChecked };
  })()`,
);
check('底部条只列勾选项', !/个平台|打包 \+/.test(bar?.strong || '') && !bar?.strong?.includes('打包'), `「${bar?.strong}」/「${bar?.sub}」，原勾选 ${bar?.beforeChecked?.join(',') || '无'} → 现勾选 ${bar?.checked?.join(',') || '无'}`);

// 6) 关掉弹窗
await evaluate(ws, `document.querySelector('#modal [data-close]')?.click(); true`);
await sleep(300);
const closed = await evaluate(ws, `document.querySelector('#modal').hidden`);
check('弹窗能关', closed === true);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
ws.close();
child.kill('SIGKILL');
process.exit(failed.length ? 1 : 0);
