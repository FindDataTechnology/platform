# Design: steward-team-duty

## 三层模型

1. **责任归团队**：定时值守任务卡的 owner 是主理人团队；主理人是统一入口、升级与最终裁决。
2. **执行归岗位**：duty 只声明能力需求（`requires`）与偏好顺序（`prefer`），不写死执行者；运行时由能力解析器在 roster 中选岗，选中结果（role id / capabilities / escalation）写入 run facts。
3. **能力归岗位画像**：能力来自 manifest `agents[].serving.card.skills`，与 pack persona/skill 物化同源；能力缺失或岗位不可用时诚实失败，不假装已排班。

## 首版能力矩阵

| 岗位 | 能力 | 边界 |
| --- | --- | --- |
| planner 计划官 | `watch.observe` `watch.report` | 日常值守主值，只读采集 + 摘要 |
| strategist 军师 | `watch.observe` `watch.report` `watch.diagnose` | 副值；异常诊断给 2–6 个带证据选项 |
| steward 主理人 | `watch.escalate` | 只接升级与拍板，不做日常轮值 |
| scribe 书记 | `watch.record` | 可选归档，不独立巡检 |
| scout 寻队官 | 无 | 首版不授予 |

`watch.act` 首版不开放；未来如开放，另立 change 定义动作白名单、审批与审计，不混入只读值守。

## 解析规则

- `requires` 必须是非空能力列表；角色必须同时持有全部能力才合格。
- `prefer` 只影响合格候选人之间的顺序，不是硬绑定；偏好岗不在候选或不可用时自动落到下一个合格岗位。
- `unavailable` 排除忙碌/暂停/缺失岗位。
- 候选为空返回 `{ok:false,error:{code:"NO_ELIGIBLE_ROLE",...}}`，不回落默认岗位。
- 升级方按 `escalation.capability` 同样按能力解析，当前解析到 steward。

## ACP 验证

用 `facet chat --harness doubao --pack packs/facet-steward-team/manifest.json --agent <resolved role>` 实测：
pack 物化后应包含 steward-duty 技能与对应岗位 persona，模型按 prompt 返回约定 JSON。
验证脚本 `scripts/validate-steward-team-duty-acp.mjs` 手动运行，不在单测里调用外部 ACP。
