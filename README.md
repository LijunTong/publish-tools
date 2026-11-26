# 发布台 · publish-tools

把「项目」发到各个平台的本地工具：选项目 → 勾平台 → 点开始。全程网页操作，不用记命令。

![界面](docs/screenshot.png)

![Release 卡：发布内容可选安装包 + 源码，或只发源码](docs/screenshot-release.png)

已经内置三个发布目标：

| 平台 | 干什么 | 对项目的要求 |
| --- | --- | --- |
| DSH 插件市场 | 往 `awesome-dsh-plugin` 清单里加一行，自动 fork + 开 PR | 有 `dsh.bundle.patch`、仓库公开且带 `dsh-plugin` topic |
| npm | `npm publish` 到公共源 | 有 `package.json`、版本号未被占用 |
| GitHub Release | 打 tag、推分支、建 Release；有打包配置就上传安装包，没有就只发源码 | 是 git 仓库且有 GitHub remote |

## 启动

双击 `start.cmd`（或在该目录执行 `npm start`）。它会自己找空闲端口并打开浏览器，默认 <http://127.0.0.1:5180>。

- 换端口：`set PUBLISH_TOOLS_PORT=5300` 后启动。
- 换数据目录：`set PUBLISH_TOOLS_DATA=D:\publish-data`。
- 不想自动开浏览器：`set PUBLISH_TOOLS_NO_OPEN=1`。
- 要求 Node 20+，零第三方依赖。

## 界面怎么用

1. **左侧选项目**。项目来自顶部「扫描目录」，默认是 `E:\AIAgentWorkspace\Project`；点它可以增删目录、调扫描深度（0–3 层）。
2. **右侧看平台卡**。每张卡会自动判定是否适用：不适用的置灰并写明原因，适用的直接打开并预填好分类、描述、图标、发布说明。
3. **版本号**用分段选择：不改 / 补丁 / 次版本 / 主版本，旁边直接显示升级后的版本号。
4. **点「开始发布」**，进入时间线：每步的日志、进度条、失败原因都在页面上，失败后可以「从断点继续」，不用重头再来。
5. 发布完的链接（PR / npm / Release）会挂在结果卡上，历史记录在左下角，地址栏 `#run/<id>` 可以直接打开某次发布。
6. Release 卡上的「发布内容」默认按项目猜：有 `electron-builder` 配置就打安装包一并上传，没有就只发源码（tag + Release，源码由 GitHub 自动生成 zip/tar.gz）。随时可以改，改完检查项会跟着重算。
7. 想直接打开某个项目：`http://127.0.0.1:5180/?dir=E:\AIAgentWorkspace\Project\Something`。

能选择的都给成按钮/下拉，必须填的（描述、图标、发布说明）已经从 `package.json`、git 标签和提交历史里预填好了。

## 凭据

不用在这个页面里粘贴 token：

- **GitHub**：依次找 `GITHUB_TOKEN` → `GH_TOKEN` → `gh auth token` → `git credential`。顶部胶囊会显示是否就绪，点开能看到来源。
- **npm**：用 `npm whoami` 判断，没登录时页面会提示去终端执行 `npm login`，登录后点「重新检测」即可。

## 扩展：接一个新平台

1. 在 `src/targets/` 新建一个文件，导出 `id / title / blurb / detect(ctx) / fields(ctx) / inspect(ctx, options) / steps(ctx, options)`，参考 `src/targets/npm.js`（最短的样板）。
2. 在 `src/targets/index.js` 的 `targets` 数组里加一项。

界面、执行器、历史、存档、SSE 都不用改：字段按 `fields()` 自动渲染成下拉/开关/输入框，步骤按 `steps()` 自动变成时间线。

步骤的 `key` 要带平台前缀（如 `npm/publish`），因为同一次发布里多个平台的步骤会排在一条时间线上。字段与步骤的完整契约见 `src/targets/README.md`。

## 数据放在哪

- 平台自己的数据全在 `.data/`（`settings.json`、`history.json`、`runs/<id>.json`），**不会写进你的项目**，所以不会弄脏工作区、也不会挡住 Release 要求的工作区干净检查。
- 升级版本号时会用 `npm version --no-git-tag-version` 改项目里的 `package.json`，并 `git commit` 一次（这是发布本身的一部分）。

## 测试

```bash
npm test
```

覆盖：配置归一化、适配器契约（字段/步骤/唯一性）、运行器成功与失败续跑路径。

## 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 顶部显示「npm 未登录」 | 终端执行 `npm login`，再点胶囊里的「重新检测」 |
| Release 上传 403 | token 缺 `repo` 权限：`gh auth refresh -s repo,workflow` |
| Release 卡说「只能发源码」 | 项目没有 `electron-builder` 配置：源码模式不需要打包，直接发即可 |
| 市场卡「远端检查没做成 / fetch failed」 | 访问 GitHub 失败，网络恢复后点「重新检测」 |
| 端口被占用 | 程序会自动 +1 顺延，并用顺延后的地址打开浏览器 |
| 提示工作区有未提交改动 | 先提交或暂存，再升级版本号 |
