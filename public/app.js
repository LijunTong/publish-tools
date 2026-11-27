/* 发布台前端 —— 无构建、无框架，全部按后端适配器声明的字段渲染 */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  boot: null,
  filter: '',
  selected: '',
  inspect: null,
  loadingInspect: false,
  sel: { bump: 'none', targets: new Set(), options: {} },
  // 用户亲手改过的字段（'目标::字段'），重算时不要把服务端的默认值盖回去
  dirty: {},
  view: 'project',
  run: null,
  runId: '',
  es: null,
  pollTimer: null,
  openLogs: new Set(),
  esErrors: 0,
  langs: null,
  langDraft: null,
  rbPlan: null,
  // 哪几张卡是展开的（默认折叠，只留一行结论）
  expanded: new Set(),
};

const ICONS = {
  market: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h18l-1.6 9.2a2 2 0 0 1-2 1.8H6.6a2 2 0 0 1-2-1.8Z"/><path d="M8.5 9V6.5a3.5 3.5 0 0 1 7 0V9"/></svg>',
  npm: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 21 8v8l-9 5-9-5V8Z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>',
  'github-release': '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.6 13.4 12 22l-8.6-8.6a5.5 5.5 0 0 1 7.8-7.8l.8.8.8-.8a5.5 5.5 0 0 1 7.8 7.8Z"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>',
  external: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="m20 4-9 9"/><path d="M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5m6 6-6-6 6-6"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m4 12 5 5L20 6"/></svg>',
  folder: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
  flame: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22c4 0 7-2.7 7-6.5 0-4.5-4.5-6-5.5-11-2.5 2-4 4.5-4 6.5 0 1 .3 1.8.8 2.5-1.3-.3-2.3-1.5-2.3-3C6 12 5 13.5 5 15.5 5 19.3 8 22 12 22Z"/></svg>',
  build: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 12 3l9 5.5V16l-9 5-9-5Z"/><path d="m3 8.5 9 5 9-5M12 13.5V21"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6"/><path d="M20 5v6h-6"/></svg>',
};

/* ---------------------------------- 工具 ---------------------------------- */
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

let toastTimer = null;
function toast(text, bad = false) {
  const node = $('#toast');
  node.textContent = text;
  node.className = `toast show${bad ? ' bad' : ''}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.className = 'toast';
    setTimeout(() => {
      node.hidden = true;
    }, 220);
  }, bad ? 5200 : 2800);
}

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function verTag(version) {
  const text = String(version || '').trim();
  return text ? `v${esc(text)}` : 'v—';
}

function initials(name) {
  const raw = String(name || '?').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, ' ');
  const words = raw.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2);
  return (words[0][0] + words[1][0]).toUpperCase();
}

function nextVersion(version, level) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || '').trim());
  if (!m) return '';
  let [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (level === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (level === 'minor') {
    minor += 1;
    patch = 0;
  } else if (level === 'patch') {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function timeAgo(iso) {
  const at = new Date(iso).getTime();
  if (!at) return '';
  const diff = Math.max(0, Date.now() - at);
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

function shortTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

// 时间字段可能是毫秒数，也可能是 ISO 字符串
function ts(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : 0;
}

// 路径比较：Windows 下大小写与分隔符都不敏感
function samePath(a, b) {
  const norm = (value) =>
    String(value || '')
      .replace(/[\\/]+/g, '\\')
      .replace(/\\$/, '')
      .toLowerCase();
  return norm(a) === norm(b);
}

function elapsed(step) {
  const start = ts(step.startedAt);
  if (!start) return '';
  const end = ts(step.endedAt) || Date.now();
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s`;
}

/* ---------------------------------- 启动 ---------------------------------- */
// 调试句柄：ui-check 和排查时可以直接读 state，不影响界面
if (typeof window !== 'undefined') window.__pt = { state };

async function boot() {
  try {
    state.boot = await api('/api/state');
  } catch (err) {
    $('#boot').innerHTML = `<span style="color:#fca5a5">读取失败：${esc(err.message)}</span>`;
    return;
  }
  $('#boot').hidden = true;
  buildRecentSlot();
  loadLanguages().catch(() => {});
  renderTopbar();
  renderProjects();
  renderRecent();

  // 地址栏带 #run/<id> 时直接回到那次发布（刷新页面不丢视图）
  const hashId = runIdFromHash();
  if (hashId && (await openRunById(hashId))) return;

  // 地址栏带 ?lang=1 打开语言档案，?lang=<id> 直接编辑那个档案
  // ?browse=1 / ?browse=<dir>：直接打开目录浏览器（截图与深链都用得上）
  const browseParam = new URLSearchParams(location.search).get('browse');
  if (browseParam) openProjectFlow(browseParam === '1' ? '' : browseParam);

  const langParam = new URLSearchParams(location.search).get('lang');
  if (langParam) {
    try {
      const data = await loadLanguages();
      if (langParam === '1') renderLangList(data);
      else {
        const item = (data.items || []).find((entry) => entry.id === langParam);
        if (item) openLanguageEditor(item.profile, { isNew: false, builtin: item.builtin });
        else renderLangList(data);
      }
    } catch (err) {
      toast(err.message, true);
    }
  }

  // 地址栏带 ?dir=<项目目录> 时直接选中它（可以收藏成「发布这个项目」的快捷方式）
  // ?script=1 配合 ?dir= 用：直接打开那个项目的打包脚本弹窗（截图与深链都用得上）
  const wanted = new URLSearchParams(location.search).get('dir');
  if (wanted) {
    const hit = state.boot.projects.find((p) => samePath(p.dir, wanted));
    if (hit) {
      await selectProject(hit.dir);
      if (new URLSearchParams(location.search).get('script') === '1') {
        await openScriptEditor().catch((err) => toast(err.message, true));
      }
      return;
    }
  }

  const last = localStorage.getItem('publish-tools:last-project') || '';
  const { projects } = state.boot;
  const pick = projects.find((p) => p.dir === last) || projects[0];
  if (pick) {
    await selectProject(pick.dir);
    if (new URLSearchParams(location.search).get('script') === '1') {
      await openScriptEditor().catch((err) => toast(err.message, true));
    }
  } else {
    renderPanel();
  }
}

function buildRecentSlot() {
  if ($('#recent')) return;
  const wrap = document.createElement('div');
  wrap.id = 'recent';
  wrap.className = 'recent-list';
  const foot = $('.sidebar-foot');
  if (foot) foot.prepend(wrap);
}

/* ---------------------------------- 顶栏 ---------------------------------- */
function renderTopbar() {
  const data = state.boot;
  if (!data) return;
  // 不再扫描整棵目录树：这里只负责「打开项目」
  $('#root-label').textContent = '打开项目';
  $('#root-btn').title = '从磁盘里挑一个项目目录';

  const gh = data.credentials?.github || {};
  const npm = data.credentials?.npm || {};
  const okCount = [gh.ok, npm.ok].filter(Boolean).length;
  const dot = $('#creds-dot');
  dot.className = `dot ${okCount === 2 ? 'ok' : 'bad'}`;
  $('#creds-label').textContent =
    okCount === 2 ? `GitHub · npm 就绪` : gh.ok ? 'npm 未登录' : npm.ok ? 'GitHub 未登录' : '凭据待配置';
  renderLangLabel();
}

function renderLangLabel() {
  const label = $('#lang-label');
  if (!label) return;
  const count = state.langs?.items?.length;
  label.textContent = count ? `${count} 种语言` : '语言';
}

/* --------------------------------- 项目列表 -------------------------------- */
function renderProjects() {
  const list = $('#project-list');
  if (!list) return;
  const data = state.boot;
  if (!data) return;

  const all = data.projects || [];
  if (!all.length) {
    list.innerHTML = `<div class="empty" style="min-height:200px">
      <div class="empty-icon">${ICONS.folder}</div>
      <h2>还没有打开项目</h2>
      <p>点右上角「打开项目」，挑一个项目目录（比如 E:\\AIAgentWorkspace\\Project\\Something）</p>
    </div>`;
    return;
  }

  const keyword = state.filter.trim().toLowerCase();
  const items = all.filter((item) => {
    if (!keyword) return true;
    return (
      String(item.name).toLowerCase().includes(keyword) ||
      String(item.displayName).toLowerCase().includes(keyword) ||
      String(item.description).toLowerCase().includes(keyword)
    );
  });

  if (!items.length) {
    list.innerHTML = `<div class="empty" style="min-height:200px">
      <div class="empty-icon">${ICONS.folder}</div>
      <h2>没有匹配的项目</h2>
      <p>换个关键词试试</p>
    </div>`;
    return;
  }

  list.innerHTML = items
    .map((item) => {
      const badges = new Set((item.badges || []).filter((b) => b.ok).map((b) => b.id));
      const active = state.selected === item.dir;
      return `<button class="project${active ? ' active' : ''}" data-dir="${esc(item.dir)}" title="${esc(item.dir)}">
        <span class="project-avatar">${esc(initials(item.displayName || item.name))}</span>
        <span class="project-text">
          <span class="project-name">${esc(item.displayName || item.name)}</span>
          <span class="project-meta">
            ${item.langShort ? `<span class="lang-pill" style="border-color:${esc(item.langColor || '#475569')}66;color:${esc(item.langColor || '#94a3b8')}">${esc(item.langShort)}</span>` : '<span class="lang-pill none">无档案</span>'}
            <span class="project-ver" title="${item.version ? `v${esc(item.version)}` : '没读到版本号'}">${item.version ? `v${esc(item.version)}` : 'v—'}</span>
            ${item.private ? '<span title="package.json 里写了 private: true">私有</span>' : ''}
          </span>
        </span>
        <span class="badge-dots">
          <i class="badge-dot ${badges.has('build') ? 'on' : ''}" title="打包"></i>
          <i class="badge-dot ${badges.has('npm') ? 'on' : ''}" title="npm"></i>
          <i class="badge-dot ${badges.has('github-release') ? 'on release' : ''}" title="Release"></i>
        </span>
        ${item.error ? `<span class="project-warn" title="${esc(item.error)}">!</span>` : ''}
        <span class="project-close" data-close-project="${esc(item.dir)}" title="从列表里拿掉">×</span>
      </button>`;
    })
    .join('');
}

function renderRecent() {
  const wrap = $('#recent');
  if (!wrap) return;
  const items = state.boot?.recent || [];
  if (!items.length) {
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML =
    `<div class="section-label" style="margin:12px 4px 6px;font-size:10.5px">最近发布</div>` +
    items
      .slice(0, 4)
      .map(
        (item) => `<button class="recent-item" data-recent="${esc(item.dir)}" title="${esc(item.dir)}">
          <span class="dot ${item.status === 'done' ? 'ok' : 'bad'}" style="width:5px;height:5px"></span>
          <span class="recent-name">${esc(item.name)} <span style="color:#64748b">${verTag(item.version)}</span></span>
          <span class="recent-when">${esc(timeAgo(item.at))}</span>
        </button>`,
      )
      .join('');
}

/* ---------------------------------- 主面板 -------------------------------- */
// 底部条单独成函数：单卡重算时只换这一条，不整页重画
function actionBarHtml() {
  const info = state.inspect;
  if (!info) return '';
  const flowOrder = info.flow?.order || [];
  const rankOf = (target) => {
    const at = flowOrder.indexOf(target.id);
    return at < 0 ? 999 : at;
  };
  const selectedTargets = info.targets
    .filter((t) => !t.auto && state.sel.targets.has(t.id))
    .sort((a, b) => rankOf(a) - rankOf(b));
  const bump = state.sel.bump;
  const project = info.project || {};
  const targetVersion =
    bump === 'none'
      ? project.version
      : info.bump?.options?.find((opt) => opt.level === bump)?.value || nextVersion(project.version, bump);

  // 勾了什么就写什么：不再自己编「打包 + N 个平台」这种概数
  const onlyBuild = selectedTargets.length === 1 && selectedTargets[0].id === 'build';
  const summary = selectedTargets.length ? selectedTargets.map((t) => t.title).join(' + ') : '还没有勾选';
  const versionNote =
    bump === 'none'
      ? project.version ? `版本不变 · ${project.version}` : '版本不变'
      : `${project.version || '—'} → ${targetVersion}`;
  const blocked = selectedTargets.filter((t) => t.blocked);

  return `<div class="action-bar">
      <div class="action-summary">
        <strong>${esc(summary)}</strong>
        <span>${esc(selectedTargets.length ? versionNote : '勾选上面的卡片后开始')}</span>
      </div>
      <div class="action-buttons">
        ${blocked.length ? `<button class="btn btn-ghost" disabled title="${esc(blocked.map((t) => t.title).join('、'))} 有阻塞项">有阻塞项</button>` : ''}
        <button class="btn btn-primary" data-act="start" ${selectedTargets.length && !blocked.length ? '' : 'disabled'}>
          ${onlyBuild ? '开始打包' : '开始发布'} ${ICONS.arrow}
        </button>
      </div>
    </div>`;
}

function renderPanel() {
  const panel = $('#panel');
  if (!panel) return;

  if (state.view === 'run') {
    renderRun(panel);
    return;
  }

  if (!state.selected) {
    panel.innerHTML = `<div class="empty">
      <div class="empty-icon">${ICONS.flame}</div>
      <h2>从左边的列表里选一个项目</h2>
      <p>选好之后这里会列出它能发到哪些平台，你只需要勾选、点发布。</p>
    </div>`;
    return;
  }

  if (state.loadingInspect || !state.inspect || state.inspect.project.dir !== state.selected) {
    panel.innerHTML = `<div class="panel-inner">
      <div class="skeleton" style="height:64px;margin-bottom:16px"></div>
      <div class="skeleton" style="height:120px;margin-bottom:12px"></div>
      <div class="skeleton" style="height:120px;margin-bottom:12px"></div>
      <div class="skeleton" style="height:120px"></div>
    </div>`;
    return;
  }

  const info = state.inspect;
  const project = info.project;
  const git = info.git || {};
  const selectedTargets = info.targets.filter((t) => state.sel.targets.has(t.id));
  const bump = state.sel.bump;
  const targetVersion =
    bump === 'none'
      ? project.version
      : info.bump?.options?.find((opt) => opt.level === bump)?.value || nextVersion(project.version, bump);

  const headHtml = `
    <div class="panel-head">
      <div style="min-width:0">
        <div class="panel-title">
          <h1>${esc(project.name)}</h1>
          ${
            project.version
              ? `<span class="meta-chip"><code>v${esc(project.version)}</code></span>`
              : '<span class="meta-chip warn">没有版本号</span>'
          }
          ${project.private ? '<span class="meta-chip warn" title="package.json 里写了 private: true：npm 不能发布它，其他平台不受影响">私有 <code>package.json</code></span>' : ''}
          ${
            project.language
              ? `<span class="meta-chip lang" style="border-color:${esc(project.language.color)}66;color:${esc(project.language.color)}">${esc(project.language.title)}</span>`
              : '<span class="meta-chip warn">没有语言档案</span>'
          }
          ${project.versionFile ? `<span class="meta-chip">版本写在 <code>${esc(project.versionFile)}</code></span>` : ''}
        </div>
        ${project.description ? `<p class="panel-desc">${esc(project.description)}</p>` : ''}
        <div class="meta-row">
          ${git.isRepo ? `<span class="meta-chip">${esc(git.slug || '本地仓库')}</span>` : '<span class="meta-chip warn">不是 git 仓库</span>'}
          ${git.branch ? `<span class="meta-chip">分支 <code>${esc(git.branch)}</code></span>` : ''}
          ${git.dirty ? `<span class="meta-chip warn">${git.dirtyCount} 个改动未提交</span>` : git.isRepo ? '<span class="meta-chip ok">工作区干净</span>' : ''}
          ${git.behind > 0 ? `<span class="meta-chip warn">落后远端 ${git.behind}</span>` : ''}
          <span class="meta-chip">${esc(project.dir)}</span>
        </div>
      </div>
      <button class="btn btn-ghost btn-sm" data-act="reinspect">重新检测</button>
    </div>`;

  // 哪些级别可选、升完是多少，由服务端按语言档案算（.NET 四段版本也在服务端处理）
  const LEVEL_LABEL = { none: '不改版本', patch: '补丁', minor: '次版本', major: '主版本' };
  const serverBump = Array.isArray(info.bump?.options) ? info.bump.options : [];
  const bumpOptions = serverBump.length
    ? serverBump.map((opt) => ({
        value: opt.level,
        label: LEVEL_LABEL[opt.level] || opt.level,
        sub: opt.value || '',
      }))
    : [{ value: 'none', label: '不改版本', sub: project.version || '' }];

  const bumpHtml = `
    <div class="section-label">版本号</div>
    <div class="segmented">
      ${bumpOptions
        .map(
          (opt) =>
            `<button class="seg${bump === opt.value ? ' on' : ''}" data-bump="${opt.value}" ${opt.sub ? '' : 'disabled'}>
              ${esc(opt.label)}${opt.sub && opt.value !== 'none' ? `<span class="seg-sub">${esc(opt.sub)}</span>` : ''}
            </button>`,
        )
        .join('')}
    </div>
    <div class="bump-hint">${
      bump === 'none'
        ? `${esc(info.bump?.reason || '')}`
        : info.bump?.source === 'git-tag'
          ? `发布会打一个 <code style="color:#86efac">${esc(targetVersion)}</code> 的 tag`
          : `发布会把 <code>${esc(info.bump?.file || '版本文件')}</code> 改成 <code style="color:#86efac">${esc(targetVersion)}</code> 并自动提交一次`
    }</div>`;

  // 自动目标（推代码）不单独出卡片，只在上面留一行灰字说明
  const flow = info.flow || {};
  const cardOrder = flow.cardOrder || [];
  const rankOfCard = (card) => {
    const at = cardOrder.indexOf(card.id);
    return at < 0 ? 999 : at;
  };
  const visibleCards = info.targets.filter((card) => !card.auto).sort((a, b) => rankOfCard(a) - rankOfCard(b));
  const autoNames = (flow.autoTargets || [])
    .map((item) => (typeof item === 'string' ? info.targets.find((t) => t.id === item)?.title : item.title))
    .filter(Boolean);
  const autoHint = autoNames.length
    ? `<div class="auto-hint">${esc(autoNames.join('、'))}<span>会自动带上，先把提交推到 GitHub</span></div>`
    : '';
  const cardsHtml = `${autoHint}${visibleCards.map((card) => targetCard(card)).join('')}`;

  const actionHtml = actionBarHtml();

  const panelEl = $('#panel');
  panelEl.innerHTML = `<div class="panel-inner">${headHtml}${bumpHtml}<div class="section-label">打包与发布</div>${cardsHtml}${actionHtml}</div>`;
}

function fieldControl(targetId, field) {
  const value = state.sel.options[targetId]?.[field.key];
  if (field.type === 'select') {
    return `<div class="field">
      <div class="field-label">${esc(field.label)} ${field.hint ? `<span class="field-hint">${esc(field.hint)}</span>` : ''}</div>
      <select class="control" data-opt="${esc(targetId)}" data-key="${esc(field.key)}">
        ${(field.options || [])
          .map(
            (opt) =>
              `<option value="${esc(opt.value)}" ${String(value) === String(opt.value) ? 'selected' : ''}>${esc(opt.label)}</option>`,
          )
          .join('')}
      </select>
    </div>`;
  }
  if (field.type === 'switch') {
    return `<div class="field-row"><div><div class="field-label" style="margin:0">${esc(field.label)}</div>
      ${field.hint ? `<div class="field-hint">${esc(field.hint)}</div>` : ''}</div>
      <label class="switch"><input type="checkbox" data-opt="${esc(targetId)}" data-key="${esc(field.key)}" ${value ? 'checked' : ''}><span></span></label></div>`;
  }
  if (field.type === 'textarea') {
    return `<div class="field">
      <div class="field-label">${esc(field.label)} ${field.hint ? `<span class="field-hint">${esc(field.hint)}</span>` : ''}</div>
      <textarea class="control" rows="${Number(field.rows) || 6}" data-opt="${esc(targetId)}" data-key="${esc(field.key)}">${esc(value || '')}</textarea>
    </div>`;
  }
  const type = field.type === 'number' ? 'number' : 'text';
  return `<div class="field">
    <div class="field-label">${esc(field.label)} ${field.hint ? `<span class="field-hint">${esc(field.hint)}</span>` : ''}</div>
    <input class="control" type="${type}" data-opt="${esc(targetId)}" data-key="${esc(field.key)}" value="${esc(value ?? '')}" />
  </div>`;
}

function targetCard(card) {
  const on = state.sel.targets.has(card.id);
  const unavailable = !card.detect?.ok;
  const icon = ICONS[card.id] || ICONS.npm;
  const expanded = state.expanded.has(card.id);
  // 折叠时一行就要说清「能不能发」：有阻塞就报阻塞，否则报检查结果
  const blockedItem = (card.items || []).find((item) => item.level === 'block');
  const warnItem = (card.items || []).find((item) => item.level === 'warn');
  const summaryText = !card.detect?.ok
    ? card.detect?.reason || '当前项目不适用'
    : card.error
      ? `检查出错：${card.error}`
      : blockedItem
        ? blockedItem.title
        : card.fields?.length && on
          ? warnItem
            ? warnItem.title
            : '按推荐的设置就行'
          : warnItem
            ? warnItem.title
            : `${(card.items || []).length} 项检查通过`;
  // 「打包」卡额外给一个入口：这个项目自己的打包脚本（不改语言档案，只影响这个目录）
  const scriptBtn =
    card.id === 'build'
      ? `<button class="card-script" data-card-script="1" title="给这个项目单独写打包命令">${
          state.inspect?.project?.script ? '改脚本' : '编辑脚本'
        }</button>`
      : '';

  const checks = (card.items || [])
    .map((item) => {
      const cls = item.level === 'block' ? 'block' : item.level === 'warn' ? 'warn' : 'ok';
      const glyph = cls === 'ok' ? '✓' : cls === 'warn' ? '!' : '×';
      return `<div class="check ${cls}">
        <span class="check-ico">${glyph}</span>
        <span><span class="check-title">${esc(item.title)}</span>${
          item.detail ? `<div class="check-detail">${esc(item.detail)}</div>` : ''
        }</span>
      </div>`;
    })
    .join('');

  const body = unavailable
    ? `<div class="target-reason">${ICONS.folder}<span>${esc(card.detect?.reason || '当前项目不适用')}</span></div>`
    : card.error
      ? `<div class="target-reason"><span>检查出错：${esc(card.error)}</span></div>`
      : `${(card.fields || []).map((field) => fieldControl(card.id, field)).join('')}${
          checks ? `<div class="checks">${checks}</div>` : ''
        }`;

  return `<article class="target${on ? ' on' : ''}${unavailable ? ' unavailable' : on ? '' : ' off'}${expanded ? '' : ' collapsed'}" data-card-id="${esc(card.id)}" draggable="true">
    <div class="target-head" data-card-toggle="${esc(card.id)}">
      <span class="card-drag" title="按住拖动，改发布顺序">⋮⋮</span>
      <div class="target-icon">${icon}</div>
      <div class="target-text">
        <div class="target-title">${esc(card.title)}</div>
        <div class="target-blurb">${esc(expanded ? card.blurb || '' : summaryText)}</div>
      </div>
      ${scriptBtn}
      <button class="card-recheck" data-card-recheck="${esc(card.id)}" title="重新检测这张卡">${ICONS.refresh}</button>
      <label class="switch">
        <input type="checkbox" data-target="${esc(card.id)}" ${on ? 'checked' : ''} ${unavailable ? 'disabled' : ''}>
        <span></span>
      </label>
      <span class="card-caret" aria-hidden="true">${expanded ? '▾' : '▸'}</span>
    </div>
    <div class="target-body">${body}</div>
  </article>`;
}

/* ---------------------------------- 运行 ---------------------------------- */
const STEP_GLYPH = { pending: '·', running: '◐', done: '✓', failed: '×', cancelled: '−', skipped: '→' };

function hasUndo(run) {
  const undo = run?.undo || {};
  return Object.values(undo).some((list) => Array.isArray(list) && list.length > 0);
}

/** 每个平台能不能自动回滚、不能的话手动怎么做 —— 都显示在它自己那一组下面 */
function rollbackHtml(run, id) {
  const undo = (run.undo || {})[id] || [];
  const progress = (run.rollbacks || {})[id];
  if (!undo.length && !progress) return '';
  if (run.status === 'running' || run.status === 'pending') return '';

  const plan = (state.rbPlan || {})[id];
  const canAuto = progress ? progress.canAuto : Boolean(plan?.canAuto);
  const manual = progress?.manual?.length ? progress.manual : plan?.manual || [];
  const note = progress?.note || plan?.note || '';
  const title = progress
    ? { running: '正在回滚…', done: '已回滚', failed: '回滚没做完' }[progress.status] || '回滚'
    : canAuto
      ? '这次改动可以撤销'
      : '这次改动撤不回来';
  // 能自动撤的是绿色，只能手动的是琥珀色，别让人误以为点了就会还原
  const tone = progress ? (progress.status === 'done' ? 'ok' : progress.status === 'failed' ? 'bad' : 'busy') : canAuto ? 'ok' : 'warn';

  const items = (progress?.items || [])
    .map(
      (item) =>
        `<div class="rb-item ${esc(item.status)}"><span class="rb-mark">${
          item.status === 'done' ? '✓' : item.status === 'failed' ? '×' : item.status === 'running' ? '·' : '·'
        }</span><span class="rb-label">${esc(item.label)}</span>${
          item.error ? `<span class="rb-item-error">${esc(item.error)}</span>` : ''
        }</div>`,
    )
    .join('');
  const manualHtml = manual.length
    ? `<div class="rb-manual-title">手动步骤</div><ol class="rb-manual">${manual
        .map((step) => `<li>${esc(step)}</li>`)
        .join('')}</ol>`
    : '';
  // 按钮文案按组说话：版本号是「还原」，打包是「删产物」，平台才是「回滚」
  const actionLabel = id === 'version' ? '还原版本号' : id === 'build' ? '删掉这次产物' : '回滚这个平台';
  const button =
    canAuto && progress?.status !== 'done'
      ? `<button class="btn btn-ghost btn-sm rb-btn" data-rollback="${esc(id)}">${
          progress ? '再试一次' : actionLabel
        }</button>`
      : '';

  return `<div class="rollback ${esc(progress?.status || '')}">
    <div class="rb-head">
      <span class="rb-title ${tone}">${esc(title)}</span>
      ${note ? `<span class="rb-note">${esc(note)}</span>` : ''}
    </div>
    ${items ? `<div class="rb-items">${items}</div>` : ''}
    ${progress?.error ? `<div class="rb-error">${esc(progress.error)}</div>` : ''}
    ${manualHtml}
    ${button}
  </div>`;
}

async function loadRollbackPlan() {
  if (!state.runId) return;
  try {
    const res = await api(`/api/run/${state.runId}/rollback`);
    const map = {};
    for (const item of res.items || []) map[item.id] = item;
    state.rbPlan = map;
    if (state.view === 'run') renderPanel();
  } catch {
    /* 算不出计划不影响看运行结果 */
  }
}

async function rollbackTargets(ids) {
  if (!state.runId) return;
  const what = ids && ids.length ? '这组' : '这次发布';
  if (!window.confirm(`确定回滚${what}吗？会自动删掉这次建的 Release/tag、关掉 PR 等，版本号也会改回去。`)) return;
  try {
    const res = await api(`/api/run/${state.runId}/rollback`, {
      method: 'POST',
      body: { targets: ids || [] },
    });
    if (res.run) state.run = res.run;
    await loadRollbackPlan();
    refreshAfterRun();
    renderPanel();
    toast('回滚完成');
  } catch (err) {
    toast(err.message, true);
  }
}

function renderRun(panel) {
  const run = state.run;
  if (!run) {
    panel.innerHTML = `<div class="empty"><div class="empty-icon">${ICONS.flame}</div><h2>没有正在进行的发布</h2></div>`;
    return;
  }

  const statusText = {
    pending: '准备中',
    running: '发布中',
    done: '已完成',
    failed: '失败',
    cancelled: '已取消',
    waiting: '等你挑产物',
  }[run.status] || run.status;

  const cancelBtn =
    run.status === 'running' || run.status === 'pending'
      ? '<button class="btn btn-danger btn-sm" data-act="cancel">取消</button>'
      : '';

  const stepHtml = (step) => {
    const cls =
      step.status === 'done'
        ? 'done'
        : step.status === 'failed'
          ? 'failed'
          : step.status === 'cancelled'
            ? 'cancelled'
            : step.status === 'skipped'
              ? 'skipped'
              : step.status === 'running'
                ? 'running busy'
                : '';
    const logs = (step.logs || [])
      .slice(-400)
      .map(
        (line) =>
          `<div class="log-line${line.level === 'warn' ? ' warn' : line.level === 'error' ? ' error' : ''}">${esc(
            line.text,
          )}</div>`,
      )
      .join('');
    const open = state.openLogs.has(step.key) || step.status === 'failed';
    return `<div class="step ${cls}" data-step-key="${esc(step.key)}">
      <span class="step-dot">${STEP_GLYPH[step.status] || '·'}</span>
      <div class="step-card">
        <div class="step-head">
          <span class="step-title">${esc(step.title)}</span>
          <span class="step-time">${esc(elapsed(step))}</span>
        </div>
        ${step.progress?.text ? `<div class="step-progress"><span style="flex:none">${esc(step.progress.text)}</span><span class="bar"><i style="width:${Number(step.progress.percent) || 0}%"></i></span><span>${Number(step.progress.percent) || 0}%</span></div>` : ''}
        ${step.note ? `<div class="step-note">${esc(step.note)}</div>` : ''}
        ${step.error ? `<div class="step-error">${esc(step.error)}</div>` : ''}
        ${logs ? `<details class="logs" ${open ? 'open' : ''}><summary>日志 ${step.logs.length} 行</summary><pre data-log="${esc(step.key)}">${logs}</pre></details>` : ''}
      </div>
    </div>`;
  };

  // 按平台把步骤分成几组：打包一组，每个发布平台各一组，谁跑成什么样一眼就能分开看
  const targets = [...(state.boot?.targets || []), ...(state.inspect?.targets || [])];
  const titleOf = (id) => {
    const hit = targets.find((item) => item.id === id)?.title;
    if (hit) return hit;
    if (id === 'build') return '打包';
    if (id === 'version') return '版本号';
    return id;
  };
  // 顺序用这次运行真正执行的顺序（服务端算过依赖），没有就退回注册表顺序
  const runOrder = Array.isArray(run.order) ? run.order : [];
  const order = [
    'version',
    ...(runOrder.length
      ? runOrder
      : ['build', ...targets.map((item) => item.id).filter((id) => id !== 'build')]),
  ];
  const groups = new Map();
  for (const step of run.steps || []) {
    const id = step.targetId || 'version';
    if (!groups.has(id)) {
      groups.set(id, { id, title: step.targetTitle || titleOf(id) || id, steps: [] });
    }
    groups.get(id).steps.push(step);
  }
  const ordered = [...groups.values()].sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const stateOf = (list) => {
    const all = list.map((item) => item.status);
    const doneCount = all.filter((item) => item === 'done').length;
    const skippedCount = all.filter((item) => item === 'skipped').length;
    if (all.includes('failed')) return { cls: 'failed', text: '失败' };
    if (all.includes('running')) return { cls: 'running', text: '进行中' };
    if (all.includes('cancelled')) return { cls: 'cancelled', text: '已取消' };
    if (all.every((item) => item === 'skipped')) return { cls: 'skipped', text: '已跳过' };
    if (all.every((item) => item === 'done' || item === 'skipped')) {
      return { cls: 'done', text: skippedCount ? `完成 · ${skippedCount} 步跳过` : '完成' };
    }
    return { cls: 'pending', text: doneCount ? `已跑 ${doneCount}/${all.length} 步` : '等待' };
  };
  const groupsHtml = ordered
    .map((group) => {
      const st = stateOf(group.steps);
      const stepsHtml = group.steps.map(stepHtml).join('');
      const groupLinks = (run.links || [])
        .filter((link) => link.targetId === group.id)
        .map(
          (link) =>
            `<a class="link-pill" href="${esc(link.url)}" target="_blank" rel="noreferrer">${esc(link.label)}${ICONS.external}</a>`,
        )
        .join('');
      return `<section class="run-group ${st.cls}" data-group="${esc(group.id)}">
        <header class="run-group-head">
          <span class="run-group-dot"></span>
          <span class="run-group-title">${esc(group.title)}</span>
          <span class="run-group-count">${group.steps.length} 步</span>
          <span class="run-group-state">${esc(st.text)}</span>
        </header>
        <div class="timeline">${stepsHtml}</div>
        ${group.id === 'build' ? pickHtml(run) : ''}
        ${groupLinks ? `<div class="run-group-links">${groupLinks}</div>` : ''}
        ${rollbackHtml(run, group.id)}
      </section>`;
    })
    .join('');

  const links = (run.links || [])
    .map(
      (link) =>
        `<a class="link-pill" href="${esc(link.url)}" target="_blank" rel="noreferrer">${esc(link.label)}${ICONS.external}</a>`,
    )
    .join('');

  const onlyBuild = Array.isArray(run.targetIds) && run.targetIds.length === 1 && run.targetIds[0] === 'build';
  let result = '';
  if (run.status === 'done') {
    result = `<div class="result-card done">
      <div class="result-title">${ICONS.check} ${onlyBuild ? '打包完成' : '发布完成'}</div>
      <div class="result-sub">${esc(run.name)} ${verTag(run.version)} ${onlyBuild ? '打包完成，产物留在平台目录里。' : '已经发到你勾选的平台。'}</div>
      ${links ? `<div class="link-row">${links}</div>` : ''}
    </div>`;
  } else if (run.status === 'failed') {
    result = `<div class="result-card failed">
      <div class="result-title">× 发布中断</div>
      <div class="result-sub">${esc(run.error || '有步骤失败，修好之后可以从断点继续。')}</div>
      <div class="link-row">
        <button class="btn btn-primary btn-sm" data-act="resume">重试没成功的</button>
        ${hasUndo(run) ? '<button class="btn btn-ghost btn-sm" data-act="rollback-all">回滚这次发布</button>' : ''}
        <button class="btn btn-ghost btn-sm" data-act="back">回到项目</button>
      </div>
    </div>`;
  } else if (run.status === 'waiting') {
    result = '';
  } else if (run.status === 'cancelled') {
    result = `<div class="result-card">
      <div class="result-title">已取消</div>
      <div class="result-sub">已完成的步骤保留，可以再点继续。</div>
      <div class="link-row">
        <button class="btn btn-ghost btn-sm" data-act="resume">继续</button>
        ${hasUndo(run) ? '<button class="btn btn-ghost btn-sm" data-act="rollback-all">回滚这次发布</button>' : ''}
      </div>
    </div>`;
  }

  panel.innerHTML = `<div class="panel-inner">
    <div class="run-head">
      <button class="back-btn" data-act="back" title="返回">${ICONS.back}</button>
      <div style="flex:1;min-width:0">
        <div class="panel-title"><h1>${esc(run.name)}</h1><span class="meta-chip"><code>${verTag(run.version)}</code></span></div>
        <div class="meta-row" style="margin-top:6px">
          <span class="run-status ${esc(run.status)}">${run.status === 'running' ? '<span class="pulse"></span>' : ''}${esc(statusText)}</span>
          <span class="meta-chip">${esc(timeAgo(run.startedAt))}开始</span>
        </div>
      </div>
      ${cancelBtn}
    </div>
    <div class="progress-line ${esc(run.status)}"><i style="width:${Number(run.percent) || 0}%"></i></div>
    <div class="section-label">步骤</div>
    <div class="run-groups">${groupsHtml}</div>
    ${ordered.some((group) => group.id === 'build') ? '' : pickHtml(run)}
    ${result}
  </div>`;
}


/** 打包完停下来挑产物：默认全选，勾掉的就不传 */
function pickHtml(run) {
  if (run.status !== 'waiting' || run.waiting?.kind !== 'artifacts') return '';
  const files = Array.isArray(run.waiting.files) ? run.waiting.files : [];
  if (!files.length) return '';
  const items = files
    .map(
      (file) =>
        `<label class="pick-item" title="${esc(file)}"><input type="checkbox" data-pick data-path="${esc(file)}" checked /><span class="pick-name">${esc(shortPath(run.dir, file))}</span></label>`,
    )
    .join('');
  return `<div class="pick-card">
    <div class="pick-head">
      <div class="pick-title">选择打包产物</div>
      <div class="pick-sub">默认全选当前版本的产物，勾掉的不会传上去。</div>
    </div>
    <div class="pick-tools">
      <button class="btn btn-ghost btn-sm" data-act="pick-all">全选</button>
      <button class="btn btn-ghost btn-sm" data-act="pick-none">全不选</button>
      <span class="pick-count" data-pick-count>已选 ${files.length} / ${files.length}</span>
    </div>
    <div class="pick-list">${items}</div>
    <div class="pick-actions">
      <button class="btn btn-primary" data-act="pick-confirm">继续发布</button>
      <span class="pick-hint">一个都不勾就是只发源码，不上传附件</span>
      <button class="btn btn-ghost btn-sm" data-act="back">回到项目</button>
    </div>
  </div>`;
}

function syncPickCount() {
  const boxes = [...document.querySelectorAll('[data-pick]')];
  if (!boxes.length) return;
  const label = document.querySelector('[data-pick-count]');
  if (label) label.innerText = `已选 ${boxes.filter((box) => box.checked).length} / ${boxes.length}`;
}

async function submitChoice() {
  const run = state.run;
  if (!run) return;
  const paths = [...document.querySelectorAll('[data-pick]')]
    .filter((box) => box.checked)
    .map((box) => box.dataset.path);
  try {
    const res = await api(`/api/run/${run.id}/choice`, { method: 'POST', body: { artifacts: paths } });
    if (res && res.ok === false) {
      toast(res.error || '没能继续发布', true);
      return;
    }
    toast(paths.length ? `选了 ${paths.length} 个文件，继续发布` : '只发源码，继续发布');
    await openRunById(run.id);
  } catch (err) {
    toast(err.message, true);
  }
}

function upsertEvent(event) {
  const run = state.run;
  if (!run) return;
  if (event.type === 'snapshot' && event.run) {
    state.run = event.run;
    return;
  }
  if (event.type === 'step' && event.step) {
    const index = run.steps.findIndex((item) => item.key === event.step.key);
    if (index >= 0) run.steps[index] = { ...run.steps[index], ...event.step };
    else run.steps.push(event.step);
    return;
  }
  if (event.type === 'log' && event.entry) {
    const step = run.steps.find((item) => item.key === event.step);
    if (step) {
      step.logs = step.logs || [];
      step.logs.push(event.entry);
      if (step.logs.length > 600) step.logs.splice(0, step.logs.length - 600);
    }
    return;
  }
  if (event.type === 'step-progress') {
    const step = run.steps.find((item) => item.key === event.step);
    if (step) step.progress = event.progress;
    return;
  }
  if (event.type === 'progress') {
    run.percent = event.percent;
    return;
  }
  if (event.type === 'link' && event.link) {
    run.links = run.links || [];
    if (!run.links.some((item) => item.url === event.link.url)) run.links.push(event.link);
    return;
  }
  if (event.type === 'waiting') {
    run.waiting = event.waiting || null;
    if (run.waiting) run.status = 'waiting';
    return;
  }
  if (event.type === 'choice') {
    run.choices = run.choices || {};
    run.choices.artifacts = event.artifacts || [];
    run.waiting = null;
    return;
  }
  if (event.type === 'done') {
    run.status = event.status || run.status;
    if (event.error) run.error = event.error;
    if (Array.isArray(event.links)) run.links = event.links;
    return;
  }
  if (event.type === 'cancelled') {
    run.status = 'cancelled';
  }
  if (event.type === 'undo' && event.record) {
    run.undo = run.undo || {};
    (run.undo[event.targetId] = run.undo[event.targetId] || []).push(event.record);
    return;
  }
  if (event.type === 'rollback' && event.rollback) {
    run.rollbacks = run.rollbacks || {};
    run.rollbacks[event.rollback.id] = event.rollback;
  }
}

let renderQueued = false;
function scheduleRunRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (state.view === 'run') renderPanel();
  });
}

function connectRun(runId) {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  clearInterval(state.pollTimer);
  state.pollTimer = null;
  state.esErrors = 0;

  const es = new EventSource(`/api/run/${runId}/events`);
  state.es = es;
  es.onmessage = (message) => {
    let event;
    try {
      event = JSON.parse(message.data);
    } catch {
      return;
    }
    upsertEvent(event);
    if (event.type === 'done') {
      scheduleRunRender();
      refreshAfterRun();
      return;
    }
    if (event.type === 'log') {
      const step = state.run?.steps?.find((item) => item.key === event.step);
      const pre = document.querySelector(`pre[data-log="${CSS.escape(event.step || '')}"]`);
      if (pre && step?.status === 'running') {
        const nearBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 60;
        const line = document.createElement('div');
        line.className = `log-line${event.entry.level === 'warn' ? ' warn' : event.entry.level === 'error' ? ' error' : ''}`;
        line.textContent = event.entry.text;
        pre.appendChild(line);
        if (nearBottom) pre.scrollTop = pre.scrollHeight;
        return;
      }
    }
    scheduleRunRender();
  };
  es.onerror = () => {
    state.esErrors += 1;
    if (state.esErrors >= 2 && !state.pollTimer) {
      // 事件流断了就退化成轮询，别让界面停在半路
      state.pollTimer = setInterval(async () => {
        try {
          const snapshot = await api(`/api/run/${state.runId}`);
          if (snapshot) {
            state.run = snapshot;
            scheduleRunRender();
            if (!['running', 'pending'].includes(snapshot.status)) {
              clearInterval(state.pollTimer);
              state.pollTimer = null;
              refreshAfterRun();
            }
          }
        } catch {
          /* 忽略，下次再试 */
        }
      }, 1500);
    }
  };
}

async function refreshAfterRun() {
  try {
    state.boot = await api('/api/state');
    renderRecent();
    renderTopbar();
  } catch {
    /* 不影响结果页 */
  }
}

/* ---------------------------------- 动作 ---------------------------------- */
async function selectProject(dir) {
  if (!dir) return;
  state.selected = dir;
  state.view = 'project';
  state.loadingInspect = true;
  state.inspect = null;
  localStorage.setItem('publish-tools:last-project', dir);
  renderProjects();
  renderPanel();
  try {
    const info = await api('/api/inspect', { method: 'POST', body: { dir } });
    if (state.selected !== dir) return;
    state.inspect = info;
    const enabled = new Set(info.targets.filter((card) => card.enabled).map((card) => card.id));
    const options = {};
    for (const card of info.targets) options[card.id] = { ...(card.options || {}) };
    state.sel = { bump: info.bump?.value || 'none', targets: enabled, options, manualOff: new Set() };
    state.dirty = {};
  } catch (err) {
    if (state.selected !== dir) return;
    state.inspect = null;
    toast(err.message, true);
  } finally {
    state.loadingInspect = false;
    renderPanel();
  }
}

// 服务端的字段默认值 + 用户手改过的值：手改的优先，其它跟着服务端走
function mergeKeptEdits(card) {
  const merged = { ...(card.options || {}) };
  for (const [stamp, value] of Object.entries(state.dirty || {})) {
    const [id, key] = stamp.split('::');
    if (id === card.id) merged[key] = value;
  }
  return merged;
}

// 选项会改变检查项（打包方式、分类、描述……），改完重算；单张卡也能单独重算
async function recheck(onlyId) {
  const dir = state.selected;
  if (!dir || !state.inspect) return;
  const options = {};
  for (const [id, value] of Object.entries(state.sel.options)) options[id] = { ...value };
  if (onlyId) state.cardBusy = onlyId;
  try {
    // 带上当前选的版本号：卡片要按「这次要发的版本」算预览（发布说明标题、tag、产物文件名）
    const info = await api('/api/inspect', {
      method: 'POST',
      body: { dir, bump: state.sel.bump, options },
    });
    if (state.selected !== dir) return;

    if (onlyId) {
      const fresh = (info.targets || []).find((card) => card.id === onlyId);
      if (!fresh) return;
      const targets = (state.inspect.targets || []).map((card) => (card.id === onlyId ? fresh : card));
      state.inspect = { ...state.inspect, targets };
      state.sel.options[onlyId] = mergeKeptEdits(fresh);
      if (!fresh.detect?.ok || fresh.blocked) state.sel.targets.delete(onlyId);
      else if (fresh.enabled && !state.sel.manualOff?.has(onlyId)) state.sel.targets.add(onlyId);
      renderCard(fresh);
      renderActionBar();
      return;
    }

    state.inspect = info;
    const next = new Set();
    for (const card of info.targets) {
      if (!card.detect.ok || card.auto) continue;
      if (card.enabled && !state.sel.manualOff?.has(card.id)) next.add(card.id); // 变合格 → 自动选上
      else if (state.sel.targets.has(card.id) && !card.blocked) next.add(card.id); // 仍可发，保留勾选
    }
    state.sel.targets = next;
    // 服务端返回的是合并后的最终选项，直接采用，避免把旧值盖回去；用户手改过的字段保留
    for (const card of info.targets) state.sel.options[card.id] = mergeKeptEdits(card);
    renderPanel();
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (onlyId) state.cardBusy = '';
  }
}

/** 只重画一张卡，避免整页重渲染把别的输入框光标弄丢 */
function renderCard(card) {
  const node = document.querySelector(`[data-card-id="${card.id}"]`);
  if (!node) {
    renderPanel();
    return;
  }
  const holder = document.createElement('div');
  holder.innerHTML = targetCard(card);
  const fresh = holder.firstElementChild;
  node.replaceWith(fresh);
}

/** 只更新底部条（勾选/阻塞状态变了，但卡片没重画时用） */
function renderActionBar() {
  const bar = document.querySelector('.action-bar');
  if (!bar) {
    renderPanel();
    return;
  }
  const holder = document.createElement('div');
  holder.innerHTML = actionBarHtml();
  bar.replaceWith(holder.firstElementChild);
}

/** 勾选的平台里，哪些字段是「要提交给外部看的文字」（PR / Release 的标题与正文） */
function reviewFieldsOf(card) {
  return (card.fields || [])
    .filter((field) => field.review === true)
    .map((field) => ({ ...field, value: state.sel.options[card.id]?.[field.key] ?? field.default ?? '' }));
}

function reviewCards() {
  const targets = [...state.sel.targets];
  const cards = (state.inspect?.targets || []).filter((card) => targets.includes(card.id) && !card.auto);
  return cards
    .map((card) => ({ card, fields: reviewFieldsOf(card) }))
    .filter((item) => item.fields.length > 0);
}

/** 真要提交之前，先把要发出去的文字摆出来让人确认（改了就按改的提交） */
function openReviewModal() {
  const items = reviewCards();
  const version = state.inspect?.preview?.version || state.inspect?.project?.version || '';
  const modal = $('#modal');
  modal.innerHTML = `<div class="modal-card wide review-card">
    <div class="modal-head"><div class="modal-title">确认要提交的内容</div><button class="back-btn" data-close="1" title="关闭">×</button></div>
    <div class="modal-body">
      <p class="review-summary">${esc(state.inspect?.project?.name || '')}${version ? ` · ${esc(version)}` : ''} · ${items.map((item) => esc(item.card.title)).join(' + ')}</p>
      ${items
        .map(
          (item) => `<div class="review-block" data-review-target="${esc(item.card.id)}">
            <div class="review-title">${esc(item.card.title)}</div>
            ${item.fields
              .map(
                (field) => `<div class="field">
                  <div class="field-label">${esc(field.label)}</div>
                  ${
                    field.type === 'textarea'
                      ? `<textarea class="control" rows="${Number(field.rows) || 8}" data-review-key="${esc(field.key)}">${esc(field.value)}</textarea>`
                      : `<input class="control" type="text" data-review-key="${esc(field.key)}" value="${esc(field.value)}">`
                  }
                </div>`,
              )
              .join('')}
          </div>`,
        )
        .join('')}
      <p class="field-hint">这些文字会原样提交（开 PR / 建 Release）。改完点「确认，开始发布」。</p>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost btn-sm" data-close="1">取消</button>
      <button class="btn btn-primary btn-sm" data-act="review-start">确认，开始发布</button>
    </div>
  </div>`;
  modal.hidden = false;
}

/** 把确认框里的改动写回选项，然后真的开始 */
function confirmReviewAndStart() {
  const blocks = [...document.querySelectorAll('#modal [data-review-target]')];
  for (const block of blocks) {
    const id = block.dataset.reviewTarget;
    state.sel.options[id] = state.sel.options[id] || {};
    for (const control of block.querySelectorAll('[data-review-key]')) {
      state.sel.options[id][control.dataset.reviewKey] = control.value;
      state.dirty[`${id}::${control.dataset.reviewKey}`] = control.value;
    }
  }
  closeModal();
  // 已经确认过了，别再弹一次（之前没带这个标记，会「确认完又弹回来」，看起来像按钮点不动）
  startRun(true);
}

async function startRun(skipReview = false) {
  const info = state.inspect;
  if (!info) return;
  const targets = [...state.sel.targets];
  if (!targets.length) {
    toast('先勾选至少一个发布平台', true);
    return;
  }
  // 有要提交的对外文字时，先让人确认一遍（确认按钮自己再调时会带 skipReview）
  if (!skipReview && reviewCards().length) {
    openReviewModal();
    return;
  }
  const options = {};
  for (const id of targets) options[id] = { ...(state.sel.options[id] || {}) };
  try {
    const res = await api('/api/run', {
      method: 'POST',
      body: {
        dir: info.project.dir,
        // 卡片是按选中档位预览的，运行头也照这个版本显示（真正改文件仍由 bump 步骤做）
        version: info.preview?.version || info.project.version,
        bump: state.sel.bump,
        targets,
        options,
      },
    });
    state.runId = res.runId;
    state.run = res.run;
    state.view = 'run';
    state.openLogs = new Set();
    location.hash = `run/${res.runId}`;
    renderPanel();
    connectRun(res.runId);
  } catch (err) {
    toast(err.message, true);
  }
}

async function cancelRun() {
  if (!state.runId) return;
  try {
    await api(`/api/run/${state.runId}/cancel`, { method: 'POST' });
    toast('已请求取消');
  } catch (err) {
    toast(err.message, true);
  }
}

/** 卡片被拖动后：先按新顺序重画，再把偏好存起来（下次打开还这个顺序） */
async function reorderCards(fromId, toId) {
  const flow = state.inspect?.flow;
  if (!flow) return;
  const ids = (flow.cardOrder || []).filter((id) => id !== fromId);
  const at = ids.indexOf(toId);
  ids.splice(at < 0 ? ids.length : at, 0, fromId);
  flow.cardOrder = ids;
  flow.preferred = ids;
  renderPanel();
  try {
    const res = await api('/api/settings', { method: 'POST', body: { flow: { order: ids } } });
    if (res?.inspect) state.inspect = res.inspect;
  } catch (err) {
    toast(err.message, true);
  }
}

async function resumeRun() {
  if (!state.runId) return;
  try {
    await api(`/api/run/${state.runId}/resume`, { method: 'POST' });
    toast('继续发布');
    connectRun(state.runId);
    renderPanel();
  } catch (err) {
    toast(err.message, true);
  }
}

function runIdFromHash() {
  const match = String(location.hash || '').match(/^#run\/([A-Za-z0-9_-]{4,64})$/);
  return match ? match[1] : '';
}

// 打开任意一次发布（页面刷新、历史记录、地址栏直达都走这里）
// 旧档案里可能有「整组因前置失败被跳过、整体却记成完成」的记录：读出来时按实情显示
function normalizeRunResult(run) {
  if (!run || run.status !== 'done') return run;
  // 老档案没有 skipKind，只能看备注：因前置/同组失败被跳过的都属这一类
  const isDepSkip = (step) =>
    step.status === 'skipped' &&
    (step.skipKind === 'dep' || (!step.skipKind && /^(前置的|同一组前面失败了)/.test(step.note || '')));
  const blocked = (run.steps || []).filter(isDepSkip);
  if (!blocked.length) return run;
  const first = blocked[0];
  return {
    ...run,
    status: 'failed',
    error: run.error || `「${first.targetTitle || first.targetId}」没跑：${first.note || '前置没成功'}`,
  };
}

async function openRunById(id) {
  if (!id) return false;
  try {
    const res = await api(`/api/run/${id}`);
    const run = normalizeRunResult(res.run || res);
    if (!run || !run.id) throw new Error('找不到这次发布');
    state.runId = run.id;
    state.run = run;
    state.view = 'run';
    state.openLogs = new Set();
    state.rbPlan = null;
    if (run.status === 'running' || run.status === 'pending') connectRun(run.id);
    renderPanel();
    if (run.status !== 'running' && run.status !== 'pending') loadRollbackPlan();
    return true;
  } catch (err) {
    toast(err.message, true);
    return false;
  }
}

function backToProject() {
  if (state.es) {
    state.es.close();
    state.es = null;
  }
  clearInterval(state.pollTimer);
  state.pollTimer = null;
  state.view = 'project';
  state.run = null;
  state.runId = null;
  if (location.hash) location.hash = '';
  renderPanel();
}

/* ---------------------------------- 弹层 ---------------------------------- */
function closeModal() {
  const modal = $('#modal');
  modal.hidden = true;
  modal.innerHTML = '';
}

// 「打开项目」直接进目录浏览器：没有扫描目录这一步了
function openProjectPicker() {
  openProjectFlow('');
}

function openCredsModal() {
  const creds = state.boot?.credentials || {};
  const gh = creds.github || {};
  const npm = creds.npm || {};
  const row = (name, item, extra) => `<div class="cred-row">
      <div class="cred-name">${name}</div>
      <div class="cred-value">
        ${item.ok ? `已登录 <strong style="color:#e8eef9">${esc(item.login || item.source || '')}</strong>` : `<span style="color:#fcd34d">${esc(item.error || '未登录')}</span>`}
        ${item.ok && item.source ? `<div class="cred-hint">来源 ${esc(item.source)}</div>` : ''}
        ${!item.ok && item.hint ? `<div class="cred-hint">${esc(item.hint)}</div>` : ''}
        ${extra || ''}
      </div>
    </div>`;
  const modal = $('#modal');
  modal.innerHTML = `<div class="modal-card">
    <div class="modal-head"><div class="modal-title">发布凭据</div><button class="back-btn" data-close="1" title="关闭">×</button></div>
    <div class="modal-body">
      ${row('GitHub', gh)}
      ${row('npm', npm)}
      <p class="field-hint" style="margin-top:14px">凭据自动从 gh / npm 读取，不需要在这里输入 token。</p>
    </div>
    <div class="modal-foot"><button class="btn btn-ghost btn-sm" data-recheck="1">重新检测</button><button class="btn btn-primary btn-sm" data-close="1">好</button></div>
  </div>`;
  modal.hidden = false;
}

async function openProjectFlow(startPath) {
  try {
    const start = startPath || state.boot?.settings?.projects?.[0] || state.browse?.path || '';
    state.browse = await api('/api/fs/browse?path=' + encodeURIComponent(start));
    renderBrowseModal();
  } catch (err) {
    toast(err.message, true);
  }
}

// 目录浏览器：服务端列目录，网页里点进去选，避免系统弹窗在后台进程里卡死
function crumbsOf(dir) {
  if (!dir) return [];
  const parts = dir.split(/[\\/]+/).filter(Boolean);
  const isWin = /^[a-zA-Z]:/.test(dir);
  const out = [];
  let acc = isWin ? parts[0] + '\\' : '/';
  out.push({ name: acc, path: acc });
  for (let index = isWin ? 1 : 0; index < parts.length; index += 1) {
    acc = isWin ? acc + parts[index] + '\\' : acc.replace(/\/$/, '') + '/' + parts[index];
    out.push({ name: parts[index], path: acc.replace(/[\\/]$/, '') });
  }
  return out;
}

function renderBrowseModal() {
  const data = state.browse || { path: '', items: [], drives: [] };
  const crumbs = crumbsOf(data.path);
  const rows = (data.items || [])
    .map(
      (item) => `<button class="dir-row" data-nav="${esc(item.path)}">
        <span class="dir-ico">${item.isProject ? ICONS.folder : ICONS.folder}</span>
        <span class="dir-name">${esc(item.name)}</span>
        ${item.isRepo ? '<span class="dir-tag">git</span>' : ''}
        ${item.isProject ? '<span class="dir-tag on">项目</span>' : ''}
        <span class="dir-enter">›</span>
      </button>`,
    )
    .join('');

  const drives = (data.drives || [])
    .map((drive) => `<button class="chip-btn${data.path === drive.path ? ' on' : ''}" data-nav="${esc(drive.path)}">${esc(drive.name)}</button>`)
    .join('');

  const modal = $('#modal');
  modal.innerHTML = `<div class="modal-card">
    <div class="modal-head">
      <div class="modal-title">打开项目</div>
      <button class="back-btn" data-close="1" title="关闭">×</button>
    </div>
    <div class="modal-body">
      <div class="crumb-bar">
        ${
          data.parent
            ? `<button class="crumb up" data-nav="${esc(data.parent)}" title="上一层">↑</button>`
            : ''
        }
        ${crumbs
          .map((crumb) => `<button class="crumb" data-nav="${esc(crumb.path)}">${esc(crumb.name)}</button>`)
          .join('<span class="crumb-sep">/</span>')}
      </div>
      ${data.drives?.length > 1 ? `<div class="chip-row">${drives}</div>` : ''}
      <div class="dir-list">${rows || '<div class="empty" style="min-height:100px;padding:16px"><p>这里没有子目录，可以直接选这个目录</p></div>'}</div>
      <div class="field-hint" style="margin-top:10px">${esc(data.path || '选一个盘')}${
        data.isProject ? ' · 这层看起来就是项目目录' : ' · 点进项目目录，再按「打开这个项目」'
      }</div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost btn-sm" data-close="1">取消</button>
      <button class="btn btn-primary btn-sm" data-pick-project="${esc(data.path || '')}" ${data.path ? '' : 'disabled'}>打开这个项目</button>
    </div>
  </div>`;
  modal.hidden = false;
}

async function applySettings(patch) {
  const res = await api('/api/settings', { method: 'POST', body: patch });
  state.boot = res.state;
  renderTopbar();
  renderProjects();
  renderRecent();
  const stillThere = (state.boot.projects || []).some((item) => item.dir === state.selected);
  if (!stillThere) {
    state.selected = '';
    state.inspect = null;
    const first = state.boot.projects?.[0];
    if (first) selectProject(first.dir);
    else renderPanel();
  }
}

/* -------------------------------- 语言档案 -------------------------------- */
function asLines(value) {
  if (Array.isArray(value)) return value.join('\n');
  return value ? String(value) : '';
}

function linesOf(value) {
  return String(value || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value ?? {}));
}

async function loadLanguages() {
  state.langs = await api('/api/languages');
  renderLangLabel();
  return state.langs;
}

const VERSION_SOURCES = [
  { value: 'json', label: 'JSON 文件里的字段（如 package.json）' },
  { value: 'regex', label: '文本文件里的正则（如 csproj / pom.xml）' },
  { value: 'git-tag', label: 'git tag 就是版本号' },
  { value: 'fixed', label: '固定值（不用改版本）' },
  { value: 'none', label: '不处理版本' },
];

async function openLanguagesModal() {
  let data;
  try {
    data = await loadLanguages();
  } catch (err) {
    toast(err.message, true);
    return;
  }
  renderLangList(data);
}

function renderLangList(data) {
  const modal = $('#modal');
  const items = data.items || [];
  const rows = items
    .map((item) => {
      const tag = item.builtin
        ? item.overridden
          ? '<span class="tag tag-warn">改过</span>'
          : '<span class="tag">内置</span>'
        : '<span class="tag tag-new">自定义</span>';
      const rules = (item.detect || []).slice(0, 3).join(' · ') || '没有识别规则';
      return `<div class="lang-row${item.enabled ? '' : ' off'}">
        <span class="lang-dot" style="background:${esc(item.color || '#94a3b8')}"></span>
        <div class="lang-main">
          <div class="lang-title">${esc(item.title)} <span class="lang-short">${esc(item.short || '')}</span>${tag}</div>
          <div class="lang-sub">${esc(rules)} · ${item.recipes.length} 种打包方式</div>
        </div>
        <button class="btn btn-ghost btn-sm" data-lang-edit="${esc(item.id)}">编辑</button>
        <label class="switch" title="启用 / 停用这个档案"><input type="checkbox" data-lang-toggle="${esc(item.id)}" ${item.enabled ? 'checked' : ''}><span></span></label>
      </div>`;
    })
    .join('');

  modal.innerHTML = `<div class="modal-card wide">
    <div class="modal-head">
      <div>
        <div class="modal-title">语言档案</div>
        <div class="modal-sub">决定「怎么认出项目、版本写在哪、怎么打包」，全都可以改</div>
      </div>
      <button class="back-btn" data-close="1" title="关闭">×</button>
    </div>
    <div class="modal-body">
      <div class="lang-list">${rows || '<div class="empty" style="min-height:120px"><p>还没有语言档案</p></div>'}</div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost btn-sm" data-lang-new="1">＋ 新建语言</button>
      <button class="btn btn-primary btn-sm" data-close="1">完成</button>
    </div>
  </div>`;
  modal.hidden = false;
}

function openLanguageEditor(profile, meta = {}) {
  state.langDraft = { profile: clone(profile), meta, color: profile?.color || '#4ade80' };
  renderLanguageEditor();
}

function editorProfile() {
  return state.langDraft?.profile || {};
}

function recipeBlock(recipe, index) {
  const commands = asLines((recipe.commands || []).map((entry) => (typeof entry === 'string' ? entry : entry.run)));
  const artifacts = asLines(recipe.artifacts || []);
  const archive = recipe.archive || {};
  return `<div class="recipe-card" data-recipe="${index}">
    <div class="recipe-head">
      <input class="control" data-r-label="${index}" value="${esc(recipe.label || '')}" placeholder="打包方式名称，例如 便携版 zip" />
      <button class="mini-del" data-r-del="${index}" title="删掉这个打包方式">×</button>
    </div>
    <div class="field">
      <div class="field-label">构建 / 打包命令 <span class="field-hint">一行一条，按顺序跑；可用 {version} {out} {dir} {name} {project}</span></div>
      <textarea class="control" rows="3" data-r-cmds="${index}" placeholder="dotnet publish &quot;{project}&quot; -c Release -o &quot;{out}&quot;">${esc(commands)}</textarea>
    </div>
    <div class="field">
      <div class="field-label">产物 glob <span class="field-hint">相对项目目录，一条一行；! 开头表示排除</span></div>
      <textarea class="control" rows="2" data-r-artifacts="${index}" placeholder="dist/**/*.exe">${esc(artifacts)}</textarea>
    </div>
    <div class="two-col">
      <div class="field">
        <div class="field-label">顺便打个 zip <span class="field-hint">留空就不打</span></div>
        <input class="control" data-r-zip="${index}" value="${esc(archive.name || '')}" placeholder="{name}-{version}.zip" />
      </div>
      <div class="field">
        <div class="field-label">压缩哪个目录</div>
        <input class="control" data-r-zipdir="${index}" value="${esc(archive.dir || '')}" placeholder="{out}" />
      </div>
    </div>
  </div>`;
}

function renderLanguageEditor() {
  const modal = $('#modal');
  const draft = state.langDraft;
  const p = editorProfile();
  const v = p.version || {};
  const source = v.source || 'regex';
  const meta = draft.meta || {};
  const title = meta.isNew ? '新建语言档案' : `编辑「${p.title || p.id}」`;
  const projects = state.boot?.projects || [];
  const tryOptions = projects
    .map((item) => `<option value="${esc(item.dir)}" ${samePath(item.dir, state.selected) ? 'selected' : ''}>${esc(item.displayName || item.name)}</option>`)
    .join('');
  const copyOptions = (state.langs?.items || [])
    .map((item) => `<option value="${esc(item.id)}">${esc(item.title)}</option>`)
    .join('');
  const colors = (state.langs?.colors || ['#4ade80']).map(
    (color) =>
      `<button class="swatch${color === draft.color ? ' on' : ''}" data-pick-color="${esc(color)}" style="background:${esc(color)}" title="${esc(color)}"></button>`,
  ).join('');

  modal.innerHTML = `<div class="modal-card wide">
    <div class="modal-head">
      <div>
        <div class="modal-title">${esc(title)}</div>
        <div class="modal-sub">改完保存，回到项目页就会按新规则检测</div>
      </div>
      <button class="back-btn" data-lang-back="1" title="返回列表">×</button>
    </div>
    <div class="modal-body">
      ${
        meta.isNew
          ? `<div class="field"><div class="field-label">从现有档案复制 <span class="field-hint">省得从空白开始</span></div>
              <select class="control" data-lang-copy="1"><option value="">从空白开始</option>${copyOptions}</select></div>`
          : ''
      }
      <div class="editor-grid">
        <div class="field">
          <div class="field-label">显示名</div>
          <input id="lg-title" class="control" value="${esc(p.title || '')}" placeholder="例如 .NET" />
        </div>
        <div class="field">
          <div class="field-label">标识 <span class="field-hint">小写字母/数字/短横线，改不了要新建</span></div>
          <input id="lg-id" class="control" value="${esc(p.id || '')}" placeholder="my-lang" ${meta.isNew ? '' : 'readonly'} />
        </div>
        <div class="field">
          <div class="field-label">缩写 <span class="field-hint">列表里显示，最多 6 个字符</span></div>
          <input id="lg-short" class="control" value="${esc(p.short || '')}" placeholder="NET" />
        </div>
        <div class="field">
          <div class="field-label">颜色</div>
          <div class="swatches">${colors}</div>
        </div>
      </div>

      <div class="section-label" style="margin-top:18px">识别规则</div>
      <div class="field">
        <div class="field-label">看到这些文件就认为是这种项目 <span class="field-hint">一行一条，可以用 *.csproj、**/*.csproj、package.json</span></div>
        <textarea id="lg-detect" class="control" rows="3" placeholder="*.csproj&#10;*.sln">${esc(asLines(p.detect?.any || []))}</textarea>
      </div>
      <div class="field">
        <div class="field-label">往下找几层</div>
        <select id="lg-depth" class="control">
          ${[0, 1, 2, 3]
            .map((n) => `<option value="${n}" ${Number(p.detect?.maxDepth || 0) === n ? 'selected' : ''}>${n === 0 ? '只看这一层' : `往下一共 ${n} 层`}</option>`)
            .join('')}
        </select>
      </div>

      <div class="section-label" style="margin-top:18px">版本号</div>
      <div class="field">
        <div class="field-label">版本写在哪</div>
        <select id="lg-source" class="control">
          ${VERSION_SOURCES.map((item) => `<option value="${item.value}" ${source === item.value ? 'selected' : ''}>${esc(item.label)}</option>`).join('')}
        </select>
      </div>
      <div class="field" data-src="json regex">
        <div class="field-label">版本文件 <span class="field-hint">一行一条，取第一个命中的</span></div>
        <textarea id="lg-file" class="control" rows="2" placeholder="package.json">${esc(asLines(v.file || []))}</textarea>
      </div>
      <div class="field" data-src="json">
        <div class="field-label">JSON 里的字段路径</div>
        <input id="lg-path" class="control" value="${esc(v.path || 'version')}" placeholder="version" />
      </div>
      <div class="field" data-src="regex">
        <div class="field-label">正则 <span class="field-hint">取第一个括号里的内容作为版本号；一行一条</span></div>
        <textarea id="lg-patterns" class="control" rows="2" placeholder="&lt;Version&gt;([^&lt;]+)&lt;/Version&gt;">${esc(asLines(v.patterns || []))}</textarea>
      </div>
      <div class="edit-grid-two">
        <div class="field">
          <div class="field-label">名称怎么取 <span class="field-hint">可选，正则</span></div>
          <input id="lg-name" class="control" value="${esc(p.name?.pattern || '')}" placeholder="&lt;AssemblyName&gt;([^&lt;]+)&lt;/AssemblyName&gt;" />
        </div>
        <div class="field">
          <div class="field-label">描述怎么取 <span class="field-hint">可选，正则</span></div>
          <input id="lg-desc" class="control" value="${esc(p.description?.pattern || '')}" placeholder="&lt;Description&gt;([^&lt;]+)&lt;/Description&gt;" />
        </div>
      </div>
      <div class="field">
        <div class="field-label">读不到时的兜底版本</div>
        <input id="lg-fallback" class="control" value="${esc(v.fallback || '')}" placeholder="1.0.0" />
      </div>

      <div class="section-label" style="margin-top:18px">打包方式</div>
      <div id="lg-recipes">
        ${(p.recipes || []).map((recipe, index) => recipeBlock(recipe, index)).join('') ||
          '<div class="field-hint" style="margin-bottom:8px">还没有打包方式；不打包也能只发源码。</div>'}
      </div>
      <button class="btn btn-ghost btn-sm" data-lang-add-recipe="1">＋ 添加打包方式</button>

      <div class="section-label" style="margin-top:18px">试一试</div>
      <div class="try-row">
        <select id="lg-try-dir" class="control">${tryOptions || '<option value="">先打开一个项目</option>'}</select>
        <button class="btn btn-ghost btn-sm" data-lang-try="1">用这个项目试</button>
      </div>
      <div id="lg-try-out" class="try-out" hidden></div>
    </div>
    <div class="modal-foot">
      ${meta.builtin && !meta.isNew ? '<button class="btn btn-ghost btn-sm" data-lang-reset="1">恢复默认</button>' : ''}
      <button class="btn btn-ghost btn-sm" data-lang-back="1">返回</button>
      <button class="btn btn-primary btn-sm" data-lang-save="1">保存</button>
    </div>
  </div>`;
  modal.hidden = false;
  syncEditorFields();
}

// 版本来源变了就把不相关的字段藏起来，少让人看没用的输入框
function syncEditorFields() {
  const select = $('#lg-source');
  if (!select) return;
  const source = select.value;
  $$('[data-src]').forEach((node) => {
    const accepted = node.dataset.src.split(' ');
    node.hidden = !(accepted.includes(source) || (source === 'fixed' && accepted.includes('fallback')));
  });
}

function collectLanguageEditor() {
  const p = clone(editorProfile());
  p.id = ($('#lg-id')?.value || p.id || '').trim();
  p.title = ($('#lg-title')?.value || '').trim();
  p.short = ($('#lg-short')?.value || '').trim();
  p.color = state.langDraft.color || p.color;
  p.detect = { any: linesOf($('#lg-detect')?.value), maxDepth: Number($('#lg-depth')?.value) || 0 };

  const source = $('#lg-source')?.value || 'regex';
  const version = { source };
  if (source === 'json') {
    version.file = linesOf($('#lg-file')?.value);
    version.path = ($('#lg-path')?.value || 'version').trim();
  } else if (source === 'regex') {
    version.file = linesOf($('#lg-file')?.value);
    version.patterns = linesOf($('#lg-patterns')?.value);
    if (p.version?.ignore) version.ignore = p.version.ignore;
  } else if (source === 'fixed') {
    version.value = ($('#lg-fallback')?.value || '').trim();
  }
  version.fallback = ($('#lg-fallback')?.value || '').trim();
  p.version = version;

  p.name = { ...(p.name || {}) };
  p.description = { ...(p.description || {}) };
  const namePattern = ($('#lg-name')?.value || '').trim();
  const descPattern = ($('#lg-desc')?.value || '').trim();
  if (namePattern) p.name.pattern = namePattern;
  else delete p.name.pattern;
  if (descPattern) p.description.pattern = descPattern;
  else delete p.description.pattern;

  const recipes = [];
  $$('[data-recipe]').forEach((node) => {
    const index = Number(node.dataset.recipe);
    const old = (editorProfile().recipes || [])[index] || {};
    const commands = linesOf($(`[data-r-cmds="${index}"]`)?.value).map((run, i) => ({
      run,
      ...(old.commands?.[i]?.when ? { when: old.commands[i].when } : {}),
    }));
    const zip = ($(`[data-r-zip="${index}"]`)?.value || '').trim();
    const zipDir = ($(`[data-r-zipdir="${index}"]`)?.value || '').trim();
    recipes.push({
      id: old.id || `recipe-${index + 1}`,
      label: ($(`[data-r-label="${index}"]`)?.value || '').trim() || `打包方式 ${index + 1}`,
      ...(old.when ? { when: old.when } : {}),
      commands,
      artifacts: linesOf($(`[data-r-artifacts="${index}"]`)?.value),
      ...(zip ? { archive: { name: zip, dir: zipDir || '{out}' } } : {}),
    });
  });
  p.recipes = recipes.filter((recipe) => recipe.commands.length || recipe.artifacts.length || recipe.archive);
  return p;
}

async function saveLanguageDraft() {
  const profile = collectLanguageEditor();
  let res;
  try {
    const response = await fetch('/api/languages/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile }),
    });
    res = await response.json();
    if (!response.ok || !res.ok) {
      const first = res.errors?.[0]?.message || res.error || '保存失败';
      toast(first, true);
      return;
    }
  } catch (err) {
    toast(err.message, true);
    return;
  }
  state.langs = res;
  toast('已保存，项目列表会按新规则重新识别');
  await refreshAfterLanguageChange();
  renderLangList(res);
}

async function resetLanguage(id) {
  const res = await api('/api/languages/reset', { method: 'POST', body: { id } });
  state.langs = res;
  await refreshAfterLanguageChange();
  toast('已恢复默认');
  renderLangList(res);
}

async function toggleLanguage(id, enabled) {
  const res = await api('/api/languages/toggle', { method: 'POST', body: { id, enabled } });
  state.langs = res;
  await refreshAfterLanguageChange();
  renderLangList(res);
}

async function refreshAfterLanguageChange() {
  state.boot = await api('/api/state');
  renderTopbar();
  renderProjects();
  renderRecent();
  const still = (state.boot.projects || []).some((item) => samePath(item.dir, state.selected));
  if (state.selected && still) {
    await selectProject(state.selected);
  } else if (!still) {
    state.selected = '';
    state.inspect = null;
    const first = state.boot.projects?.[0];
    if (first) await selectProject(first.dir);
    else renderPanel();
  }
}

async function tryLanguageDraft() {
  const out = $('#lg-try-out');
  const dir = $('#lg-try-dir')?.value || '';
  if (!dir) {
    toast('先在右上角「打开项目」，或直接在左侧选一个项目', true);
    return;
  }
  const profile = collectLanguageEditor();
  out.hidden = false;
  out.innerHTML = '<div class="try-line">正在试…</div>';
  try {
    const res = await api('/api/languages/test', { method: 'POST', body: { dir, profile } });
    if (!res.ok) {
      out.innerHTML = `<div class="try-line bad">${esc(res.errors?.[0]?.message || res.error || '试不出来')}</div>`;
      return;
    }
    if (!res.matched) {
      out.innerHTML = `<div class="try-line bad">没命中识别规则：这个目录里找不到 ${esc(asLines(profile.detect?.any || [])) || '任何线索'}</div>`;
      return;
    }
    const recipes = (res.recipes || [])
      .map(
        (recipe) => `<div class="try-recipe">
          <div class="try-recipe-head">${esc(recipe.label)}${recipe.archive ? `<span class="tag">打 zip</span>` : ''}</div>
          ${(recipe.commands || []).map((cmd) => `<code class="try-cmd">$ ${esc(cmd)}</code>`).join('') || '<div class="field-hint">没有命令</div>'}
          ${recipe.artifacts?.length ? `<div class="field-hint">产物：${esc(recipe.artifacts.join(' , '))}</div>` : ''}
        </div>`,
      )
      .join('');
    out.innerHTML = `<div class="try-line ok">认出来了：<strong>${esc(res.name || '(没命名)')}</strong> · 版本 <code>${esc(res.version || '—')}</code>${res.versionFile ? ` · 来自 <code>${esc(res.versionFile)}</code>` : ''}</div>
      ${recipes || '<div class="field-hint">这个档案没有可用的打包方式（还是能只发源码）</div>'}`;
  } catch (err) {
    out.innerHTML = `<div class="try-line bad">${esc(err.message)}</div>`;
  }
}

/* ---------------------------------- 事件 ---------------------------------- */
function runAct(act) {
  if (act === 'rollback-all') rollbackTargets([]);
  else if (act === 'pick-all') {
    document.querySelectorAll('[data-pick]').forEach((box) => (box.checked = true));
    syncPickCount();
  } else if (act === 'pick-none') {
    document.querySelectorAll('[data-pick]').forEach((box) => (box.checked = false));
    syncPickCount();
  } else if (act === 'pick-confirm') submitChoice();
  else if (act === 'start') startRun();
  else if (act === 'review-start') confirmReviewAndStart();
  else if (act === 'cancel') cancelRun();
  else if (act === 'resume') resumeRun();
  else if (act === 'back') backToProject();
  else if (act === 'reinspect' && state.selected) selectProject(state.selected);
}

function bindEvents() {
  buildRecentSlot();
  window.addEventListener('hashchange', () => {
    const id = runIdFromHash();
    if (id && id !== state.runId) openRunById(id);
    else if (!id && state.view === 'run') backToProject();
  });
  $('#search').addEventListener('input', (event) => {
    state.filter = event.target.value;
    renderProjects();
  });

  $('#project-list').addEventListener('click', (event) => {
    const close = event.target.closest('[data-close-project]');
    if (close) {
      event.stopPropagation();
      closeProjectByDir(close.dataset.closeProject);
      return;
    }
    const button = event.target.closest('[data-dir]');
    if (button) selectProject(button.dataset.dir);
  });

  $('#recent').addEventListener('click', (event) => {
    const button = event.target.closest('[data-recent]');
    if (button) selectProject(button.dataset.recent);
  });

  $('#more-btn')?.addEventListener('click', (event) => {
    event.stopPropagation();
    const menu = $('#more-menu');
    if (menu) menu.hidden = !menu.hidden;
  });
  document.addEventListener('click', (event) => {
    const menu = $('#more-menu');
    if (menu && !menu.hidden && !event.target.closest('.more-wrap')) menu.hidden = true;
  });
  $('#lang-btn').addEventListener('click', () => {
    const menu = $('#more-menu');
    if (menu) menu.hidden = true;
    openLanguagesModal().catch((err) => toast(err.message, true));
  });
  $('#root-btn').addEventListener('click', () => openProjectPicker());
  $('#creds-btn').addEventListener('click', () => {
    const menu = $('#more-menu');
    if (menu) menu.hidden = true;
    openCredsModal();
  });
  $('#add-root').addEventListener('click', () => openProjectPicker());
  $('#refresh-btn').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.classList.add('spin');
    try {
      state.boot = await api('/api/state');
      renderTopbar();
      renderProjects();
      renderRecent();
      if (state.selected) await selectProject(state.selected);
    } catch (err) {
      toast(err.message, true);
    } finally {
      button.classList.remove('spin');
    }
  });

  $('#panel').addEventListener('click', (event) => {
    const bumpBtn = event.target.closest('[data-bump]');
    if (bumpBtn) {
      const level = bumpBtn.dataset.bump;
      if (level === state.sel.bump) return;
      state.sel.bump = level;
      // 发布说明里写着版本号：没手改过就丢掉旧值让它按新版本重新生成，改过则原样留着
      if (!state.dirty['github-release::notes']) delete state.sel.options['github-release']?.notes;
      delete state.dirty['github-release::notes'];
      renderPanel(); // 先让当前档位亮起来
      recheck(); // 再让下面各卡按新版本重算检查项与预览
      return;
    }
    const cardToggle = event.target.closest('[data-card-toggle]');
    if (cardToggle && !event.target.closest('.switch') && !event.target.closest('button')) {
      const id = cardToggle.dataset.cardToggle;
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      renderPanel();
      return;
    }
    if (event.target.closest('[data-card-script]')) {
      openScriptEditor().catch((err) => toast(err.message, true));
      return;
    }
    const cardRecheck = event.target.closest('[data-card-recheck]');
    if (cardRecheck) {
      recheck(cardRecheck.dataset.cardRecheck);
      return;
    }
    const rollbackBtn = event.target.closest('[data-rollback]');
    if (rollbackBtn) {
      rollbackTargets([rollbackBtn.dataset.rollback]);
      return;
    }
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act) runAct(act);
  });

  // 弹窗里的按钮（「确认，开始发布」等）不在 #panel 里，单独接一次，否则点了没反应
  $('#modal').addEventListener('click', (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act) runAct(act);
  });

  // 拖动卡片改发布顺序：只动同层谁先，依赖（会先推代码）不用管
  let dragId = '';
  $('#panel').addEventListener('dragstart', (event) => {
    const card = event.target.closest?.('.target[draggable]');
    if (!card) return;
    // 只有从把手上拖才生效，免得选文字就飞
    dragId = card.dataset.cardId || '';
    card.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', dragId);
    } catch (err) {
      /* 某些浏览器不允许，忽略 */
    }
  });
  $('#panel').addEventListener('dragover', (event) => {
    if (!dragId) return;
    const over = event.target.closest?.('.target[draggable]');
    if (!over || over.dataset.cardId === dragId) return;
    event.preventDefault();
    over.classList.add('drop-target');
  });
  $('#panel').addEventListener('dragleave', (event) => {
    event.target.closest?.('.target[draggable]')?.classList.remove('drop-target');
  });
  $('#panel').addEventListener('drop', (event) => {
    if (!dragId) return;
    const over = event.target.closest?.('.target[draggable]');
    event.preventDefault();
    document.querySelectorAll('.target.drop-target').forEach((el) => el.classList.remove('drop-target'));
    if (!over || over.dataset.cardId === dragId) return;
    reorderCards(dragId, over.dataset.cardId);
  });
  $('#panel').addEventListener('dragend', () => {
    dragId = '';
    document.querySelectorAll('.target.dragging').forEach((el) => el.classList.remove('dragging'));
    document.querySelectorAll('.target.drop-target').forEach((el) => el.classList.remove('drop-target'));
  });

  $('#panel').addEventListener('change', (event) => {
    if (event.target.matches('[data-pick]')) {
      syncPickCount();
      return;
    }
    const checkbox = event.target.closest('[data-target]');
    if (checkbox) {
      if (checkbox.checked) {
        state.sel.targets.add(checkbox.dataset.target);
        state.sel.manualOff?.delete(checkbox.dataset.target);
      } else {
        state.sel.targets.delete(checkbox.dataset.target);
        state.sel.manualOff?.add(checkbox.dataset.target);
      }
      const card = (state.inspect?.targets || []).find((item) => item.id === checkbox.dataset.target);
      const article = checkbox.closest('.target');
      if (card && article) {
        article.classList.toggle('on', checkbox.checked);
        article.classList.toggle('off', !checkbox.checked);
      }
      renderActionBar();
      return;
    }
    const control = event.target.closest('[data-opt]');
    if (control) {
      const { opt, key } = control.dataset;
      state.sel.options[opt] = state.sel.options[opt] || {};
      state.sel.options[opt][key] = control.type === 'checkbox' ? control.checked : control.value;
      state.dirty[`${opt}::${key}`] = state.sel.options[opt][key];
      recheck(opt); // 字段改了，重算这张卡的检查项
    }
  });

  // 文本框/描述只是本地存值，停下 700ms 再重算那张卡（别每敲一个字都请求）
  $('#panel').addEventListener('input', (event) => {
    const control = event.target.closest('textarea[data-opt], input[data-opt]:not([type=checkbox])');
    if (!control) return;
    const { opt, key } = control.dataset;
    state.sel.options[opt] = state.sel.options[opt] || {};
    state.sel.options[opt][key] = control.value;
    state.dirty[`${opt}::${key}`] = control.value;
    clearTimeout(state.optTimer);
    state.optTimer = setTimeout(() => recheck(opt), 700);
  });

  // 记住哪些日志面板是展开的，重渲染后保持
  $('#panel').addEventListener(
    'toggle',
    (event) => {
      const details = event.target.closest('details.logs');
      if (!details) return;
      const step = details.closest('[data-step-key]');
      if (!step) return;
      if (details.open) state.openLogs.add(step.dataset.stepKey);
      else state.openLogs.delete(step.dataset.stepKey);
    },
    true,
  );

  const modal = $('#modal');
  modal.addEventListener('click', (event) => {
    if (event.target === modal || event.target.closest('[data-close]')) {
      closeModal();
      return;
    }
    const nav = event.target.closest('[data-nav]');
    if (nav) {
      openProjectFlow(nav.dataset.nav);
      return;
    }
    const pickProject = event.target.closest('[data-pick-project]');
    if (pickProject) {
      const dir = pickProject.dataset.pickProject;
      if (!dir) return;
      openProjectFromPicker(dir).catch((err) => toast(err.message, true));
      return;
    }
    if (event.target.closest('[data-script-save]')) {
      saveScriptDraft().catch((err) => toast(err.message, true));
      return;
    }
    if (event.target.closest('[data-script-del]')) {
      saveScriptDraft({ remove: true }).catch((err) => toast(err.message, true));
      return;
    }
    const editLang = event.target.closest('[data-lang-edit]');
    if (editLang) {
      const item = (state.langs?.items || []).find((entry) => entry.id === editLang.dataset.langEdit);
      if (item) openLanguageEditor(item.profile, { isNew: false, builtin: item.builtin });
      return;
    }
    if (event.target.closest('[data-lang-new]')) {
      openLanguageEditor(state.langs?.blank || { id: '', title: '', short: '', color: '#4ade80', detect: { any: [], maxDepth: 1 }, version: { source: 'regex' }, recipes: [] }, { isNew: true });
      return;
    }
    if (event.target.closest('[data-lang-back]')) {
      renderLangList(state.langs || { items: [] });
      return;
    }
    if (event.target.closest('[data-lang-save]')) {
      saveLanguageDraft().catch((err) => toast(err.message, true));
      return;
    }
    const resetId = event.target.closest('[data-lang-reset]');
    if (resetId) {
      const id = editorProfile().id;
      resetLanguage(id)
        .then(() => renderLangList(state.langs || { items: [] }))
        .catch((err) => toast(err.message, true));
      return;
    }
    const delRecipe = event.target.closest('[data-r-del]');
    if (delRecipe) {
      state.langDraft.profile = collectLanguageEditor();
      state.langDraft.profile.recipes.splice(Number(delRecipe.dataset.rDel), 1);
      renderLanguageEditor();
      return;
    }
    if (event.target.closest('[data-lang-add-recipe]')) {
      state.langDraft.profile = collectLanguageEditor();
      state.langDraft.profile.recipes.push({ id: `recipe-${Date.now().toString(36)}`, label: '新的打包方式', commands: [], artifacts: [] });
      renderLanguageEditor();
      return;
    }
    const swatch = event.target.closest('[data-pick-color]');
    if (swatch) {
      state.langDraft.profile = collectLanguageEditor();
      state.langDraft.color = swatch.dataset.pickColor;
      state.langDraft.profile.color = swatch.dataset.pickColor;
      renderLanguageEditor();
      return;
    }
    if (event.target.closest('[data-lang-try]')) {
      tryLanguageDraft().catch((err) => toast(err.message, true));
      return;
    }
    if (event.target.closest('[data-recheck]')) {
      applySettings({ refreshCredentials: true })
        .then(() => openCredsModal())
        .catch((err) => toast(err.message, true));
    }
  });

  modal.addEventListener('change', (event) => {
    const langToggle = event.target.closest('[data-lang-toggle]');
    if (langToggle) {
      toggleLanguage(langToggle.dataset.langToggle, langToggle.checked).catch((err) => toast(err.message, true));
      return;
    }
    const copyFrom = event.target.closest('[data-lang-copy]');
    if (copyFrom && copyFrom.value) {
      const item = (state.langs?.items || []).find((entry) => entry.id === copyFrom.value);
      if (item) {
        state.langDraft.profile = clone(item.profile);
        state.langDraft.profile.id = '';
        state.langDraft.profile.title = `${item.profile.title}（我的）`;
        state.langDraft.color = item.profile.color;
        renderLanguageEditor();
      }
      return;
    }
    if (event.target.id === 'lg-source') {
      syncEditorFields();
      return;
    }
  });

  modal.addEventListener('input', (event) => {
    if (['sc-cmd', 'sc-art', 'sc-zip-name', 'sc-zip-dir'].includes(event.target.id)) scheduleScriptPreview();
  });

  modal.addEventListener('change', (event) => {
    if (event.target.id === 'sc-zip') {
      const fields = $('#sc-zip-fields');
      if (fields) fields.hidden = !event.target.checked;
      scheduleScriptPreview();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });

  window.addEventListener('beforeunload', () => {
    if (state.es) state.es.close();
  });
}

/* ------------------------------ 项目打包脚本 ------------------------------ */
// 只影响这一个目录：存进 settings.projectScripts，跑的时候排在语言档案的前面
let scriptDir = '';
let scriptTimer = null;

async function openScriptEditor() {
  const info = state.inspect;
  if (!info) return;
  const recipe = state.sel.options?.build?.recipe || '';
  let data;
  try {
    data = await api(
      `/api/projects/script?dir=${encodeURIComponent(info.project.dir)}&recipe=${encodeURIComponent(recipe)}`,
    );
  } catch (err) {
    toast(err.message, true);
    return;
  }
  scriptDir = data.dir;
  state.scriptData = data;
  renderScriptEditor();
  refreshScriptPreview();
}

function renderScriptEditor() {
  const data = state.scriptData || {};
  const script = data.script || null;
  const suggested = data.suggested || null;
  const commands = script?.commands?.length ? script.commands : suggested?.commands || [];
  const artifacts = script?.artifacts?.length ? script.artifacts : suggested?.artifacts || [];
  const archive = script?.archive || null;
  const modal = $('#modal');
  modal.innerHTML = `<div class="modal-card wide">
    <div class="modal-head">
      <div class="modal-title">编辑打包脚本 · ${esc(data.name || '这个项目')}</div>
      <button class="back-btn" data-close="1" title="关闭">×</button>
    </div>
    <div class="modal-body">
      <p class="modal-sub">只对这个项目生效，不改语言档案${
        data.language ? `（「${esc(data.language.title)}」档案照旧）` : ''
      }。占位符：<code>{dir}</code> <code>{name}</code> <code>{version}</code> <code>{project}</code> <code>{out}</code>，<code>{out}</code> 是平台的产物目录。</p>
      <div class="field">
        <div class="field-label">打包命令 <span class="field-hint">一行一条，按顺序执行；# 开头的行会跳过</span></div>
        <textarea id="sc-cmd" class="control code" rows="6" spellcheck="false" placeholder='dotnet publish "{project}" -c Release -o "{out}"'>${esc(commands.join('\n'))}</textarea>
      </div>
      <div class="field">
        <div class="field-label">产物 <span class="field-hint">一行一个路径或 glob（支持 * 和 **，! 开头是排除）；留空就按命令自动猜</span></div>
        <textarea id="sc-art" class="control code" rows="3" spellcheck="false" placeholder="{out}/**/*">${esc(artifacts.join('\n'))}</textarea>
      </div>
      <div class="field-row">
        <div>
          <div class="field-label" style="margin:0">压成一个 zip</div>
          <div class="field-hint">没有现成安装包、想整目录上传时用</div>
        </div>
        <label class="switch"><input type="checkbox" id="sc-zip" ${archive ? 'checked' : ''}><span></span></label>
      </div>
      <div id="sc-zip-fields" class="edit-grid-two" ${archive ? '' : 'hidden'}>
        <div class="field">
          <div class="field-label">zip 文件名</div>
          <input id="sc-zip-name" class="control" value="${esc(archive?.name || '{name}-{version}.zip')}" />
        </div>
        <div class="field">
          <div class="field-label">压缩哪个目录</div>
          <input id="sc-zip-dir" class="control" value="${esc(archive?.dir || '{out}')}" />
        </div>
      </div>
      <div class="section-label" style="margin:20px 0 8px">实时预览</div>
      <div class="script-preview" id="sc-preview"><p class="preview-empty">算一下…</p></div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost btn-sm" data-script-del="1">删掉这个项目的脚本</button>
      <span style="flex:1"></span>
      <button class="btn btn-ghost btn-sm" data-close="1">取消</button>
      <button class="btn btn-primary btn-sm" data-script-save="1">保存脚本</button>
    </div>
  </div>`;
  modal.hidden = false;
}

function collectScript() {
  const lines = (value) =>
    String(value || '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
  const commands = lines($('#sc-cmd')?.value);
  const artifacts = lines($('#sc-art')?.value);
  const zipOn = $('#sc-zip')?.checked;
  const archive = zipOn
    ? {
        name: ($('#sc-zip-name')?.value || '').trim() || '{name}-{version}.zip',
        dir: ($('#sc-zip-dir')?.value || '').trim() || '{out}',
      }
    : null;
  if (!commands.length && !artifacts.length && !archive) return null;
  return { commands, artifacts, archive };
}

function scheduleScriptPreview() {
  clearTimeout(scriptTimer);
  scriptTimer = setTimeout(() => refreshScriptPreview().catch(() => {}), 350);
}

async function refreshScriptPreview() {
  const box = $('#sc-preview');
  if (!box || !scriptDir) return;
  let res;
  try {
    res = await api('/api/build/preview', { method: 'POST', body: { dir: scriptDir, script: collectScript() } });
  } catch (err) {
    box.innerHTML = `<p class="preview-empty">算不出来：${esc(err.message)}</p>`;
    return;
  }
  renderScriptPreview(res);
}

/** 挑产物时显示的短名：项目里的相对路径，项目外的只留末两段（鼠标悬停看全路径） */
function shortPath(dir, file) {
  const rel = relTo(dir, file);
  if (!rel.includes('..') && !/^[A-Za-z]:/.test(rel) && !rel.startsWith('/')) return rel;
  // 项目外的产物（比如平台自己的 .data/build/<运行 id>/）只显示文件名，全路径放 title 里
  const parts = String(file || '').replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || String(file || '');
}

function relTo(dir, file) {
  const norm = (value) => String(value || '').replace(/\\/g, '/');
  const base = norm(dir).replace(/\/$/, '');
  const target = norm(file);
  return target.startsWith(base + '/') ? target.slice(base.length + 1) : target;
}

function humanSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function renderScriptPreview(res) {
  const box = $('#sc-preview');
  if (!box || !res) return;
  const cmds = res.commands?.length
    ? res.commands
        .map(
          (item) => `<div class="preview-cmd">
            <span class="preview-step">$</span>
            <span class="preview-line">${esc(item.expanded || item.raw)}</span>
            ${item.note ? `<span class="preview-note">${esc(item.note)}</span>` : ''}
          </div>`,
        )
        .join('')
    : '<p class="preview-empty">还没有命令</p>';
  const inferred = res.inferred?.length
    ? res.inferred.map((item) => `<span class="chip-btn on">${esc(item)}</span>`).join('')
    : '<span class="preview-note">没猜出来，建议在「产物」里手写一条</span>';
  const existing = res.existing?.length
    ? res.existing
        .map(
          (file) => `<div class="preview-file"><span>${esc(relTo(res.dir, file.path))}</span><span class="preview-size">${humanSize(file.size)}</span></div>`,
        )
        .join('')
    : '<p class="preview-empty">磁盘上还没有：要跑完打包命令才会出现</p>';

  box.innerHTML = `
    <div class="preview-block"><div class="preview-label">会执行的命令</div>${cmds}</div>
    <div class="preview-block"><div class="preview-label">推断的产物</div><div class="chip-row">${inferred}</div></div>
    <div class="preview-block"><div class="preview-label">现在磁盘上已经有的（${res.existing?.length || 0}）</div>${existing}</div>
    <div class="preview-out">产物目录 <code>${esc(res.out)}</code>　版本 <code>${esc(res.vars?.version || '—')}</code>　名字 <code>${esc(res.vars?.name || '')}</code></div>`;
}

async function saveScriptDraft(options = {}) {
  if (!scriptDir) return;
  const script = options.remove ? null : collectScript();
  const res = await api('/api/projects/script', { method: 'POST', body: { dir: scriptDir, script } });
  closeModal();
  state.boot = res.state;
  if (res.inspect) {
    state.inspect = res.inspect;
    const enabled = new Set(res.inspect.targets.filter((card) => card.enabled).map((card) => card.id));
    const opts = {};
    for (const card of res.inspect.targets) opts[card.id] = { ...(card.options || {}) };
    state.sel = { bump: res.inspect.bump?.value || 'none', targets: enabled, options: opts, manualOff: new Set() };
    state.dirty = {};
  }
  renderTopbar();
  renderProjects();
  renderRecent();
  renderPanel();
  toast(res.script ? '这个项目的打包脚本已保存' : '已经删掉脚本，回到语言档案');
}

async function closeProjectByDir(dir) {
  try {
    const res = await api('/api/projects/close', { method: 'POST', body: { dir } });
    state.boot = res.state;
    if (samePath(state.selected, dir)) {
      state.selected = '';
      state.inspect = null;
      const next = state.boot.projects?.[0];
      renderTopbar();
      renderProjects();
      renderRecent();
      if (next) selectProject(next.dir);
      else renderPanel();
    } else {
      renderTopbar();
      renderProjects();
      renderRecent();
    }
  } catch (err) {
    toast(err.message, true);
  }
}

async function openProjectFromPicker(dir) {
  const res = await api('/api/projects/open', { method: 'POST', body: { dir } });
  state.boot = res.state;
  closeModal();
  renderTopbar();
  renderProjects();
  renderRecent();
  selectProject(res.dir);
  if (res.project?.error) toast(`${res.project.name || dir}：${res.project.error}`, true);
  else toast(res.already ? '这个项目已经在列表里' : `已打开 ${res.project?.displayName || res.project?.name || dir}`);
}

bindEvents();
boot();
