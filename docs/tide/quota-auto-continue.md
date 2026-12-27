# Tide 额度自动续跑（doubao-acp）

2026-12-27 起，Tide 的 facet-chat runner 在 `scripts/tide-run-backlog.mjs` 内直接处理豆包 ACP 的「额度用完」提示：

- **识别**（`scripts/lib/quota-continue.mjs`）：`facet chat --json` 的 `stopReason` 为 `quota_exhausted` / `rate_limited` / `usage_limit` / `429` 等，或回合文本是短额度提示（如「本月额度已用完…」）；非零退出 / `ok:false` 输出里的额度文本也会命中。
- **同会话续跑**：保持同一 worktree 与同一 ACP `sessionId`，通过 `facet chat --resume <sid> --prompt 继续` 自动发「继续」，默认最多 4 次、间隔 5 秒。可用 `TIDE_QUOTA_CONTINUE_MAX` / `TIDE_QUOTA_CONTINUE_DELAY_MS` 覆盖（`0` 可关闭或取消等待）。
- **仍耗尽**：不落 `failed` / `blocked` 终态，以 `ENV_INFRA_ERROR` 结算为 `interrupted → ready` 并保留会话锚，下一拍继续同会话接续；不白开新会话。
- **验证**：`node --test scripts/lib/quota-continue.test.mjs`。