---
story: none
story_exempt_reason: "提案产线载体——把 b7 优化 memo 的 B1-B7 转成七个独立 change（用户 23:00「根据运行情况提优化意见，用 tide 流程处理」）；交付物是 change skeleton，产品故事由各 change 自己声明"
---
# Proposal: tide-optimization-carrier

## Why

用户 12-12 23:00 交办「根据运行情况提优化意见，用 tide 流程处理」。b7 优化提案集
已落 main（`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md`，
commit 4e5a0957c）：A 段 11 条今日已修（只归档），B 段 7 条待成文。

## What Changes

提案岗按 memo 把 B1-B7 转成**七个独立 change**（不合成大 change——验收互不拖累），
每条 acceptance 必须引用 memo 内对应数据作判据：

- B1 → `add-judge-batching`（judge 段合批，收益最大）
- B2 → `add-ci-flake-rerun`（快照 CI 失败自动 rerun）
- B3 → `add-judge-verdict-idempotency`（同 verdict 连续 2 次 → rework/escalate）
- B4 → `add-blueprint-gap-scan`（蓝图缺口扫描进 drive 常规轮）
- B5 → `add-collector-repo-gates`（collector 提交前过 lint/locales）
- B6 → `add-worktree-lifecycle`（worktree 合并后自动回收）
- B7 → `add-harness-tiering`（按卡体量分 harness）
- 调度岗首轮巡检（notes/inspection-2026-12-12.md 缺口 1/2/4/5）→ 1.5 卡三条：
  `add-drive-plan-visible-deferred`（读面补 deferred 档+ci-only 独立理由）、
  `add-ci-only-aging`（ci-only 超龄到期）、`add-wave-close-liveness`（force-close 前置 liveness）
- 用户 02:30 问「ACP 注入与 fd-memory 域轴」（b7 代码查证）→ 1.8/1.9 卡：
  `add-doubao-mcp-parity`（doubao ACP stdio-only 拒 http MCP → 岗位声明的
  fd-memory/blueprint-author 在 doubao lane 静默丢失；修法=stdio 形态或
  tiering 按 MCP 需求路由 claude）+ `add-tide-memory-domains`（tide pack 无
  memory 域声明，岗位共享同 store；声明 memory{key_by:change} 让判词页按
  change 索引、findings 箱按域召回）
- 4.1 review BLOCK1（b7 02:18 复核）→ 1.7 卡：`add-image-gate-for-change-pipeline`
  ——Dockerfile/镜像层改动的 change 缺 CI 判定面（platform 仓无该 commit），
  image-build 判据需接入 change gate；这是机制缺口，不是 dashboard 的 rework 能修的
- b7 02:00 review 闭环缺口 → 1.6 卡：`add-findings-capture-loop`（归档时采集分级
  findings→归户 tide 改进箱→proposer 轮消费立项；drive.proposal_suggestions 事件
  从未产出过的机制由此接上）
- 用户 23:10 流式开发设想 → `tide-card-flow-pipeline`（调度架构级：按件配对 needs /
  段级 CONWIP / 段工人常驻化；素材=b7 23:10 对齐稿：头阻、段间涌动、批量换段三病）

每个 change skeleton 四件齐（proposal/design/tasks.md/tasks.yaml），tasks.yaml 带
机检 acceptance；`openspec validate <id> --strict` 各为一张卡的验收。

## 判据

- 七个目录齐、各自 strict 过；proposal 里 `story: none + story_exempt_reason`
  或引用 memo 故事各择其一（dispatch-gaps 先例：机制面可豁免）。
