---
story: none
story_exempt_reason: "合并门 ci 判据的 pending 态（F11）——机制面"
---
# Proposal: tide-merge-gate-ci-pending

## Why（2026-12-12 03:38 dls 三岗链实证）

admit 要求 implement 卡 gate pass（含 ci=pass），但 lane 分支不在 gitee/main 快照链上，
永远没有 CI 覆盖 → gate 的 ci 恒 unknown → admit 恒拒。今晚的实际绕法是协调岗先手 merge
再切快照 regate——正是「协调岗不许手 merge」明令禁止的动作。两条规则互相堵死。

## What Changes

**裁决（b7 代码级核实 03:40，协调岗采纳）：方案①**——admit 把「missing 只剩 ci ∧
ci=unknown」降级为 env_gated_pending 放行。理由：ci 未覆盖是货真价实的环境门，
env_gated_pending 语义完全正确（有判据来源才判 pass/fail，没来源既非「判不出」更非
「判过」——正是四态设计本意）；快照覆盖后 ci 自然转 pass，admit 自动闭环，零人工。
方案②（先合后验）被否：main 已打坏的学费付过（整树回退半坏文件族）。
方案③（branch protection hook）跨系统依赖，缓。

代码坐标（b7）：tide-task-plan.js:595 `const ok = t.status === "done" && gate === "pass"`；
gate pass 要求 anyFail→block : anyUnknown→unknown : pass（tide-gate.js:240），ci 是
required check。

## What Changes（含 F10 联动）

- F10（tide-auto-regate-on-settle）：worker/runner 在卡 settle 后按 claimRole 自动 regate，
  verdict 落账不再靠人。
- F11（本 change）：admit 承认「missing 只剩 ci ∧ ci=unknown」为 env_gated_pending。
- 两条修完后：lane 自跑 regate + admit 认 env-gated = 无人工收口路径；merge 仍由
  steward 回合执行，协调者零 git 操作。

## 判据

- 一条 lane 分支的 change 在无 CI 覆盖下经 steward 回合能合法合并，且 merge 后快照
  覆盖时 ci 自动转 pass。
