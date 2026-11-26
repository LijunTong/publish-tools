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
  view: 'project',
  run: null,
  runId: '',
  es: null,
  pollTimer: null,
  openLogs: new Set(),
  esErrors: 0,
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
async function boot() {
  try {
    state.boot = await api('/api/state');
  } catch (err) {
    $('#boot').innerHTML = `<span style="color:#fca5a5">读取失败：${esc(err.message)}</span>`;
    return;
  }
  $('#boot').hidden = true;
  buildRecentSlot();
  renderTopbar();
  renderProjects();
  renderRecent();

  // 地址栏带 #run/<id> 时直接回到那次发布（刷新页面不丢视图）
  const hashId = runIdFromHash();
  if (hashId && (await openRunById(hashId))) return;

  // 地址栏带 ?dir=<项目目录> 时直接选中它（可以收藏成「发布这个项目」的快捷方式）
  const wanted = new URLSearchParams(location.search).get('dir');
  if (wanted) {
    const hit = state.boot.projects.find((p) => samePath(p.dir, wanted));
    if (hit) {
      selectProject(hit.dir);
      return;
    }
  }

  const last = localStorage.getItem('publish-tools:last-project') || '';
  const { projects } = state.boot;
  const pick = projects.find((p) => p.dir === last) || projects[0];
  if (pick) selectProject(pick.dir);
  else renderPanel();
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
  const activeRoot = data.settings.activeRoot || '';
  $('#root-label').textContent = activeRoot ? activeRoot.replace(/^.*[\\/]/, '') || activeRoot : '选择目录';
  $('#root-btn').title = activeRoot || '选择扫描目录';

  const gh = data.credentials?.github || {};
  const npm = data.credentials?.npm || {};
  const okCount = [gh.ok, npm.ok].filter(Boolean).length;
  const dot = $('#creds-dot');
  dot.className = `dot ${okCount === 2 ? 'ok' : 'bad'}`;
  $('#creds-label').textContent =
    okCount === 2 ? `GitHub · npm 就绪` : gh.ok ? 'npm 未登录' : npm.ok ? 'GitHub 未登录' : '凭据待配置';
}

/* --------------------------------- 项目列表 -------------------------------- */
function renderProjects() {
  const list = $('#project-list');
  if (!list) return;
  const data = state.boot;
  const root = data?.root || {};
  if (!data) return;

  if (!data.settings.roots.length) {
    list.innerHTML = `<div class="empty" style="min-height:200px">
      <div class="empty-icon">${ICONS.folder}</div>
      <h2>还没有扫描目录</h2>
      <p>添加一个放项目的文件夹，比如 E:\\AIAgentWorkspace\\Project</p>
    </div>`;
    return;
  }

  if (root.ok === false) {
    list.innerHTML = `<div class="empty" style="min-height:200px">
      <div class="empty-icon">${ICONS.folder}</div>
      <h2>目录读不到</h2>
      <p>${esc(root.error || '路径不可访问')}</p>
    </div>`;
    return;
  }

  const keyword = state.filter.trim().toLowerCase();
  const items = (data.projects || []).filter((item) => {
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
      <h2>${keyword ? '没有匹配的项目' : '这个目录下没有项目'}</h2>
      <p>${keyword ? '换个关键词试试' : '项目需要带 package.json；可以在右上角换扫描目录或加深扫描深度'}</p>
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
            <span class="project-ver">v${esc(item.version || '0.0.0')}</span>
            ${item.private ? '<span>私有</span>' : ''}
          </span>
        </span>
        <span class="badge-dots">
          <i class="badge-dot ${badges.has('market') ? 'on' : ''}" title="Market"></i>
          <i class="badge-dot ${badges.has('npm') ? 'on' : ''}" title="npm"></i>
          <i class="badge-dot ${badges.has('github-release') ? 'on release' : ''}" title="Release"></i>
        </span>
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
          <span class="recent-name">${esc(item.name)} <span style="color:#64748b">v${esc(item.version)}</span></span>
          <span class="recent-when">${esc(timeAgo(item.at))}</span>
        </button>`,
      )
      .join('');
}

/* ---------------------------------- 主面板 -------------------------------- */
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
  const targetVersion = bump !== 'none' ? nextVersion(project.version, bump) : project.version;

  const headHtml = `
    <div class="panel-head">
      <div style="min-width:0">
        <div class="panel-title">
          <h1>${esc(project.name)}</h1>
          <span class="meta-chip"><code>v${esc(project.version || '—')}</code></span>
          ${project.private ? '<span class="meta-chip warn">private</span>' : ''}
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

  const bumpOptions = [
    { value: 'none', label: '不改版本', sub: project.version || '—' },
    { value: 'patch', label: '补丁', sub: nextVersion(project.version, 'patch') },
    { value: 'minor', label: '次版本', sub: nextVersion(project.version, 'minor') },
    { value: 'major', label: '主版本', sub: nextVersion(project.version, 'major') },
  ];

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
        : `发布会把 package.json 改成 <code style="color:#86efac">${esc(targetVersion)}</code> 并自动提交一次`
    }</div>`;

  const cardsHtml = info.targets.map((card) => targetCard(card)).join('');

  const summaryBits = [];
  summaryBits.push(selectedTargets.length ? `${selectedTargets.length} 个平台` : '还没有勾选平台');
  if (bump !== 'none') summaryBits.push(`版本 → ${targetVersion}`);
  const willDo = selectedTargets.map((t) => t.title).join(' · ');

  const blocked = selectedTargets.filter((t) => t.blocked);

  const actionHtml = `
    <div class="action-bar">
      <div class="action-summary">
        <strong>${esc(summaryBits.join(' · '))}</strong>
        <span>${esc(willDo || '勾选上面的平台后开始发布')}</span>
      </div>
      <div class="action-buttons">
        ${blocked.length ? `<button class="btn btn-ghost" disabled title="${esc(blocked.map((t) => t.title).join('、'))} 有阻塞项">有阻塞项</button>` : ''}
        <button class="btn btn-primary" data-act="start" ${selectedTargets.length && !blocked.length ? '' : 'disabled'}>
          开始发布 ${ICONS.arrow}
        </button>
      </div>
    </div>`;

  const panelEl = $('#panel');
  panelEl.innerHTML = `<div class="panel-inner">${headHtml}${bumpHtml}<div class="section-label">发布到</div>${cardsHtml}${actionHtml}</div>`;
}

function fieldControl(targetId, field) {
  const value = state.sel.options[targetId]?.[field.key];
  if (field.type === 'select') {
    return `<select class="control" data-opt="${esc(targetId)}" data-key="${esc(field.key)}">
      ${(field.options || [])
        .map(
          (opt) =>
            `<option value="${esc(opt.value)}" ${String(value) === String(opt.value) ? 'selected' : ''}>${esc(opt.label)}</option>`,
        )
        .join('')}
    </select>`;
  }
  if (field.type === 'switch') {
    return `<div class="field-row"><div><div class="field-label" style="margin:0">${esc(field.label)}</div>
      ${field.hint ? `<div class="field-hint">${esc(field.hint)}</div>` : ''}</div>
      <label class="switch"><input type="checkbox" data-opt="${esc(targetId)}" data-key="${esc(field.key)}" ${value ? 'checked' : ''}><span></span></label></div>`;
  }
  if (field.type === 'textarea') {
    return `<div class="field">
      <div class="field-label">${esc(field.label)} ${field.hint ? `<span class="field-hint">${esc(field.hint)}</span>` : ''}</div>
      <textarea class="control" rows="6" data-opt="${esc(targetId)}" data-key="${esc(field.key)}">${esc(value || '')}</textarea>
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

  return `<article class="target${on ? ' on' : ''}${unavailable ? ' unavailable' : on ? '' : ' off'}">
    <div class="target-head">
      <div class="target-icon">${icon}</div>
      <div class="target-text">
        <div class="target-title">${esc(card.title)}</div>
        <div class="target-blurb">${esc(card.blurb || '')}</div>
      </div>
      <label class="switch">
        <input type="checkbox" data-target="${esc(card.id)}" ${on ? 'checked' : ''} ${unavailable ? 'disabled' : ''}>
        <span></span>
      </label>
    </div>
    <div class="target-body">${body}</div>
  </article>`;
}

/* ---------------------------------- 运行 ---------------------------------- */
const STEP_GLYPH = { pending: '·', running: '◐', done: '✓', failed: '×', cancelled: '−', skipped: '→' };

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
  }[run.status] || run.status;

  const cancelBtn =
    run.status === 'running' || run.status === 'pending'
      ? '<button class="btn btn-danger btn-sm" data-act="cancel">取消</button>'
      : '';

  const steps = (run.steps || [])
    .map((step) => {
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
            ${step.targetTitle ? `<span class="step-group">${esc(step.targetTitle)}</span>` : ''}
            <span class="step-time">${esc(elapsed(step))}</span>
          </div>
          ${step.progress?.text ? `<div class="step-progress"><span style="flex:none">${esc(step.progress.text)}</span><span class="bar"><i style="width:${Number(step.progress.percent) || 0}%"></i></span><span>${Number(step.progress.percent) || 0}%</span></div>` : ''}
          ${step.note ? `<div class="step-note">${esc(step.note)}</div>` : ''}
          ${step.error ? `<div class="step-error">${esc(step.error)}</div>` : ''}
          ${logs ? `<details class="logs" ${open ? 'open' : ''}><summary>日志 ${step.logs.length} 行</summary><pre data-log="${esc(step.key)}">${logs}</pre></details>` : ''}
        </div>
      </div>`;
    })
    .join('');

  const links = (run.links || [])
    .map(
      (link) =>
        `<a class="link-pill" href="${esc(link.url)}" target="_blank" rel="noreferrer">${esc(link.label)}${ICONS.external}</a>`,
    )
    .join('');

  let result = '';
  if (run.status === 'done') {
    result = `<div class="result-card done">
      <div class="result-title">${ICONS.check} 发布完成</div>
      <div class="result-sub">${esc(run.name)} v${esc(run.version || '')} 已经发到你勾选的平台。</div>
      ${links ? `<div class="link-row">${links}</div>` : ''}
    </div>`;
  } else if (run.status === 'failed') {
    result = `<div class="result-card failed">
      <div class="result-title">× 发布中断</div>
      <div class="result-sub">${esc(run.error || '有步骤失败，修好之后可以从断点继续。')}</div>
      <div class="link-row">
        <button class="btn btn-primary btn-sm" data-act="resume">从断点继续</button>
        <button class="btn btn-ghost btn-sm" data-act="back">回到项目</button>
      </div>
    </div>`;
  } else if (run.status === 'cancelled') {
    result = `<div class="result-card">
      <div class="result-title">已取消</div>
      <div class="result-sub">已完成的步骤保留，可以再点继续。</div>
      <div class="link-row"><button class="btn btn-ghost btn-sm" data-act="resume">继续</button></div>
    </div>`;
  }

  panel.innerHTML = `<div class="panel-inner">
    <div class="run-head">
      <button class="back-btn" data-act="back" title="返回">${ICONS.back}</button>
      <div style="flex:1;min-width:0">
        <div class="panel-title"><h1>${esc(run.name)}</h1><span class="meta-chip"><code>v${esc(run.version || '—')}</code></span></div>
        <div class="meta-row" style="margin-top:6px">
          <span class="run-status ${esc(run.status)}">${run.status === 'running' ? '<span class="pulse"></span>' : ''}${esc(statusText)}</span>
          <span class="meta-chip">${esc(timeAgo(run.startedAt))}开始</span>
        </div>
      </div>
      ${cancelBtn}
    </div>
    <div class="progress-line"><i style="width:${Number(run.percent) || 0}%"></i></div>
    <div class="section-label">步骤</div>
    <div class="timeline">${steps}</div>
    ${result}
  </div>`;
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
  if (event.type === 'done') {
    run.status = event.status || run.status;
    if (event.error) run.error = event.error;
    if (Array.isArray(event.links)) run.links = event.links;
    return;
  }
  if (event.type === 'cancelled') {
    run.status = 'cancelled';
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
  } catch (err) {
    if (state.selected !== dir) return;
    state.inspect = null;
    toast(err.message, true);
  } finally {
    state.loadingInspect = false;
    renderPanel();
  }
}

// 下拉选项会改变检查项（比如 Release 的「只发源码 / 安装包」），改完重算一次
async function recheck() {
  const dir = state.selected;
  if (!dir || !state.inspect) return;
  const options = {};
  for (const [id, value] of Object.entries(state.sel.options)) options[id] = { ...value };
  try {
    const info = await api('/api/inspect', { method: 'POST', body: { dir, options } });
    if (state.selected !== dir) return;
    state.inspect = info;
    const next = new Set();
    for (const card of info.targets) {
      if (!card.detect.ok) continue;
      if (card.enabled && !state.sel.manualOff?.has(card.id)) next.add(card.id); // 变合格 → 自动选上
      else if (state.sel.targets.has(card.id) && !card.blocked) next.add(card.id); // 仍可发，保留勾选
      // 变不合格或用户手关的，保持关闭
    }
    state.sel.targets = next;
    for (const card of info.targets) {
      state.sel.options[card.id] = { ...(card.options || {}), ...(options[card.id] || {}) };
    }
    renderPanel();
  } catch (err) {
    toast(err.message, true);
  }
}

async function startRun() {
  const info = state.inspect;
  if (!info) return;
  const targets = [...state.sel.targets];
  if (!targets.length) {
    toast('先勾选至少一个发布平台', true);
    return;
  }
  const options = {};
  for (const id of targets) options[id] = { ...(state.sel.options[id] || {}) };
  try {
    const res = await api('/api/run', {
      method: 'POST',
      body: {
        dir: info.project.dir,
        version: info.project.version,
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
async function openRunById(id) {
  if (!id) return false;
  try {
    const res = await api(`/api/run/${id}`);
    const run = res.run || res;
    if (!run || !run.id) throw new Error('找不到这次发布');
    state.runId = run.id;
    state.run = run;
    state.view = 'run';
    state.openLogs = new Set();
    if (run.status === 'running' || run.status === 'pending') connectRun(run.id);
    renderPanel();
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

function openRootModal() {
  const data = state.boot;
  const roots = data?.settings?.roots || [];
  const active = data?.settings?.activeRoot || '';
  const depth = data?.settings?.depth ?? 1;
  const modal = $('#modal');
  modal.innerHTML = `<div class="modal-card">
    <div class="modal-head">
      <div class="modal-title">扫描目录</div>
      <button class="back-btn" data-close="1" title="关闭">×</button>
    </div>
    <div class="modal-body">
      ${
        roots.length
          ? roots
              .map(
                (root) => `<div class="root-option${root === active ? ' on' : ''}" data-root="${esc(root)}">
                  <div class="path" title="${esc(root)}">${esc(root)}</div>
                  <svg class="tick" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4 12 5 5L20 6"/></svg>
                  <button class="mini-del" data-del="${esc(root)}" title="移除">×</button>
                </div>`,
              )
              .join('')
          : '<div class="empty" style="min-height:120px;padding:20px"><p>还没有目录，先添加一个</p></div>'
      }
      <div class="field" style="margin-top:14px">
        <div class="field-label">扫描深度 <span class="field-hint">目录里还有一层子项目时选 2</span></div>
        <select class="control" data-depth="1">
          <option value="0" ${depth === 0 ? 'selected' : ''}>只看这一层</option>
          <option value="1" ${depth === 1 ? 'selected' : ''}>含一层子目录（推荐）</option>
          <option value="2" ${depth === 2 ? 'selected' : ''}>含两层子目录</option>
        </select>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost btn-sm" data-add="1">添加目录…</button>
      <button class="btn btn-primary btn-sm" data-close="1">完成</button>
    </div>
  </div>`;
  modal.hidden = false;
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

async function addRootFlow() {
  try {
    const picked = await api('/api/dialog/folder', { method: 'POST' });
    if (picked.cancelled) return;
    if (!picked.path) {
      toast(picked.error || '没选到目录', true);
      return;
    }
    await applySettings({ addRoot: picked.path });
    openRootModal();
  } catch (err) {
    toast(err.message, true);
  }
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

/* ---------------------------------- 事件 ---------------------------------- */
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
    const button = event.target.closest('[data-dir]');
    if (button) selectProject(button.dataset.dir);
  });

  $('#recent').addEventListener('click', (event) => {
    const button = event.target.closest('[data-recent]');
    if (button) selectProject(button.dataset.recent);
  });

  $('#root-btn').addEventListener('click', () => openRootModal());
  $('#creds-btn').addEventListener('click', () => openCredsModal());
  $('#add-root').addEventListener('click', () => addRootFlow().catch((err) => toast(err.message, true)));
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
      state.sel.bump = bumpBtn.dataset.bump;
      renderPanel();
      return;
    }
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'start') startRun();
    else if (act === 'cancel') cancelRun();
    else if (act === 'resume') resumeRun();
    else if (act === 'back') backToProject();
    else if (act === 'reinspect' && state.selected) selectProject(state.selected);
  });

  $('#panel').addEventListener('change', (event) => {
    const checkbox = event.target.closest('[data-target]');
    if (checkbox) {
      if (checkbox.checked) {
        state.sel.targets.add(checkbox.dataset.target);
        state.sel.manualOff?.delete(checkbox.dataset.target);
      } else {
        state.sel.targets.delete(checkbox.dataset.target);
        state.sel.manualOff?.add(checkbox.dataset.target);
      }
      renderPanel();
      return;
    }
    const control = event.target.closest('[data-opt]');
    if (control) {
      const { opt, key } = control.dataset;
      state.sel.options[opt] = state.sel.options[opt] || {};
      state.sel.options[opt][key] = control.type === 'checkbox' ? control.checked : control.value;
      if (control.tagName === 'SELECT') recheck(); // 换选项会改检查项，重算
    }
  });

  $('#panel').addEventListener('input', (event) => {
    const control = event.target.closest('textarea[data-opt]');
    if (!control) return;
    const { opt, key } = control.dataset;
    state.sel.options[opt] = state.sel.options[opt] || {};
    state.sel.options[opt][key] = control.value;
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
    const rootOption = event.target.closest('[data-root]');
    if (rootOption) {
      const target = rootOption.dataset.root;
      finishRootChange(target);
      return;
    }
    const del = event.target.closest('[data-del]');
    if (del) {
      event.stopPropagation();
      applySettings({ removeRoot: del.dataset.del })
        .then(() => openRootModal())
        .catch((err) => toast(err.message, true));
      return;
    }
    if (event.target.closest('[data-add]')) {
      addRootFlow();
      return;
    }
    if (event.target.closest('[data-recheck]')) {
      applySettings({ refreshCredentials: true })
        .then(() => openCredsModal())
        .catch((err) => toast(err.message, true));
    }
  });

  modal.addEventListener('change', (event) => {
    const depth = event.target.closest('[data-depth]');
    if (!depth) return;
    applySettings({ depth: Number(depth.value) })
      .then(() => openRootModal())
      .catch((err) => toast(err.message, true));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });

  window.addEventListener('beforeunload', () => {
    if (state.es) state.es.close();
  });
}

async function finishRootChange(root) {
  try {
    await applySettings({ activeRoot: root });
    closeModal();
    state.filter = '';
    state.selected = '';
    state.inspect = null;
    const { projects } = state.boot;
    const last = localStorage.getItem('publish-tools:last-project');
    const pick = projects.find((item) => item.dir === last) || projects[0];
    if (pick) selectProject(pick.dir);
    else renderPanel();
  } catch (err) {
    toast(err.message, true);
  }
}

bindEvents();
boot();
