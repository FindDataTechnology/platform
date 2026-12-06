# Tasks — unify-facet-run-domain-clients (paas delta)

> 跨仓 change 在根 openspec 仓 `unify-facet-run-domain-clients`；本文件只记 paas 仓实现。

- [x] 1.1 新建 `facet/run-selections.js`，迁入 `validateSelections`。
- [x] 1.2 删除 `facet/run-domain-client.js`；`run-bridge-client.js` 从 `run-selections.js`
      导入并 re-export `validateSelections`；`fleets-routes.js` 改从 `run-bridge-client.js`
      导入。验证：全仓 `grep run-domain-client` 无代码引用（仅历史 change 文档）。
- [x] 1.3 `read` 成为真实方法（`GET /api/fleets/run-readout` + 短 TTL 缓存），去掉
      `const read = fetchRun` 别名。
- [x] 1.4 `/:id/console` 包 try/catch：异常返回组织视图 + `runDomain:{linked:false,
      reason:"overlay_unavailable"}`。
- [x] 1.5 `facet/index.js` 安装 `installProcessGuards()`（复用 gateway/process-guards.js）。
- [x] 1.6 `test/facet-run-readout.test.mjs` 用 `createRunBridgeClient` 驱动 overlay；
      新增「单一实现」与「无 run-domain-client 引用」断言。
- [x] 1.7 `test/facet-run-interaction.test.mjs` 改用 `createRunBridgeClient` 驱动写/流契约。
- [x] 1.8 `Dockerfile` COPY 行：`run-domain-client.js` → `run-selections.js`；`ci.yml`
      注释同步。`scripts/check-facet-image-modules.mjs` 过（21 模块齐全）。
- [x] 1.9 本 delta 落 `openspec/changes/unify-facet-run-domain-clients`。
- [ ] 1.10 上线 ego：打开一支已链接运行域团队的谦面控制台，运行块正常回映且不再 500
      （交主窗口出片后验收）。