# 用法事实总表（agent 用）

六个既有技能散落的用法事实汇总。`tide-harness-usage` 是「用哪个 harness、哪个模型、首回合怎么发」的入口；本表是它在 references 层的完整事实支撑。

## dispatch 退出码

`tide dispatch` 的退出码直接给结论，无需解读输出：

| 退出码 | 含义 |
|---|---|
| 0 | 全绿（可派发，gate 会跑） |
| 1 | 有 blocked/failed（报告点名哪张卡哪项没过） |
| 2 | `tasks.yaml` 被拒（点名 task/字段，一张卡都没派） |
| 3 | 防撞门拒绝或旧任务仍被 claim |
| 4 | codeable 全绿但环境尾巴还欠——不是失败，也不是全做完 |

## `--fleet` 并行 lane

缺省单 lane（串行，不同波次同一时刻只跑一个）。不同 lane 可并行，同一 lane 同时只跑一个波次。lane 隔离了台账与 claim，但 worktree 隔离仍然要自己管。

## `--repos` 跨仓成对

`--repos left:<路径>,right:<路径>[:分支]`。每仓一张子卡，任一仓没落地就是 blocked，永不算 done。跨仓派发必须成对，只改一边在 gate 里就是 blocked。

## `--pack` 绑定

`--pack <ref> [--agent <id>]`。绑了 pack 一定走 facet runner（不会走内建 dsh）。pack 里的 skills/MCP/persona 一起注入 worker 提示词。`tide-pack-change` 是改 pack 的唯一合法路径。

## `--dry-run` 语义

建波次 + 报计划、不派发，并把波次关掉。可以反复试，不留 open 波次。`--dry-run` 仍会真建库行——如果同一 change 已有一个 open 波次会被冲撞门拒绝（exit 3）。

## `--harness` 语义归属

同一条 `--harness` 在三个命令里不是同一个东西：

- `tide dispatch --harness <name>`：worker 通道名（`doubao|claude|doubao-cdp|doubao-acp|codex-acp`…；不传按 `resolveHarness`，未配置时内建 `dsh`）。运行线用 `--runner facet|acp`，是另一个维度。
- `tide ask --harness <name>`：harness / 通道名（不限于 `dsh|acp`；缺省取 `FACET_HARNESS` env 或配置 priority 的首个本机可用通道），经 tide 别名归一后映射为 facet catalog 名透传 `facet chat --harness`。
- `facet chat --harness dsh|acp|<catalog-id>`：`dsh` 内建会话线、`acp` 通用 ACP 线、`<catalog-id>` catalog 里已装 ACP 入口的 harness（`claude`/`doubao`/`qwen`/`codex`/`gemini-cli`…；未装的名字 exit 1 并给安装指引）。

## 三域调用键

- `wgk-`：工具面调用键（facet connect --registry 铸），doctor 缺它 → 工具面 401。
- `sk-`：模型调用键（facet key provision 铸），doctor 缺它 → 模型面 401。
- 两个域互不覆盖：缺 wgk- 补 sk- 无效，反之亦然。