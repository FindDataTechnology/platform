# Tasks

## 1. 故事证据载体

- [x] 1.1 复核既有实现与探针：`lib/bench-verdict-export.js`（`buildVerdictExport` / `exportBatchVerdict` / `renderVerdictExportJson`，schema `bench-verdict-export/v1`，逐条聚合总判定 + 隔离条目单节注明原因且不入分母 + 缺逐条判定/缺隔离原因 fail closed）与 `lib/bench-verdict-export-store.js`（原子落盘 / 读回校验 schema）已落地；`scripts/test-bench-stories.mjs` 已含 `us-bench-verdict-export.acc-bench-ve-1` 与 `acc-bench-ve-2` 两条可复跑判据，`test/bench-verdict-export.test.mjs` 已含 11 条单测
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario acc-bench-ve-1|2`，expect `pass`（覆盖该故事全部 2 条 Given/When/Then 场景）
- [x] 1.3 新增 `specs/bench-verdict-export-evidence/spec.md` 规格增量（两场景口径 + 逐条聚合/分母规则 + 隔离单节 fail-closed + 声明/蓝图双侧登记）
- [x] 1.4 `product-blueprints/bench.yaml` 为 `us-bench-verdict-export` 登记 `links.changes: [bench-verdict-export-evidence]`，version 7→8、updated 2026-12-29 并追加 history v8（故事正文、验收文本与 `status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario acc-bench-ve-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario acc-bench-ve-2` → pass（exit 0）
- [x] 2.3 `node --test test/bench-verdict-export.test.mjs` → tests 11 / pass 11 / fail 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs bench-verdict-export-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → OK — 10 story(ies), version 8
- [x] 2.6 `openspec validate bench-verdict-export-evidence --strict` → Change 'bench-verdict-export-evidence' is valid
- [x] 2.7 `node scripts/openspec-ensure-purpose.mjs --root . --change bench-verdict-export-evidence` → 已具备 Purpose（exit 0）
- [x] 2.8 `git diff --check` 通过；变更摘要对象实例经 `validateObjectDocument` 校验有效

## Workflow follow-up

- 归档时把 `specs/bench-verdict-export-evidence/spec.md` 合并进 `openspec/specs/bench-verdict-export-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-verdict-export` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。