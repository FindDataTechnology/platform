# Proposal

## Why

部署者在萬星 console 上**暂停 / 恢复**一个已部署的 agent 时，`POST /api/packs/:id/deployments/:agentId/pause` 失败：`registry write failed`（记录为 500/409；根因在 registry upsert 的 PUT 兜底缺口）。这使暂停/恢复这条基本生命周期动作形同虚设——部署者想临时停掉一个服务做不到，只能整份删除重部署。

根因（读码定位）：`lib/agent-serving.js` 的 `setAgentPaused` 走「GET 入口 → 改 `metadata.paused` → `upsert`（PUT，404 才回退 POST register）」。但 registry 的 **PUT 校验的载荷比它自己的 GET 返回更窄**（GET 展开的 entry 带 proxy 字段，PUT 拒收，报 422）——而 `upsert` 只在 `put.status === 404` 时才回退 register，**422 不回退，直接抛**。同一病根在 config-update 路径表现为 `registry write failed (500/409)`（PUT 失败后 register 又撞 409 同名）。

这不是本仓登录面的新功能，是**一个卡住既有变更收口的真缺陷**：`conversational-build-and-trial` 的 task 6.3（降级负例「暂停」）正因它而无法完成。

## What Changes

- **pause/resume 改用窄载荷写**：`setAgentPaused` 不再 GET-整份-回写 PUT，而是只 PUT 该入口的 `metadata.paused`（窄 payload，PUT 的严格提示器可收），或对 PUT 的 422 也走 register 兜底。二选一，取「窄载荷」更干净（不动 upsert 的通用语义）。
- **upsert 兜底宽容化（备选，若窄载荷不足以覆盖）**：`upsert` 对 PUT 的 **422**（shape 不匹配）同样回退到 `/api/agents/register`，与 config 路径已声明的同一条 ladder 一致。
- **暂停/恢复如实可用**：pause → 200 且读面 `metadata.paused=true`；resume → 200 且 `paused` 清除；失败如实分类（不可达/未配置/权限），不吞。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
- `agent-service-config`: 新增「暂停/恢复写入 SHALL 在 registry PUT 因载荷形状拒收时仍成功（窄载荷或 register 兜底），MUST NOT 因 GET/PUT 形状差异而失败」——把 pause/resume 纳入本能力已覆盖的「写时车道」约束，补齐它此前未覆盖的失败模式。

## Impact

- **代码**：`lib/agent-serving.js`（`setAgentPaused` 改窄载荷写；或 `upsert` 对 422 加 register 兜底）、可能的 `gateway/packs.js`（pauseAction 错误分类不变，只依赖被修好的底层）。
- **复用**：config 路径已有的「PUT 失败 → register」ladder（`gateway/packs.js` ~3665 注释明示 setAgentPaused 本就该走同一条）。
- **不做**（非目标）：不改 registry 服务本身（PUT 校验规则）；不做批量暂停；不改 pause 的鉴权/租户语义。
- **验收（真数据 + 真浏览器/pod）**：把一个 agent 部署到壹座 → **暂停 → 200 + 读面 paused=true**（不再 registry write failed）→ **恢复 → 200 + paused 清除**；同时 `conversational-build-and-trial` 6.3 的暂停负例可补：暂停后向其发消息如实回「服务已暂停」之类明确原因+下一步。
