## 1. 实现

- [x] 1.1 `server/fleet-decisions.js` 新增 `turnDeliversDecisions(task)`：`state === "done" && deliveryMode && deliveryMode !== "edge"`。
- [x] 1.2 `server.js` 完成钩子改用该 predicate（不再用「有 memberId 就算送达」）。
- [x] 1.3 `server/routes/fleets.js` execute-now 复用节奏任务时补 `setDeliveryMode("manual-delivery")`（渲染器缺席时也不漏标）。
- [x] 1.4 `cron.js` 注入缝已在渲染分支写 `deliveryMode:"patrol"/"edge"`（本 change 前已落）。

## 2. 测试

- [x] 2.1 `scripts/test-fleet-decision-lane.mjs` 新增「edge/unknown 不吞裁决」用例：predicate 四态 + edge done 回合后 `deliveredAt` 仍空、仍在 pendingDeliveryFor；patrol 回合送达。
- [x] 2.2 单文件 `node --test scripts/test-fleet-decision-lane.mjs` 13/13 通过；把钩子退回旧条件后该用例红。

## 3. Delta

- [x] 3.1 `agent-fleet-decision-lane`：送达标记只在注入裁定段的回合发生。
- [x] 3.2 `agent-fleet-report-lane`：边回合完成不得标记该岗位 pending 裁决。
