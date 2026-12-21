# harness 与模型：实测矩阵（agent 用）

这份表全部来自 2026-12-13 凌晨的实测事故（四条 worker 四连卡），并在 2026-12-14 随
「catalog 派生」机制化更新。**用法错误本身就是缺陷**：不知道这张表的人会把同一组坑
再踩一遍，所以它是断言的集合，不是建议。

## 一、`facet chat --harness` 的合法值 = catalog 里 adapter=acp 且本机装了的全部

2026-12-14 起不再是手写白名单：`server/acp-local-harnesses.js` 从
`lib/harness-catalog.json` 派生 spawn 表（用户原话：「这应该是 facet 的机制来加」）。
本机实测可用的值（`facet harness list` 同源）：

| 名 | 实质 | 模型事实 |
|---|---|---|
| `dsh` | 内建会话线，零外部二进制 | provider 默认 |
| `acp` | 别名 → catalog 的 claude-code | 同 `claude` |
| `claude` | 别名，同 claude-code | 同下 |
| `claude-code` | `claude-agent-acp` + `CLAUDE_CODE_EXECUTABLE` | fable/opus/sonnet/haiku（**worker 禁 fable**，见六） |
| `doubao` | `doubao acp serve` | 显示名，如 `DeepSeek V4.1 Flash` |
| `codex` | `codex-acp`（包装 @openai/codex） | `codex debug models` → `smart` / `deepseek-flash` / `glm-flash` |
| `qwen` | `qwen` 原生 ACP 入口 | 由 harness 自校验 |
| `gemini-cli` | `gemini` 原生 ACP 入口 | 由 harness 自校验 |
| `opencode` | `opencode` 原生 ACP 入口 | 由 harness 自校验 |
| `qoder` | `qoder` 入口 | 由 harness 自校验 |
| `hermes` | `hermes` 入口 | 由 harness 自校验 |

- 装一个新 harness 的 ACP 入口 = 它自动可用并出现在 `facet harness list`，**零代码改动**。
- 岗位级默认（`~/.facet/harness.json` 的 `rolePrefs`）与卡级 `harness:` 声明都会先过
  `KNOWN_HARNESSES` 校验；跨家族模型名（fable@doubao）在台账注册时就被拒。

## 二、两个凭证陷阱（踩过）

1. **`FACET_ACP_BIN` 不换凭证**。指向任意 ACP agent 时，facet 仍用自家 provider 链（claude-settings 优先）宣告模型——实测 qwen wrapper 会话起来后 provider 行是 `model fable`。也就是说：**wrapper 路线会让第三方 agent 拿着 facet 的凭证跑**，想「用 qwen 自己的凭证」它做不到。没有显式要求就别用 wrapper。
2. **claude 的 `--model` 会被 settings 压掉**。模型解析顺序是 `credential.model || requestedModel || ""`（`facet/cli/facet.js` `openAcpSession`）：`~/.claude/settings.json` 写 `"model": "fable"` 时，`--model deepseek-v4.1-flash` **不生效**。要用 claude 跑别的模型，走网关别名（settings 里 `ANTHROPIC_DEFAULT_*_MODEL_NAME`，如 `deepseek-flash`）或改 settings 的 `model` 字段；别指望 `--model`。

## 三、豆包可用，标准模板照抄 drive 平面

drive 平面（`~/.facet/dispatch/launcher.sh` → `tide drive`）的豆包 lane 是活的、在产的。它发起的单回合长这样：

```bash
ACP_STARTUP_TIMEOUT_MS=120000 facet chat --harness doubao --json --work <worktree> \
  --model deepseek-v4.1-flash \
  --pack <role-pack> --agent <role> --prompt "<任务>"
```

- `--model` 写短名（`deepseek-v4.1-flash`），local catalog 映射到 `person-deepseek-v4-1-flash-261017`，effort 默认 `max`。
- **启动握手需要宽窗口**：ACP initialize 的默认看门狗是 30s（`ACP_STARTUP_TIMEOUT_MS_DEFAULT`，`agent-runner/harness/acp.js:87`），8GB 机器 + 多 lane 并行时豆包 CLI 启动实测 45s+，默认值会在握手阶段就超时（报 `ACP initialize timed out after 30000ms`）。**模板里带上 `ACP_STARTUP_TIMEOUT_MS=120000`**。
- **先 1 行探活再发大活**：同会话先发 `"Reply with exactly: OK"`。回 OK = harness 活着，再发正式 prompt；不回 = 先修 harness 别烧大任务（25 分钟零输出就是这么烧掉的）。
- doubao 不支持 HTTP MCP：pack 里声明 `mcpServers` 会被跳过（日志有「跳过 pack 的 N 个 MCP」），persona/技能正文仍生效。**prompt 里不许要求它调 MCP 工具**——它手里没有，会空转。

## 四、跨 harness 续跑的两种正统方式（`--resume` 不算）

`.facet-acp-sessions.json` 是**每 adapter 各写各的**：同一 facet 会话 id 换 harness 会被发新的 agent 侧 UUID。跨 harness 的 `--resume last` 必然新开会话，且旧会话 id 可能拖住新 agent。正确做法二选一：

1. **replay**：把对话历史重放进新 harness——仅同族（同 adapter）成立。
2. **handoff**：旧 harness 先用 `memory_handoff_begin` 写交接页（summary/open_questions/next_steps/files_touched），新 harness 第一件事 `memory_handoff_list` + `memory_handoff_accept`；harness 没有 MCP 时退化为**交接文件**（写 `/tmp/<task>-handoff.md`，prompt 第一句「先读它」）。worker 死得来不及留交接时，协调岗按盘面事实代写。

## 五、「卡死没有回报」是已知缺口，先读台账再下结论

`session/prompt` 调用没有响应超时（`agent-runner/harness/acp.js:864` 不带 timeoutMs）——回合开始后到 tide 的 `--turn-deadline-ms`（doubao 20min / claude 40min）结算之前，**没有任何中间上报**。所以「25 分钟没动静」分三种，判据在台账不在感觉：

- **在思考**：`tide list` 里卡是 `running`，`tide events` 有 session/update 类事件（pulse）。
- **已死未结算**：进程 gone 但卡仍 `running` —— `tide inspect --apply` 收孤儿。
- **未死未动**：进程在、零事件 —— 到 deadline 前它不会自己好；`tide cancel` 收卡换法重派。

tide task 的 settle 证据里 `turn_timeout` / `TURN_STALLED`（后者是 `add-acp-turn-watchdog` 落地后的快失败码）指名了属于哪种。

## 六、模型红线（用户裁决，2026-12-13）

- **fable 禁止用于 worker 回合**：其他会话已把它用满。claude acp 配 `deepseek-flash`（网关别名）可以用，豆包 acp 可以用。
- 派发前自查：命令里出现的模型名不得解析到 fable；claude provider 的 settings `model` 字段是 fable 时，`--model` 覆盖不了它（见陷阱 2），换别名而不是换 flag。

## 七、豆包 CLI 账号：登录 / 登出直接用豆包自己的命令（2026-12-21）

豆包 harness 的登录态属于豆包 CLI 自己，**不在 tide / ACP harness 的配置里**——别去翻 `acp-local-harnesses.js`、`harness.json` 找登录入口。ACP 用的二进制是 `~/.local/share/doubao-native/node_modules/.bin/doubao`（catalog 的 `INSTALL_PATHS.doubao`），`doubao acp serve` 与它共用同一份登录态：

```bash
DB=~/.local/share/doubao-native/node_modules/.bin/doubao
$DB auth status        # 看登录状态；--verify 顺带验会话
$DB logout             # 退出登录（顺带停掉当前账号下运行中的任务）
$DB login --qr=png     # 出二维码：stdout 打 QR_IMAGE=<png 路径>，等豆包 App 扫码确认
$DB login --qr=full    # 另一形态：终端里直接打二维码（small 小号）
```

- `--qr=png` 出的是临时图片，登录流程结束即清理——要发给用户就先把文件复制出来。
- 已登录时 `doubao login` 不重复扫码；换账号先 `logout` 再 `login`。
- 别和 PATH 上的 `/opt/homebrew/bin/doubao`（doubao-cli，另一套 CLI）混：那套的登录命令是 `doubao headless login`，与 ACP harness 用的不是同一个。