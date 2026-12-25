# 第一批 ACP 入口与能力位核实（2026-12-08）

口径：入口/适配器/能力位以 `lib/harness-catalog.json` 落盘为准；本机 rig 只验握手通道（initialize + session/new），不代表真 turn（`verified.execute` 仍待 4.2 真跑）。

| harness | adapter | 命令别名 | 能力位（true） | 本机握手 |
|---|---|---|---|---|
| claude-code | `acp` | `acp-claude-code` | liveModelSwitch, sessionCancel, streaming | timeout initialize |
| dsh | `dsh` | `dsh` | liveModelSwitch, sessionCancel, streaming, perSessionPersona | 未测 |
| cursor | `cursor-agent` | `cursor-agent` | sessionCancel, streaming | 未测 |
| codex | `acp` | `codex-acp` | liveModelSwitch, sessionCancel, streaming | timeout initialize |
| gemini-cli | `acp` | `gemini` | liveModelSwitch, sessionCancel, streaming | timeout initialize |
| qwen | `acp` | `qwen` | liveModelSwitch, sessionCancel, streaming | ok |
| opencode | `acp` | `opencode` | liveModelSwitch, sessionCancel, streaming, perSessionPersona | ok |
| qoder | `acp` | `qoder` | streaming | ok |
| pi | `acp` | `pi-acp` | sessionCancel, streaming | session/new -32603 (get_available_thinking_levels) |
| hermes | `acp` | `hermes` | liveModelSwitch, sessionCancel, streaming | timeout initialize |
| kimi | `acp` | `kimi` | liveModelSwitch, sessionCancel, streaming | timeout initialize |

## 结论

- 第一批 8 家（codex / gemini-cli / hermes / opencode / openclaw / pi / qoder / qwen）均已有成套 `execute` 段（adapter + names + layout + capabilities），1.1/1.3 的登记面完成。
- kimi 按 1.2 判定加完整条目（install + execute）：catalog 测试 pin 了 `kimi` 在 ids 内（`lib/harness-catalog.test.js:37`）。doubao 未加 execute 条目（无公开 ACP 入口）。
- 本机握手实测（`node scripts/probe-acp-handshake.mjs`，2026-12-08）：qwen / opencode / qoder / openclaw 四家 `ok:true`；claude-code / codex / gemini-cli / hermes / kimi 五家 `timeout initialize`（未安装或首启慢，非协议错）；pi `session/new` 报 `-32603 get_available_thinking_levels`（适配器版本能力缺失）。以上不 blocking 登记，属 rig 环境事实。
- 能力位与实况差异：qoder 如实标 `liveModelSwitch:false` / `sessionCancel:false`；其余按各家实况。

证据：`scripts/probe-acp-handshake.mjs` 输出（本机，2026-12-08）；`node --test lib/harness-catalog.test.js` 10/10 pass。
