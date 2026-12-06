# Proposal

## Why

用户删除一个会话时，`chat-history.js` 的 `deleteSession` 先调
`dshBridge.deleteSession(id)`，但把结果**整个吞掉**（:507-528：异常只 warn，
返回 false 也不看），随后无条件 `db.deleteSession(id)` 删掉索引。

`dshBridge.deleteSession`（`dsh-bridge.js:794-805`）的契约是「best-effort」：
dsh 0.0.1-rc.1 没有 `session/delete` RPC，方法不存在时返回 **false**；桥未就绪
也返回 false；异常被它自己 warn 后返回 false。于是真实路径下几乎总是
「返回 false + 索引被删」——`dsh/sessions/<scope>/<id>/` 的转录成为永久孤儿：
索引里查不到它、没有任何代码再引用它，磁盘却一直占着，只有人去翻目录才能发现。

## What Changes

- `chat-history.js` 在 dsh 未确认删除（`false` 或抛错）时，调用
  `removeTranscriptDirs([id])` 在宿主侧删除该会话的转录目录，然后再删索引。
  这样「索引没了」一定意味着「转录也没了」，不再产生孤儿。
- 删除成功与失败都保留 warn 日志并带上删除目录数。
- 复用 `server/custody-retention.js` 的 `removeTranscriptDirs`（与保留清扫同一实现）。

## Impact

- 能力：`chat-history` 的会话删除契约；`customer-data-custody` 的转录生命周期。
- 文件：`chat-history.js`。
- 风险：中——在 dsh 运行时下面删转录文件。保护来自既有约束：删除前已排除
  active/streaming/queued 会话（`busyNow()` 检查），被删对象是用户显式要删的
  非活动会话；dsh 侧删除本就语义上意味着「这个 session 不再被恢复」。
- 负例：dsh 成功删除（返回 true）→ 不额外删宿主目录（由 dsh 负责），索引照删；
  会话不存在/正在流式 → 仍按原契约拒绝，不触发删除。

## Evidence (before)

`chat-history.js:507-512` 的 catch 只 `console.warn(...ignored)`；`dshBridge`
返回 false 的分支完全不处理，紧接着 :528 `db.deleteSession(id)`。
`scripts/test-chat-history-delete.mjs` 的 stub 只覆盖 `return true`，从未覆盖
false/throw —— 缺陷因此没有判据。
