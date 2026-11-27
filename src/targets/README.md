# 发布目标适配器

平台本身不认识任何具体平台。每个发布目标是一个模块，实现下面五个成员，
然后在 `src/targets/index.js` 的 `targets` 数组里加一行 —— 界面、执行器、历史、
存档、SSE 全部不用改。

## 契约

```js
export default {
  id: 'pypi',                       // 唯一、稳定；进存档与历史
  title: '发布到 PyPI',
  blurb: '一句话说明这个目标做什么',
  requires: ['pypi-token'],         // 依赖的凭据；缺失时卡片置灰
  needs: [{ target: 'push', why: '…' }], // 必须先成功的平台（自动排序 + 运行期 gate）
  auto: false,                      // true = 不给用户单独勾，只在被依赖时自动带上

  detect(ctx),                      // → { ok, reason?, partial? }
  fields(ctx),                      // → Field[]  （可以是 async）
  inspect(ctx, options),            // → { items, ready }（async）
  steps(ctx, options),              // → Step[]（可以是 async）
}
```

`ctx`（由平台构建，只读，但有两点例外见下）：

| 字段 | 说明 |
| --- | --- |
| `ctx.dir` | 项目绝对路径 |
| `ctx.name` | `productName` 或 `name` |
| `ctx.version` | 当前版本号（来自语言档案，字符串；读不到是 `''`） |
| `ctx.info` | `{ name, version, description, file, source }`，语言档案读出来的项目信息 |
| `ctx.projectFile` | 版本号所在文件（绝对路径），`''` 表示不知道 |
| `ctx.lang` | `{ id, title, short, color, profile }`，命中的语言档案；没命中是 `null` |
| `ctx.pkg` | 解析后的 `package.json`；**非 Node 项目是 `null`，用之前必须判空** |
| `ctx.git` | `{ isRepo, github: {owner,repo,slug}, branch, defaultBranch, dirty, dirtyCount, upstream, ahead, behind, lastTag, topLevel, isRepoSelf }`；列表页做轻量探测时可能是 `null` |
| `ctx.iconFile` | 自动找到的图标相对路径，没有则 `''` |
| `ctx.env` | `{ node, platform }` |
| `ctx.runId` | 本次运行 id；打包写 manifest、发布读 manifest 都靠它 |
| `ctx.targetIds` | 用户这次真正勾选的平台 id（不含自动补上的「推代码」） |

**`detect` 必须容忍 `ctx.git === null`**：列表页只为徽标做零 I/O 的探测。
这种情况返回 `{ ok: true, partial: true }`。

## `needs` 与 `auto`：依赖怎么自动发生

- `needs: [{ target, why }]`：声明「我必须在这个目标成功之后才能跑」。执行器用 `orderTargets()` 做拓扑排序（打包永远第一），运行期用 `depGate()` 检查前置结果：前置失败/跳过 → 本目标所有步骤标 `skipped`，note 写「前置的「推代码」没成功」，**不会**去跑。
- `auto: true`：这个目标不出现卡片、也不参与用户勾选，只在被别人的 `needs` 带进来时执行（今天只有 `src/targets/push.js`）。界面会给一行灰字「推代码 会自动带上」。
- 顺序偏好：`settings.flow.order` 存用户拖卡片得到的顺序。它只改「同层谁先」，依赖是硬的；`build` 永远排第一，`auto` 目标由 DFS 放到它的第一个下游前面。
- `withDeps(ids)` 返回 `{ ids, added }`（`added` = 只为满足依赖被带上的目标），`/api/inspect` 的 `flow` 字段就是这三件事：`order`（真正执行顺序）、`cardOrder`（界面卡片顺序）、`autoTargets`（哪几个是自动带上的）。

## Field

```js
{ key, label, type, default, options?, hint?, optional?, required? }
```

`type` 只允许 `select | text | textarea | switch | url`。前端的控件渲染完全由这张表
驱动，所以**默认值必须在适配器里算好**——这是"能默认就默认"的落点。

`select` 的 `options` 是 `[{ value, label }]`。

## Step

```js
{
  key: 'preflight',              // 稳定标识，续跑靠它
  title: '发布前检查',
  async run(ctx, api) {
    // 抛错 = 这一步失败，后续不执行
    // return { skipped: '原因' } = 记为跳过
  },
}
```

`api`：

| 成员 | 说明 |
| --- | --- |
| `api.log(text, level?)` | 写一行日志（`level`: `info` / `out` / `warn` / `error`） |
| `api.progress(percent, text)` | 更新这一步的进度 |
| `api.link(url, label)` | 记一条结果链接，完成后展示 |
| `api.exec(cmd, args, opts?)` | 跑子进程，输出实时进日志；返回 `{ code, stdout, stderr }` |
| `api.runLine(line, opts?)` | 跑一整行命令（可以有 `&&`），输出实时进日志；默认超时 1 小时 |
| `api.wait({ kind, files, outDir })` | 停下来等用户做选择（目前只有 `kind: 'artifacts'`）：运行状态变 `waiting`，用户选完写回清单再自动续跑 |
| `api.outDir` | 本次运行专属的临时产物目录（`.data/build/<运行 id>`），对应占位符 `{out}` |
| `api.token(provider)` | 取凭据（自动发现，不落盘） |
| `api.options` | 本目标已合并默认值的选项 |

`ctx.targetIds` 是这次运行勾选的目标 id 列表（`build` 靠它判断「这次要不要发出去」）。
运行时 `ctx.runId` 就是本次运行 id，用来找 `.data/build/<runId>/manifest.json`。

`run` 里可以用 `ctx` 在步骤之间传递中间产物（例：市场适配器把 YAML 放进
`ctx.marketEntry` 给下一步用）。

## 打包与发布的分工（重要）

**发布目标里不许写打包命令。** 打包是独立目标 `src/targets/build.js` 的事：

1. 它按 `ctx.lang.profile.recipes` 跑命令，产物收进 `api.outDir`；
2. 最后写 `.data/build/<ctx.runId>/manifest.json`：
   ```json
   { "runId": "…", "dir": "…", "name": "…", "version": "1.0.2",
     "recipeId": "portable", "recipeLabel": "便携版 zip（dotnet publish）",
     "outDir": "…", "files": ["…zip"], "zip": "…zip", "artifactCount": 1, "at": "…" }
   ```
3. 发布目标只做 `readManifest(ctx.runId)` + `existingFiles(manifest.files)`，拿不到就按「只发源码」处理。
   用户在界面里挑过的文件会写进 `manifest.selected`（`updateManifestSelection`），发布目标优先用它：
   `existingFiles(manifest.selected || manifest.files)`；`selected` 是空数组就表示「只发源码」。

这样新增平台（PyPI / Docker Hub / 内网制品库）只需要写「怎么传文件」，不用关心项目是 .NET 还是 Rust。
辅助函数在 `src/lib/build.js`：`readManifest` / `writeManifest` / `existingFiles` / `collectArtifacts` / `runCommandStep` / `buildDirFor`。

注册表顺序就是执行顺序，`build` 必须排在所有发布平台前面。

## 项目自己的打包脚本（覆盖档案）

语言档案是「这类项目一般怎么打包」，单个项目经常不一样，所以 `settings.projectScripts`
里可以给某个目录单独存一份脚本，形状和 recipe 的后半段一致：

```js
{ commands: ['dotnet publish "{project}" -c Release -o "{out}"'],
  artifacts: ['{out}/**/*'],
  archive: { name: '{name}-{version}.zip', dir: '{out}' } }
```

- `buildContext(dir)` 会把它读成 `ctx.script`（没有就是 `null`）。
- `src/targets/build.js` 的 `pickRecipes(ctx)` 把 `scriptRecipe(ctx.script, ctx)` 排在
  `resolveRecipes(ctx.lang.profile)` 前面 —— 有脚本时默认就用它，档案里的打包方式仍在
  下拉里，可以切回去。
- 界面上的「编辑脚本」弹窗调 `POST /api/build/preview`：只做占位符展开和 glob 匹配，
  **不执行命令**，所以能实时显示「会跑哪些命令 / 产物落在哪 / 磁盘上已经有什么」。

## 回滚契约（`rollback`）

发布失败时平台会问每个「动过外部世界」的目标怎么撤。适配器在动手那一步先登记副作用：

```js
api.undo({ kind: 'remote-tag', tag });   // 记在 step.targetId 这个桶里
```

记录随运行档案落盘（`run.undo[targetId]`），然后由适配器自己声明撤回方式：

```js
rollback({ ctx, run, records, version }) => ({
  canAuto: true,                       // 能不能一键撤
  auto: [{ label: '删掉远端 tag', run: async ({ client, exec, log, ctx }) => {…} }],
  manual: ['git push origin abcdef0:master --force'],  // 只能人自己执行
  note: '会删掉这次创建的 Release 与 tag；远端分支的改动只给命令，不替你强推。',
})
```

约定（很重要）：

- **只自动做安全的事**。删自己刚建的 Release / tag、删平台自己的产物目录、关掉自己开的 PR，可以自动；
  改写远端历史、删别人的东西、`npm unpublish` 这类一律只写进 `manual`。
- `records` 是按顺序记录的副作用，撤回时**倒序**执行；单个 `auto[].run` 抛错只把这一项标失败，继续撤后面的。
- 能证明「安全」时才硬重置：版本号还原优先 `git reset --hard prevHead`（仅在发布提交仍是 HEAD 且工作区干净时），
  否则用语言档案的规则写回旧版本再补一次提交。实现见 `src/lib/rollback.js`。
- `run.rollbacks[targetId]` 存回滚结果（status / items / logs / error），同一个 run 上可以反复撤，
  回滚用的 `AbortController` 和原运行分开，所以原运行被取消也能回滚。

## 语言档案（打包方式从哪来）

平台不写死任何语言的打包命令。`ctx.lang.profile` 是一份纯数据档案，里面有
`detect`（怎么认出项目）、`version`（版本号写在哪）、`recipes`（打包方式）。

```js
recipes: [{
  id: 'portable',
  label: '便携版 zip（dotnet publish）',
  when: { script: 'build' },          // 可选条件：script | file | pkgPath | none
  commands: ['dotnet publish "..." -c Release -o "{out}"'],
  artifacts: ['{out}/**/*'],          // 产物 glob，支持 ! 排除
  archive: { name: '{name}-{version}.zip', dir: '{out}' },   // 可选：打包成 zip
}]
```

适配器只负责"把用户选中的 recipe 变成步骤"：`resolveRecipes(profile, ctx)` 取可用项、
`resolveRecipe(profile, ctx, id)` 取单个、`resolveRecipeCommands` / `resolveRecipeArtifacts`
做占位符展开、`conditionHolds(when, dir, pkg)` 判条件、`createZip` 打 zip。
`src/targets/github-release.js` 是唯一的参考实现。

## 可编辑的对外文案（PR / Release）

对外的标题和正文都由 `fields` 提供、由 `steps` 传下去，用户改了就用用户的，没改就用默认稿：

- 市场（`src/targets/market.js`）：`prTitle` / `prBody`，默认由 `prDefaults(ctx, category)` 生成；`src/vendor/market/submit.js` 的 `submitEntry({ title, body })` 优先用传进来的值。改了分类但没改内容时，默认稿会按新分类重新生成（靠比对本来的默认稿判断「改没改」）。
- Release（`src/targets/github-release.js`）：`title` / `notes`，`payload.name` 用标题、`payload.body` 用说明；标题和说明的末尾版本号都会在升版本时跟着换，不会停在旧版本。

**加 `review: true`** 的字段会进「提交前确认」弹窗（点「开始发布」时，把所有勾选平台里带这个标记的字段一起摆出来，可改可取消）。凡是要原样发到外部给别人看的文字（PR 标题/内容、Release 标题/说明）都应该带这个标记——改完的值会并进该目标的选项里，`steps` 里 `withDefaults` 拿到的就是用户确认过的版本。

写新适配器时照这个模式：默认值在 `fields` 里算好，`steps` 里 `withDefaults(...)` 拿到最终值，**别把自己的默认值直接塞进请求**。

## 「推代码」是独立阶段（push.js）

以前推分支/推 tag 埋在 `github-release` 的步骤里，导致「只发 npm」也得建一个 Release。现在 `src/targets/push.js` 单独负责：

- 步骤：`push/preflight`（算 tag 名、判断要不要推 tag）→ `push/tag`（本地打 tag）→ `push/branch`（`git push`）→ `push/tagRemote`（推 tag）。
- `tagPrefix` 这个选项也搬到了 push 的 `state` 里；下游读 `ctx.tagName`（Release 目标靠它建 Release），没有就按 `v<version>` 兜底并报错要求先跑 push。
- 回滚能力也跟着走：`remote-tag` → 删远端 tag + `git tag -d`；`branch-push` → 手动强推命令；`tag-moved` → 手动还原命令。
- 推送有 5 分钟上限 + 30 秒心跳，网络卡住会明确失败并提示重试；凭据缺失/权限不足/网络太慢各有自己的文案。

## 新增一个平台的 6 步

1. 复制 `src/targets/npm.js` 作为骨架。
2. 改 `id / title / blurb / requires`。
3. 写 `detect`：什么项目能用这个目标（不满足就 `reason` 说清为什么）。
4. 写 `fields`：把能算的默认值都算出来。
5. 写 `inspect`：返回 `block` / `warn` / `ok` 三类条目，`ready` 是"没有 block"。
6. 写 `steps`，然后在 `src/targets/index.js` 里 import + 加进数组；需要新凭据时在
   `src/lib/credentials.js` 加一个 provider。

`test/targets.test.mjs` 会检查每个注册目标的契约完整性，漏了会直接报错。

## 需要证书/凭据的平台

在 `src/lib/credentials.js` 加一个 `xxxCredentials()`，做成"自动发现优先、缺失时给
获取指引"的形状（参考 `githubCredentials`），然后在 `requires` 里写上 provider 名。
界面上不要出现输入框，除非确实没有自动发现的办法（这种情况把输入框折叠起来）。
