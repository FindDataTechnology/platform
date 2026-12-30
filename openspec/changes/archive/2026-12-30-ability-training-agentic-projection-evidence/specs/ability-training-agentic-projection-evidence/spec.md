# ability-training-agentic-projection-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-agentic-projection` 两条验收场景的证据口径：分离 tool_call/tool_result 按 call_id 一对一配对且结果事件不重复计调用、旧式 flat 事件兼容、缺失字段不伪造、agentic 文件逐 split 对齐并可检出篡改；legacy 包按旧 seed 复算 package_id 保持 valid 且缺块只记 warning，新包缺 agentic split 文件明确报错。证据以 v24/v19 真实落盘训练包与上游 `validate-package`、导出纯函数对照为准，并完成 `acceptance.yaml` 与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: acc-ability-training-agentic-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-agentic-projection --scenario acc-ability-training-agentic-1` SHALL 核验 v24 agentic 投影汇总、call_id 配对、legacy flat 兼容、缺失字段 null 策略与篡改检出。

#### Scenario: 7 个 call_id 一对一配对不双计、flat 兼容、缺失字段为 null 且篡改 invalid

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-agentic-projection --scenario acc-ability-training-agentic-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-agentic-projection.acc-ability-training-agentic-1`：v24 包 validate-package valid；`agentic_projection` rows_total=9、rows_with_tool_events=6、tool_call_count=7、distinct_tool_names=`["继续处理任务中","读取文件内容"]`、by_split={train:5,validation:1,test:3}；3 个 agentic split 文件共 9 行且每行 split 匹配，assistant tool_calls 数量与行 `tool_call_count` 一致，7 个 call_id 与原始 training_rows 的 tool_call 事件集合完全相同（7 call + 7 result 配对），每个 call 均有 role=tool 结果消息；样例 `5abdc0ba-d6e2-4c08-b730-39b5985602b9` 投影 tool_call_count=2（不把 2 个 result 计成额外调用）；导出纯函数对照：分离 call+result=1 次调用且 tool 消息带 result_text/is_error，legacy flat 单事件=1 次调用，缺字段的 tool_call function.name/arguments 与 tool content/name 为 null 且 tool 消息不补 `is_error` 默认值；篡改 `agentic/train.jsonl` 后 validate-package 退出 1，failed_checks 含 `file_sha256:agentic/train.jsonl` 与 `agentic_matches_splits`

### Requirement: acc-ability-training-agentic-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-agentic-projection --scenario acc-ability-training-agentic-2` SHALL 核验 legacy 包兼容 warning 与新包缺 agentic split 文件的明确失败。

#### Scenario: legacy 包 valid + legacy warning，新包缺 agentic split 文件 invalid

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-agentic-projection --scenario acc-ability-training-agentic-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-agentic-projection.acc-ability-training-agentic-2`：legacy v19 包 validate-package 退出 0 valid，`package_id_recomputes` ok=true，warnings 含 `no agentic projection files (legacy package)`、`no normalized_leakage block (legacy package)`、`no length_profile block (legacy package)`；复制 v24 包并删除 `agentic/test.jsonl` 后 validate-package 退出 1 invalid，failed_checks 含 `file_present:agentic/test.jsonl` 与 `agentic_matches_splits`；本 change 不宣称已拦截「新包仅缺 normalized_leakage/length_profile/readiness 块」（实测当前校验器仍按 legacy warning 放行，列为上游已知缺口）

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/ability-training-agentic-projection-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-agentic-projection` MUST 在 `links.changes` 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-agentic-projection-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `ability-training-agentic-projection-evidence: 2 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`