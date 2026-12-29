---
lane: fix
stories:
  - us-ability-training-agentic-projection
---

# Change: ability-training-agentic-projection-evidence

## Why

`product-blueprints/ability-training.yaml` 的 `us-ability-training-agentic-projection` 已由上游 `zhiyantai-internal` v24 的训练包 agentic 投影实现：按 call_id 将分离的 `tool_call`/`tool_result` 事件配对成一条 assistant `tool_calls` 与一条 `role=tool` 结果消息，不把 result 事件重复计为一次调用；旧式 flat 工具事件保持兼容；缺失字段不伪造；`validate-package` 逐 split 对齐 agentic 文件并检出篡改；旧版本包（无 agentic 文件/新块）按 legacy warning 兼容且 package_id 可复算。蓝图 v1 缺少活跃 change、`acceptance.yaml` 与可复跑探针。

## Stories

- `us-ability-training-agentic-projection` — 作为 r-training-engineer，希望训练包同时提供 provider-agnostic 的 agentic SFT 投影，按 call_id 配对 tool_call 与 tool_result，缺失字段保持 null，以便 agentic 训练可直接消费工具调用轨迹，调用次数不被高估，也不伪造 assistant 回复或工具结果。

## What Changes

1. 新增只读探针 `scripts/test-ability-training-stories.mjs` 的 agentic 两个场景（篡改反证写临时目录）：
   - `acc-ability-training-agentic-1`：v24 包 validate-package valid；`agentic_projection` 汇总 rows_total=9 / rows_with_tool_events=6 / tool_call_count=7 / distinct_tool_names=2 / by_split=5/1/3；3 个 agentic split 文件共 9 行、6 行有工具调用、调用总数 7；7 个 call_id 与原始 training_rows 的 `tool_call` 事件完全一致且每个都有 role=tool 结果消息；样例 `5abdc0ba…` 原始 2 call + 2 result 投影为 2 次（不双计）；纯函数对照分离事件=1、legacy flat=1、缺字段 `args/result_text/name=null` 且 `is_error` 不补默认值；篡改 agentic 文件被 validate-package 报 `file_sha256:agentic/train.jsonl` + `agentic_matches_splits`。
   - `acc-ability-training-agentic-2`：legacy v19 包 validate-package valid（package_id 按旧 seed 复算 ok），缺 agentic 文件/normalized_leakage/length_profile 仅记 3 类 legacy warning 不误判损坏；新 v24 包删除 `agentic/test.jsonl` 后 validate-package 退出 1 并报 `file_present:agentic/test.jsonl` + `agentic_matches_splits`。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明；新增 `specs/ability-training-agentic-projection-evidence/spec.md` 与 `tasks.md`。
3. 校准 `product-blueprints/ability-training.yaml` 的 agentic 验收文案与真实实现一致：缺失 `args/result_text/name` 显式为 null，缺失 `is_error` 不默认补 false（实测 tool message 省略 is_error 键）；agentic-2 明确校验「legacy 包 valid + legacy warning」与「新包缺 agentic split 文件明确报错」；`us-ability-training-agentic-projection.links.changes` 追加本 change；version 2、updated 2026-12-29、追加 history v2；故事 `status` 保持 `draft`。

## 判据口径（2026-12-29 实测）

- `acc-ability-training-agentic-1` → pass（exit 0）：v24 validate-package valid；agentic 9 行/6 行有调用/7 次调用/tools=继续处理任务中,读取文件内容/by_split=5-1-3；7 个 call_id 与 raw `tool_call` 全配对且有 7 个 role=tool 结果；样例 5abdc0ba…=2；纯函数对照 separated=1 flat=1 missing=null；篡改 train.jsonl → invalid file_sha256:agentic/train.jsonl + agentic_matches_splits。
- `acc-ability-training-agentic-2` → pass（exit 0）：legacy v19 包 valid（package_id_recomputes=true），legacy warnings 含 no agentic projection files / no normalized_leakage block / no length_profile block；新包删除 agentic/test.jsonl → invalid `file_present:agentic/test.jsonl` + `agentic_matches_splits`。
- 已知契约缺口（实测披露，不在本 change 宣称已拦截）：新产出包若仅缺失 `normalized_leakage`/`length_profile`/`readiness` 块、但 agentic 文件仍在，当前 `validate-package` 仍按 legacy warning 放行且 valid=true；收紧该判断需修改 `zhiyantai-internal` 的 `validate_training_package`（按是否有新产出标记区分 legacy/new），记为上游后续事项。

## Non-goals

- 不改 `zhiyantai-internal` 校验器、不修上述「新包缺元数据块仅 legacy warning」缺口、不重新打既有包。
- 不伪造工具结果/assistant 回复，不把缺失 `is_error` 伪造成 false；不把 result 事件计为第 2 次调用。
- 不把故事 `status` 手改为 `verified`；verified 由 Tide gate/verdict 依据场景证据判定。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（新增 agentic 探针与纯函数对照）。
- 文档/规格：`openspec/changes/ability-training-agentic-projection-evidence/*`、`product-blueprints/ability-training.yaml`（验收文案校准 + links + version + history）。