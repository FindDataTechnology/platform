# Tasks

## 1. mcp-local 插件

- [ ] 1.1 `packs/mcp-local/`（manifest `facetPlugin: { id: "mcp-local", provides: { routes: ["/mcp-local/*"], surfaces: ["mcp-catalog-local"] }, contributes: ["service"] }` + entry import `facet/mcp-catalog-local.js` 库，暴露 `GET /mcp-local/catalog` 与服务面）— **verify**: 装后路由 200 且条目与库直调一致；卸后 404
- [ ] 1.2 `facet/index.js`：目录源获取改为「经插件宿主向已装 mcp-local 取」；未装 → 空目录面 + 启动日志明示「未装 mcp-local」— **verify**: 三态单测（未装/已装/装载失败）；既有 facet 测试全绿
- [ ] 1.3 测试：装载/路由/卸载/墓碑（复用 audit-ledger 的测试模式）— **verify**: 新测试绿

## 2. proxy-local exec 最小件

- [ ] 2.1 `packs/proxy-local/`（`provides.exec: ["spawn"]` + entry `registerAdapter` 注册最小 harness 工厂）— **verify**: 装后 `host.harnessNames()` 含该适配器名；`create()` 可产出；卸后拒答
- [ ] 2.2 测试：装载/适配器注册/卸载回收（posture 同 audit-ledger 2.x）— **verify**: 绿

## 3. dashboard-local 否决记录

- [ ] 3.1 design.md 的否决判定 + 蓝图 v11 修订已随立账完成；本任务只验证一致性 — **verify**: `check-product-blueprint --strict` 绿且 ac-lzd-1 清单不再含 dashboard-local

## 4. 真跑验收

- [ ] 4.1 给本 change 的 `acceptance.yaml` 声明 ac-lzd-1 的场景证据（对 `node --test packs/mcp-local/...test.mjs` + `packs/proxy-local/...test.mjs` 的真跑）— **verify**: gate acceptance 出现 `us-local-zero-dependency.ac-lzd-1` pass
- [ ] 4.2 `openspec validate local-plugin-set --strict` + 归档 — **verify**: 退出码 0

## Workflow follow-up

- mcp-local 落地后，decouple-local-from-registry 的核心模块可降为纯库（已如此设计）。
- proxy-local 的线上等价物是 fd-proxy-service 的 forwarder——本地插件只做「关闭/直连」的声明性形态。
