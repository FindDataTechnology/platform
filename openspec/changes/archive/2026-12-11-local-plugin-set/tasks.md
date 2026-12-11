# Tasks

## 1. mcp-local 插件

- [x] 1.1 `packs/mcp-local/`（manifest `facetPlugin: { id: "mcp-local", provides: { routes: ["/mcp-local/*"], surfaces: ["mcp-local-catalog"] }, contributes: ["service"] }` + entry import `facet/mcp-catalog-local.js` 库，暴露 `GET /mcp-local/catalog` 与服务面 `/mcp-local/catalog/sources`）— **verify**: 装后路由 200 且条目与库直调一致；卸后 404
  - 实施注记（D4）：surface 名 `mcp-catalog-local` → `mcp-local-catalog`（宿主命名空间规则，见 design「实施偏差 D4」）。
- [x] 1.2 `facet/index.js`：目录源获取改为「经插件宿主向已装 mcp-local 取」；未装 → 空目录面 + 启动日志明示「未装 mcp-local」— **verify**: 三态单测（未装/已装/装载失败）；既有 facet 测试全绿
  - 实施：`createCatalogGateFacade({ source, gate: () => pluginCatalogGate(pluginHost.list()) })`；取数环境经 `publishLocalCatalogEnvironment` 发布给同进程插件；启动日志照抄 gate 理由。
  - 本机基线：`facet/mcp-catalog-local.test.mjs` 改动前就是 18/21（3 条探针红：要 spawn facet board + 依赖），改动后逐条同 18/21；"既有测试全绿"本机不可证，交 CI。
- [x] 1.3 测试：装载/路由/卸载/墓碑（复用 audit-ledger 的测试模式）— **verify**: 新测试绿
  - `packs/mcp-local/mcp-local-plugin.test.mjs`：8/8 pass（真 pack + 真 createPluginHost + tmpdir + loopback HTTP）。

## 2. proxy-local exec 最小件

- [x] 2.1 `packs/proxy-local/`（`provides.exec: ["local"]` + entry `registerAdapter` 注册最小 harness 工厂）— **verify**: 装后 `host.harnessNames()` 含该适配器名；`create()` 可产出；卸后拒答
  - 实施注记（D5）：`["spawn"]` → `["local"]`（宿主 exec kind 闭集；spawn 是形态不是值）。
  - 实施注记（D6）：卸后 `harnessNames()` 名字仍在（kernel 注册表只增），可观察契约是 `create()` 抛 -32005；已报调度岗。
- [x] 2.2 测试：装载/适配器注册/卸载回收（posture 同 audit-ledger 2.x）— **verify**: 绿
  - `packs/proxy-local/proxy-local-plugin.test.mjs`：5/5 pass（含「声明解释不了实现」负例）。

## 3. dashboard-local 否决记录

- [x] 3.1 design.md 的否决判定 + 蓝图 v11 修订已随立账完成；本任务只验证一致性 — **verify**: `check-product-blueprint --strict` 绿且 ac-lzd-1 清单不再含 dashboard-local
  - 实测：`node scripts/check-product-blueprint.mjs --strict` → exit 0（facet-core v11，5 stories）；`product-blueprints/facet-core.yaml:76` 的清单 = `mcp-local / proxy-local`，无 dashboard-local。

## 4. 真跑验收

- [x] 4.1 给本 change 的 `acceptance.yaml` 声明 ac-lzd-1 的场景证据（对 `node --test packs/mcp-local/...test.mjs` + `packs/proxy-local/...test.mjs` 的真跑）— **verify**: gate acceptance 出现 `us-local-zero-dependency.ac-lzd-1` pass
  - 已声明：`openspec/changes/local-plugin-set/acceptance.yaml`，命令两文件合并 13 pass。
- [x] 4.2 `openspec validate local-plugin-set --strict` + 归档 — **verify**: 退出码 0
  - 实测（2026-12-11 23:35，实施岗）：`openspec validate local-plugin-set --strict` → `Change 'local-plugin-set' is valid`、exit 0（CLI 本机已装：`/opt/homebrew/bin/openspec` 2.1.0；此前记的「无 CLI」过时）。归档前按仓规备份 `openspec/specs` → `/tmp/openspec-backup-20261211-233511`（507 目录 / 5.2M）。
  - `openspec archive local-plugin-set --yes` → 主 spec `openspec/specs/local-plugin-set/spec.md` 新建（+3 需求 / 4 场景），change 移入 `openspec/changes/archive/2026-12-11-local-plugin-set`，exit 0。

## Workflow follow-up

- mcp-local 落地后，decouple-local-from-registry 的核心模块可降为纯库（已如此设计）。
- proxy-local 的线上等价物是 fd-proxy-service 的 forwarder——本地插件只做「关闭/直连」的声明性形态。
- dist 单文件包（`dist/facet.js`）不随 `facet/` 源码，插件 import 核心库在产物里会失败（design「未解风险」）——需 facet-core-distribution 收口。
