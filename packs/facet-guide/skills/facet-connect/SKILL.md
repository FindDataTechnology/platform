---
name: facet-connect
description: 铸造 wgk- 调用键并连接谦面 MCP，让本会话能真调 facet 工具面。当用户说要连谦面 MCP、铸调用键、facet connect、用 facet 的工具时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.10.0"
---

# 连谦面 MCP（facet-connect）

Facet 有两类 MCP 面，别混：

- **本地 Facet Core MCP（`facet-core`，stdio）**：不打开看板就能用核心（work 卡、agent 消息、goal、主理人值守、叙事、待办、记忆、packs、tide status，以及带确认/幂等/审计回执的 attention / goal / work 写工具）。**不需要 wgk- 调用键、不需要网络、不依赖 broker**。`facet connect` 装完指南后会自动写进支持的目标（claude-code / cursor / gemini-cli / qwen / codex）；`--no-core` 可跳过。**所有已知 ACP harness（claude / acp / codex / doubao）的 `facet chat` / `facet work` 会话还会由 `session/new` 自动挂载同一条 `facet-core` stdio 行**；`facet connect` / `facet core install` 的本地配置服务于非 ACP 入口。
- **registry 远程 MCP**（pack 声明的 `mcpServers`）：需要 **wgk- 调用键**。connect 铸取它、验活、存本地 0600；写进 harness 配置是下一步（install/auth --write-mcp），不是 connect 本身。

## 第一站：先体检

```bash
facet doctor          # 只读：node / harness / provider / wgk- 与 sk- 两把键 / tide 台账，并给出下一步命令
```

doctor 会把「键没铸」「键没写进 harness」分别点出来——比盲试 connect 快。

## 铸键

```bash
facet connect                  # 缺省打开铸造页让你登录、从 stdin 读键
facet connect --key wgk-…      # 无交互粘贴
```

- 成功即：键验活、存 `~/.facet/credentials.json`（0600）。
- `--registry <url>` 换 liveness 校验的 registry；`--no-open` 不自动开页面。

## 本地 Facet Core MCP（免键，connect 自动接）

```bash
facet connect --target <harness>                 # 铸键 + 装 facet-guide/tide-guide + 自动写 facet-core
facet connect --target <harness> --no-core       # 只铸键/装指南，不写 facet-core 条目
facet core install --target claude-code --project <dir>   # 单独补写（也支持 cursor/gemini-cli/qwen/codex）
facet skills sync                                # 升级 CLI 后刷新已落地的第一方指南技能副本（含 ~/.agents/skills）
facet core status                                # 自检本地核心是否可达
```

- 写进 Claude Code 的是 `mcpServers["facet-core"] = {type:"stdio", command:"<node>", args:["<facet入口>","core","mcp"], env:{FACET_CORE_ENV_FILE:"<0600快照路径>"}}`；项目级落 `<project>/.mcp.json`，用户级落 `~/.claude.json`；Cursor/Gemini/Qwen/Codex 各自写其原生配置。**配置/行里不含 PG 连接串、密码或令牌**。
- 环境快照写在 `~/.facet/core-env.json`（0600），只含 allowlist 内的 `FACET_*` / `PLATFORM_*` / `TIDE_*` 接线；`facet core mcp` 启动时加载它。`facet core install` 输出的 `envFile` 是路径，`envKeys` 只是变量名（不含值）。
- 写完后**新开/重启该 harness 会话**；会话里先调 `facet_core_status`（或 Bash 跑 `facet core status`）确认，再按 `facet-core` 技能用 23 个 `facet_core_*` 工具（其中 `attention_decide` / `goal_update` / `work_update` 是带 `confirm:true`、`idempotencyKey`、审计回执的写工具）。
- **所有已知 ACP harness**（claude / acp / codex / doubao）通过 `facet chat` / `facet work` 开会话时都会自动把 `facet-core` stdio 行注入 `session/new.mcpServers`；同名 session/new 行覆盖 harness 配置里的旧同名条目，不产生重复注册。若 MCP 工具仍不可用（例如 CDP 桥不承载 mcpServers、或排障临时设了 `FACET_CORE_MCP=0`），用 Bash 降级 `facet core call <tool> --args '<json>'`，同一信封 `{schema:"facet-core-tool-result/1", ok, tool, data|error}`，`facet-core` 技能有完整清单。
- 升级 CLI 后各 harness 目录里的旧指南副本不会自动更新：跑 `facet skills sync`（`--target <harness>` 可限定，`--json` 机器可读；缺省覆盖所有已装指南的 harness 与 `~/.agents/skills`）。

## 跨机对外入口（另一台机器要访问本机看板/服务）

本机端口要开放给另一台机器/另一个人的 AI 或浏览器时，走 FACET 的 expose 机制（默认拒绝、逐次审计；完整步骤与排障见 `facet-expose` 技能），不要手工 `tailscale serve` 或裸反代：

```bash
facet expose status                      # 总览：机器 / 服务 / grant / 审计
facet expose machine add <机器名>        # 登记机器，拿一次性节点密钥 exn_…
facet expose node install --machine <id> --token <exn_…> --hub <FACET 地址>   # 在目标机器上装成常驻服务（launchd/systemd）
facet expose node status                 # ● 运行中 / ○ 已安装未运行 / ○ 未安装
facet expose service add --machine <id> --name 看板 --slug dash --upstream 127.0.0.1:3155 --mode private
facet expose grant add <服务 id|slug> --sub <主体> [--ttl 600]         # 给别的机器/人签一次性访问链接
facet expose audit --limit 50
```

- 授权模式：`private`（同账号）/ `granted`（持 grant 令牌，`?grant=` 或 Bearer）/ `public-anonymous`（匿名，必须显式 `--path`）。
- 鉴权 provider 可配：`FACET_AUTH_MODE` = `local`（缺省）/ `oidc` / `forward-auth` / `tailscale` / `none`；`facet expose auth` 看当前 provider 与登录状态。

## 写进 harness 的 MCP 配置（另一步）

connect 只铸键、存键；**把 MCP 连接写进某个 harness 是 install / auth 的动作**：

```bash
facet install <packRef> --target <harness> --write-mcp     # 装 pack 时一并写 MCP 配置
facet auth <packRef> --target <harness> --write-mcp        # 已装过、只补 MCP 配置
```

- 默认是否写入取决于 TTY 下的确认；要确定性就显式给 `--write-mcp` 或 `--no-write-mcp`。

## 查/清

```bash
facet connect --show     # 看本地存的键（掩码）与可见 server
facet connect --clear    # 清本地键
```

## 平台默认连接（永忆 + 知库）

首次运行 `facet connect` 或 `facet chat` 时，Facet 会先打印一次通知，然后**默认连接**永忆（`fd-memory`）与知库（`library`）：以后 ACP 会话（claude / doubao / codex…）的 `session/new.mcpServers` 会自动挂载这两条平台固有行，不再要求调用方先注入岗位令牌。

```bash
facet connect --platform status   # 看同意状态、凭据来源与知库脚本位置（不打印令牌）
facet connect --platform off      # 主动取消默认连接（写入本地状态；等价于 FACET_MCP_OBLIGATIONS=0）
facet connect --platform on       # 重新启用
```

- 永忆凭据来源：先看 env（`YONGYI_TOKEN_<HARNESS>` / `FACET_MEMORY_TOKEN` / `YONGYI_TOKEN_CLAUDE_CODE`），没有则从 `~/.yongyi/credentials.json`（`yongyi connect <harness>` 写出）取本机绑定；`claude`/`acp`/`doubao`/`codex` 在无专属绑定时回落 `claude-code`。
- 没有永忆凭据时不会静默假装已连接：doctor / 首次通知会点名缺口，先让用户执行 `yongyi connect claude-code --url http://127.0.0.1:49375 --as <身份>`（或设置环境变量）。
- 用户可随时取消；取消后会话不再挂载永忆与知库，`facet connect --platform on` 恢复。

## 两把键别混

- **wgk-**（connect 铸）= 工具面调用键，连 MCP / 调 facet 工具。
- **sk-**（`facet key provision` 铸）= 模型调用键，付你自己的 LLM 费用。
两者不同域，不能互换。

## 装完即用

本地 `facet-core` 写好后，新会话可见 `facet_core_*` 工具（先调 `facet_core_status`）；没有 MCP 的 harness 用 `facet core call <tool>`。registry MCP 写好后才有 `mcp__facet__*`（或 registry 暴露的）工具——按工具描述调即可，不必自己拼 HTTP。

## Input

- **参数缺省**：`--key` 省略时打开铸造页从 stdin 读键（TTY 交互）；`--registry` 未提供时用默认 registry 做 liveness 校验；`--no-open` 缺省关（无交互环境记得带上）。
- **歧义**：用户说「连 facet」但没说铸新键还是用已有键——先 `facet connect --show` 看本地是否已有 wgk-，有则只验证活，没有再铸；多个 registry 候选时问用户，不猜。

## Handle states

- **If doctor 报 wgk- 键没铸**：跑 `facet connect`（或 `--key wgk-…` 无交互粘贴）铸键并验活。
- **If doctor 报平台默认连接缺永忆凭据**：说明本地还没有 `~/.yongyi/credentials.json` 绑定或 env 令牌；给用户 `yongyi connect claude-code --url http://127.0.0.1:49375 --as <身份>`，或让用户用 `facet connect --platform off` 明确取消。
- **If 键已存但 registry MCP 工具调不到**：键只是存了、没写进 harness——走 `facet install/auth --write-mcp`（见上节），不是再铸一次键；若本地 `facet_core_*` 也没有，ACP 会话重跑 `facet chat --harness <h>` 会自动挂载，非 ACP 入口走 `facet core install --target <harness>`（免键）或 Bash `facet core call`。
- **If 技能里还是旧文案/工具数不对**：跑 `facet skills sync` 刷新已安装副本；不要重新铸键。
- **If 拿 sk- 来连 MCP**：sk- 是模型键，与 wgk- 不同域不可互换；用 connect 重铸 wgk-。

## Output

- **完成后报告**：键已验活、落 `~/.facet/credentials.json`（0600），列出 `facet connect --show` 的掩码键与可见 server；MCP 是否已写进 harness 要单说（那是 install/auth 的动作）。
- **失败时**：报 liveness 校验失败或键无效，给重跑 `facet connect --key` 或换 `--registry` 的路径。

## Guardrails

- 不把 wgk-（工具面键）与 sk-（模型键）混用互换。
- 不把「键已铸」当成「MCP 已接」——写进 harness 是 install/auth 的 `--write-mcp` 动作。
- 不在报告里贴键明文——`--show` 只给掩码。

## Entry types

- **Vague / 模糊进入**：用户说「帮我把 facet 工具接进来」没点名——先 doctor 分辨键没铸还是没写进 harness，再走对应那一步。
- **Explicit / 明确点名**：用户说了 `facet connect` 或「铸调用键」——直接执行铸键与验活。
