# Proposal

## Why

逐回合追踪（`/trace` → `/trace/:turnId`）是 owner 回答「这一轮为什么失败」的唯一面。但失败原因**存着却不渲染**：事件流里 `payload.event.data.failure.message` 有完整原因（如 `500: {"code":"INTERNAL_ERROR","message":"Failed to validate API key"}`、`code:SERVER`），而页面只渲染 `ev.summary`——对失败事件，summary 恰恰是空串。

真机取证（2026-12-04，ego-browser，aloadtree 身份）：

- 打开一个失败 turn（`/trace/turn_866edee6b7c24e199f3c`）可见事件序列「LLM retry: 」→「Finish (error)」→「LLM retry: 」→「Finish (error)」（反复重试）。
- 页面可见文本里**没有**任何原因（`visibleHasReason:false`）：`model_upstream / 500 / Failed to validate / ECONN / timeout` 一概不出现。
- 但 `/api/trace/turns/<id>` 的 38KB/121 处 error 字段里确有原因：`payload.event.data.failure.message = "500: {...Failed to validate API key}"`、`code: "SERVER"`、`policyKey` 含 `EMPTY_RESPONSE/PI_AI_ERROR/RATE_LIMIT/...` 重试策略。
- 代码层：`web/src/pages/TracePage.tsx:151` 只 `<span>{ev.summary}</span>`；完整 payload 仅在展开的 raw JSON（:155）里——普通 owner 不会去读。

后果：owner 看到某岗位每轮都在 `Finish (error)`，却无法判断是「key 失效」「配额」「上游 5xx」还是「传输」——也就无法自助修复，只能上报。诊断能力其实存在（同仓 `InspectorDrawer` 的 `fleet-failure-diagnosis` 能把 error_kind 翻人话），但 trace 这条最直接的观测面没把它露出来。

## What Changes

1. **失败事件 inline 显示原因**：`TracePage` 渲染每个事件时，若为 error/retry/`Finish (error)`，从 `payload.event.data.failure.message`（及 `frame.reason.failure.message`）提取原因文本与 `code`，在 summary 旁/下以警示色显示一行（截断到合理长度，悬停看全文）。summary 为空时以原因为主显示，不再出现空的「LLM retry: 」。
2. **（可选，服务端减负）** `/api/trace/turns/:id` 为每个 error 事件附一个派生 `reason`/`code` 顶层字段，前端无需深挖 payload 形状。
3. **一致于诊断词汇**：原因旁尽量复用 `fleets.diagnosis.*` 的人话归类（若 error_kind 可判），点击可跳到该 turn 所属舰队/岗位。

## Impact

- 能力：`trace`（逐回合追踪）、可观测面。
- 文件：`web/src/pages/TracePage.tsx`（事件渲染取 failure.message）、可能的 `server/routes/*` trace turns 端点（派生 reason）、locale 键。
- 真源：不改事件存储；只改**读面渲染**（+可选派生字段）。不得编造原因——取不到就如实显示「原因未记录」并保留 code。
- 风险：低——纯读面。要回归：失败的 LLM 事件显示真实原因；非错误事件不受影响；summary 仍保留。
- 负例自证：构造一条 `failure.message` 存在的事件 → 页面可见该原因；构造 `failure` 缺 message 的事件 → 显示「原因未记录」+code，不崩、不空白伪装成功。
