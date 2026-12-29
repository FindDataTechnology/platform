# Tasks: yizuo-fleet-from-template-evidence

## 1. 场景探针与双侧登记

- [x] 1.1 新增 `test/fleet-from-template-story.test.mjs`（真实 express loopback 路由 + 真实已装包 + 真实 SQLite 团队库 + 真实 cron/任务 cell）：`A1:` 实例化带成员/ref 树/cadence/orchestration 的模板 → 成员与编排按模板成立（ref 重写为成员 id）→ 负责人 `POST /:id/start` 后按模板 cadence 物化/恢复值守任务、岗位进入 `on_duty`；`A2:` parentRef 成环与 cron 不可解析两份模板经 `parseFleetTemplate` 预校验与 `POST /api/fleets/from-template` 均被拒且点名具体边/具体 cron，`fleets`/`fleet_members` 零行、值守任务数不变
- [x] 1.2 `server/fleet-template.js`：成环错误文案补上 `parentRef` 指向（`member 'x' parentRef 'y' chain forms a cycle`），使预校验与实例化拒收都能指出是哪条边（`handoff_cycle` 码与拒绝语义不变）
- [x] 1.3 扩展 `scripts/test-yizuo-stories.mjs`：新增 `runFleetFromTemplateScenario` 与 `us-yz-fleet-from-template.A1` / `.A2` 两条 CHECKS 判据，真跑新测试文件同名用例
- [x] 1.4 新增 `acceptance.yaml`（A1/A2 两条 `command-succeeds` 场景声明）与 `specs/yizuo-fleet-from-template-evidence/spec.md` 规格增量
- [x] 1.5 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`（story-evidence 载体 change）
- [x] 1.6 在 `product-blueprints/yizuo.yaml` 为 `us-yz-fleet-from-template` 登记 `links.changes: [yizuo-fleet-from-template-evidence]`，version 15→16、updated 置 2026-12-29 并追加 history v16（故事正文、acceptance 与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node --test test/fleet-from-template-story.test.mjs`，2/2 通过
- [x] 2.2 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-fleet-from-template --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.3 运行 `node --test test/fleet-template-portability.test.mjs`，7/7 通过（成环文案改动兼容既有导入拒收用例）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-fleet-from-template-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-fleet-from-template-evidence --strict`、`git diff --check`

## Workflow follow-up

- 归档时把 `specs/yizuo-fleet-from-template-evidence/spec.md` 合并到
  `openspec/specs/yizuo-fleet-from-template-evidence/spec.md`；故事 status 保持 ready，
  由 Tide gate/证据链判定 verified。
