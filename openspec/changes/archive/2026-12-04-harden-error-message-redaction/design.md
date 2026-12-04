# Design: harden-error-message-redaction

## 判据

一个错误字符串可以回到客户端，当且仅当它是**静态文案**，或只含调用方已知道的输入（例如它自己传的 workspace 路径）。下面任一出现即为泄漏：

- `scheme://...`（含 query；token 常在 query）；
- 可路由地址（IPv4/IPv6 + port）；
- 绝对文件路径；
- 驱动/传输层的原始文本（SQLite、undici、spawn）。

## 两个出口，一条规则

```
redactDetail(text)   // 保留原因，遮内部值 —— 给「文案+细节」型 502
publicError(err, o)  // 通用文案 + code，细节只进日志 —— 给裸 err.message
```

`publicError` 的 code 取值顺序：显式 `o.code` → `err.code`（字符串）→ `internal_error`。日志行是 `[label] <redacted message>`，不写 stack（stack 含路径且无额外信息）。

## 为什么根因在 FetchTimeoutError / postJson

这两处是**凭据级**泄漏的唯一来源：适配器把 `access_token` 放 query，任何把完整 URL 拼进错误、再由路由转发 `err.message` 的路径都会回传 token。在根因去掉 URL 比在每个路由再遮一遍更可靠（下游可能拼消息）。URL 仍保留在 `FetchTimeoutError.url` 上，需要日志时由调用方输出。

## 未覆盖

审计表里 184 处 `res.json({error: err.message})` 多数是输入校验（`status 400`，消息由本仓 `throw` 构造，安全）。本 change 只收敛 a/b 类代表点与根因；剩余 b 类（如 `llm` 的 provider 管理错误、`blueprint-*`）按同一 helper 后续小批收敛，不阻塞本次闭合。
