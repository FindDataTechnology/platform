story: none
story_exempt_reason: "一次性事故修复类：把 12-14 约束 pattern-change-needs-blueprint-story 从文档变成闸，并回填零成本豁免。行为恢复的是该约束已定义的故事登记判据（crossCheckRelations），不新增用户可感知行为。"
---

# Proposal: tide-story-exemption-gate — 把蓝图故事约束从文档变成闸 + 回填零成本豁免

> 用户 12-15 深夜点问：「为什么你会没补呢？没有 story 的 change，你觉得可以创建吗？」「那 89 条怎么办」。

## Why（实测 2026-12-15 22:40）

约束 `pattern-change-needs-blueprint-story`（用户 12-14 裁决）已定：改调度/吞吐/可靠性行为的
change MUST 挂蓝图故事，`story: none` 仅限三类合法豁免，「机制面」三字不算理由。但实测：

1. **闸不是闸**：`tide.mjs blueprint audit` 永远 rc=0，只打印 89 条豁免清单（台账）。
2. **派发不拦**：`tide-run-backlog.mjs:3844` 的 story 覆盖/漂移检查 warn-level，never blocking（代码注释原话）。
3. **存量**：89 条 `story: none`；与活跃卡交集 34 条，其中按约束表格判非法的 ~24 条
   （judge-batching/harness-tiering/work-pool-ordering/wave-close-liveness/worktree-lifecycle
   ——正是约束点名的「用户可感知调度行为必须挂故事」类型）。
4. **0 成本转正**：5 条活跃 change 的豁免理由里已点名真实 story id，只是没写进
   `stories:` 头（add-acp-turn-watchdog→us-tide-ledger-answers-anytime、
   add-facet-pack-dashboard-ia→us-local-pack-dashboards、tide-reader-judge-right-tree→
   us-tide-verify-evidence-not-verdict、wire-mattermost-notify→us-alert-reaches-human、
   add-domain-blueprints-lex→us-text（id 需核对））。

## What Changes

1. **`tide.mjs blueprint audit` 增 `--strict`**：活跃 change（台账有 running/ready/offered/queued/
   blocked 卡）的豁免理由未按约束表格归类（非「纯工具/测试基建」「一次性事故修复」「规格补记」）
   时 rc=1 并点名；休眠 change 不计红（休眠不欠账，裁决原文）。默认仍 rc=0（不破现有读者）。
2. **豁免理由枚举化**：`story_exempt_reason` 必须以下列前缀之一开头（机器判真伪）：
   `纯工具/测试基建：` / `一次性事故修复：` / `规格补记（承载 change：<id>）：`。
   自由文本（如「机制面」）一律判非法——理由要能被审计器读到类别，不是给人看的散文。
3. **派发面 warn→refus**：`tide-run-backlog.mjs` 对「active 且 story:none 且理由未合法归类」的
   新派发拒绝（`story_exemption_invalid`），已有在途卡不打断。`TIDE_STORY_GATE=0` 字节等价关。
4. **回填 5 条零成本转正**：上述 5 条 proposal 头 `story: none` → `stories:`，对应 story 的
   `links.changes` 补该 change id（双侧一致，crossCheckRelations 绿）。
5. **不做**：~24 条需新故事的（judge-batching 等）归提案岗——本 change 不替它们编故事；
   需单独立蓝图修订 change（out of scope，proposal 点名清单即可）。

## 判据（每条带负例）

1. 单测：构造活跃 change + 「机制面」理由 → audit --strict rc=1 点名；改合法类别 → rc=0；
   休眠 change 同理由 → rc=0（不欠账）。负例自证：删掉活跃概念（台账空）→ rc=0。
2. 派发注测：非法豁免的新 change 派发被拒且理由码 `story_exemption_invalid`；
   TIDE_STORY_GATE=0 恢复现行为。负例：合法豁免（事故修复类）不拒。
3. 5 条回填后 `node scripts/tide.mjs blueprint audit --strict` 的活跃非法计数从 24 降；
   crossCheckRelations 无悬空 story、无单侧登记。
