# Design: tide-plan-judge-synthesis

## D1 为什么在计划层合成而不是批量补文件

16 个 change 的 tasks.yaml 是手写计划，逐个补文件是一次性动作且下次还会有新缺口
（本轮 5 个新 change 我全部显式写了判官段——但那是靠记忆，不是机制）。合成在
`normalizeTaskPlan`/`combinedPlanInfoOf` 层做一次，所有现有与未来计划同享。

## D2 合成卡模板复用

现有 combined 卡（COMBINED_JUDGE_TASK_ID = "review-verify"，见 add-judge-batching）
的 prompt 已包含两个台账写：`tide review-state` 与 `tide-regate --role verifier`。
合成只改「何时产生」不改「产生什么」——这是把已验证的模板扩面，不是新发明。

## D3 needs 取实施卡并集

review-verify 必须等全部实施完成才有意义；同批实施卡彼此无依赖，并集即全部 done。

## D4 admit 的读面

admit 三源（review 行 / verify 的 task.gate byRole=verifier / merge acceptance）不变；
变化的只是计划不带判官行时，不再把「没地方等」当成「永远缺」。判定仍 fail-closed：
合成卡没跑完仍然 gate 不过。

## D5 风险

自动合成的 review-verify 是 codeable 判定（cls 由实施文件决定同现有逻辑），判官
车道资源消耗与现有 combined 相同；不会因为合成而多派卡，只是把「必须有判官」的
约束从文件写法解耦出来。
