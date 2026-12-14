# Tasks

## 1. 插件包

- [x] 1.1 `packs/audit-ledger/manifest.json`：`facetPlugin: { id: "audit-ledger", provides: { routes: ["/audit/*"], surfaces: ["audit-events"] }, contributes: ["service"], requires: { core: ">=0.5" } }` + 最小 skills/persona 让 pack 校验绿 — **verify**: `validateFacetPlugin` 绿；`plugin list` 含它
  - **实施偏离（需主理人确认）**：`facetPlugin.id` 落成 **`audit`**（包目录/包名仍是 `audit-ledger`）。字面稿的三样（id=audit-ledger + routes=/audit/* + surface=audit-events）在现有 `pluginOwnsPath`/`validateSurfaces` 命名空间判据下必有 2 条错误，证据与二选一裁定见 `notes/2026-12-11-audit-ledger-impl.md`「偏离一」。pack 段 raw `validatePackManifest` == `[]`（skill 带 inline content）。
- [x] 1.2 `packs/audit-ledger/facet-plugin/index.mjs`：entry 导出 `plugin = { id: "audit-ledger", routes: [{method:"GET", path:"/audit/events"}, {method:"GET", path:"/audit/ping"}] }`；GET 读 `<stateDir>/events.jsonl` 返 JSON 数组；`activate(ctx)` 订阅宿主审计事件追加行 — **verify**: 单测里 add → GET 200 且含本条安装事件
  - ctx 由宿主注入 `{pluginId, stateDir, events, onAuditEvent}`；`events` 是历史快照（自己的 add 事件在 activate 之前就落了盘）。行形状 `{at, action, pluginId, declarationHash, operator}`。entry 的 `id` 写 **`audit`**（与声明同一个值；包名 `audit-ledger` 另算，见 README 与「偏离一」）。
- [x] 1.3 README：插件形态的最小说明（装/看/卸三行） — **verify**: 内容与实测命令一致
  - 三行命令 + 三个注意点；`add` 用 pack id、`remove/enable/disable` 用插件 id 的区别写在这里（偏离一的用户可见面）。

## 2. 宿主机制增强

- [x] 2.1 `facet/plugin-host.js`：若缺，加审计事件订阅点（activate ctx 暴露 `onAuditEvent(cb)`，recordEvent 后逐订阅者调）；≤15 行 — **verify**: 既有 29 条插件测试全绿（零行为漂移）；订阅者在 disable 后不再收到
  - **原宿主确实没有 activate 注入点**（只读 `impl.routes` / `impl.registerAdapter`）。实测 +46/−1 行（代码 31 / 注释 13 / 空行 2），超 ≤15 的两处理由：`events` 历史快照 4 行（否则永远错过自己的 add）、`stateDir` 注入 4 行（spec 自己要求）。事件分发本体 8 行、无宿主身份分支。
- [x] 2.2 `lib/plugin-contribution-spec.js`：surface 白名单若封闭，加 `audit-events` 一词 — **verify**: 既有测试绿；未知 surface 仍拒
  - **前提不成立，未改**：`validateSurfaces` 没有词表，只校验「surface 属于本插件命名空间」；`audit-events` 以 `audit-` 开头天然合法（`validateFacetPlugin` 返回 `[]` 为证），未知 surface 照旧被拒（1.1 形状负例仍绿）。

## 3. ac-pad 判据转真执行

- [x] 3.1 `test/audit-ledger-plugin.test.mjs`：真 tmpdir pluginRoot + 真 `createPluginHost` + `host.add("packs/audit-ledger")` → GET /audit/events 200 + 行数≥1 → `host.remove` → 404 → 核心 `git status --porcelain` 空 — **verify**: 全链一条测试，三断言；人为把 packs/audit-ledger 改名 → 红
  - 8/8 绿（`node --test test/audit-ledger-plugin.test.mjs`）。真东西：真 pack 目录、真 `createPluginHost`（tmpdir）、真 `node:http` loopback（`fetch` 打真端口）。红绿对照实测：① `mv packs/audit-ledger …` → `ERR_MODULE_NOT_FOUND`，exit 1；② 把宿主分发那行停掉 → 「2.1 订阅点」红（ac-pad-1 仍绿，因为它走的是历史快照，两条路径各自有覆盖）。核心零写入用装/卸前后 `git status --porcelain` 逐行相同断言。
- [x] 3.2 蓝图判据自检：对照 `product-blueprints/facet-core.yaml` 的 ac-pad-1/ac-pad-2 逐条给证据 — **verify**: 两条各给 pass 证据（或 BLOCKED 注明缺什么）
  - **ac-pad-1 = pass**（200 + 本次 add 事件 + 核心 git 零写入，见 notes）。
  - **ac-pad-2 = pass（裁决后补齐）**：worker 回合里「卸载 → 404」被核心 SPA 兜底（`facet/index.js:711-712`）答成 200，被如实标为半 BLOCKED 并给了两条解除路径。主理人裁决取 **宿主墓碑**（选项 a）：`facet/plugin-host.js` 卸载时在 `tombstones.json` 记 id，dispatch 的 ownership 判据 = knownIds ∪ 墓碑 → 卸载后面稳定答 404（`{error:"plugin '<id>' is not installed"}`），重装自动清墓碑；SPA 兜底看不到这些请求。未采用选项 b（SPA 正则排除插件首段 = 核心要知道插件清单，违反「核心不认识任何插件」判据）。测试已重钉为墓碑行为（404 → 重装回 200）。

## 4. 收口

- [x] 4.1 chain-probe 登记：装/卸/404 三态探针（可写 fd-infra-deploy 则写；不可写 notes 记欠账） — **verify**: odds 记录
  - **欠账**：`fd-infra-deploy/tools/chain-probes.json` 在另一仓（当前分支 `lane-hi-reader-probes`），超出本簇文件白名单 → 未写。可直接粘的条目（`line: "facet"`，`state: "probe_only"`，四态判词与「卸载态按宿主摘面判、不按 404 判」的告诫）在 `notes/2026-12-11-audit-ledger-impl.md`「chain-probe 欠账」。
- [x] 4.2 `openspec validate audit-ledger-plugin --strict` + 归档 — **verify**: 退出码 0
  - `openspec validate audit-ledger-plugin --strict` → `Change 'audit-ledger-plugin' is valid`，exit 0。**归档未做**（合并后的收尾步，本回合不 commit）：留给主理人 `openspec archive audit-ledger-plugin --yes`。

## Workflow follow-up

- 本 change 是 registry 退役（O4）的第一个插件实例；后续 mcp-gateway/egress-auth/quota/a2a-discovery 插件套本 change 的包格式即可。
