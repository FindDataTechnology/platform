---
lane: fix
stories:
  - us-bench-verdict-export
---

# Change: bench-verdict-export-evidence

## Why

`us-bench-verdict-export`（批次判定可导出为结构化结论）的实现已在 2026-12-29 落地于本仓（sprint-20261229-032154 pkt-077，commit `c90cf8e586`）：

- `lib/bench-verdict-export.js`：纯函数导出器 `buildVerdictExport` / `exportBatchVerdict` / `renderVerdictExportJson`，schema `bench-verdict-export/v1`；产物含 `batch` 元信息、逐条 `items[]`（`criterion_id` / `title` / `unit` / 归一化 `verdict` 与 `verdict_raw` / `reasoning` / `artifacts`）与由逐条聚合得到的 `overall`（`verdict` / `counts` / `n_passed` / `n_criteria` / `pass_rate` / `denominator_rule` / `aggregation_rule`），报告 `outcome` 只保留在 `reported_outcome` 且不一致时写入 `warnings`；条目级隔离（`quarantined: true` / `status: quarantined` / `quarantine` 对象，原因必填，缺原因 `QUARANTINE_REASON_REQUIRED` fail closed）与 `quarantineLedger` 批次级隔离统一进入 `quarantined` 节（含 `reason` / `quarantine_scope`），不计入 `items`、计数与通过率分母；缺逐条判定 `ITEMS_REQUIRED` fail closed；
- `lib/bench-verdict-export-store.js`：`writeVerdictExportFile` 同目录临时文件 + rename 原子落盘并校验 schema，`readVerdictExportFile` 读回并校验 schema；
- `lib/bench-ops-client.js` 的 `exportVerdictBatch` 与 `server/bench-ops-mcp.js` 的 `bench_verdict_export` 已接线只读 verdict 读面、隔离账本与可选 `output_path` 落盘；
- 测试：`test/bench-verdict-export.test.mjs`（11 条）与 `scripts/test-bench-stories.mjs` 的 `acc-bench-ve-1` / `acc-bench-ve-2` 两条场景判据。

但 `product-blueprints/bench.yaml` 的 `us-bench-verdict-export` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此仍把它列为 story gap（`linked changes: (none)`、无载体 change）。本 change 只做验收收口：登记两条场景声明、story-evidence change 与蓝图 `links.changes`，不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-verdict-export` — 评测团队把一个已完成批次的逐条判定与总判定导出成机读文件，结论进 CI 门与报告，不靠截图。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-bench-verdict-export.acc-bench-ve-1` / `acc-bench-ve-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario <id>`，expect 为 `pass`；两条声明已覆盖该故事全部 2 条 Given/When/Then 场景。
2. 新增 `specs/bench-verdict-export-evidence/spec.md` 规格增量：锁定两场景判据口径、`bench-verdict-export/v1` 产物结构、逐条聚合规则与分母规则（`invalid` 与隔离条目不进分母；任一 `FAIL/other` 为 `fail`；存在 `INVALID` 或无有效判定为 `inconclusive`；仅全部有效条目 `PASS` 为 `pass`）、隔离条目单节注明原因与 fail-closed 行为，以及声明/蓝图双侧登记。
3. `product-blueprints/bench.yaml`：为 `us-bench-verdict-export` 登记 `links.changes: [bench-verdict-export-evidence]`，version 7→8、updated 2026-12-29 并追加 history v8；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。
4. 已复跑并记录既有可执行探针与单测（不新增重复实现）：`scripts/test-bench-stories.mjs` 两条场景判据与 `test/bench-verdict-export.test.mjs` 11 条单测全绿。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario acc-bench-ve-1` → `pass us-bench-verdict-export.acc-bench-ve-1: ...`（exit 0）：已完成批次 41（3 PASS / 1 FAIL）导出 `bench-verdict-export/v1`，`items` 4 条含逐条判定与理由，`overall.verdict=fail`、`counts={pass:3,fail:1,invalid:0,other:0}`、`n_passed=3`、`n_criteria=4`、`pass_rate=0.75`、`matches_reported=true`，`denominator_rule` / `aggregation_rule` 写入产物；落盘后 `readVerdictExportFile` 读回逐条与总判定一致。
- `node scripts/test-bench-stories.mjs --story us-bench-verdict-export --scenario acc-bench-ve-2` → `pass us-bench-verdict-export.acc-bench-ve-2: ...`（exit 0）：含隔离条目 c3 的批次导出后，隔离条目只出现在 `quarantined` 节并注明原因与 `verdict_raw=FAIL`，`items` 仅 2 条，`n_criteria=2`、`pass_rate=1`、`overall.verdict=pass`、`excluded_from_denominator=true`；缺隔离原因 `QUARANTINE_REASON_REQUIRED` 拒绝导出；批次级隔离账本整批条目单列（`quarantine_scope=batch`）且 `n_criteria=0` → `inconclusive`。
- `node --test test/bench-verdict-export.test.mjs` → `tests 11 / pass 11 / fail 0`（含 invalid 不入分母、空判定 inconclusive、报告不一致 warning、真实文件原子写读回、`bench_verdict_export` MCP 工具与 `exportVerdictBatch` 客户端）。
- `node scripts/check-story-acceptance-decl.mjs bench-verdict-export-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 8`。
- `openspec validate bench-verdict-export-evidence --strict` → `Change 'bench-verdict-export-evidence' is valid`。

## Non-goals

- 不改 `lib/bench-verdict-export.js`、`lib/bench-verdict-export-store.js`、`lib/bench-ops-client.js`、`server/bench-ops-mcp.js` 与 `test/bench-verdict-export.test.mjs` 的既有实现与判定口径；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不联网调用真实知验台 verdict 读面，不伪造带日期的真实导出回执，不重复实现其他 bench 故事。

## Impact

- 文档/规格：`openspec/changes/bench-verdict-export-evidence/*`、`product-blueprints/bench.yaml`（links + version 7→8 + history v8）。
- 验证：复用既有 `scripts/test-bench-stories.mjs` 两条场景判据与 `test/bench-verdict-export.test.mjs`（无新增运行时依赖）。
