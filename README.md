# 发布台 · publish-tools

把「项目」发到各个平台的本地工具：选项目 → 勾平台 → 点开始。全程网页操作，不用记命令。

不挑项目类型：Node / .NET / Java / Python / Rust / Go / PHP / Ruby / C++ 都认（识别规则、版本号位置、打包命令、产物 glob 都能在界面里改，也能自己加一个）。

![界面](docs/screenshot.png)

选完版本号，下面的卡片会按新版本重新预览（发布说明标题、tag、产物文件名都跟着变）：

![选版本号后卡片按新版本预览](docs/screenshot-version.png)

![语言档案编辑器：识别规则 / 版本号 / 打包命令 / 产物 glob 都能改](docs/screenshot-languages.png)

![运行视图：步骤按平台分开，打包归打包、每个平台各一段，哪个失败一眼看到](docs/screenshot-run.png)

![打开项目：页面里点进去选，子目录是项目会标出来](docs/screenshot-add-root.png)

![每个项目可以单独写打包脚本，下面实时算出会跑哪些命令、产物落在哪](docs/screenshot-script.png)

![失败之后按平台回滚：能自动撤的给按钮，撤不回来的写清楚命令](docs/screenshot-rollback.png)

![打包完先停下来挑要上传的文件，默认全选当前版本](docs/screenshot-pick.png)

![市场卡：中文描述必填，HTTP 路由没走宿主准入时会自动在条目里写明](docs/screenshot-market.png)

**打包和发布是分开的两件事**：先「打包」把项目变成文件（按语言档案里的命令，写下一份清单），再让各个平台从这份清单取文件上传。所以打包一次可以发多个平台，某个平台失败重试也不用重新打包。

内置一个打包步骤 + 三个发布平台：

| 步骤 / 平台 | 干什么 | 对项目的要求 |
| --- | --- | --- |
| 打包 | 跑语言档案里的打包命令，把产物和清单写进平台目录 | 命中了某种语言档案，且档案里有打包方式 |
| DSH 插件市场 | 往 `awesome-dsh-plugin` 清单里加一行，自动 fork + 开 PR；中文描述必填，没走宿主准入的会在描述里写明风险 | 有 `dsh.bundle.patch`、仓库公开且带 `dsh-plugin` topic |
| npm | `npm publish` 到公共源 | 有 `package.json`、版本号未被占用 |
| GitHub Release | 打 tag、推分支、建 Release，上传「打包」产出的文件 | 是 git 仓库且有 GitHub remote |

不勾「打包」就只发源码：GitHub 会给 Release 自动附带 Source code (zip) / (tar.gz)。

## 启动

双击 `start.cmd`（或在该目录执行 `npm start`）。它会自己找空闲端口并打开浏览器，默认 <http://127.0.0.1:5180>。

- 换端口：`set PUBLISH_TOOLS_PORT=5300` 后启动。
- 换数据目录：`set PUBLISH_TOOLS_DATA=D:\publish-data`。
- 不想自动开浏览器：`set PUBLISH_TOOLS_NO_OPEN=1`。
- 要求 Node 20+，零第三方依赖。

## 界面怎么用

1. **左侧选项目**。点顶部「打开项目」，走页面里的目录浏览器挑一个项目目录（点进去选，子目录是项目会直接标出来，不弹系统对话框）。左侧只放你打开过的项目，行尾 `×` 可以移出列表——不再扫描整棵目录树，所以列表不会被一堆无关目录撑长。
2. **右侧看卡片**。第一张是「打包」，下面是各发布平台。每张卡会自动判定是否适用：不适用的置灰并写明原因，适用的直接打开并预填好打包方式、分类、描述、图标、发布说明。
3. **版本号**用分段选择：不改 / 补丁 / 次版本 / 主版本，旁边直接显示升级后的版本号。选完档位，下面每张卡立刻按**这次要发的版本**预览：打包卡的「版本」、发布说明的标题与 tag、产物文件名（`{version}`）都跟着变，首屏也默认按推荐档位显示。手动改过发布说明的话，换版本时不会覆盖你的文字。
4. **点「开始发布」**，进入时间线：步骤**按平台分开**——「打包」一组，每个勾选的发布平台各一组，组头写着这组跑了几步、现在是等待/进行中/完成/失败；每步的日志、进度条、失败原因都在页面上。某个平台失败只影响它自己那组（其他平台照跑），修好后「从断点继续」会接着做没做完的步骤，不用重头再来。只想打包不发出去，就把发布平台都关掉、只留「打包」。
5. 发布完的链接（PR / npm / Release）会挂在结果卡上，历史记录在左下角，地址栏 `#run/<id>` 可以直接打开某次发布。
6. 「打包」卡上的打包方式默认按项目猜（比如 .NET 默认「便携版 zip（dotnet publish）」、Node 有 electron-builder 配置时默认打安装包）；不想打包就把它关掉，Release 会只发源码（tag + Release，源码由 GitHub 自动生成 zip/tar.gz）。改完检查项会跟着重算（只重算这一张卡，其他卡的勾选和输入不受影响）；每张卡右上角的 ↻ 可以单独重检这张卡。
7. 某个项目的打包命令跟档案里不一样：打包卡右上角「编辑脚本」→ 写这个项目专用的命令和产物 glob，下面会**实时**算出每条命令展开后的样子、推断出的产物、以及磁盘上已经命中的文件（不执行命令）。保存后这张卡就用你的脚本，语言档案不受影响。
8. **打包完先挑要上传的文件**：勾了排队的发布平台时，「打包」会先跑完命令再停下来，中间弹出「挑一下要上传的文件」——默认全选当前版本的产物，不想要的勾掉，点「继续发布」才真正打 tag、建 Release、发 npm；一个都不勾就是只发源码。不想这一步就在「打包」卡上把「打包完先让我挑要上传的文件」关掉。
9. 想直接打开某个项目：`http://127.0.0.1:5180/?dir=E:\AIAgentWorkspace\Project\Something`；`?browse=1` 直接打开目录浏览器，`?dir=<项目>&script=1` 直接打开那个项目的打包脚本。
10. **市场卡的两个必填/半自动项**：中文描述必填，默认直接读 `package.json` 的 `description-zh`（项目自己写好的那句，也认 `description_zh` / `dsh.description.zh`），没写才退回「`description` 本身是中文」的情况；留空维护者会替你翻译、合并更慢；「HTTP 路由有没有走宿主准入」会先扫代码猜一个答案——用 `webServer.register` 挂路由但没用 `connection.requestRejection` / `connection.admit` / `connection.fetch.register` 的，默认「没有走」，条目末尾会自动补一句风险说明（中英文各一句，维护者上次就是手补的这个）。接了准入就把选项改成「已经走宿主准入」，那句就不写了。
11. 语言的规则不对（比如你的版本号写在别的文件里）：右上角「语言」→ 选一种 → 改识别规则、版本号来源、打包命令、产物 glob → 保存，回项目页会按新规则重新识别。`?lang=1` 直接打开语言列表，`?lang=dotnet` 直接打开某个档案。

能选择的都给成按钮/下拉，必须填的（描述、图标、发布说明）已经从 `package.json`、git 标签和提交历史里预填好了。

## 支持哪些项目（语言档案）

右上角「语言」里有 10 个内置档案，命中哪条就用哪条：

| 档案 | 认出项目的文件 | 版本号来自 | 内置打包方式 |
| --- | --- | --- | --- |
| Node / Electron | `package.json` | `package.json` 的 `version` | electron-builder 安装包 / 源码 zip |
| .NET | `*.csproj` `*.sln` `*.slnx` `**/*.csproj` | `.csproj` 里的 `<Version>` | 便携版 zip（`dotnet publish`）/ 项目自带脚本 |
| Java (Maven) | `pom.xml` | `<version>`（跳过 `<parent>`） | `mvn -B package` |
| Java (Gradle) | `build.gradle` `build.gradle.kts` | `version = 'x.y.z'` | `gradlew build -x test` |
| Python | `pyproject.toml` `setup.py` `requirements.txt` `Pipfile` | `pyproject.toml` / `setup.py` 里的 version | `python -m build` |
| Rust | `Cargo.toml` | `Cargo.toml` 的 `version` | `cargo build --release` |
| Go | `go.mod` | git tag | `go build`（`{out}`） |
| PHP | `composer.json` | `composer.json` 的 `version` | 打 zip（排除 `node_modules` `vendor/bin` 等） |
| Ruby | `*.gemspec` `Gemfile` | `*.gemspec` 里的 version | `gem build` |
| C++ (CMake) | `CMakeLists.txt` | `project(... VERSION x.y.z)` | `cmake -B {out}/build` + `cmake --build` |

一个档案长这样（就是「语言」弹窗里那几栏）：

- **识别规则**：看到哪些文件算这个项目，可以写 `*.csproj` 这种浅规则，也可以写 `**/*.csproj` 往下找（层数可调）。
- **版本号**：`JSON 字段` / `文本文件正则` / `git tag` / `固定值` / `不改`，选「文本文件正则」时填版本文件和正则。
- **打包方式**（可多个）：每条若干行命令 + 产物 glob（`dist/*.exe`、`{out}/**/*`，支持 `!` 排除），可选「打包成 zip」。
- 命令和 glob 里的占位符：`{dir}` `{project}` `{version}` `{name}` `{out}` `{pkgBuildOutput}`。`{out}` 是平台自己的临时目录 `.data/build/<运行 id>`。

没被任何档案认出来的目录，只要是个 git 仓库也会列出来——这样可以只发源码 Release。

## 凭据

不用在这个页面里粘贴 token：

- **GitHub**：依次找 `GITHUB_TOKEN` → `GH_TOKEN` → `gh auth token` → `git credential`。顶部胶囊会显示是否就绪，点开能看到来源。
- **npm**：用 `npm whoami` 判断，没登录时页面会提示去终端执行 `npm login`，登录后点「重新检测」即可。

## 扩展：接一个新平台

1. 在 `src/targets/` 新建一个文件，导出 `id / title / blurb / detect(ctx) / fields(ctx) / inspect(ctx, options) / steps(ctx, options)`，参考 `src/targets/npm.js`（最短的样板）。
2. 在 `src/targets/index.js` 的 `targets` 数组里加一项。

界面、执行器、历史、存档、SSE 都不用改：字段按 `fields()` 自动渲染成下拉/开关/输入框，步骤按 `steps()` 自动变成时间线。

步骤的 `key` 要带平台前缀（如 `npm/publish`），因为同一次发布里多个平台的步骤会排在一条时间线上。字段与步骤的完整契约见 `src/targets/README.md`。

接一种新的语言**不用写代码**：右上角「语言」→「新建语言」，填识别规则和打包命令，保存后立刻生效（内置档案被改过的会标记「改过」，可以一键「恢复默认」）。档案存在 `.data/settings.json` 里，不进你的项目。

## 发布失败怎么回滚

平台在**真正动了外部东西**的那一步做记录（打了哪个 tag、推了哪个分支、建了哪个 Release、发了哪个 npm 包、改了哪个版本文件），所以失败之后能按平台一组一组撤：

- 能自动撤的，卡片上直接给按钮：打包组「删掉这次产物」（删 `.data/build/<id>/`）、Release 组「回滚这个平台」（删这次建的 Release、删远端 tag、删本地 tag）、版本号组「还原版本号」。
- 撤不回来的只写清楚命令，不替你按：npm 一发出去就只能 `npm unpublish` / `npm deprecate`（还会受 72 小时、依赖关系限制）；远端分支已经推上去时给的是 `git push --force` 命令，并注明会改写历史——你确认没人拉过再自己执行。
- 版本号还原优先走安全路径：那次发布提交还是 HEAD、工作区也干净，才 `git reset --hard` 回到发布前的提交；否则用语言档案的规则把版本号写回旧值，再补一个 `chore(release): 还原版本号 vX` 提交，你后面的提交不会被 reset 掉。
- 回滚是就在这次运行上做，结果记在同一份档案里；撤完还能「从断点继续」重新走一遍没成功的步骤。

## 数据放在哪

- 平台自己的数据全在 `.data/`（`settings.json`、`history.json`、`runs/<id>.json`），**不会写进你的项目**，所以不会弄脏工作区、也不会挡住 Release 要求的工作区干净检查。
- 升级版本号时按语言档案改对应的版本文件（`package.json` / `.csproj` / `pom.xml` / `Cargo.toml` …），再 `git commit` 一次（这是发布本身的一部分）。
- 打包产物落在 `.data/build/<运行 id>/`，不会写进项目目录；写清单前会按当前版本号把以前打出来的旧文件筛掉，所以清单里只会出现这一次的产物。
- 打包与发布之间只靠一份清单交接：`.data/build/<运行 id>/manifest.json`（产物路径、打包方式、版本）。平台适配器不跑任何打包命令，所以换语言、换打包方式都不用改发布代码。

## 测试

```bash
npm test
```

覆盖：配置归一化（含项目脚本）、适配器契约（字段/步骤/唯一性）、运行器成功与失败续跑路径、glob 匹配、语言档案（识别/读版本/改版本/产物推断）、.NET 端到端识别、打包清单（manifest 写入/读取/滤掉过期文件）、打包与发布的边界（Release 不再有打包字段）、回滚（各平台记录→自动/手动项、版本号还原、按运行档案真跑一次）。

界面还能真点一遍（需要服务已启动 + 本机有 Chrome）：

```bash
node test/ui-check.mjs
```

它会检查（15 项）：每张卡都有单独的重检按钮、单卡重算不影响别的卡、改字段后检查项会重算、「打开项目」能打开目录浏览器并点进子目录、点目录能真的打开一个项目并把它移出列表、打包卡的「编辑脚本」弹窗会预填命令并在改命令后刷新实时预览、底部条只写勾选项、运行视图按平台分组、失败运行里每个有记录的组都显示回滚区块且 npm 组只给手动命令。

## 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 顶部显示「npm 未登录」 | 终端执行 `npm login`，再点胶囊里的「重新检测」 |
| Release 上传 403 | token 缺 `repo` 权限：`gh auth refresh -s repo,workflow` |
| 只想发源码、不打包 | 在「打包」卡上把它关掉即可：Release 会自动附带 zip / tar.gz |
| 市场卡「远端检查没做成 / fetch failed」 | 访问 GitHub 失败，网络恢复后点「重新检测」 |
| 推送失败，提示里出现 `does not appear to be a git repository` | 这是发布台自己的 git 参数拼错（不是凭据、也不是仓库不存在），已在 11-27 修掉；现在推送命令由 `branchPushArgs` / `tagPushArgs` 生成，并有单测盯着别再拼出两个 `push` |
| 推送分支卡住不动 | 推送有 5 分钟上限，到点会中断并提示「网络看起来卡住了」；命令行本身也关掉了终端交互提示、慢于 1 KB/s 持续 60 秒会自己失败。网络恢复后点「从断点继续」接着推 |
| 市场卡说「没有中文描述」 | 中文是条目必备：填一句（以句号结尾），或在 `?lang` 无关的语料里补；留空维护者会替你翻并追加，合并会慢一轮 |
| 市场卡说「代码里没扫到 requestRejection / admit / fetch.register」 | 你的插件用 `webServer.register` 直接挂了路由、绕过了宿主准入：要么按提示在描述里写明风险（默认会写），要么先接入宿主准入再改成「已经走宿主准入」 |
| 打开的项目从左边消失了 | 以前认不出语言（既没命中档案、也不是 git 仓库）的目录会被静默丢掉；现在会留在列表里并标一个 `!`，鼠标停上去看原因，也可以直接「编辑脚本」给它一条命令 |
| 端口被占用 | 程序会自动 +1 顺延，并用顺延后的地址打开浏览器 |
| 想撤销这次发布 | 运行结果卡上的「回滚这次发布」，或在每个平台组下面单独回滚；npm 包只能手动 unpublish/deprecate |
| 打包产物里混进了历史版本 | 产物按当前版本号过滤：文件名带别的版本号（如 `…-1.0.3.exe`）会被跳过，日志里会写「跳过 N 个不是 x.y.z 版本的旧产物」；electron-builder 的 release/ 目录本来就会一直攒旧包 |
| 提示工作区有未提交改动 | 先提交或暂存，再升级版本号 |
| Release 卡说「没读到版本号」 | 项目的版本文件里没有版本号：右上角「语言」把版本来源改成「固定值」，或先在项目里写上版本 |
| 打包卡说「产物还没生成」 | 只是提醒：点开始会先跑打包命令，产物到这时才有 |
| Release 卡说「没有打包产物」 | 打包没产出文件（或没勾「打包」）：GitHub 会只发源码，需要安装包就去看「打包」卡哪一步没出力 |
| 打包命令报错找不到 `mvn` / `cargo` | 这台机器没装对应工具链：装上后「重新检测」，或改成「项目自带脚本」之类的打包方式 |
