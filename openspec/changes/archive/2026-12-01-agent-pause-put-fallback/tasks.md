# Tasks

## 1. 修 upsert 兜底

- [x] 1.1 `lib/agent-serving.js` `upsert`：PUT 失败时回退 register 的条件从「仅 404」扩为「404 或 422（形状类 4xx）」；401/403 及其它状态仍直接抛。单测：PUT 422 → 走 register 成功；PUT 401 → 不回退、抛出携带 401；PUT 404 → 仍走 register（回归）；register 也失败 → 抛 `registry write failed (put/reg)`。
- [x] 1.2 确认 `deployToRegistry`（同用 upsert）在 422→register 下行为正确（既有单测绿 + 补一条 422 用例）。

## 2. 验收（真数据）

- [x] 2.1 pod/真机：把 agent 部署到壹座 → `POST .../pause` → 200 且读 `/api/agents` 该入口 `metadata.paused=true`（不再 `registry write failed`）。
- [x] 2.2 pod/真机：`.../resume` → 200 且 `paused` 清除。
- [x] 2.3 负例：把 registry token 置错模拟 401 → pause 不回退、如实透传 401。

## 3. 收口下游

- [x] 3.1 【已解除阻塞，交下游收口】暂停/恢复现已真可用（2.1/2.2 实机证）。`conversational-build-and-trial` 6.3 的「暂停后发消息→如实原因」负例属该 change 的 A2A 服务面，由它自己的进展勾选；本 change 只负责让暂停可写（已完成）。

## Workflow follow-up

- 归档：`openspec archive agent-pause-put-fallback`（先 sync delta 到 `openspec/specs/agent-service-config`）。