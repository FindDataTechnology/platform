# facet-tide

> **基于 [facet](https://github.com/FindDataTechnology/facet) 的 spec-driven 编码编排。**
> 把 OpenSpec change 变成经 gate 判定的、由 AI agent 真跑的波次——每个任务凭证据收口，而不是凭 agent 自称"做完了"。

**tide 之于"做" 就像 [OpenSpec](https://github.com/Fission-AI/OpenSpec) 之于"写规格"**：OpenSpec 把一个变更固化成规格，tide 拿这个 change 把它驱动到一个被真实验证过的结果。每个任务在真实的 AI harness 里跑一轮（ACP agent，如 Claude Code、豆包、千问……），再通过一道**确定性 gate**——CI 判定、验收探针、文件白名单、`openspec validate --strict`——才能报"完成"。

```
 change(spec)  ──dispatch──▶  wave  ──▶  task  ──▶  ACP agent 真跑  ──▶  gate
 (openspec)                   (台账)              (facet chat)        pass|fail|unknown
```

## 为什么

AI agent 跑完一轮会*宣称*成功。宣称不是证据。tide 让"完成"= "gate 在真实证据上判过"：

- **台账，不是临时文件**——每个波次与任务都在一份 SQLite 台账（`~/.facet/tide.db`），随时可查。
- **gate，不是一个绿勾**——只有每项机器判据都同意才 `pass`；判不出就 `unknown`，**`unknown` 永远不算过**。
- **真 harness，不是桩**——回合经 [facet](https://github.com/FindDataTechnology/facet) 跑，由它解析 harness（Claude Code / 豆包 / 千问……）、BYOK 凭证、可续接的 ACP 会话。

## 建在 facet 之上

tide 是 facet 的**同级（peer）**，不是它的分支。它把 `facet` 声明为 **peerDependency**，经其命令面（`FACET_BIN`，默认 `facet`）交互：

- 用 `facet chat --harness <h> --json` 跑一个回合，
- 用 `facet harness` 解析 harness（全局默认 / 按 pack / 按 agent），
- 共用 `~/.facet/tide.db` 台账。

所以 facet 能驱动的，tide 就能编排；而 tide 不含 facet 的任何运行时源码。

## 快速开始

```bash
npm i -g @finddatatechnology/facet-tide      # 装上 `tide` 命令
facet --version                              # tide 需要 PATH 上有 facet（它的 peer）
tide help
```

把一批 OpenSpec change 派成波次并看它收口：

```bash
tide dispatch --changes my-change --repo /path/repo --cwd /path/worktree --harness doubao
tide status            # 波次 + 任务计数 + 是否在跑
tide list              # 任务：id / change / status / gate 判定
tide show <taskId>     # 单任务 + 事件轨迹
tide ask <taskId> "跑得怎样了"   # 对同一个 worker 会话续问
```

装了 facet 的话，`facet tide …` 是同一个入口——那里不必另装。

## 命令面

| 命令 | 作用 |
|---|---|
| `tide status [--json]` | 列波次：id / fleet / status / 任务计数 / 是否在跑 |
| `tide list [--wave <id>]` | 列任务：id / change / status / gate 判定 |
| `tide show <taskId>` | 单任务 + 事件轨迹 |
| `tide events <taskId>` | 原始 `task_events` |
| `tide dispatch --changes a,b --repo <r> --cwd <w> [--harness <h>] [--runner facet\|acp]` | 把一批 change 派成波次 |
| `tide ask <taskId> "text"` | 对跑过/跑完的 worker 续问（续接其 facet chat 会话） |

读命令都支持 `--json`，供 AI/CI 消费。

## gate（信任结果前先读）

每个任务都过一道确定性 gate，判定三态：

| 判定 | 含义 | 算完成吗 |
|---|---|---|
| `pass` | 每项判据都在真实证据上同意 | **是** |
| `fail` | 有判据明确不符 | 否 |
| `unknown` | *判不出*（如 CI 未接、页面不可达） | **否——永远不当过** |

`tide show <taskId>` 会列出每项判据的状态与原因。回合结束但 gate 为 `unknown` 的任务**不是**完成——它会保持可重跑。

## 环境要求

- Node.js ≥ 22（facet CLI 运行时）。
- PATH 上有 `facet`（`npm i -g @finddatatechnology/facet`）。
- 一个可跑真回合的 ACP harness（Claude Code、豆包、千问……），由 facet 选择。

## 许可

MIT — 见 [LICENSE](LICENSE)。

---

[tide](https://github.com/FindDataTechnology/facet-tide) 属于 [寻数 FindData](https://www.finddatatech.cloud) 家族，归 **谦面（Facet）** 线——与专注 spec-driven 开发的 [OpenSpec](https://github.com/Fission-AI/OpenSpec) 并列。
