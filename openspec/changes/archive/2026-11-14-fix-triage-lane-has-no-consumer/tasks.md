# Tasks — fix-triage-lane-has-no-consumer

## 1. 读面

- [x] 1.1 `listDecisions` 的 `route` 支持数组（SQL `IN (...)`）
- [x] 1.2 `/deputy/queue` 同时取 `deputy` + `deputy-triage`，每项附 `disposition`
- [x] 1.3 队列响应给两档分开计数（`ruleCount` / `triageCount`）

## 2. MCP 呈现与话术

- [x] 2.1 `decision_queue` 文本把两档分开列，并说明 triage 只能分诊/上报
- [x] 2.2 `decision_resolve` 遇 triage 项的拒绝话术指向 `decision_escalate_to_owner`（不是「beyond mandate」）

## 3. 服务端闸

- [x] 3.1 `/deputy/resolve` 对 triage 项返回结构化错误 + 明确 code（不是笼统 403）
- [x] 3.2 日预算只计 `resolved_by=deputy` 且非 triage 的裁决

## 4. 守卫

- [x] 4.1 用例：triage 项出现在队列里、`disposition='triage'`、不占裁决预算
- [x] 4.2 用例：resolve 一条 triage 项被拒且错误文本指向 escalate
- [x] 4.3 证明能红（撤队列双档 / 撤 resolve 闸各失败一次）
- [x] 4.4 既有套件全绿

## 5. 规格与实证

- [x] 5.1 `openspec validate fix-triage-lane-has-no-consumer --strict`
- [x] 5.2 归档并 validate `agent-fleet-decision-delegate --type spec --strict`
- [x] 5.3 出片并实证：镜像 `sha-9ab29cd` 上产（四 pod Ready、Argo Synced Healthy）；pod 内用真库实测双档查询——个人幕僚团 6 条、公司式集群 5 条，而只查 `deputy` 时均为 0 ⇒ 24 条 infra-ticket 自此进入常务岗视野。附：本轮 bump 一度把注释拼进镜像名致四 pod Pending，已用「解析后取值」核对修复并推 hotfix
