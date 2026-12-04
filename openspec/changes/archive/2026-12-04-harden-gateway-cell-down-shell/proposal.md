# Proposal

## Why

托管 cell 在换版窗口或冷启动期间不可达时，网关把所有导航请求当**程序化 API** 处理，浏览器拿到的是裸 JSON，不是应用壳：

```
{"error":"Cell unavailable: connect ECONNREFUSED 10.43.207.210:3100"}
```

2026-12-04 真机取证（ego-browser，aloadtree 身份）：

- 平台滚版期间逐个访问 `/`、`/chat`、`/knowledge`、`/api/config`，**全部**返回这段 JSON（`content-type: application/json`），标题为空、无导航、无重试、无倒计时。
- 根因两处：
  1. **网关错误路径不区分请求种类**：`gateway/proxy.js` 的上游 `error` 处理器（第 99 行、第 146 行）无条件 `writeHead(502, {content-type: application/json})` 并写 `{error: "Cell unavailable…"}`。它从不看 `req.accepts("html")` / 路径是否导航面，于是浏览器 document 请求也拿到 JSON。
  2. **Caddy 到网关的跳转**（`fd-infra-deploy/edge/Caddyfile` 的 `platform.finddatatech.cloud` 块，`handle { reverse_proxy 100.64.0.14:3100 }`）只做 reverse_proxy，网关吐什么就透传什么。

用户的体验是「整个产品变成一个报错串」，既不能知道「正在重启马上回来」，也无任何自助恢复路径。而平台是 **1 副本 + `hostNetwork` + `strategy: Recreate`**（`fd-infra-deploy/all-services/prod/platform.yaml` 第 28、41 行，注释已承认每次滚版约 2 秒全站不可用）——这次窗口因为镜像拉取 967 MB 被拉长到**分钟级**，JSON 错误因此可见且持续。这是必然形态，不是偶发故障，所以**读面必须有壳**。

## What Changes

GET 一个**导航面路径**（非 `/api/*`、非 `/external/*`、非 `/auth/*`、非 `/assets/*`，即 `gateway/index.js` 已有 SPA 兜底同一正则所覆盖的集合）且 cell 不可达时：

- 返回 **HTTP 503**（非 502；语义是「暂时不可用，稍后重试」），`content-type: text/html`，正文是一张**自包含的「正在重启/启动中」页面**：
  - 复用 `web/dist/index.html` 外壳（品牌、字体、样式已就位），在 `#root` 位置渲染一段占位文案（i18n 双语：中文「正在启动，马上自动重试」/ English "Starting up, retrying automatically"）；
  - 内置 `<meta http-equiv="refresh" content="5">` 或等价的 `setTimeout(location.reload, 5000)` **自动重试**，并显示一个「立即重试」按钮；
  - 不引用任何需要 cell 服务的接口。
- **API / WS / external 路径保持 JSON 502 行为逐字节不变**——程序化调用方要的是可解析错误，不是 HTML 壳。判据：`req.accepts("html") && !isProgrammaticPath(req.path)`。
- WS upgrade 到不可达 cell 时，当前直接 destroy（`gateway/index.js` 的 upgrade 处理）。行为不变（浏览器 WS 层自带重连），但**壳本身**要能在「WS 一直连不上」时仍然可用，因此壳不得把「已连接」当成渲染前提。

同时把这些**形态提示**登记进健康探针，让「滚版窗口」不至于被当成故障追：`fd-infra-deploy` 的 edge-probe 已对 Recreate 形态打提示（`platform.yaml` 注释所称），本变更**只补读面**，不改部署形态——消除空窗需让 platform 不再独占 3100 的 hostNetwork，属大改造，明确不在本变更范围。

## Impact

- 受影响能力：`gateway`（云端前门）、`hardening/spa-shell-resilience`（已有壳韧性 spec 的邻居）。
- 受影响文件：`gateway/proxy.js`（两处 error 分支 + 可抽取的 `cellDownResponse(req,res,err)`）、`gateway/index.js`（导航面判定已有 SPA 正则，复用）、新增壳模板（可落在 `web/dist` 之外的 `gateway/cell-down.html`，或 `renderCellDownPage()` 函数）。
- 用户可见面：`platform.finddatatech.cloud` 任意 GET 导航页在 cell 换版/冷启动时。
- 风险：低。API 分支不变；壳页面纯粹是新增的失败路径。需回归「API 503/502 仍是 JSON」「WebSocket 升级路径不变」。
- 验收：
  1. 停 cell（`kubectl -n fd-prod scale deploy/platform --replicas=0` 或在测试 pod 上 kill），浏览器打开 `/chat` → 看到壳「正在启动」页 + 5s 自动刷新；
  2. `curl -H 'Accept: application/json' /api/config` → 仍是 JSON 502；
  3. 恢复 cell → 壳页自动刷出真应用。
