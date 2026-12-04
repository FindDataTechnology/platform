# Proposal

## Why

记忆页（`/memory`）在记忆服务一次 503（部署窗口/瞬时不可达）后，把「未接入记忆服务」当成**终态**显示，既不清屏之后自动恢复、也不给「重试」——用户只能手动刷新整页。而这恰恰是 `web-operate-states` 的「不可得态」要治的病，且本会话已落了 `StatesKit.UnavailableState` 原语，这个面没接上。

真机取证（2026-12-04，ego-browser，aloadtree 身份）：

- 一次页面加载时 `/api/memory/entries` 瞬时 503（`code:memory_unavailable`），页面渲染「此部署尚未接入记忆服务。」（plain `<div>`，无重试按钮）。
- 而稍后重新加载/直接 `fetch /api/memory/entries?limit=100` 返回 **200 + 100 条真实记忆**（`items`）——**服务其实在线**，只是那次读失败。即「未接入」是**假结论**，真实是「这一刻读不到」。
- 代码（`web/src/pages/MemoryPage.tsx`）：`load()` 在 catch 里 `setDegraded(code==="memory_unavailable" ? t("memory.degraded.unavailable") : err)`；渲染处（:462）`degraded ? <div>{degraded}</div>`——**纯文本、无 retry**。`degraded` 是粘滞 state，只有重新挂载（整页刷新）才会再拉。

后果：share 一次 5 秒窗口的抖动，用户就看到「这份部署没有记忆服务」的错误结论，且无法在页内恢复——与 [[distinguish-market-transient-from-unconnected]]（市场瞬态被当永久未接）同一族，也是本会话 [[unify-degraded-source-state]] 想收口却没覆盖到的既有面。

## What Changes

把记忆页的降级态接上统一原语，并按「不可得可恢复」处理：

1. **用 `StatesKit.UnavailableState`**：`degraded` 分支改渲染 `UnavailableState`（非空非未接的措辞 + `onRetry`），而非裸 `<div>` 文本；文案从 `memory.degraded.unavailable`（「尚未接入记忆服务」这一**结论性**表述）改为「记忆暂时读不到，可能稍后恢复」+ 重试。
2. **可恢复**：重试按钮调 `load()`；并加一次轻量自动重试（如失败后 3–5s 重试一次），避免用户盯着死态。
3. **区分「未配置」与「读不到」**：`memory_unavailable` 服务端有两个来源——`记忆服务未配置`（真未接）与 `记忆令牌不可用`/读超时（暂不可得）。前端不应把二者都叫「未接入」：未配置（配置缺失、重启也不会有）可保留「未接入」指引；令牌/超时/502（可自愈）走可重试的不可得态。若服务端已能给区分码（`memory_read_failed` vs `memory_unavailable`），按码分派。
4. **不画零**：降级时继续保持「不显示 0 漏斗/0 条」的既有好做法（当前已满足），只是把死态换成可恢复态。

## Impact

- 能力：`memory-surface`（记忆页降级）、`web-operate-states` 的不可得态接线。
- 文件：`web/src/pages/MemoryPage.tsx`（degraded 渲染 + retry + 可选自动重试 + 按码分派）、`server/routes/memory.js`（确保「未配置」与「读失败」返回可区分的 code/文案，如已有 `memory_read_failed` 则复用）、locale 键。
- 真源：不改记忆后端；只改错误分派与前端呈现。
- 风险：低——纯降级呈现。要回归：真未配置（`记忆服务未配置`）仍给「未接入」指引；瞬时 503 显示可重试态并能恢复；正常态渲染不变。
- 负例自证：伪造 `/api/memory/entries` 返回一次 503 → 页面显示「暂时读不到 + 重试」，点重试（服务已恢复）→ 列表出现；再伪造「未配置」→ 显示「未接入」指引而非可重试态。二者可区分、均不画零。
