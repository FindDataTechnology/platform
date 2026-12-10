# Design

## Context

配对 gate（evaluateCrossRepoPairing, tide-gate.js:267）已产出 landed/missing，但只在 driver 单次运行的 group 表内消费（tide-run-backlog.mjs:496），wave 关闭即失；`pending()`（tide-run-backlog.mjs:408）按 status 过滤，blocked 的 child 永不再 offer。重派原料 = 台账里 child 任务的 status（done/blocked）+ card.repoId——全在，缺的只是「按 missing 仓重生 child」的入口。

## Goals / Non-Goals

**Goals**
- pair-repair 只补 missing 仓，landed 零重跑；补对后重评配对。
- 配对状态从台账推导，跨 wave 可用（status --json 暴露）。

**Non-Goals**
- 不改配对语义（全部 landed 才算 paired 不动）。
- 不做自动补对（同 env-round：人发起的事件）。
- 不合并进 dispatch 的 flag（独立动词命令，与 env-round/ask 平级）。

## Decisions

**D1：pair-repair 与 env-round 同族（tide.mjs 加第三动词）。** 两者都是「gate 判了非 pass 态、按台账只补失败面」：env-round 补环境门尾巴，pair-repair 补 missing 仓。实现可共享「读原任务 → 只重建失败面 → 重评」骨架，实施时定共享模块还是各自薄实现（倾向各自薄实现，语义差异在 prompt 构造）。

**D2：landed 判定 = 台账 status（done）。** 不信 evidenceRef（那是 gate 面），配对面只问「这个仓的 child 落没落」——block 原因可能是环境门（此时应先 env-round 再 pair-repair），pair-repair 报 missing 仓的同时提示「若该仓任务 env_gated_pending，先 env-round」。

**D3：pairing 落 JSON 不需要新存储。** status 渲染时从 children 状态现算（group 行本来就有 children taskIds），`--json` 分支同样算一遍即可。跨 wave 可用天然成立（wave 是长期台账）。

**D4：新 child 复用 planCrossRepoChildren 的 card 形状**（同 changeId、同 pairId、per-repo 绑定），只换 repoId；prompt 由 tide-task-classify 对 missing 仓分类生成（只含该仓验收面）。parentTaskId/origin 落 task 记录。

## Risks / Trade-offs

- [missing 仓的任务原记录仍是 blocked] → 新 child 是新任务行，旧行保留（可追溯），报告以新行为准。
- [pair-repair 被连续调用（missing 没变）] → evaluateCrossRepoPairing 幂等：第二次 landed 不变照样报 missing，不产生重复 offer（offerTask 去重已有——TASK_DUPLICATE 修复在案）。
- [环境门失败 vs 配对失败混淆] → D2 的提示语把两动词的先后讲清（env-round 先于 pair-repair）。

## Migration Plan

1. tide.mjs 加 pair-repair 命令 + status --json 暴露 pairing。
2. pair-repair 驱动（读台账 → planCrossRepoChildren per missing → offer → gate 重评 → settle）。
3. 技能面：tide-merge 提 pair-repair（并进 skills-alignment 的 tasks，实施时补一条）。
4. 收口：validate → archive。

## Open Questions

无。