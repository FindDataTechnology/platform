# Proposal

## Why

「设默认模型」与「护栏回退」只改指针、不切运行时——选择器/侧栏显示已换新模型，真实回合仍跑旧模型（若旧模型正是刚被判死的暗车道，则每轮继续失败）：

- `server/routes/llm.js:302-303`：`ctx.defaultModel = {…}; broadcast({type:"model_changed", id})` —— 无 `switchModelTo`、无 bridge 调用。
- `server/llm-guard.js:306-307`：护栏 `fell_back` 同样只写 `ctx.defaultModel` + `model_fallback` 广播。
- 客户端把 `model_changed` 当「当前模型」（`packages/core/src/store/chat-store.ts:1166-1172`）；`model_fallback` 只弹 toast 不改运行态。
- 作者自己承认二者分叉：`GET /api/llm/default` 同时返回 `modelId`（默认）与 `activeModelId`（`ctx.session.model.id`，`llm.js:286-287`）；重连 `current_model` 按 `runtimeModel` 发，chip 会「跳回去」，反证中途显示是错的。
- 全仓无 turn 时消费 `ctx.defaultModel` 的点——`beginTurnFor`→`ctx.session.prompt` 用的是子进程已 spawn 的模型。

后果：选择器谎报当前模型；暗车道的「回退」从未落到真正服务回合的那层——正是该护栏要防的故障类。

## What Changes

- 设默认 / 护栏回退后：运行时 idle 则走既有 `ctx.switchModelTo(target.id)`（内部 `model/set` + 更新 `runtimeModel/session.model` + 广播）；streaming 时置 pending 或发**默认专用事件**，不复用 `model_changed` 冒充当前模型。
- `current_model` 与 `model_changed` 的语义区分：默认变更 ≠ 运行时切换。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `add-editable-llm-route` 的「apply substitution through hot-reload before first turn served」，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/routes/llm.js`、`server/llm-guard.js`、`server/ws.js`（current_model/事件）、`packages/core/src/store/chat-store.ts`。
- 影响人群：切换默认模型/触发护栏回退的用户；暗车道故障自愈。

**Non-goals**：不改模型注册/声明；不改 streaming 中 `set_model` 的 step-snapshot 语义。
