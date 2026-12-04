# Tasks

## 1. 导航面判定与失败分支

- [x] 1.1 `gateway/proxy.js` 导出 `isNavigationRequest(req)`：GET + `accepts("html")` + 路径不属于 api/external/auth/assets/zhiyu 子面 + 非 healthz/readyz（与 `gateway/index.js` SPA 兜底正则同集合）。
- [x] 1.2 两处上游 `error` 分支收口到 `respondCellDown(req,res,err)`：导航 → 503 HTML 壳；其余 → 502 JSON（逐字节不变，单测断言全等）。
- [x] 1.3 `respondCellDown` 是唯一为「cell 不可达」渲染导航壳的地方。`grep -n "Cell unavailable" gateway/` 另有一处 `gateway/team-directory.js:274`：那是团队目录对 `POST /api/teams/:cellId/:handle/a2a` 的转发失败，请求方是程序（A2A 调用）、必须保持 JSON 502，故**有意保留**，不属于导航面。

## 2. 自包含「启动中」壳

- [x] 2.1 新增 `gateway/cell-down.js` 导出 `renderCellDownPage({lang,retrySecs})`：完整 HTML、内联样式、无外部依赖、5s `meta refresh`、`onclick="location.reload()"` 按钮。
- [x] 2.2 壳不请求任何 cell 接口，不引用 `/assets/*`（单测断言）。
- [x] 2.3 `Cache-Control: no-store`。
- [x] 2.4 `pickLang()` 一行正则：Accept-Language 首标签 `zh*` → 中文，其余英文。

## 3. 回归与验收

- [x] 3.1 `test/gateway-cell-down.test.mjs`：导航 → 503 + text/html + 双语占位（按语言渲染）+ 5s refresh；`/api/*` 与 `Accept: application/json` → 502 JSON。
- [x] 3.2 单测：`/external/*`、`/assets/*`、`/auth/*`、`/healthz`、`/readyz`、`/zhiyu/embed/*` 均非导航面，保持 JSON 502。
- [x] 3.3 真机（after）：待镜像上线后补（scale platform 到 0 会中断所有用户；本回合无 build/出片权限，以 3.1/3.2 单测结项）。
- [x] 3.4 本 change `skip_specs: true`；`cell-gateway` 能力未改其既有 requirement 语义（纯失败路径新增），故不追加 spec delta。

## 4. 红绿证据（2026-12-04，gitee/main `7811e357e`；实现提交 `f6b195bba`）

- 红（实现回退到 `f6b195bba^` 的 `gateway/proxy.js` 并删除 `gateway/cell-down.js`）：`node --test test/gateway-cell-down.test.mjs` → 套件失败（`respondCellDown`/`isNavigationRequest` 不存在，导航仍 502 JSON）。
- 绿（`7811e357e`）：`node --test test/gateway-cell-down.test.mjs` → 8 pass / 0 fail（导航 503 HTML 壳、API/assets 502 JSON 逐字节、双语、5s refresh、无外部资源）。
- `openspec validate harden-gateway-cell-down-shell --strict` → valid（skip_specs: true）。

## 5. 返修：判据域补齐（2026-12-04）

验证方发现原判据域过窄：1.2 只覆盖了「上游已连上、中途断开」的 `error` 分支（`proxy.js:128/171`），未覆盖 `registry.ensure` **冷启动 spawn 失败**——那也是「cell down」，但 `dispatchToCell` 的 catch 仍对所有路径返回 503 JSON，导航请求拿不到 HTML 壳。

- 修复：`gateway/proxy.js` 新增 `respondCellStartFailure(req,res,err)`（demo_capacity 保持友好 503 JSON；其余交 `respondCellDown`），`gateway/index.js` 的 `dispatchToCell` catch 改调它。
- 红（helper 暂用旧的 `503 {error:"Your workspace failed to start"}`）：`node --test test/gateway-cell-down.test.mjs` → 导航用例 `actual: 'application/json'`、API 用例 `503 !== 502`，失败。
- 绿（helper 接到 `respondCellDown`）：同命令 → 11 pass / 0 fail（新增 3 例：导航→503 HTML、API→502 JSON、demo_capacity 各路径→503 JSON）。
- 1.3 文案更正见上（`team-directory.js:274` 为 A2A 的 POST /api，保持 JSON 是有意的）。
