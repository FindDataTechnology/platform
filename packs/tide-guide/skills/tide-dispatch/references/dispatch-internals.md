# 派发 flag 全表与容量语义（agent 用）

`SKILL.md` 只给最小命令与常用变体；这一份是完整 flag、退出码与并行度三要素。

**先分清两个入口**，flag 面不是同一个：

- `tide dispatch`——CLI 入口，只按**白名单**转发给驱动（`scripts/tide.mjs:167-181`）。不在白名单里的 flag **不报错、静默丢弃**。
- `scripts/tide-run-backlog.mjs`——驱动本体，全部 flag 的真读取点（`arg()` / `has()` 在 `:459-463`）。

## `tide dispatch` 收的 flag（会真传到驱动）

```bash
tide dispatch --changes <id>[,<id2>] --repo <仓> --cwd <worktree> \
     [--runner facet|acp] [--facet-harness dsh|acp] \
     [--harness <name>] [--model <m>] \
     [--role implementer|verifier|reviewer|steward] \
     [--pack <packRef> [--agent <id>]] \
     [--fleet <lane>] [--repos id:path[:branch],...] \
     [--limit <n>] [--max-rounds <n>] [--turn-deadline-ms <ms>] \
     [--note "..."] \
     [--dry-run] [--allow-in-flight]
```

| flag | 缺省 | 用途 |
|---|---|---|
| `--changes <ids>` | 必填 | 逗号分隔的 change id；缺了 exit 2 |
| `--repo <仓>` | 当前工作目录 | 台账绑定的仓根；`--cwd` 缺省跟随它。直跑驱动时缺省是**脚本所在的仓根**（`:470`），不是 cwd |
| `--cwd <worktree>` | `--repo` | worker 真改文件的树；不存在或不是 git 树 → exit 2 |
| `--runner facet\|acp` | `facet` | `facet` = `facet chat --harness <resolved> --json` 的回合（经 facet 的执行面：provider/pack/可续会话）；`acp` = 裸 ACP 子进程（A/B 用） |
| `--facet-harness dsh\|acp` | **未读取**（兼容 flag） | 设计意图是透传给 `facet chat --harness`；驱动侧没有读取点，传了不生效——运行线实际由 `--runner` 那一行决定 |
| `--harness <name>` | `resolveHarness` 链：explicit > agent > pack > 全局 default > **内建 dsh** | worker 用哪个 **agent**（与 `--runner` 不同义）。不传且没配置时 = 内建 dsh（`facet/cli/harness-config.mjs:68-86`），**不是 `doubao`**。合法名见 `facet harness list` |
| `--model <m>` | 按 harness 配置 | 透传给 `facet chat --model` |
| `--role <implementer\|verifier\|reviewer\|steward>` | `implementer` | 决定绑哪个岗位包（`tide-implementer` / `tide-verifier` / `tide-reviewer` / `tide-steward`，`tide-run-backlog.mjs:498-508`）；未知值 exit 2。`steward` 是合并回合，不是实施回合 |
| `--pack <ref> [--agent <id>]` | 六岗包（存在即自动绑） | worker 带 pack 的 persona+技能+MCP。**绑了 pack 一定走 facet runner**，`--runner acp` 被忽略（`:1277`） |
| `--fleet <lane>` | `tide-backlog` | 并行通道（lane）。**一个 fleet 同时只开一个 open 波次**，再开会抛错（`lib/wave-ledger.js:313-324`）；不同 fleet 可并行。缺省 = 单 lane，即老的串行行为 |
| `--repos id:path[:branch],…` | 无 | 跨仓成对派发。给 ≥2 条时每个 change 按仓扇出成子卡、共享一个 `pairId`；任一仓没落地 → `blocked(unpaired_cross_repo)`，永远不算 done |
| `--limit <n>` | `4` | 这一轮最多派几个任务（波次 capacity）。**`0` = 只建波次 + 注册卡、一张不派**——校验 `tasks.yaml` 能否解析就用它（`:1415-1418`） |
| `--max-rounds <n>` | `10` | admit→dispatch 循环的轮数上限；非法或 <1 回落 10（`:1399-1400`） |
| `--turn-deadline-ms <ms>` | `1200000`（20 分钟） | 单回合硬截止。facet runner 的同步 exec 用 `值 + 60s` 宽限（`:1238-1243`）；这是「模型卡住不返回」的止血阀 |
| `--note "..."` | 无 | 操作员约束，**原文注入 worker 提示词**；跨仓时用它指明另一仓路径 |
| `--dry-run` | 关 | 建波次 + 报计划，不派发。无岗包也只告警不拒（`:513-537`）——dry-run 不该因缺 pack 而红 |
| `--allow-in-flight` | 关 | 放行防撞门（它到底拒什么见下节） |

> 上表行内裸写的 `:NNN` 都是**驱动** `scripts/tide-run-backlog.mjs` 的行号；带文件名的才是别的文件。

## 只有驱动有、`tide dispatch` 不转发

`buildDispatchArgv` 的白名单是 `runner / facet-harness / harness / model / limit / max-rounds / turn-deadline-ms / pack / agent / fleet / repos / note / role`（`scripts/tide.mjs:174`）外加 `--dry-run`、`--allow-in-flight`、自动注入的 `--db`。下表这些**只存在于驱动侧**，表内裸 `:NNN` 均指 `scripts/tide-run-backlog.mjs`：

| flag | 缺省 | 用途 | 从 `tide dispatch` 传的后果 |
|---|---|---|---|
| `--no-role` | 关 | 故意无岗包的 A/B 对照（拿掉 scope lock 与 persona，`:510,539-541`） | **静默丢弃**，仍按 implementer 岗包跑——你以为在对 A/B，其实没对 |
| `--expect-branch <b>` | 无 | 防撞门附加条件：当前分支 ≠ `b` 也算 in-flight（`scripts/tide-repo-inflight.mjs:138`） | 静默丢弃 |
| `--auto-commit on\|off` | `on`（env `TIDE_AUTOCOMMIT`） | 关掉派发侧的交付提交；`off\|0\|false\|no` 才算关（`:1397`） | 静默丢弃 |
| `--force-redo <id>` | 无 | `done` 是事实，整 change 重派要它点名（`forceRedoIds`，`:340-352`） | **静默丢弃**——虽然 `tide requeue --help` 的文案叫你用 `dispatch --force-redo`（`scripts/tide.mjs:247`）。已知缺口：重派已 done 的卡就直跑驱动 |
| `--db <path>` | env `TIDE_DB` 或 `~/.facet/tide.db`（`:600-601`） | 台账库 | 不用你传：`tide dispatch` 恒注入自己的 `--db`，手动传也只会被覆盖 |

传一个谁都不认识的 flag（例如 `--foo`）：不报错、不提示，一路静默。**写脚本前先对这张表**，别指望驱动回你一句「不认识」。

## 退出码

| code | 含义 |
|---|---|
| 0 | 全部任务走到 done |
| 1 | 有任务 blocked/failed——报告会点名是谁 |
| 2 | 用法错，什么都没派：缺 `--changes`、未知 `--role`、真派但盘上没有岗包、`--cwd` 不存在或不是 git 树、`--repos` 解析失败 |
| 3 | 防撞门拒绝（`REPO_IN_FLIGHT` / `REPO_IN_FLIGHT_UNKNOWN`）或旧任务仍有 active claim——没派出去（单卡恢复：`tide requeue <taskId>`） |
| 4 | codeable 全绿，但环境门尾巴还欠（`env_gated_pending`）——不是失败，也绝不是「全做完」 |

## 防撞门到底拒什么（`--allow-in-flight` 放行的是这个）

- **in-flight 是合取，不是「刚有提交」**：近期提交（<120 分钟）**且**有未提交文件，或脏文件数 > 10。只有一个刚打的提案提交的干净新树**不该拒**，也不需要 `--allow-in-flight`（`scripts/tide-repo-inflight.mjs:15-20`）。
- 第三种态是**判不了**：`git status` 报的改动内容与 upstream 完全一致（陈旧 checkout 幻影）→ `REPO_IN_FLIGHT_UNKNOWN`，照样拒绝，**不静默放绿**（`:168-175`）。
- `--allow-in-flight` 同时放行这两类拒绝；给 `--expect-branch` 时分支不符也进同一道拒绝理由。
- 跨仓运行时每个声明仓都被查一遍，不是只看主仓（`tide-run-backlog.mjs:1146-1156`）。

## 并行度三要素对齐（改之前先读）

并行度由三个数共同决定，必须同时改、保持一致（`scripts/verify-fleet-capacity-alignment.mjs` 会在不一致时红）：

| 数 | 位置 | 默认 | env 覆盖 |
|---|---|---|---|
| `--limit` 默认值 | 驱动里两处字面量：`createWave` 的 capacity（`:666`）+ 每轮切片（`:1398`） | 4 | —（flag 本身） |
| `maxChildrenPerSession` | session budget（`sessionBudgetLimits()`） | 4 | `TIDE_SESSION_MAX_CHILDREN` |
| `maxLive`（并行 lane 上限） | session budget | 7 | `TIDE_SESSION_MAX_LIVE` |

- 要调并行度：改 flag 默认 + 改 env + 改部署配置三处一起；只改一处 = 你以为的扇出和实际扇出不同。
- 本机（8GB Mac）实测：doubao lane 并发 ≤3-4 条；更多会让部分会话完全空转（`opening_only_no_deliverable` 且无 trajectory）。claude harness 更稳。

## 派发器的其它事实

- 环境依赖型任务（真机 / CI 结论 / 独立仓）会被分类剥离出验收标准，并在 prompt 里标 BLOCKED——worker 不该假勾，你也不该期待它做完这些。
- 派发失败可原样重派：驱动不会在半路留毒任务行（旧 `bl-<change>` 行会被回收；有 active claim 时拒绝，exit 3）。
- `tide dispatch` 委托 `scripts/tide-run-backlog.mjs`，同一个 `--db`；`tide budget status` 看 session 预算与拒绝记录。
- 本机跑 `scripts/tide.test.mjs` 这类碰台账的测试：node v20 载 `better-sqlite3` 会 SIGSEGV（表现为子进程 `status: null` / 5 条莫名红），换 node 22 且设 `PLATFORM_DATA_DIR` 即绿——先排环境，再怀疑产品。

## 派发操作手册（正文骨架的完整版；SKILL.md 行预算收缩后迁入）

### 派前确认四件
1. **隔离 worktree**：`--cwd` 指到独立 worktree。别在共享主树派——多会话并发写同仓会互相踩。
2. **change 存在且可编码**：`openspec/changes/<id>/` 里有 proposal/tasks；环境依赖型任务会被剥离并标 BLOCKED。
3. **harness 有凭证**：`facet doctor` 一次看完 node / harness / provider / 两把键；`facet harness list` 看 worker 用谁。
4. **零 worker / 无角色包也有退路**：没有可用 ACP worker → 先 `--dry-run` 验计划，真要跑用内建 `--harness dsh`；默认角色包不存在 → 给 `--pack <role-pack>`，或显式 `--no-role`（丢失实施岗约束，只用于 A/B，**不等于默认**）。

### 按计划分卡（tasks.yaml）
有 `tasks.yaml` 时派发器按任务分卡：一张卡 = 一条 task（`bl-<change>--<任务id>`），kind/role/acceptance/`needs` 全取计划；`needs` 里有卡没 done 的不会被 offer（悬空 id fail-loud 写事件，不静默等待）。计划校验不过（id 重、环、未知 kind、acceptance 空）整轮拒派 exit 2。无 `tasks.yaml` 退回整 change 单卡（标 legacy），交付判据仍是 tasks.md 的 `- [x]`。

### 常用变体
- **并行 lane**：`--fleet <lane>`；缺省单 lane。不同 lane 可并行，同一 lane 同时只跑一个波次。
- **跨仓成对**：`--repos left:<路径>,right:<路径>[:分支]`；每仓一张子卡，任一仓没落地就是 blocked。
- **换 worker**：`--harness doubao|claude`（不传按 resolveHarness，未配置时内建 `dsh`）；`--runner facet|acp` 选运行线；`--facet-harness` 是兼容位、不生效。
- **带 pack**：`--pack <ref> [--agent <id>]`；绑了 pack 一定走 facet runner。
- **操作员约束**：`--note "..."` 原文注入 worker 提示词。

### 何时别用 tide
tide 是**波次**机制：单 change 顺手改（一两个文件）、单轮问答、临时试 pack —— 直接 `facet chat`。要的是「留台账、过 gate、可合并的交付」才值得 `tide dispatch`。

### 失败了怎么办
- `REPO_IN_FLIGHT`（exit 3）：目标树有别人的在途改动——换 worktree，确认是自己的树才加 `--allow-in-flight`。
- 派发失败可原样重派：驱动不留毒任务行，旧 `bl-<change>` 行会被回收。
- 想确认派没派：`tide status --all` 看新波次，再 `tide list --wave <id>`。
- **调豆包不要传 `--expect-json`**（豆包 CLI 原生 flag，facet 不认；facet 的对应物是 `--json`）。
