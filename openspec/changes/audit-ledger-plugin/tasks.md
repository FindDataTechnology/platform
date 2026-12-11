# Tasks

## 1. 插件包

- [ ] 1.1 `packs/audit-ledger/manifest.json`：`facetPlugin: { id: "audit-ledger", provides: { routes: ["/audit/*"], surfaces: ["audit-events"] }, contributes: ["service"], requires: { core: ">=0.5" } }` + 最小 skills/persona 让 pack 校验绿 — **verify**: `validateFacetPlugin` 绿；`plugin list` 含它
- [ ] 1.2 `packs/audit-ledger/facet-plugin/index.mjs`：entry 导出 `plugin = { id: "audit-ledger", routes: [{method:"GET", path:"/audit/events"}, {method:"GET", path:"/audit/ping"}] }`；GET 读 `<stateDir>/events.jsonl` 返 JSON 数组；`activate(ctx)` 订阅宿主审计事件追加行 — **verify**: 单测里 add → GET 200 且含本条安装事件
- [ ] 1.3 README：插件形态的最小说明（装/看/卸三行） — **verify**: 内容与实测命令一致

## 2. 宿主机制增强

- [ ] 2.1 `facet/plugin-host.js`：若缺，加审计事件订阅点（activate ctx 暴露 `onAuditEvent(cb)`，recordEvent 后逐订阅者调）；≤15 行 — **verify**: 既有 29 条插件测试全绿（零行为漂移）；订阅者在 disable 后不再收到
- [ ] 2.2 `lib/plugin-contribution-spec.js`：surface 白名单若封闭，加 `audit-events` 一词 — **verify**: 既有测试绿；未知 surface 仍拒

## 3. ac-pad 判据转真执行

- [ ] 3.1 `test/audit-ledger-plugin.test.mjs`：真 tmpdir pluginRoot + 真 `createPluginHost` + `host.add("packs/audit-ledger")` → GET /audit/events 200 + 行数≥1 → `host.remove` → 404 → 核心 `git status --porcelain` 空 — **verify**: 全链一条测试，三断言；人为把 packs/audit-ledger 改名 → 红
- [ ] 3.2 蓝图判据自检：对照 `product-blueprints/facet-core.yaml` 的 ac-pad-1/ac-pad-2 逐条给证据 — **verify**: 两条各给 pass 证据（或 BLOCKED 注明缺什么）

## 4. 收口

- [ ] 4.1 chain-probe 登记：装/卸/404 三态探针（可写 fd-infra-deploy 则写；不可写 notes 记欠账） — **verify**: odds 记录
- [ ] 4.2 `openspec validate audit-ledger-plugin --strict` + 归档 — **verify**: 退出码 0

## Workflow follow-up

- 本 change 是 registry 退役（O4）的第一个插件实例；后续 mcp-gateway/egress-auth/quota/a2a-discovery 插件套本 change 的包格式即可。
