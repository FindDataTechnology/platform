# Tasks

## 1. 导航面判定与失败分支

- [ ] 1.1 在 `gateway/proxy.js` 抽出 `isNavigationRequest(req)`：`req.method === "GET"` 且 `req.accepts("html")` 且路径不属于 `/api/`、`/external/`、`/auth/`、`/assets/`、`/healthz`、`/readyz`、`/zhiyu/embed/`、`/zhiyu/join/`、`/zhiyu/widget`（与 `gateway/index.js` 的 SPA 兜底正则同集合，抽成共享常量避免两处漂移）。
- [ ] 1.2 把两处上游 `error` 分支（`proxy.js:99`、`proxy.js:146`）收口到 `respondCellDown(req, res, err)`：导航请求 → 503 + HTML 壳；其余 → 502 + JSON（逐字节保持 `{"error":"Cell unavailable: …"}`）。
- [ ] 1.3 两处 `proxyBufferedBody` / `proxyStream` 之外的入口（若有第三个上游调用点）同样接 `respondCellDown`，用 `grep -n "Cell unavailable" gateway/` 自证全部收口。

## 2. 自包含「启动中」壳

- [ ] 2.1 新增 `gateway/cell-down.js` 导出 `renderCellDownPage({ lang, retrySecs })`，返回一段完整的 HTML（`<html lang>`、内联样式、无外部依赖）。文案双语；5s 后 `location.reload()`；一个「立即重试」按钮 `onclick="location.reload()"`。
- [ ] 2.2 壳**不**请求任何 cell 接口；不引用 `/assets/*`（换版时 dist 可能同时不可达）。
- [ ] 2.3 壳带 `Cache-Control: no-store`，避免代理/浏览器缓存住「启动中」页（与 `applySpaHeaders` 的壳缓存姿势对齐）。
- [ ] 2.4 语言判定复用小工具：从 `Accept-Language` 里 `zh` 优先取中文，其余英文（不引入新依赖；一行正则即可）。

## 3. 回归与验收

- [ ] 3.1 `node --test`：`gateway/proxy` 的导航请求在 cell `ECONNREFUSED` 时返回 503 + `text/html` 且正文含双语占位与 5s 刷新；`/api/*` 与 `Accept: application/json` 仍返回 502 + JSON。
- [ ] 3.2 `node --test`：`/external/:appId` 与 `/assets/*` 不属于导航面（保持原错误行为）。
- [ ] 3.3 真机：`kubectl -n fd-prod scale deploy/platform --replicas=0`，浏览器开 `/chat` 见壳页；`curl -H 'Accept: application/json' https://platform.finddatatech.cloud/api/config` 见 JSON 502；`scale --replicas=1` 后壳页自动刷出应用。记录截图与 curl 输出作为证据。
- [ ] 3.4 更新 `openspec/specs/` 中网关/壳相关 spec（若存在 `gateway-front-door` 或等价能力），补一条「导航面 cell 不可达返回可恢复壳，API 面保持 JSON」的 requirement；无则在此 change 的 spec delta 内落。