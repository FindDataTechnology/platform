---
name: facet-chat
description: 在本机跑一轮千面（FACET）会话（内建 dsh 或外部 ACP agent，可带 pack 的 persona+技能+MCP，BYOK 不触达平台）。当用户说用 facet 跑一轮、facet chat、本地会话、带 pack 聊时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.14.0"
---

# 跑一轮本地会话（facet-chat）

`facet chat` 在本机起一轮会话：调内核 createSession + turn，harness 由 facet 解析，凭证用你自己的（BYOK），**不触达平台**。

## 第一站：先体检

```bash
facet doctor          # 只读：node / 已装 harness / provider / 两把键 / tide 台账，末尾点名该做的一件事
```

doctor 全 ✓ 再往下；它不写任何文件，随时可跑。

## 基本

```bash
facet chat --prompt "..."                                  # 内建 dsh 跑一轮（默认）
facet chat --harness acp --prompt "..."                    # 走外部 ACP 线
facet chat --pack <packRef> --agent <id> --prompt "..."    # 带 pack 的 persona+技能+MCP
```

- `--prompt` 单轮；缺省在 TTY 上进 REPL（`/exit` 结束）。
- `--json` 出结构化回合结果 `{ok, text, stopReason, harness, model, sessionId, pack, elapsedMs}`，分发器读这一行。
- `--resume <sid|last>` 续接同 cwd 的 ACP 会话。
- `--work <dir>` 改会话目录（默认 `~/.facet/chat/workspace`）。

## `--harness` 收运行线或已装的 catalog harness

取值域（`facet chat --help` 原样如此）：`dsh|acp|<catalog-id>`。

- `dsh` —— 内建 harness，零外部二进制，默认。
- `acp` —— 外部 ACP stdio agent（不指名具体 agent 时由本地 ACP 目录解析，没有对应配置时回落到 claude 的 ACP 入口）。
- `<catalog-id>` —— catalog 里已装 ACP 入口的 harness 名（`claude` / `doubao` / `qwen` / `codex` / `gemini-cli` …，以 `facet harness list` 与本机探测为准）。指名即走它的 ACP 入口；未安装的未知名字或非 ACP harness 实测 exit 1，并给出安装指引，不会假装起会话。

```bash
facet chat --harness acp --prompt "..."                 # 不指名 agent，走 ACP 默认入口
facet chat --harness doubao --prompt "Reply: OK"         # 指名已装 ACP harness（先 1 行探活）
```

要长期固定某个 agent，优先走 harness 配置层，然后**省略 `--harness`**（显式 `--harness` 每次覆盖配置层）：

```bash
facet harness set-default doubao     # 全局默认改成豆包
facet chat --prompt "..."            # 不带 --harness → 用解析出的 doubao
facet harness list                   # 核对三层有效值与来源
facet harness unset --default        # 还原成内建 dsh
```

- 解析序：显式 `--harness` > agent 级 > pack 级 > 全局默认 > 内建 dsh。
- `--harness acp` 与 `--harness <catalog-id>` 都走外部 ACP 线；前者是「别用内建 dsh」的通用选择，后者直接指名具体 harness。

## 易混点：两个 `--harness` 的域不同

| 命令 | `--harness` 收什么 | 含义 |
|---|---|---|
| `facet chat --harness dsh\|acp\|<catalog-id>` | 内建 / 通用 ACP 线 / 具体 catalog harness | 本机起会话用的执行 harness |
| `tide dispatch --harness doubao\|claude` | **tide 通道名（agent 名）** | 派出去的 worker 用哪个 harness |

本机跑一轮按 facet catalog 名（`doubao`/`claude`/`qwen`…）；派 tide 波次按 tide 通道名（`doubao` 会归一成 `doubao-cdp`，`claude` 归一成 `claude-acp`，映射回 facet 仍是 `doubao`/`claude`）。同名不同归属，照抄前先确认命令。

## Tide 流程模板（facet tide 同源入口）

Tide 内置开发流程走同一 CLI，`facet tide` 与独立 `tide` 等价：

```bash
facet tide flow list          # 内置开发流程模板（完整/简易/环境/快修/收口）
facet tide flow summary       # 活跃 change 的流程分布（与 /api/tide/runtime summary.flows 同口径）
facet tide flow resolve <changeId>
```

facet 只负责把命令转到同一入口，不在 facet 通用技能里重定义 Tide 流程语义；细节见 `tide-guide` 的 `tide-flow`。

开发模式入口同样由 Tide 域维护：`facet mode list|show|validate --strict-abilities|recommend|use` 查看/校验/选择 8 个内置模式（fast-sprint/bdd/spec-driven/ddd/discovery/tdd/hybrid/solution-design），`facet mode experiment start|status|report|apply` 做模式对照实验，`facet sprint plan|loop|status` 与 `/sprint` 看板跑多模式 Sprint；操作细节与阶段覆盖/对象文档见 `tide-guide` 的 `tide-sprint`，`facet-guide` 不复制模式语义。

## 前置

- 模型凭证：`facet provider --base-url <url> --api-key <key>`（BYOK），或 `facet key provision`（平台词元键）。
- 外部 ACP agent：`--harness <catalog-id>` 要求该 harness 的 ACP 入口已装；也可先 `facet harness set-default <name>` 再省略 `--harness`（走解析层）。`--harness acp` 要求本机能找到对应的 ACP 入口。

## 纪律

- 会话状态落 `~/.facet/chat`，不进代码仓。
- 带 `--pack` 时 persona+技能+MCP 会物化并注入 ACP 会话；harness 只收它支持的线形（claude 收 HTTP MCP，doubao 的 HTTP 行走本地 stdio 桥）。平台默认连接（永忆 `fd-memory` + 知库 `library`）首次会通知并自动挂载；取消：`facet connect --platform off`。

## Input

- **参数缺省**：`--prompt` 省略时在 TTY 上进 REPL；`--harness` 未提供时按解析序推断（显式 > agent 级 > pack 级 > 全局默认 > 内建 dsh）；`--work` 缺省 `~/.facet/chat/workspace`。
- **歧义**：用户没说用哪个 agent 且三层配置都空 → 用内建 dsh 并在报告里说明；多个 ACP agent 可选时问用户要点名哪个，不猜。

## Handle states

- **If doctor 报键没铸**：先走 facet-connect 铸 wgk-，或 `facet provider` / `facet key provision` 备好模型凭证，再回来跑 chat。
- **If `--harness acp` / `<catalog-id>` 起不来**（exit 1 / No session started）：`facet doctor` 与 `facet harness list` 核对是否装了对应 ACP harness、是否设了默认 agent，或改用内建 dsh 先跑通。
- **If doctor 全 ✓**：直接 `facet chat --prompt "..."` 开跑。

## Output

- **完成后报告**：回合结果摘要（stopReason / harness / model / sessionId）；带 `--json` 时把结构化结果原样交给分发器。
- **失败时**：报 doctor / harness / 凭证哪一环断了，给下一条该跑的命令（如 `facet harness set-default <name>`）。

## Entry types

- **Vague / 模糊进入**：用户说「用 facet 聊一句」「本地跑一轮」没点名——先 `facet doctor`，用解析出的默认 harness 跑 `--prompt` 单轮。
- **Explicit / 明确点名**：用户说了 `facet chat` 或带 `--pack/--harness/--resume` 的具体形态——照点名执行。
