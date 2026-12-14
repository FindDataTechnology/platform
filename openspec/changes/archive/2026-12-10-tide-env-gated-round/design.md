# Design

## Context

`env_gated_pending` 由 tide-dispatch-gaps D2 加入 gate（tide-gate.js:25 四态闭集），driver 侧 exit 4 已如实报告尾巴（tide-run-backlog.mjs 尾部）。缺的是**消费面**：分类器（tide-task-classify.mjs）已把验收项分为 codeable / environment 两类并写进任务卡 prompt（envGated 段），台账 task 记录里有 change 与分类信息——重派原料齐备，缺的只是「只挑 environment 尾巴重派」的入口。

## Goals / Non-Goals

**Goals**
- env_gated_pending → env-round → 重评 →（升 pass 或如实仍缺）单一闭环。
- 尾巴清单持久可查，wave 生命周期无关。

**Non-Goals**
- 不改分类器规则（什么算 environment 尾巴不动）。
- 不做后台自动重派（尾巴需要真机/CI，是人发起的事件，不是定时任务）。
- 不合并进 `tide dispatch` 的 flag 语义（独立动词命令，与 ask/status 平级）。

## Decisions

**D1：`tide env-round` 独立命令，不加 dispatch flag。** env-round 的输入是「已存在的任务」（不是 backlog 规划），语义与 dispatch 不同；独立命令让 `tide --help` 与技能触发面都更直白（动词技能模型）。

**D2：重派原料 = 台账 + 分类器。** env-round 读原任务记录的 change/classification，对 environment 尾巴重新 offerTask 到新任务（parentTaskId=原任务）。不重分类（分类幂等），只重执行。codeable 部分的 prompt 不进入 worker。

**D3：尾巴清单落 wave 台账的独立集合。** closeWave 时从「status=env_gated_pending ∧ evidenceRef.envGatedPending 存在」的任务导出清单（taskId + text），`tide status --json` 读它。wave 记录本来就是长期台账，不另开存储。

**D4：验收 = 真环境门闭环。** 造一个带环境尾巴的 change（如判据要真 CI run），真跑 dispatch → env_gated_pending → env-round → 升 pass 或如实仍缺。CI 里无法构造真环境的项，验收降级为「env-round 不重跑 codeable（用任务日志断言 codeable 部分零执行）+ 台账查询面正确」。

## Risks / Trade-offs

- [env-round 时环境仍未就绪（CI/真机没跑）] → 重派如实再报 env_gated_pending，任务不丢；这正是 exit 4 语义的延续。
- [parentTaskId 引用的原任务被 archive] → 台账保留原任务行（不删），引用仍解析。

## Migration Plan

1. env-round 命令 + 分类器尾巴选择。
2. closeWave 导出清单 + status --json 暴露。
3. 技能面：tide-status 补第四态（并入 skills-alignment change 统一上）。
4. 收口：validate → archive。

## Open Questions

无。