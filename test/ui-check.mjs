// 用 Chrome DevTools Protocol 驱动无头浏览器，真点一遍界面（无第三方依赖，Node 26 自带 WebSocket）
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
      else if (data.result?.exceptionDetails) {
        const ex = data.result.exceptionDetails;
        reject(new Error(ex.exception?.description || ex.text || '页面里抛异常'));
      } else resolve(data.result?.result?.value);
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

const dir = 'E:\\AIAgentWorkspace\\Project\\work-station';

// 「改字段后重算」需要至少两种打包方式：这里给测试项目临时加一条脚本，测完删掉，
// 免得断言依赖某台机器上刚好配过的项目脚本。
const seedScript = (script) =>
  fetch(`${BASE}/api/projects/script`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir, script }),
  }).then((res) => res.json());
await seedScript({
  commands: ['dotnet publish "{project}" -c Release -o "{out}"'],
  artifacts: ['{out}/**/*'],
});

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

// 3b) 选版本号档位 → 下面卡片的预览（打包版本、发布说明标题）跟着变
const bumpPreview = await evaluate(
  ws,
  `(async () => {
    const read = () => {
      const notes = document.querySelector('[data-opt="github-release"][data-key="notes"]')?.value || '';
      const items = [...document.querySelectorAll('[data-card-id="build"] .check-title')].map((el) => el.innerText.trim());
      const bar = document.querySelector('.action-summary span')?.innerText.trim() || '';
      return { notes: notes.split(String.fromCharCode(10))[0] || '', version: items.find((t) => t.startsWith('版本')) || '', bar };
    };
    const click = (level) => document.querySelector('[data-bump="' + level + '"]')?.click();
    click('none');
    await new Promise((r) => setTimeout(r, 2000));
    const none = read();
    click('patch');
    await new Promise((r) => setTimeout(r, 2000));
    const patch = read();
    return { none, patch };
  })()`,
);
check(
  '选不同版本号，卡片预览跟着变',
  Boolean(bumpPreview?.none?.version) &&
    bumpPreview.none.version !== bumpPreview.patch?.version &&
    bumpPreview.none.notes !== bumpPreview.patch?.notes &&
    /→/.test(bumpPreview.patch?.bar || ''),
  `版本项 ${bumpPreview?.none?.version} → ${bumpPreview?.patch?.version}；说明 ${bumpPreview?.none?.notes} → ${bumpPreview?.patch?.notes}`,
);

// 4) 点「打开项目」真的会打开目录浏览器，且能进到子目录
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
    return { visible: !modal.hidden, rows, crumbBefore, crumbAfter, hasPick: !![...document.querySelectorAll('[data-pick-project]')].length, title: modal.querySelector('.modal-title')?.innerText?.trim() };
  })()`,
);
check('点「打开项目」弹出目录浏览器', browse?.visible === true && browse.title === '打开项目', `${browse?.rows} 行，路径 ${browse?.crumbBefore}`);
check('能点进子目录', browse?.crumbBefore !== browse?.crumbAfter, `${browse?.crumbBefore} → ${browse?.crumbAfter}`);
check('有「打开这个项目」按钮', browse?.hasPick === true);

// 4a) 真的点开一个项目，再把它移出列表（先跳到项目根目录的目录浏览器）
await evaluate(
  ws,
  `location.href = ${JSON.stringify(`${BASE}/?browse=${encodeURIComponent('E:\\AIAgentWorkspace\\Project')}`)}; true`,
);
await sleep(4500);
const opened = await evaluate(
  ws,
  `(async () => {
    const before = document.querySelectorAll('#project-list .project').length;
    const row = [...document.querySelectorAll('.dir-row[data-nav]')].find((el) => el.querySelector('.dir-tag.on'));
    if (!row) return { ok: false, reason: '目录浏览器里没有标成「项目」的行' };
    const name = row.querySelector('.dir-name')?.innerText?.trim() || '';
    row.click();
    await new Promise((r) => setTimeout(r, 1200));
    const pick = document.querySelector('[data-pick-project]');
    if (!pick || pick.disabled) return { ok: false, reason: '进去以后没有「打开这个项目」按钮' };
    pick.click();
    await new Promise((r) => setTimeout(r, 3000));
    const after = document.querySelectorAll('#project-list .project').length;
    const victim = [...document.querySelectorAll('#project-list .project')].find((el) => (el.getAttribute('title') || '').includes(name));
    if (!victim) return { ok: false, reason: '打开后列表里没找到它', before, after, name };
    victim.querySelector('[data-close-project]').click();
    await new Promise((r) => setTimeout(r, 2500));
    return { ok: true, before, after, closed: document.querySelectorAll('#project-list .project').length, name };
  })()`,
);
check(
  '点目录能打开项目，也能移出列表',
  opened?.ok === true && opened.after === opened.before + 1 && opened.closed === opened.before,
  opened?.reason || `「${opened?.name}」${opened?.before} → ${opened?.after} → ${opened?.closed}`,
);

// 4b) 打包卡的「编辑脚本」弹窗：默认带出命令，改一行实时预览跟着变
const scriptModal = await evaluate(
  ws,
  `(async () => {
    document.querySelector('#modal [data-close]')?.click();
    await new Promise((r) => setTimeout(r, 300));
    const btn = document.querySelector('[data-card-script]');
    if (!btn) return { ok: false, reason: '打包卡没有编辑脚本按钮' };
    btn.click();
    await new Promise((r) => setTimeout(r, 1600));
    const modal = document.querySelector('#modal');
    const cmd = modal.querySelector('#sc-cmd');
    if (!cmd) return { ok: false, reason: '弹窗里没有命令框' };
    const firstPreview = modal.querySelector('#sc-preview')?.innerText || '';
    cmd.value = cmd.value + String.fromCharCode(10) + 'dotnet --version';
    cmd.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 1500));
    const after = modal.querySelector('#sc-preview')?.innerText || '';
    return {
      ok: true,
      visible: !modal.hidden,
      hasCmd: !!cmd,
      previewHasDollar: firstPreview.includes('$'),
      previewHasOut: firstPreview.includes('产物目录'),
      changed: firstPreview !== after && after.includes('dotnet --version'),
      zipToggle: !!modal.querySelector('#sc-zip'),
    };
  })()`,
);
check('打包卡有「编辑脚本」并能打开弹窗', scriptModal?.ok === true && scriptModal.visible === true, scriptModal?.reason || '');
check('弹窗预填命令并实时预览产物', scriptModal?.hasCmd === true && scriptModal.previewHasDollar === true && scriptModal.previewHasOut === true);
check('改命令后预览会更新', scriptModal?.changed === true);
await evaluate(ws, `document.querySelector('#modal [data-close]')?.click(); true`);
await sleep(300);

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

// 5b) 卡片默认折叠、能展开；自动目标（推代码）只留一行灰字，不占卡片
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/?dir=${encodeURIComponent(dir)}`)}; true`);
await sleep(1800);
const fold = await evaluate(
  ws,
  `(() => {
    const cards = [...document.querySelectorAll('.target')];
    const collapsedAtFirst = cards.filter((el) => el.classList.contains('collapsed')).length;
    const hint = document.querySelector('.auto-hint')?.innerText?.trim() || '';
    const hasPushCard = Boolean(document.querySelector('.target[data-card-id=push]'));
    document.querySelector('.target.collapsed [data-card-toggle]')?.click();
    const collapsedAfter = document.querySelectorAll('.target.collapsed').length;
    const bar = document.querySelector('.action-summary strong')?.innerText?.trim() || '';
    return { cards: cards.length, collapsedAtFirst, collapsedAfter, hint, hasPushCard, bar };
  })()`,
);
check(
  '卡片默认折叠成一行，点一下能展开',
  fold?.cards >= 2 && fold.collapsedAtFirst === fold.cards && fold.collapsedAfter === fold.cards - 1,
  `${fold?.cards} 张卡，初始折叠 ${fold?.collapsedAtFirst}，点开后 ${fold?.collapsedAfter}`,
);
check(
  '自动目标不占卡片，只留一行「会先推代码」',
  Boolean(fold?.hint.includes('推代码')) && fold?.hasPushCard === false && !/推代码/.test(fold?.bar || ''),
  `提示「${fold?.hint}」｜有推代码卡片 ${fold?.hasPushCard}｜底部条「${fold?.bar}」`,
);

// 5c) 拖动顺序能存下来：换一个有三张可见卡的项目，把非打包卡换个序
const orderDir = 'E:\\AIAgentWorkspace\\Project\\dsh-market-publish';
const inspectOf = (target) =>
  fetch(`${BASE}/api/inspect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: target }) }).then((r) => r.json());
const postJson = (url, data) => fetch(`${BASE}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((res) => res.json());
const orderBefore = await inspectOf(orderDir);
const flipped = [...(orderBefore.flow?.cardOrder || [])].reverse().filter((id) => id !== 'build');
await postJson('/api/settings', { flow: { order: flipped } });
const orderAfter = await inspectOf(orderDir);
await postJson('/api/settings', { flow: { order: [] } });
const afterIds = orderAfter.flow?.cardOrder || [];
check(
  '拖过的顺序会被记住（下次重排卡片，打包永远第一）',
  afterIds[0] === 'build' && afterIds.slice(1).join(',') === flipped.join(',') && (orderBefore.flow?.cardOrder || []).length === afterIds.length,
  `${orderBefore.flow?.cardOrder?.join(' → ')} ⇒ ${afterIds.join(' → ')}`,
);

// 5d) 真拖一次：把最后一张卡拖到第一张非打包卡前面，页面顺序跟着变
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/?dir=${encodeURIComponent('E:\\AIAgentWorkspace\\Project\\dsh-market-publish')}`)}; true`);
await sleep(1800);
const dragResult = await evaluate(
  ws,
  `(async () => {
    const cards = [...document.querySelectorAll('.target[data-card-id]')].filter((el) => el.dataset.cardId !== 'build');
    const before = [...document.querySelectorAll('.target[data-card-id]')].map((el) => el.dataset.cardId);
    if (cards.length < 2) return { before, after: before };
    const from = cards[cards.length - 1];
    const to = cards[0];
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    await new Promise((r) => setTimeout(r, 600));
    const after = [...document.querySelectorAll('.target[data-card-id]')].map((el) => el.dataset.cardId);
    return { before, after };
  })()`,
);
const dragChanged = dragResult?.before?.join(',') !== dragResult?.after?.join(',') && dragResult?.after?.[0] === 'build';
check(
  '按住卡片拖动能改发布顺序',
  dragChanged,
  `${dragResult?.before?.join(' → ')} ⇒ ${dragResult?.after?.join(' → ')}`,
);
await postJson('/api/settings', { flow: { order: [] } });

// 6) 关掉弹窗
await evaluate(ws, `document.querySelector('#modal [data-close]')?.click(); true`);
await sleep(300);
const closed = await evaluate(ws, `document.querySelector('#modal').hidden`);
check('弹窗能关', closed === true);

// 7) 运行视图：步骤按平台分组，每组有标题和状态
// 用一条固定造的运行档案，不依赖 /api/history 的顺序（否则历史里别的运行排第一会误报）
// 每次跑用不同的 id：服务端会把运行缓存在内存里，同名会拿到上一次的旧数据
const RUN_TAG = Date.now().toString(36);
const GRP_ID = `uicheckgroup${RUN_TAG}`;
const grpFile = path.join(process.env.PUBLISH_TOOLS_DATA || '.data', 'runs', `${GRP_ID}.json`);
await mkdir(path.dirname(grpFile), { recursive: true });
const at = new Date().toISOString();
const fakeStep = (key, title, targetId, targetTitle) => ({
  key,
  title,
  targetId,
  targetTitle,
  status: 'done',
  startedAt: at,
  endedAt: at,
  logs: [],
  error: null,
  progress: { percent: 100, text: '' },
  note: null,
});
await writeFile(
  grpFile,
  JSON.stringify({
    id: GRP_ID,
    dir: 'E:\\AIAgentWorkspace\\Project\\Something',
    name: 'Something',
    version: '1.0.4',
    bump: 'none',
    targetIds: ['build', 'github-release'],
    status: 'done',
    startedAt: at,
    endedAt: at,
    links: [],
    undo: {},
    rollbacks: {},
    steps: [
      fakeStep('build/preflight', '准备好目录', 'build', '打包'),
      fakeStep('build/collect', '收产物', 'build', '打包'),
      fakeStep('github-release/release', '建 Release', 'github-release', '发布 GitHub Release'),
      // 一步因前置失败被跳过：整组不该显示成「完成」
      { ...fakeStep('push/tagRemote', '推 tag', 'push', '推代码'), status: 'skipped', skipKind: 'dep', note: '前置的「推代码」没成功' },
    ],
  }),
  'utf8',
);
const runId = GRP_ID;
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/#run/` + runId)}; true`);
await sleep(4500);
const grouped = await evaluate(
  ws,
  `(() => {
    const groups = [...document.querySelectorAll('.run-group')];
    return {
      count: groups.length,
      titles: groups.map((el) => el.querySelector('.run-group-title')?.innerText?.trim() || ''),
      states: groups.map((el) => el.querySelector('.run-group-state')?.innerText?.trim() || ''),
      stepsInside: groups.map((el) => el.querySelectorAll('.step').length),
    };
  })()`,
);
check(
  '整组都被跳过时，不该显示成「完成」',
  (grouped?.states || []).some((t) => t.includes('跳过')),
  `${(grouped?.states || []).join(' / ')}`,
);
check(
  '运行视图按平台分组',
  grouped?.count === 3 &&
    grouped.titles.includes('打包') &&
    grouped.titles.some((t) => t.includes('GitHub Release')) &&
    grouped.stepsInside.every((n) => n > 0),
  `${grouped?.count} 组：${(grouped?.titles || []).join(' / ') || '无'}（${(grouped?.states || []).join(' / ') || '无'}）`,
);
await rm(grpFile, { force: true });

// 8) 回滚：失败运行里，有副作用的组各自显示回滚区块，npm 只给手动命令
const RB_ID = `uicheckrollback${RUN_TAG}`;
const runFile = path.join(process.env.PUBLISH_TOOLS_DATA || '.data', 'runs', `${RB_ID}.json`);
await mkdir(path.dirname(runFile), { recursive: true });
await writeFile(
  runFile,
  JSON.stringify({
    id: RB_ID,
    dir: 'E:\\AIAgentWorkspace\\Project\\Something',
    name: 'Something',
    version: '1.0.4',
    bump: 'none',
    targetIds: ['github-release', 'npm'],
    status: 'failed',
    error: '发布到 npm：不是 Node 项目',
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    links: [],
    steps: [
      { key: 'github-release/preflight', title: '发布前检查', targetId: 'github-release', targetTitle: '发布 GitHub Release', status: 'done', logs: [] },
      { key: 'github-release/release', title: '创建 Release 并上传', targetId: 'github-release', targetTitle: '发布 GitHub Release', status: 'done', logs: [] },
      { key: 'npm/publish', title: '上传到 npm', targetId: 'npm', targetTitle: '发布到 npm', status: 'failed', logs: [], error: 'npm publish 失败' },
    ],
    undo: {
      'github-release': [
        { kind: 'tag', tag: 'v1.0.4' },
        { kind: 'remote-tag', tag: 'v1.0.4' },
        { kind: 'release', owner: 'LijunTong', repo: 'Something', id: 1, tag: 'v1.0.4', created: true },
      ],
      npm: [{ kind: 'npm-publish', name: 'Something', version: '1.0.4' }],
    },
    rollbacks: {},
  }),
);
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/#run/` + RB_ID)}; true`);
await sleep(5000);
const rb = await evaluate(
  ws,
  `(() => {
    const blocks = [...document.querySelectorAll('.rollback')];
    return {
      blocks: blocks.length,
      titles: blocks.map((el) => el.querySelector('.rb-title')?.innerText?.trim() || ''),
      buttons: blocks.map((el) => (el.querySelector('.rb-btn')?.innerText || '').trim()),
      manual: blocks.map((el) => [...el.querySelectorAll('.rb-manual li')].map((li) => li.innerText.trim())),
      resultBtn: [...document.querySelectorAll('.result-card button')].some((b) => /回滚这次发布/.test(b.innerText || '')),
    };
  })()`,
);
check(
  '失败运行能回滚，手动步骤会照实写出来',
  rb?.blocks >= 2 &&
    rb.titles.some((t) => /可以撤销/.test(t)) &&
    rb.titles.some((t) => /撤不回来/.test(t)) &&
    rb.buttons.some((b) => /回滚这个平台/.test(b)) &&
    (rb.manual || []).some((list) => list.some((line) => /npm unpublish/.test(line))) &&
    rb.resultBtn === true,
  `区块 ${rb?.blocks}：${(rb?.titles || []).join(' / ')}｜按钮 ${(rb?.buttons || []).join(' / ')}｜手动 ${(rb?.manual || []).map((l) => l.length).join(',')} 条｜结果卡按钮 ${rb?.resultBtn}`,
);
await rm(runFile, { force: true });

// 打包完暂停：界面上要能把文件勾掉，再点「继续发布」
const pickDir = path.join(process.cwd(), 'tmp', 'uicheck-pick');
await mkdir(pickDir, { recursive: true });
await writeFile(path.join(pickDir, 'package.json'), JSON.stringify({ name: 'uicheck-pick', version: '0.1.0', private: true }, null, 2), 'utf8');
await writeFile(path.join(pickDir, 'a.txt'), 'a', 'utf8');
await writeFile(path.join(pickDir, 'b.txt'), 'b', 'utf8');
const post = (url, data) => fetch(`${BASE}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((res) => res.json());
await post('/api/projects/open', { dir: pickDir });
await post('/api/projects/script', { dir: pickDir, script: { commands: [], artifacts: ['*.txt'] } });
const startedRun = await post('/api/run', { dir: pickDir, targets: ['build', 'npm'], bump: 'none', options: { build: { recipe: 'project' } } });
const pickRunId = startedRun.runId;
let picking = null;
for (let i = 0; i < 60; i += 1) {
  await sleep(300);
  const snap = await fetch(`${BASE}/api/run/${pickRunId}`).then((res) => res.json());
  if (snap.status === 'waiting') {
    picking = snap;
    break;
  }
}
check('打包完会停下来等挑产物', picking?.status === 'waiting' && picking?.waiting?.files?.length === 2, `状态 ${picking?.status}，${picking?.waiting?.files?.length} 个文件`);

await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/#run/${pickRunId}`)}`);
await sleep(1800);
const pick = await evaluate(
  ws,
  `(() => {
    const card = document.querySelector('.pick-card');
    return {
      hasCard: Boolean(card),
      title: card?.querySelector('.pick-title')?.innerText?.trim() || '',
      boxes: card ? card.querySelectorAll('input[data-pick]').length : 0,
      checked: card ? [...card.querySelectorAll('input[data-pick]')].filter((el) => el.checked).length : 0,
      count: card?.querySelector('[data-pick-count]')?.innerText?.trim() || '',
      hasConfirm: Boolean(card?.querySelector('[data-act=pick-confirm]')),
      hasAll: Boolean(card?.querySelector('[data-act=pick-all]')),
      hasNone: Boolean(card?.querySelector('[data-act=pick-none]')),
      inBuildGroup: Boolean(card?.closest('.run-group[data-group=build]')),
    };
  })()`,
);
check(
  '挑产物卡片：默认全选、能全选/全不选、有继续按钮',
  pick?.hasCard && pick.inBuildGroup === true && pick.title.includes('选择打包产物') && pick.boxes === 2 && pick.checked === 2 && /2 \/ 2/.test(pick.count) && pick.hasConfirm && pick.hasAll && pick.hasNone,
  `${pick?.title}｜${pick?.boxes} 个勾选框，默认选 ${pick?.checked}｜${pick?.count}｜继续 ${pick?.hasConfirm}｜在打包组里 ${pick?.inBuildGroup}`,
);

const afterNone = await evaluate(
  ws,
  `(() => {
    document.querySelector('[data-act=pick-none]')?.click();
    return document.querySelector('[data-pick-count]')?.innerText?.trim() || '';
  })()`,
);
check('点「全不选」计数会变成 0', /0 \/ 2/.test(afterNone || ''), `计数 ${afterNone}`);

await evaluate(ws, `document.querySelector('[data-act=pick-all]')?.click()`);
await sleep(150);
const afterAll = await evaluate(ws, `document.querySelector('[data-pick-count]')?.innerText?.trim() || ''`);
check('点「全选」又回到全选', /2 \/ 2/.test(afterAll || ''), `计数 ${afterAll}`);

await evaluate(ws, `document.querySelector('[data-act=pick-confirm]')?.click()`);
await sleep(2500);
const afterPick = await fetch(`${BASE}/api/run/${pickRunId}`).then((res) => res.json());
check('点「继续发布」后运行不再停在等待', afterPick.status !== 'waiting' && Array.isArray(afterPick.choices?.artifacts) && afterPick.choices.artifacts.length === 2, `状态 ${afterPick.status}，选了 ${afterPick.choices?.artifacts?.length} 个`);

// 11a) 点「开始发布」先弹出「确认要提交的内容」，取消就不发
const prDir0 = 'E:\\AIAgentWorkspace\\Project\\git-branch-tool';
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/?dir=${encodeURIComponent(prDir0)}`)}; true`);
await sleep(2500);
const beforeRuns = (await fetch(`${BASE}/api/history`).then((r) => r.json())).items.length;
const reviewPanel = await evaluate(
  ws,
  `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelector('[data-card-id=market]')) break;
      await sleep(250);
    }
    document.querySelector('[data-act=start]')?.click();
    await sleep(600);
    const modal = document.querySelector('#modal');
    const out = {
      hidden: modal.hidden,
      title: modal.querySelector('.modal-title')?.innerText || '',
      blocks: [...modal.querySelectorAll('[data-review-target]')].map((b) => b.dataset.reviewTarget),
      keys: [...modal.querySelectorAll('[data-review-key]')].map((c) => c.dataset.reviewKey),
      values: [...modal.querySelectorAll('[data-review-key]')].map((c) => String(c.value).slice(0, 24)),
    };
    modal.querySelector('[data-close]')?.click();
    await sleep(300);
    out.closedAgain = document.querySelector('#modal').hidden;
    return out;
  })()`,
);
const afterRuns = (await fetch(`${BASE}/api/history`).then((r) => r.json())).items.length;
check(
  '点「开始发布」先确认要提交的文字，取消就不发',
  reviewPanel?.hidden === false &&
    /确认要提交的内容/.test(reviewPanel?.title || '') &&
    (reviewPanel?.blocks || []).includes('market') &&
    (reviewPanel?.keys || []).includes('prTitle') &&
    (reviewPanel?.keys || []).includes('prBody') &&
    /^Add /.test(String(reviewPanel?.values?.[0] || '')) &&
    reviewPanel?.closedAgain === true &&
    afterRuns === beforeRuns,
  `面板「${reviewPanel?.title}」｜块 ${(reviewPanel?.blocks || []).join(',')}｜字段 ${(reviewPanel?.keys || []).join(',')}｜首值 ${String(reviewPanel?.values?.[0] || '').slice(0, 20)}｜关闭 ${reviewPanel?.closedAgain}｜运行 ${beforeRuns} → ${afterRuns}`,
);

// 11b) 确认面板的「确认，开始发布」真能点（拦下 /api/run，别真发出去）
const confirmRun = await evaluate(
  ws,
  `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const realFetch = window.fetch;
    window.__sentRun = null;
    window.fetch = (url, init) => {
      if (String(url).includes('/api/run') && init?.method === 'POST') {
        const body = JSON.parse(init.body);
        window.__sentRun = body;
        const fake = { id: 'uicheckconfirm1', dir: body.dir, status: 'running', steps: [], targets: body.targets, targetIds: body.targets, percent: 0 };
        return Promise.resolve(new Response(JSON.stringify({ runId: fake.id, run: fake }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      return realFetch(url, init);
    };
    document.querySelector('[data-act=start]')?.click();
    await sleep(500);
    const modal = document.querySelector('#modal');
    const field = modal.querySelector('[data-review-key=prTitle]');
    const editKey = field ? 'prTitle' : 'title';
    const edit = modal.querySelector('[data-review-key=' + editKey + ']');
    const typed = '界面测试改过的标题';
    if (edit) {
      edit.value = typed;
      edit.dispatchEvent(new Event('input', { bubbles: true }));
    }
    modal.querySelector('[data-act=review-start]')?.click();
    await sleep(900);
    const sent = window.__sentRun;
    window.fetch = realFetch;
    return {
      modalHidden: document.querySelector('#modal').hidden,
      typed,
      carried: String(sent?.options?.market?.prTitle || sent?.options?.['github-release']?.title || ''),
      hash: location.hash,
    };
  })()`,
);
check(
  '确认面板的「确认，开始发布」能点到，改过的文字带进这次发布',
  confirmRun?.modalHidden === true && confirmRun?.carried === confirmRun?.typed && /^#run\//.test(confirmRun?.hash || ''),
  `弹窗关闭 ${confirmRun?.modalHidden}｜带过去「${confirmRun?.carried}」｜hash ${confirmRun?.hash}`,
);
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/?dir=${encodeURIComponent('E:\\AIAgentWorkspace\\Project\\git-branch-tool')}`)}; true`);
await sleep(1800);

// 11) 市场卡的 PR 标题 / 内容能改，重算也不会被冲掉
const prDir = 'E:\\AIAgentWorkspace\\Project\\git-branch-tool';
await evaluate(ws, `location.href = ${JSON.stringify(`${BASE}/?dir=${encodeURIComponent(prDir)}`)}; true`);
await sleep(2500);
const prFields = await evaluate(
  ws,
  `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelector('[data-card-id=market]')) break;
      await sleep(250);
    }
    const card = document.querySelector('[data-card-id=market]');
    if (!card) return { error: '没有市场卡' };
    if (card.classList.contains('collapsed')) card.querySelector('.target-head, .card-head, header')?.click();
    await sleep(600);
    const field = () => document.querySelector('[data-card-id=market] input[data-key=prTitle]');
    const bodyOf = () => document.querySelector('[data-card-id=market] textarea[data-key=prBody]');
    if (!field() || !bodyOf()) return { error: '没找到 PR 标题或内容输入框' };
    const before = { title: field().value, bodyHead: bodyOf().value.split(String.fromCharCode(10))[0], rows: bodyOf().rows };
    const input = field();
    input.value = '改过的标题';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(1800);
    document.querySelector('[data-card-recheck=market]')?.click();
    await sleep(1800);
    const card2 = document.querySelector('[data-card-id=market]');
    if (card2?.classList.contains('collapsed')) card2.querySelector('.target-head, .card-head, header')?.click();
    await sleep(500);
    return { before, after: field()?.value || '' };
  })()`,
);
check(
  '市场卡能改 PR 标题和内容，重算不会把手改的标题冲掉',
  !prFields?.error && /^Add /.test(prFields?.before?.title || '') && prFields?.before?.rows === 9 && prFields?.after === '改过的标题',
  prFields?.error || `默认「${prFields?.before?.title}」｜首行 ${String(prFields?.before?.bodyHead).slice(0, 30)}｜${prFields?.before?.rows} 行｜重算后「${prFields?.after}」`,
);

await seedScript(null).catch(() => null);
await post('/api/projects/close', { dir: pickDir });
await rm(path.join(process.env.PUBLISH_TOOLS_DATA || '.data', 'runs', `${pickRunId}.json`), { force: true });
await rm(path.join(process.env.PUBLISH_TOOLS_DATA || '.data', 'build', pickRunId), { recursive: true, force: true });
await rm(pickDir, { recursive: true, force: true });
await fetch(`${BASE}/api/history`).catch(() => null);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
ws.close();
child.kill('SIGKILL');
process.exit(failed.length ? 1 : 0);
