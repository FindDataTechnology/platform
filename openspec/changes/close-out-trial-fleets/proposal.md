# close-out-trial-fleets（paas 侧实施 change）

跨仓 change 的任务总表在 finddata-openspec 仓 `changes/close-out-trial-fleets`；本仓只承载任务 5.1 要求的 delta：对既有能力 `agent-builder-workspace` 补蓝图试跑的收尾契约。

## Why

`runTrial` 会把试跑舰队置为 `active` 并物化定时作业，但产报告后没有最后一步：无论判绿、判红还是中途抛错，舰队都留在运行态继续烧 token、投报数。试跑因此污染生产统计，判红的编制也会持续运行。

## What Changes

- 为 `agent-builder-workspace` 增加试跑收尾要求：所有结局都收束到非运行态并移除该舰队定时作业，复用归档（dissolve）语义、不删历史。
- 收尾失败必须在报告中可见，且不翻转试跑判据结论；显式保留必须被标注，缺省收尾。
- 增加试跑残留读面：`GET /api/fleets?trialResidue=1` 列出仍为 `active` 且名字以「·试跑」结尾的舰队，无残留时返回空数组。

## Impact

- Affected specs: `openspec/specs/agent-builder-workspace`（ADDED：试跑收尾、失败可见、显式保留与残留可列）
- Affected code: `server/blueprint-trial.js`、`server/routes/trial-exec.js`、`facet/studio.js`、舰队列表路由（实现已在 gitee/main；本 change 只补规格）
- 不更新试跑判定逻辑，不删历史数据，不改正式舰队归档语义。
