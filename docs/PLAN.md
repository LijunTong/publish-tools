# publish-tools：统一发布平台（可扩展目标 + 可切换工作区）

> 状态：已批准（2026-11-26）。本文是实施依据，改方案先改这里。

## 目标

在空目录 `E:\AIAgentWorkspace\Project\publish-tools` 建一个本地发布平台：**选目录 → 选项目 → 自动检查 → 勾目标 → 一键发**。

两处需求已并入设计：

- 扫描根不写死：工作区根目录可增删、可弹窗选、可记住、可切换多个。
- 可扩展：发布目标做成**适配器注册表**，新增平台只加一个文件；UI 按适配器声明的字段自动渲染，不为新平台改界面。

成功标准（可验收）：

1. 双击 `start.cmd` → 浏览器打开 → 3 秒内列出当前工作区根下的可发布项目。
2. 换根目录只需两次点击（下拉切换 / 「添加目录…」系统弹窗），无输入框。
3. 全程可不敲字：项目点选、目录弹窗、token 自动发现、分类/描述/图标/版本/发布说明全部预填。
4. 一次发布有实时步骤、可取消、失败可「继续」、刷新不断线；结果给 PR / 包页 / Release 链接。
5. 新增一个发布目标 = 新增 `src/targets/<id>.js` 并在注册表加一行；`test/targets.test.mjs` 的契约测试保证它不会悄悄弄坏 UI。

## 现状盘点（决定复用边界）

| 来源 | 能直接用的 | 必须改的 |
| --- | --- | --- |
| `dsh-market-publish/src/{checks,submit,github,entry,repo,report,workspace,categories,npm}.js` | 准入规则、YAML 条目生成、fork→PR、npm 打包预览/发布（token 只进子进程 env） | token 靠 POST body 传入、无自动发现；UI 单列单输入框 |
| `Something/scripts/release.cjs` | 七步状态机、按版本存档续跑、`release-notes.cjs` 提交分组、`release-proc.cjs` 流式输出与带进度上传、原子写存档 | 写死 `OWNER/REPO/REQUIRED_BRANCH`、包名、`better-sqlite3`、`vue-tsc`；`ask()` 依赖 TTY；只传 `.exe`，漏 `latest.yml`/`.blockmap` |

`release-notes.cjs` 的 `classify()`/`compose()` 是纯函数，仅标题写死 `'Something '`，参数化即可。

## 方案选择

- **A. 合并两个 GUI** —— 改动最小，但市场是请求-响应、release 是长任务流，合成两张皮，且 release 仍要靠命令行。
- **B. 新平台 + 适配器架构 + 复用内核（选定）** —— 平台自带 HTTP/SSE 与长任务执行器；市场检查逻辑 vendor 进来；release 七步改写成通用步骤机；目标由注册表驱动。
- **C. 包装脚本调原工具** —— 拿不到实时进度、断点续传、统一结果页，等于没"平台"。

选 **B**。原两个项目**不动**；平台自包含（`src/vendor/` 注明来源），目标层与平台层分离。

## 架构

```
publish-tools/
  package.json            # type:module, 零依赖, engines node>=20, scripts: start/test
  start.cmd               # chcp 65001 + node bin/serve.mjs
  bin/serve.mjs           # 起服务、端口占用自动 +1、自动开浏览器、打印真实 URL
  src/server.js           # 极简路由：静态 + JSON + SSE
  src/api/*.js            # settings / state / inspect / run / events / history / dialog
  src/lib/projects.js     # 多根扫描 + 并发(8) + 按 package.json mtime 缓存 60s
  src/lib/settings.js     # .data/settings.json 读写（原子写）
  src/lib/credentials.js  # 凭据自动发现 + 注册表（github / npm，可加）
  src/lib/plan.js         # (项目 + 选中目标 + 选项 + 版本策略) → 步骤清单（纯函数）
  src/lib/runner.js       # 单项目串行队列 + 事件总线 + 取消(杀进程树) + 存档续跑
  src/lib/github.js       # 统一 REST 客户端（复用市场那份，加 uploadAsset）
  src/targets/index.js    # 注册表：只 import 三个适配器，顺序即 UI 顺序
  src/targets/market.js   # 适配器：市场收录
  src/targets/npm.js      # 适配器：npm
  src/targets/github-release.js
  src/targets/README.md   # 适配器契约 + "加一个新平台"的 6 步清单
  src/vendor/market/*.js
  src/vendor/release/{state,notes,proc}.js
  public/{index.html,app.js,style.css}
  test/*.test.mjs
  .data/                  # settings.json / runs/ / history.json（.gitignore）
```

### 适配器契约（可扩展的核心）

```js
export default {
  id: 'market',                 // 稳定标识，进存档与历史
  title: '投稿到 DSH 插件市场',
  blurb: '在 awesome-dsh-plugin 清单里新增你的一行，并开 PR。',
  requires: ['github'],         // 依赖凭据；凭据缺失时卡片置灰并给获取方法
  detect(ctx)  → { ok, reason },            // ctx: {dir, pkg, git, env}，纯函数
  inspect(ctx, options) → { items:[{level:'ok'|'warn'|'block', title, detail, fix?}], ready },
  fields(ctx)  → [Field],                   // 声明 UI 该给哪些选项
  steps(ctx, options) → [Step],             // Step: {key, title, run(ctx, api)}
}
```

`Field` 支持 `select | text | textarea | switch | url`，带 `default`、`options`、`optional`、`visibleIf`。**前端不认识任何具体平台**，只按 `fields()` 渲染控件、按 `inspect()` 渲染检查项、按 `steps()` 渲染时间线。默认值全部由适配器自己算好，所以"能默认就默认"是契约的一部分，不是某个平台的运气。

新增平台（如 Chrome 商店 / PyPI / Docker Hub / Steam）只需：写一个文件实现上述五个函数 → 在 `src/targets/index.js` 加一行 → 需要新凭据时在 `credentials.js` 加一个 provider。UI、执行器、历史、存档、SSE 全部零改动。

### 工作区根目录（可变）

`settings.json`：

```json
{ "roots": ["E:\\AIAgentWorkspace\\Project"], "activeRoot": "E:\\AIAgentWorkspace\\Project", "depth": 1, "recent": [] }
```

- 左栏顶部是根目录切换器：下拉列出所有已添加根（显示名 + 项目数），右侧「＋」打开系统目录弹窗（`powershell -NoProfile -STA` + `FolderBrowserDialog`，输出强制 UTF-8），另有「↻ 重新扫描」与「移除该根」。
- 默认首次运行预填 `E:\AIAgentWorkspace\Project`（存在才填，否则空态引导"添加目录"）。
- 支持多个根；列表按当前根显示，`recent` 跨根记最近 5 次发布。
- 扫描深度默认 1 层（根本身 + 直接子目录），设置里可 1/2/3；命中 `package.json` 才算候选，`.git`/`node_modules` 不进入。
- 根不可读/不存在：该根在切换器里标红并给原因，不影响其他根。

### 能力探测与流水线（三个内置适配器）

| 目标 | detect 判定 | 不可用文案 |
| --- | --- | --- |
| 市场 | `pkg.dsh.bundle.patch` 非空字符串 | 没有声明 `dsh.bundle.patch`，不是 DSH 插件 |
| npm | 有 `name`+`version` 且 `private !== true` | `package.json` 标了 `"private": true` |
| Release | git remote 指向 github（`pkg.build` 只在「安装包模式」下需要） | 不是 git 仓库 / 没有 GitHub remote |

按现状应得：`Something` → 只有 Release；任一 DSH 插件 → 市场（+ npm，若未 private）。

- 市场步骤：`preflight-local` → `preflight-remote`（存在/公开/未归档/满 1 天/topic/远端已声明 patch）→ `entry`（YAML）→ `pr`（fork→分支→提交→PR）。
- npm 步骤：`preflight`（`npm pack --dry-run --json` + 同版本冲突）→ `publish`。
- Release 步骤：`preflight`（有 git、origin 指 github、默认分支、工作区干净）→ **安装包模式**再加 `typecheck`（有对应 script 才跑）→ `build` → `package`（`electron-builder --win nsis --publish never --config.npmRebuild=false`）；两种模式都走 `tag`（`v<version>`，指 HEAD 则跳过，指别处列为待确认项）→ `pushBranch` → `pushTag` → `release`（建/更新 Release；安装包模式删同名资产后传 `*.exe`、`latest.yml`、`*.blockmap`，**只发源码模式不传附件**，源码由 GitHub 自动附带 zip/tar.gz）。
- 版本 bump 是平台级可选首步（不属于任何适配器）：`npm version <patch|minor|major> --no-git-tag-version` + 一次 `chore(release): vX.Y.Z` 提交，**仅在工作区干净时允许**，检查列表里明写"会产生一次提交"；选"保持当前版本"则整步跳过。

### 数据流

1. `GET /api/state` → 根目录列表 + 当前根项目 + 凭据状态 + 设置（一次请求渲染首屏）。
2. 选中项目 → `POST /api/inspect {dir}` → 一个响应给齐：git 信息、每个目标的 `detect`/`inspect`/`fields` 默认值、npm 预览、现有 tag 状态、Release 说明草稿。**没有"检查"按钮，选中即检查。**
3. `POST /api/run {dir, bump, targets:{market:{...options}, npm:{...}}, notes}` → `{runId}`；`GET /api/run/:id/events` 走 SSE 发 `snapshot/step/log/progress/done/error`；断线先用 `GET /api/run/:id` 拿快照再续流。
4. 存档 `.data/runs/<projectId>/<version>-<targetsHash>.json` —— **不写进用户项目**（否则弄脏工作区、挡住 clean-tree 前置检查）。

## UI 设计

**布局**：≥1100px 两栏（左 280px / 右发布面板），窄屏堆叠。左栏：根目录切换器 → 搜索框 → 项目卡（名称、`v1.0.4`、能力徽标 `M` `N` `R`、状态点）→ 底部"最近发布"5 条。右栏：项目头 → 目标卡（按注册表顺序，不可用的置灰带原因）→ 检查结果，底部吸附主按钮「开始发布」。

**视觉**（沿用 design_recommend 的开发者工具基色，去掉发光/渐变文字这类 AI 味）：底 `#0B0F14` 加一层极淡径向光，面板 `#11161D`，卡片 `#151B24`，发丝边框 `rgba(255,255,255,.07)`，正文 `#E8EDF4`，次文 `#8C9AAB`；语义色 就绪 `#22C55E`、警告 `#F5A524`、阻塞 `#F04438`、链接 `#5AA9FF`。字重只用 400/500/600；圆角 14/10；8pt 间距；**不引外部字体**（`system-ui, 'Segoe UI', 'Microsoft YaHei'`）；只保留 120–180ms 的 hover/展开与时间线进度。

**三条硬性交互原则**

1. **能选的不让输**：目录用系统弹窗；版本用三个 bump 按钮；分类用下拉；分支用下拉（本地分支 + `origin/HEAD` 默认）。
2. **能默认就默认**：根目录默认记住；版本默认补丁；目标默认全选可用项；描述取 `description`；分类取 `keywords` 首个合法项；图标按 `build/icon.png`→`public/icon.png`→`icon.png` 自动找；Release 说明由 git log 自动生成并预填可编辑；npm access 默认 public。
3. **不让用户填 token**：GitHub 自动走 `GITHUB_TOKEN` → `GH_TOKEN` → `gh auth token` → `git credential fill`，界面只显示「✓ 已识别（gh, 李俊同）」；npm 先 `npm whoami`，未登录显示"在终端执行 `npm login` 后点重试"，折叠输入作兜底。

运行视图把右栏换成步骤时间线：每步图标/标题/耗时/可折叠输出，顶部总进度与「取消」，完成后结果卡给链接与复制按钮；失败步骤标红并给「从这里继续」。

## 边界与失败模式

- 端口占用：自动 +1 重试 20 次，打印真实 URL。
- 非 git / 无 GitHub remote：对应目标置灰并写原因，不报错。没有 electron-builder 配置不算置灰，只把发布内容锁成「只发源码」。
- 工作区脏：Release 前置阻塞，提示"先提交你的改动"，不代替用户提交。
- 分支不是默认分支：警告 + 允许继续（原脚本硬性要求 `master`，这里读 `origin/HEAD`，缺省 master/main 候选）。
- tag 已存在指向别处：作为检查项列出"将移动 tag"，不弹二次框。
- npm 同版本已存在：阻塞并建议 bump。
- 仓库不满 1 天 / 无 topic：阻塞并给"还差几小时""去加 topic（附链接）"。
- 长任务（打包几分钟）：SSE 15s 心跳；取消用 `taskkill /T /F` 杀进程树；被杀记 `interrupted` 可续跑。
- 取消时若已 bump：历史标"已改版本未发布"，不静默回滚。
- 中文路径/输出：子进程 `windowsHide` + UTF-8 解码；PowerShell 先设 `OutputEncoding`。
- 只监听 `127.0.0.1`；token 不落盘、不进日志、不回显。
- 适配器抛错只影响自己那张卡（`inspect` 超时/异常显示"检查失败 + 原因"），不拖垮整页。

## 测试与验收

- `node --test test/`（离线）：`detect`/`plan`/`notes.compose`/存档续跑/凭据解析（注入 fake）/SSE 序列化；`dsh-market-publish/test/*.test.mjs` 复制到 `test/market/` 跑通证明移植没坏。
- **契约测试** `test/targets.test.mjs`：遍历注册表，断言每个适配器都有 `id/title/detect/inspect/fields/steps`，`fields().default` 必须能直接喂给 `steps()`，`id` 唯一。为了证明 UI 真与平台无关，再加一个只存在于测试里的假适配器（`demo`），断言它能被 `plan()` 和字段渲染器接受。
- 冒烟：起服务后 `curl /api/state`、`/api/inspect`（临时 fixture 项目 + `git init`）；再 `POST /api/settings` 换根验证列表刷新。
- UI 验收：无头 Chrome `--headless --screenshot --window-size=1440,900` 截图，`read_image` 看 1440/1024 两档，检查无横向滚动、空态/加载态/失败态都有内容；验完关掉服务与临时进程。
- 收尾：`git init` + 最小 `.gitignore`（`.data/`、`node_modules/`、`release/`）+ 一个 `wip(...)` 提交。

## 实施顺序（每阶段可独立交付）

1. **骨架**：`package.json`、`start.cmd`、`bin/serve.mjs`、`src/server.js`、静态页骨架。
2. **设置与扫描**：`settings.js`（多根）+ `projects.js` + `/api/settings` + `/api/state` + 根目录切换器与弹窗。
3. **适配器框架**：`targets/index.js` + 契约 + `plan.js` + `detect` 汇总 + `/api/inspect`（先用三个空壳适配器验证 UI 能空转）。
4. **执行器**：`runner.js` + SSE + 存档/续跑/取消；接上市场与 npm 两条真实流水线（vendor 市场逻辑）。
5. **Release 适配器**：移植并通用化七步（含 `latest.yml`/`.blockmap` 上传）。
6. **UI 精修**：两栏、目标卡、时间线、历史、空态与错误态、键盘可达。
7. **测试 + 截图验收 + README**（含"什么项目能发什么""怎么加一个新平台"两张表）+ 提交。

## 非目标

多项目批量发布、定时/CI 触发、Electron 桌面壳与托盘、云同步、改动或删除原两个仓库、独立 CLI 子命令（保留 lib 结构，将来加是薄壳）、本次就接 Chrome/PyPI 等具体新平台（只保证加它们的成本是"一个文件 + 一行"）。

## 我替你定的默认（可否决）

- **形态**：本地网页 + `start.cmd`（零依赖零安装），不做 Electron 壳。
- **主题**：单一深色。要浅色或跟随系统，加一层 CSS 变量即可，但多一轮对比度自查。
- **根目录**：默认预填 `E:\AIAgentWorkspace\Project`，支持多根切换 + 弹窗增删 + 记住。
- **Release 范围**：支持两类——有 electron-builder 配置就打安装包连同源码一起发；没有配置就只发源码（tag + Release，附件交给 GitHub 自动生成的 zip/tar.gz）。
- **复用方式**：复制而非跨目录 import —— 平台可单独拷走；代价是市场规则变更需手动同步一次（`src/vendor/README.md` 写清来源与同步方法）。
