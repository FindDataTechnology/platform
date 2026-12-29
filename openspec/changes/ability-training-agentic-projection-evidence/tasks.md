# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-agentic-projection.acc-ability-training-agentic-1` 只读探针：v24 validate-package valid；agentic_projection 9 行/6 行有调用/7 次调用/2 个工具名/by_split 5-1-3；7 个 call_id 与 raw tool_call 全配对且 7 个 role=tool 结果齐全；样例 5abdc0ba…=2 次不双计；纯函数对照 separated=1/flat=1/missing=null；篡改 agentic/train.jsonl → invalid file_sha256+agentic_matches_splits
- [x] 1.2 新增 `us-ability-training-agentic-projection.acc-ability-training-agentic-2` 只读探针：legacy v19 包 valid 且 package_id_recomputes=true，缺 agentic 文件/normalized_leakage/length_profile 只记 3 类 legacy warning；新 v24 包删除 agentic/test.jsonl → invalid file_present:agentic/test.jsonl + agentic_matches_splits
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖故事全部 2 条 Given/When/Then 场景
- [x] 1.4 新增 `specs/ability-training-agentic-projection-evidence/spec.md` 规格增量与本 `tasks.md`

## 2. 蓝图双侧登记与文案校准

- [x] 2.1 `product-blueprints/ability-training.yaml`：校准 `acc-ability-training-agentic-1` 缺失字段策略为「args/result_text/name 显式 null，is_error 不补默认 false」，`acc-ability-training-agentic-2` 为「legacy valid+warning / 新包缺 agentic split 文件报错」；`us-ability-training-agentic-projection.links.changes` 追加 `ability-training-agentic-projection-evidence`；version 2、updated 2026-12-29、追加 history v2；`status` 保持 `draft`

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-agentic-projection --scenario acc-ability-training-agentic-1` → pass（exit 0）：validate-package valid；9 行/6 行有调用/7 次调用/tools=继续处理任务中,读取文件内容/by_split=5-1-3；7 call_id 全配对、样例=2；纯函数对照 separated=1 flat=1 missing=null；篡改被检出
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-agentic-projection --scenario acc-ability-training-agentic-2` → pass（exit 0）：legacy v19 valid + 3 类 legacy warning + package_id_recomputes=true；新包缺 agentic/test.jsonl invalid（file_present+agentic_matches_splits）
- [x] 3.3 `node scripts/check-story-acceptance-decl.mjs ability-training-agentic-projection-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 3.4 `openspec validate ability-training-agentic-projection-evidence --strict` → valid（exit 0）
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → strict 通过（version 2）
- [x] 3.6 `git diff --check` → exit 0，无空白错误

## Workflow follow-up

- 归档时把 `specs/ability-training-agentic-projection-evidence/spec.md` 合并进 `openspec/specs/ability-training-agentic-projection-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 上游已知缺口：新产出包仅缺失 `normalized_leakage`/`length_profile`/`readiness` 块时当前 `validate-package` 仍按 legacy warning 放行（实测 valid=true）；如需收紧需另开 `zhiyantai-internal` change，按新产出标记（agentic 文件/新元数据块）区分 legacy 与损坏包。
- `us-ability-training-agentic-projection` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。