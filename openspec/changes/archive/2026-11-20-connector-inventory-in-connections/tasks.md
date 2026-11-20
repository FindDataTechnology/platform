# Tasks

> 分组独立可验；本仓规矩：不本机跑测试，执行一律 GitHub CI（`no-local-testing-use-github-ci`）。
> 本机只做 `node --check` / 静态检查。

## 1. 只读投影端点

- [x] 1.1 `server/routes/connector.js` 新增 `GET /api/connector/inventory`：复用
      `connector-bindings.js` 的 `tenantClient(email)`；`null` → `{state:"unknown", code:"no_credential"}`。
      判据：`node --check server/routes/connector.js` 通过。
- [x] 1.2 转发连接器的三种失败码，原样进入 `state:"unknown"`（`unauthorized` / `unavailable` / `not_found`），
      MUST NOT 折成空数组。判据：`scripts/test-connector-inventory.mjs` 的失败臂用例。
- [x] 1.3 成功路径投影每行 `{service, connectionName, authType?}`，**逐字段拷贝**（与
      `projectBindingLedger` 同一纪律），不 `...row` 展开。判据：喂一条带额外字段的连接器响应，
      断言输出里没有它。
- [x] 1.4 计算 `declaredByPack`：`bindings.listBindings(email).map(r => r.provider)` 去重成集合，
      每行 `required` = 该 service ∈ 集合。判据：角色绑定行（`providerRole:true`）解析后计入。

## 2. UI 段

- [x] 2.1 `ConnectorConnectPanel.tsx` 挂载时并行自取 `/api/connector/inventory`（与
      `refreshConnectorConnection()` 并行，不串行）。判据：连接器慢时账号区不受阻。
- [x] 2.2 三态渲染：`unknown` / `ok+空` / `ok+行`，三句不同文案；`unknown` 写明是哪种原因
      （无账号 / 凭据失效 / 不可达）。
- [x] 2.3 行内深链 `{connectorUrl}/me?add=<service>`；`connectorUrl` 缺席时不渲染链接。
- [x] 2.4 空态与未知态都保留「去连接器浏览」（`${connectorUrl}/me#catalog`）。
- [x] 2.5 五语 locale 键（`extensions.connector.inventory.*`）；`npm run check:locales` 通过。

## 3. 测试（CI 执行）

- [x] 3.1 `scripts/test-connector-inventory.mjs`：注入假连接器（`fetchImpl` 已有注入点），覆盖
      成功 / 空 / 401 / 超时 / 无账号五种；断言「读不到 ≠ 空」。
- [x] 3.2 同文件断言凭据不外泄：注入一条带 token 字段的连接器响应，断言投影里没有。
- [x] 3.3 渲染用例：`unknown` / 空 / 有行 三种输出用 esbuild + `react-dom/server` 渲染（仓库既有手法），
      断言三种措辞互不相同。

## 4. 收口

- [x] 4.1 `biome check` 0 issue、`web` 的 tsc 0 error（本地装好依赖后跑过；CI 里同样会跑）、`openspec validate --strict` 通过。
- [x] 4.2 真机（2026-11-20 ego，生产）：卡片列出 **26 行**已连 SaaS（alpha_vantage / nasa 等），
      每行带「前往连接器 ↗」；点 `alpha_vantage` 那行的深链 → 连接器 `/me?add=alpha_vantage`
      表单预填「Alpha Vantage」。判据是页面读数，不是印象。
- [x] 4.3 真机反证（2026-11-20，两条臂都验）：
      ① **无账号**（测试账号 platform-test 的视图）→ 卡片显示「无法读取：你还没有连接器账号」
         `data-code="no_credential"`，不是「还没有连接」；
      ② **连接器不可达**（生产 pod 内以 `http://127.0.0.1:1/mcp` 起真实 `tenantClient`）→
         `{ok:false, code:"unavailable"}`，路由映射成 `state:"unknown"`，**不是**空数组。
      未做：真删 active 账号（那会写用户的连接器租户，破坏性，未取得许可）。
