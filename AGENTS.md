# publish-tools（发布台）· 项目约定

本地发布平台：把任意项目（Node / .NET / Java / Python / Rust / Go / PHP / Ruby / C++…）的**打包**与**发布**（DSH 插件市场 / npm / GitHub Release）做成一个网页工具。

## 查问题的第一条规矩：先看日志，再猜代码

出任何问题（发布失败、界面卡住、项目不见了、某平台动不动），**第一步是读 `.data/logs/app-<今天>.log`**，不要靠猜、不要先翻代码。

```bash
# 最近 200 行（默认按时间正序）
curl -s "http://127.0.0.1:5180/api/logs?lines=200" | node -e "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{for(const l of JSON.parse(s).lines)console.log(l)})"

# 只看有问题的
curl -s "http://127.0.0.1:5180/api/logs?lines=200&level=warn" ...

# 服务没起来时直接读文件
tail -n 200 .data/logs/app-$(date +%F).log
```

日志里能找到的：启动/关闭、端口顺延、每个 HTTP 请求与状态码、每次运行（run id / 项目 / 版本 / 目标）、每个步骤的开始/完成/跳过/失败（带耗时和错误原文）、续跑、取消、挑产物、回滚、异常堆栈（前 6 帧）。

- 运行细节（每一步的完整命令输出）：`.data/runs/<runId>.json` 里的 `steps[].logs`，界面上点「日志 N 行」看到的是同一份内容。
- 一次运行的历史索引：`.data/history.json`。
- 只记平台自己发生的事；不记凭据、不记文件内容。

定位顺序建议：`grep ERROR` → 找到 run id → 看该 run 的步骤 → 再看对应平台的 `src/targets/<平台>.js`。

## 日志的写法（改动相关代码时保持）

- 统一用 `src/lib/log.js` 的 `logInfo / logWarn / logError / logDebug`，第一个参数是 scope（`server` / `runner` / 平台 id）。
- 失败路径必须留一行：谁、哪个 run、哪个步骤、错误原文。不要写「失败了」这种没有信息量的日志。
- 日志文件按天分（`app-YYYY-MM-DD.log`），单文件超过 8MB 滚成 `.1`，只保留最近 7 天；控制台默认只打 warn 以上，需要时 `PUBLISH_TOOLS_LOG_CONSOLE=debug`。
- 写日志失败不影响业务（内部吞掉异常），不要为了记日志改动业务逻辑。

## 这个仓库的其他硬约定

- 零第三方运行时依赖，纯 Node 20+ ESM；前端是 `public/` 下的原生 ESM + 一个 `style.css`，没有构建步骤。
- 数据只写 `.data/`（`PUBLISH_TOOLS_DATA` 可覆盖），**绝不写进用户项目目录**。
- 平台行为都放在 `src/targets/*.js` 适配器里；新增平台不用改运行器和界面（见 `src/targets/README.md`）。
- 打包与发布分离：打包写 `.data/build/<runId>/manifest.json`，发布平台只读清单。
- 测试：`node --test test/`（单测）与 `node test/ui-check.mjs`（真开浏览器点界面，需要服务在 5180 跑着）。
- 每次改动收尾：跑两套测试 → `wip(MM-DD HH:mm): 一句话` 提交。
