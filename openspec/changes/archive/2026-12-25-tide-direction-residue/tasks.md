# Tasks: tide-direction-residue

## 1. 残留内核、IO 与 PG 台账

- [x] 1.1 `lib/direction-residue.js` 纯内核（worktree 解析 / 路径范围 / change 匹配 / 裁决优先级 / 计划校验）+ `lib/direction-residue.test.mjs`
- [x] 1.2 `lib/direction-residue-ops.js`（worktree 盘点、快照 manifest+sha256、refs/tide-residue 存档 ref、remove）+ 真实 git 临时仓测试
- [x] 1.3 `lib/direction-residue-store.js`（`direction_residue_events` 追加台账、history、live change ids）+ `scripts/tide-pg-migrate.sql` 第 24 节 + 测试

## 2. CLI

- [x] 2.1 `tide direction residue list|plan|apply|history`，apply 前 fresh 重校验 fail-closed；quarantine 只 freeze，终态先快照+ref 再 remove；注册 usage

## 3. 流程模板与文档

- [x] 3.1 `tide-direction` v2：direction-residue 节点、`direction-residue-clean` gate、`residue-audit-record` docs contract、`docs/development-flows.md`

## 4. 蓝图 / change 登记与验证

- [x] 4.1 `product-blueprints/tide.yaml` v56 新增 `us-tide-direction-residue`；新建 `openspec/changes/tide-direction-residue/`；跑完 proposal 验证命令并同步部署树/泵树/live 运行副本