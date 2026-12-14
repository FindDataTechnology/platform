# Proposal

## Why

房间回合的冷启动重试（`gateway/zhiyu/room-router.js:345-386`）以「文本增量是否出现」判断能否整轮重放：

```js
const RETRYABLE_RE = /429|5\d\d|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|...|timed? ?out|aborted/i;
if (!retryable || sawOutput || attempt === RETRY_MAX) throw err;
```

`sawOutput` 只由 `onDelta`（文本）置位。**一个只调工具、不产出文本的回合**（发信、下单、计费）在工具已执行后超时，`sawOutput` 仍为 false，错误信息含 `timed out` → 整轮再放一次，写工具重复执行，产生双发信/双下单/双计费。

## What Changes

- 重试条件从「错误信息像瞬态」改为「**请求从未到达 agent**」：只认连接建立类错误码（`ECONNREFUSED / ENOTFOUND / EAI_AGAIN / EHOSTUNREACH / ENETUNREACH / UND_ERR_CONNECT_TIMEOUT`，含 `err.cause` 链）。
- 5xx、429、超时、连接被重置等「可能已派发」的失败一律不重试；`sawOutput` 检查保留为第二道闸。
- 冷启动补偿仍有效：cell 未起时的 `ECONNREFUSED` 照旧退避重试。

## Impact

- 能力：`zhiyu-room` 回合派发与重试。
- 文件：`gateway/zhiyu/room-router.js`。
- 风险：低——放宽的是重试面（更保守），代价是极少数「已派发但完全没执行」的瞬态失败不再自动恢复；由下一轮用户消息/上层重发承担，换取写副作用不重复。
- 负例：预派发 `ECONNREFUSED` 仍重试且可恢复成功。
