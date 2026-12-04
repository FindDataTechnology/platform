# Tasks

## 1. 导航面判定与失败分支

- [x] 1.1 `gateway/proxy.js` 导出 `isNavigationRequest(req)`：GET + `accepts("html")` + 路径不属于 api/external/auth/assets/zhiyu 子面 + 非 healthz/readyz（与 `gateway/index.js` SPA 兜底正则同集合）。
- [x] 1.2 两处上游 `error` 分支收口到 `respondCellDown(req,res,err)`：导航 → 503 HTML 壳；其余 → 502 JSON（逐字节不变，单测断言全等）。
- [x] 1.3 `grep -n "Cell unavailable" gateway/` 仅剩 `respondCellDown` 一处。

## 2. 自包含「启动中」壳

- [x] 2.1 新增 `gateway/cell-down.js` 导出 `renderCellDownPage({lang,retrySecs})`：完整 HTML、内联样式、无外部依赖、5s `meta refresh`、`onclick="location.reload()"` 按钮。
- [x] 2.2 壳不请求任何 cell 接口，不引用 `/assets/*`（单测断言）。
- [x] 2.3 `Cache-Control: no-store`。
- [x] 2.4 `pickLang()` 一行正则：Accept-Language 首标签 `zh*` → 中文，其余英文。

## 3. 回归与验收

- [x] 3.1 `test/gateway-cell-down.test.mjs`：导航 → 503 + text/html + 双语占位（按语言渲染）+ 5s refresh；`/api/*` 与 `Accept: application/json` → 502 JSON。
- [x] 3.2 单测：`/external/*`、`/assets/*`、`/auth/*`、`/healthz`、`/readyz`、`/zhiyu/embed/*` 均非导航面，保持 JSON 502。
- [ ] 3.3 真机（after）：待镜像上线（scale platform 到 0 会中断所有用户，作为独立验收步）。
- [x] 3.4 本 change `skip_specs: true`；`cell-gateway` 能力未改其既有 requirement 语义（纯失败路径新增），故不追加 spec delta。
