# Tide 多开发模式快速上手教程

> 适用版本：含 Workstream 并行编排的 FACET runtime（`facet mode` / `facet workstream` / `facet sprint` / `/sprint` 看板）。
> 目标：用 10 分钟从“选模式”走到“并行工作流/跑一批、看证据、做实验、做阶段覆盖”。Sprint 只是 `batch` 策略（如 `fast-sprint`）的批次名称，TDD/BDD/DDD/Discovery 等 Mode 可以没有 Sprint。

## 0. 先确认当前版本与可用模式

```bash
node facet/cli/facet.js mode list --repo .
node facet/cli/facet.js mode validate --strict-abilities --repo .
node facet/cli/facet.js mode explain tdd --strict --repo .      # 单模式阶段契约（素材/文档/门禁/角色）+ readiness 就绪检查
node facet/cli/facet.js mode compare --strict --repo .         # 8 模式并排对照（阶段链、自动评审门禁、素材覆盖、就绪度）
```

`mode explain` 输出 `tide-development-mode-explain/1`（`stages[]` 带每阶段匹配素材、文档、门禁与角色，`readiness.checks` 检查阶段素材覆盖、文档门禁互相对应、judge 配置/auto、verify-command、模板 pin 与能力装配）；`mode compare` 输出 `tide-development-mode-compare/1`（`allReady` 与每模式 stageFlow/门禁/文档/素材/就绪度矩阵）。`--strict` 在存在未就绪项时返回非 0。

预期：看到 8 个内置模式（`fast-sprint` / `bdd` / `spec-driven` / `ddd` / `discovery` / `tdd` / `hybrid` / `solution-design`），`ok: true`，`abilityWarnings: 0`，并显示当前 `active` 模式。

> 本地 runtime 版本：
> ```bash
> node ~/.facet/runtime/current/facet/cli/facet.js mode list --repo ~/.facet/runtime/current
> curl -s http://127.0.0.1:3155/api/health
> ```

## 1. 不知道选什么模式：让推荐器给排序

```bash
node facet/cli/facet.js mode recommend --goal "先做领域建模和限界上下文，再补行为验收" --repo .
```

常见选择：

| 你的场景 | 推荐模式 |
| --- | --- |
| 批量实时缺口、持续交付 | `fast-sprint` |
| 行为口径/验收场景优先 | `bdd` |
| 接口、协议、契约先固化 | `spec-driven` |
| 业务域复杂、边界不清 | `ddd` |
| 方向未定、先调研取证 | `discovery` |
| 逻辑复杂、回归风险高 | `tdd` |
| 一批工作跨多个方法阶段 | `hybrid` |
| 领域能力方案评审/迭代 | `solution-design` |

拿不准差异时用 `node facet/cli/facet.js mode compare --repo .` 直接看 8 个模式的阶段链、自动评审门禁、文档/素材覆盖与就绪度；`mode recommend` 现在还会附带自动评审门禁的通过/驳回/异常证据。

也可以让系统自动选：`facet mode use auto`，泵下一批会按运行中实验或推荐器决定。

## 2. 选择并激活一个模式

```bash
node facet/cli/facet.js mode use ddd --repo .
node facet/cli/facet.js mode show --id ddd --repo .
```

`mode use` 校验通过后原子写入 `~/.facet/dispatch/dev-mode`，仅作为**旧单 Sprint 泵**的默认回退模式，下一批生效；`mode use none` 清除覆盖并回退 manifest `default:true`（当前 `fast-sprint`）；已开始的 sprint 不会被改动（`modeSnapshot` 固定）。每个 mode 的流程说明与可调治理参数见 `docs/tide/modes/<id>.md` 与 `facet mode explain <id>` 的 `playbook`。需要同一仓库同时用多个 mode/领域并行时，不要反复切 active，改用下面的 Workstream。

## 2.5 并行开发：为不同 mode / 领域创建 Workstream

Workstream 是某个 Mode 的长期或按需运行实例：固定 `modeSnapshot`、仓库与 `scope`（blueprint/domain），按模式编排策略领取工作项并生成 Run。多个 Workstream 并行、共享全局 18 槽与串行落地锁，工作项通过 claim 原子领取，避免同一 story/change 被两个工作流重复规划。

```bash
# TDD 单项循环：每 Run 只含 1 个 story，最多并行 2 个 Run（没有 Sprint 概念）
node facet/cli/facet.js workstream create --id tdd-alpha --mode tdd --repo . --blueprint alpha --max-slots 2

# 另一个领域用 DDD 领域流并行（scope-stream，同时 1 个 Run）
node facet/cli/facet.js workstream create --id ddd-core --mode ddd --repo . --domain core --max-slots 6

# 批量快速迭代仍可用 fast-sprint（batch，Run 名为 Sprint）
node facet/cli/facet.js workstream create --id sprint-beta --mode fast-sprint --repo . --blueprint beta --max-items 18

node facet/cli/facet.js workstream list --repo .
node facet/cli/facet.js workstream show --id tdd-alpha
node facet/cli/facet.js workstream tick --id tdd-alpha   # 手动推进一次；supervisor 会自动 tick
node facet/cli/facet.js workstream pause --id tdd-alpha
node facet/cli/facet.js workstream resume --id tdd-alpha
node facet/cli/facet.js workstream recover --id tdd-alpha --dry-run       # 查看最近可恢复 Run 会重排哪些包
node facet/cli/facet.js workstream retry --id tdd-alpha --note "修复环境后重试"  # 把 failed/blocked/needs_attention 等包重新排队
node facet/cli/facet.js workstream remove --id tdd-alpha
```

### 2.5.1 生命周期、归属与自动恢复

```bash
# 编辑可变配置（名称/并发/每 Run 项数/优先级/标签/恢复策略；mode/repo/strategy 不可变，改它请 clone）
node facet/cli/facet.js workstream edit --id tdd-alpha --priority 5 --tags billing,core --max-slots 3 --auto-recover true --recover-attempts 3 --recover-backoff-ms 60000 --breaker-failures 4 --note "扩容"

# 克隆（沿用 mode 快照/策略/归属）与归档、删除保护
node facet/cli/facet.js workstream clone --id tdd-alpha --new-id tdd-alpha-2 --priority 2
node facet/cli/facet.js workstream archive --id tdd-alpha --reason "迁移到新工作流"
node facet/cli/facet.js workstream remove --id tdd-alpha --force   # 存在活跃 Run 时需 --force，且会清理该工作流 claims

# 自动恢复策略与熔断（tick 时先跑；连续失败达到 breaker-failures 自动 pause 并写 circuit_breaker 日志）
node facet/cli/facet.js workstream auto-recover --id tdd-alpha --dry-run
node facet/cli/facet.js workstream tick --id tdd-alpha

# 取消未落地的 Run（含 running 包时 fail-closed WORKSTREAM_RUN_ACTIVE）与查看 Run 时间线/详情
node facet/cli/facet.js workstream cancel --id tdd-alpha --run <runId> --note "需求变化"
node facet/cli/facet.js workstream run --id <runId> --workstream tdd-alpha
```

- Workstream 新字段：`priority`（-100..100，supervisor 按优先级降序→创建时间→id 调度）、`tags`（去重小写，最多 8 个，`list --tag` 过滤）、`recoveryPolicy`（`enabled/maxAttempts/backoffMs/statuses/maxConsecutiveFailures`）、`owner/team`（HTTP 创建自动取当前登录邮箱与首个用户组；非 owner/同组/管理员写操作返回 403 `WORKSTREAM_FORBIDDEN`；CLI `--owner/--team` 可指定）、`editLog/pauseLog`（各最多 20 条审计）。
- 配额：`FACET_WORKSTREAM_QUOTA` 默认 50（全局）、`FACET_WORKSTREAM_USER_QUOTA` 默认 20（每 owner），超限返回 429 `WORKSTREAM_QUOTA_EXCEEDED` / `WORKSTREAM_USER_QUOTA_EXCEEDED`。
- 自动恢复：`autoRecoverWorkstreamRuns` 只处理策略允许的状态且受尝试次数/退避约束，跳过 `failureRetryable=false`；连续失败达到阈值自动暂停（熔断），`autoRecover` 次数写 `metrics.autoRecoveryCount/lastAutoRecoveryAt`。
- 观测：`summarizeWorkstreamRun`/`summarizeWorkstream` 聚合 `usage`（`turns/durationMs/inputTokens/outputTokens/totalTokens/costUsd/costReported/usageReported`，来自每个 packet 的 `packet.usage`，运行期每回合由 sprint runner 自动累计）、`blockedGates` 计数、健康状态 `health`（idle/running/attention/paused/archived）。
- HTTP 面新增：`GET /api/tide/workstreams/run?id=<runId>[&workstream=<id>]`；`POST /api/tide/workstreams/action` 支持 `edit|update|clone|archive|cancel|auto-recover|detail` 及 `remove` 的 `force`；`create` 可传 `priority/tags/recoveryPolicy/owner/team`。

> Run 恢复：`workstream recover|retry`（HTTP `POST /api/tide/workstreams/action {"id","action":"recover","run?","packets?","note?"}`）只重新排队 `failed`/`verify_failed`/`merge_conflict`/`blocked`/`needs_attention`/`interrupted` 包，保留阶段进度、文档对象与门禁证据；存在 `running` 包时 fail-closed（`WORKSTREAM_RUN_ACTIVE`）。重排规则与 runner 的 `--force` 对齐并返回 `recovered[].retryKind`：集成阶段 `verify_failed`/`merge_conflict`（非串行阶段未完成）走 `fresh-branch`，基于固定 `baseBranch` 生成新分支与 worktree `-rN`（多次重试保持 `-r1/-r2`，不嵌套 `-r1-r2`），清空旧 commit/session/结果标记与集成/落地字段并记录 `retryHistory`；串行阶段未完成的 `verify_failed` 走 `staged-incomplete`，保持原 worktree/session 原地续跑；其余走 `resume`。每次恢复写入 `packet.recoveryLog` 与 `record.recoveryLog`（操作者/说明/原状态/原错误/重排类型/新分支），并把 Run 置回 `planned`，活跃 Workstream 的 supervisor 下一拍会按 `queued` 自动重新拉起该 Run；看板最近 Run 行显示可恢复包数并提供「重试 N 项」按钮。

> 阶段素材：8 个内置模式都带有执行手册素材；除 `fast-sprint` 的两份通用材料外，其余 7 个模式的手册按 `stages` 精确绑定阶段，阶段提示词只注入匹配的素材（如 TDD `red/green/refactor` 注入红绿重构手册、`verify/land` 注入验证交付手册；BDD `specify` 注入场景手册、其余阶段注入实现验证手册）。素材内容与 `sha256` 随模式快照冻结，可在看板模式卡片与 `/api/tide/modes` 查看。
>
> 阶段执行：内置 `tdd`/`bdd`/`ddd`/`discovery`/`spec-driven` 均使用 `method.stageExecution: "serial"`。TDD Workstream 的单项 Run 会按 `red→green→refactor→verify→land` 逐阶段发提示词、逐阶段提交并检查阶段文档门禁（red 必选测试计划 `red-docs`、land 必选变更摘要）；BDD 按 `specify→implement→verify→land`（`specify-docs` + `scenario-review` 自动 judge），DDD 领域流按 `discover→model→implement→verify→land`（`model-docs` + `domain-review` 自动 judge、land 必选变更摘要），Discovery 探索轮按 `frame→research→synthesize→decide`（`evidence-review` 自动 judge + 两份必选文档），Spec-Driven 按 `specify→design→implement→verify→land`（`spec-docs` + `spec-review` 自动 judge）。会改代码的模式均声明 `verify-command`，未配置验证命令时明确 skipped；自动 judge 可用 `facet sprint judge` 重评或用看板/`facet sprint approve` 人工覆盖。Workstream 卡片会显示活跃 Run 内每个包的当前阶段 `当前/总阶段` 与阻塞门禁，并列出最近结束 Run 的阶段完成进度与状态（`recentRuns`，最多 5 条）以及活跃/已结束 Run 计数；点「查看」可直接切到该 Run 的详情抽屉。也可用 `facet workstream show|status`、`facet sprint status --id <runId>` 或 `/sprint` 看板查看完整阶段结果与文档门禁。

看板 `/sprint` 顶部「并行工作流（Workstreams）」面板可查看全局槽位 `active/18`、各工作流活跃 Run 与最近结束 Run 的阶段进度/状态统计，并在本地同源模式创建/暂停/恢复/删除工作流，以及对最近结束 Run 的失败/受阻/待关注包一键「重试」。HTTP 面：

```bash
curl -s http://127.0.0.1:3155/api/tide/workstreams
curl -s -X POST http://127.0.0.1:3155/api/tide/workstreams/create \
  -H 'Content-Type: application/json' \
  -d '{"id":"tdd-alpha","mode":"tdd","blueprint":"alpha","maxSlots":2}'
curl -s -X POST http://127.0.0.1:3155/api/tide/workstreams/action \
  -H 'Content-Type: application/json' -d '{"id":"tdd-alpha","action":"pause"}'
curl -s -X POST http://127.0.0.1:3155/api/tide/workstreams/action \
  -H 'Content-Type: application/json' -d '{"id":"tdd-alpha","action":"recover","run":"<runId>","note":"修复后重试"}'
curl -s -X POST http://127.0.0.1:3155/api/tide/workstreams/action \
  -H 'Content-Type: application/json' -d '{"id":"tdd-alpha","action":"auto-recover","dryRun":true}'
curl -s "http://127.0.0.1:3155/api/tide/workstreams/run?id=<runId>&workstream=tdd-alpha"
```

编排策略由 mode manifest 的 `orchestration` 声明，创建 Workstream 时固定进快照：

| 策略 | 典型 Mode | Run 形态 | timebox |
| --- | --- | --- | --- |
| `batch` | `fast-sprint` | 一批 `runKind=sprint`（Sprint） | `sprint` |
| `per-item` | `tdd` / `bdd` | 单个 `runKind=item`，最多并行 `maxSlots` 个 | `none` |
| `scope-stream` | `ddd` | 领域范围连续 `runKind=stream` | `none` |
| `exploration-round` | `discovery` | 探索轮 `runKind=round` | `none` |

没有 Workstream 文件时，旧单 Sprint 泵行为保持不变；有 Workstream 时 supervisor 走多工作流调度（`supervisor` 自动为每个 Workstream 启停 runner，并在 per-item 有空位时自动补足 Run）。

## 3. 规划一批 Sprint 并查看执行

> 这一节是 `batch` 策略（如 `fast-sprint`）的 Sprint 操作；非 batch Mode 请用 `facet workstream` 或 `facet sprint plan --mode <id> --workstream-id <id>`。

```bash
# 先干跑看规划结果
node facet/cli/facet.js sprint plan --repo . --mode fast-sprint --dry-run

# 查看当前批次
node facet/cli/facet.js sprint status
node facet/cli/facet.js sprint show --id <sprintId>
```

看板：

```text
http://127.0.0.1:3155/sprint
```

看板上可查看：

- 当前批次、开发模式、方法阶段/门禁；
- **并行工作流面板**：Workstream 列表/活跃 Run/全局 18 槽状态，可本地创建/暂停/恢复/删除；
- **开发模式选择面板**：当前 active（旧单 Sprint 泵回退模式）、8 个模式卡片（就绪徽标、阶段链、门禁/自动评审数、文档/角色数、能力缺失提示、可展开的「阶段契约 · 素材/文档/门禁」）、按目标/策略推荐（`balanced|reliability|speed`）与一键切换；
- 每包阶段进度、门禁结果、文档对象校验状态；
- 能力装配（packs/skills）与缺失提示；
- 记忆绑定、A2A 投递与手工补发；
- 阶段覆盖表单；
- 实验面板（存在实验时显示）。

机器读同一份数据：

```bash
curl -s http://127.0.0.1:3155/api/tide/sprint
curl -s http://127.0.0.1:3155/api/tide/sprint?view=summary\&column=attention

# 模式目录（列表/阶段/门禁/文档/能力装配/当前 active）
curl -s 'http://127.0.0.1:3155/api/tide/modes?repo=.'
# 按目标推荐（默认带历史效果；noHistory=1 关闭）
curl -s 'http://127.0.0.1:3155/api/tide/modes/recommend?goal=先做领域建模和限界上下文&strategy=balanced&repo=.'
# 本地同源切换 active 模式（仅本地 loopback 写面；托管只读）
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/use \
  -H 'Content-Type: application/json' -d '{"id":"ddd","repo":"."}'
```

`/api/tide/modes` 返回 `schema=tide-development-modes/1`、`active`、`count`、顶层 `readiness`（ready/total/notReady）与 `modes[]`（每项含 `method.stages/gates/roles`、`documents`、`abilityBinding` 与缺失 packs/skills、`readiness` 与 `explain` 阶段契约）以及 `capabilities.use`；`GET /api/tide/modes/stats` 的每模式统计新增 `judge`（runs/approved/rejected/errors/approvalRate/errorRate/byGate/topRejectedGates），推荐结果 `history.judge` 与 reason 也会引用自动评审通过率证据；`/api/tide/modes/recommend` 返回 `tide-mode-recommendation/1` 与 `recommended/candidates`；`/api/tide/modes/use` 校验后原子写 `~/.facet/dispatch/dev-mode`，支持 `id=<modeId>|auto|none`，只影响下一次规划（当前 sprint 的 `modeSnapshot` 不变），托管部署不注册写路由（404）。

## 4. 做一次“每包阶段覆盖”

当某个工作包需要临时换阶段方法，但不想改整个模式：

1. 在 `/sprint` 点击任务卡片打开详情；
2. 找到「阶段覆盖（STAGE OVERRIDE）」；
3. 选阶段、填 `method/role/practices/exitCriteria/note`；
4. 点「保存覆盖」。

等价 CLI：

```bash
node facet/cli/facet.js sprint stage-override \
  --id <sprintId> --packet pkt-001 --stage discover \
  --method "TDD 验证驱动发现" --role worker \
  --practices "先写契约;再补实现" --note "阶段切换"
```

要点：覆盖写入 `packet.stageOverrides` 与 `stageOverrideLog`；只影响后续阶段提示词/责任投影，不绕过门禁；已 `integrated/landed` 冻结；`--clear` 可清除。

## 5. 跑一次跨 Sprint 模式对照实验

看板 `/sprint` 的「模式对照实验」面板可直接操作（仅本地同源写面）：填写实验 ID、对比模式（`bdd:1,tdd:1`）、目标、最小样本、回退模式，勾选“启动后把 active 切为 auto”后启动；实验运行中可「停止并保存结论」或「按裁决应用并停止」，停止后可「应用结论」。托管只读部署显示 CLI 提示。

HTTP 等价：

```bash
curl -s http://127.0.0.1:3155/api/tide/modes/experiments
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/experiments/start \
  -H 'Content-Type: application/json' \
  -d '{"id":"exp-bdd-tdd","modes":"bdd:1,tdd:1","goal":"对比行为验收与测试先行","minSamples":3,"fallbackMode":"fast-sprint","activate":true,"repo":"."}'
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/experiments/stop \
  -H 'Content-Type: application/json' -d '{"id":"exp-bdd-tdd","note":"manual stop"}'
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/experiments/apply \
  -H 'Content-Type: application/json' -d '{"id":"exp-bdd-tdd","repo":"."}'

# 导出实验报告 / 查看模式历史统计
curl -s 'http://127.0.0.1:3155/api/tide/modes/experiments/report?id=exp-bdd-tdd&download=1' -o experiment-report.json
curl -s http://127.0.0.1:3155/api/tide/modes/stats
```

看板实验面板提供「导出报告 JSON」按钮；「模式效果对比」面板按历史 sprint 聚合各模式的完成率、关注率、重试率、均耗、文档问题、高频失败门禁、A2A 投递与可展开的阶段明细（与 `GET /api/tide/modes/stats` 同源）。

`GET /api/tide/modes/experiments` 返回 `viewSchema=tide-mode-experiments-view/1`、`active`、`activeExperimentId`、`experiments[]`、`capabilities.write`；`start` 校验所有模式/回退模式后写 `~/.facet/dispatch/mode-experiments.json`，`activate:true` 才把 active 切为 `auto`；`stop` 保存 `result`，`autoApply:true` 且存在 `decision` 时才应用；`apply` 无 `decision` 返回 409 `MODE_EXPERIMENT_NO_DECISION`（fail-closed），运行中实验先停止再写 active。托管部署不注册写路由，`capabilities.write=false`。

CLI 等价：

```bash
# 启动实验（--activate 同时把 active 切为 auto）
node facet/cli/facet.js mode experiment start exp-bdd-tdd \
  --modes bdd:1,tdd:1 --min-samples 3 \
  --fallback-mode fast-sprint --activate --repo .

# 查看实验状态与 verdict
node facet/cli/facet.js mode experiment status --sprint-dir ~/.facet/sprint

# 让后续 sprint 按实验分流
node facet/cli/facet.js sprint plan --repo . --mode auto --dry-run
```

实验运行后：

```bash
# 导出可追溯报告
node facet/cli/facet.js mode experiment report exp-bdd-tdd \
  --out /tmp/experiment-report.json --sprint-dir ~/.facet/sprint

# 仅当 verdict 有 decision 时显式应用
node facet/cli/facet.js mode experiment apply exp-bdd-tdd --repo .
```

也可以在 `stop` 时显式应用：

```bash
node facet/cli/facet.js mode experiment stop exp-bdd-tdd --auto-apply --repo .
```

规则：默认只给建议；没有 `decision` 时 `apply`/`--auto-apply` fail-closed（`MODE_EXPERIMENT_NO_DECISION`），不会静默切换模式。

## 6. 看文档对象是否合格

模式文档默认是对象实例（`format=object`），模板版本和摘要固定在 `mode.json` 中：

```bash
# 查看自定义/内置模板
node facet/cli/facet.js object-template list --repo .

# 深度检查模板、实例与模式引用
node facet/cli/facet.js object-template validate --all --deep --repo .
```

运行后每个包的 `docs/tide/sprints/<sprintId>/<packetId>-*/instance.json` 会经过：

- 模板 pin 一致；
- blocks 结构合法；
- 无未替换占位符；
- refs 可解析；
- 状态为 `review/approved`。

不通过会进入 `verify_failed` 并阻断集成。

### 6.1 模板升级与批量迁移

模板演进通过 schema diff + 升级计划完成，已有对象实例无需手改：

```bash
# 单实例升级：不带 --out 为 dry-run 计划（输出 schemaDiff/filledFields/errors），带 --out 才写新实例
node facet/cli/facet.js object-template upgrade <instanceDir> doc-change-summary@2 --repo .
node facet/cli/facet.js object-template upgrade <instanceDir> doc-change-summary@2 --fill --out /tmp/upgraded --repo .

# 批量迁移：扫描 repo 或指定目录中的 instance.json，默认 dry-run，--write 才原地原子升级
node facet/cli/facet.js object-template migrate --repo . --to doc-change-summary@2 --from doc-change-summary@1 --fill
node facet/cli/facet.js object-template migrate --repo . --to doc-change-summary@2 --write
```

- `diffBlockSchemas` 会列出新增/删除字段、必填变化与类型变化；`upgradeInstance` 支持 `fill` 补全新增必填字段（仍需人工补实质内容并以 review/approved 结束），升级同步更新模板 pin/digest、patch 版本与 changelog/migrations 记录。
- 升级/迁移只改变实例引用的模板版本，不重写历史对象；建议先 dry-run 审阅计划，再 `--write` 批量迁移并在 `facet object-template validate --all --deep` 复核。
- 模式与运行中包也有显式升级入口：`facet mode upgrade-documents [--id <mode>] [--to <id@version>] [--write] --repo .` 按 registry `replacedBy` 升级 `mode.json` 的文档 pin；`facet sprint document-migrate --id <sprintId> --packet <pkt> [--doc <id>] [--to <id@version>] [--fill] [--write]` 在活跃包 worktree 内升级对象实例、同步 `packet.documents`/`stageOverrides` pin、刷新 `documentResults` 并记录 `documentMigrations` 审计（默认 dry-run、不可改已落地记录与 `modeSnapshot`）。历史停滞包可用 `facet sprint close-packet --id <sprintId> --packet <pkt> --note "..." [--write]` 显式关闭为 `canceled`，误命中的 `required=false` 条件文档可用 `facet sprint waive-document --id <sprintId> --packet <pkt> --doc <docId> --note "..." [--write]` 豁免为 `not_applicable`，均保留审计且不伪造回执。
- 运行态实际产出在 `#/objects` 的「运行态文档产出」与 `/sprint` 台账可见：按 mode/Workstream/Run/template 聚合 pin、自动起草、验证回执、模板漂移/弃用和处置建议；无效对象在 `remediation.fields`/`object.issues` 给出字段级 `{code,path,message}`，并可经 `GET /api/tide/document-ledger?status=&action=&sprintId=&packetId=` 或 `facet workstream documents --status/--action/--sprint/--packet` 下钻；`/sprint` 台账的过滤条件同步到 URL（`docMode/docStatus/docAction/docTemplate/docWorkstream/docSprint/docPacket`），`#/objects` 的模式/模板/Workstream/待处理条目可直接跳到对应过滤视图，对象库内也可按处置动作与模式筛选待处理文档；停滞包 pending 文档以 `recover_packet` 处置，不计入文档待处理列表，但仍可在台账按 `action=recover_packet` 下钻。

## 7. 新增一个公司自定义模式

```bash
# 从现有模式继承一个最小模式
node facet/cli/facet.js mode init acme-ability --from hybrid --name "Acme 能力建设" --repo .

# 编辑 modes/acme-ability/mode.json 后校验
node facet/cli/facet.js mode validate --id acme-ability --strict-abilities --repo .

# 切换使用
node facet/cli/facet.js mode use acme-ability --repo .
```

模式可声明 `extends`、`orchestration`（`batch|per-item|scope-stream|exploration-round`、`label`、`workUnit`、`timebox`、`maxItems`）、`planning`、`execution`、`prompt`、`materials`、`documents`、`method`（阶段/门禁/角色）和 `bindings`（memory/a2a/abilities）；详细字段见 `docs/tide/fast-sprint.md` 与 `packs/tide-guide/skills/tide-sprint/references/sprint-internals.md`。

## 8. 常见问题

| 现象 | 处理 |
| --- | --- |
| `DEV_MODE_INVALID` / `DEV_MODE_NOT_FOUND` | 修 `modes/<id>/mode.json` / 材料路径后重跑 `facet mode validate --repo .` |
| `abilityWarnings` 非 0 | 检查 `packs/*/manifest.json` 是否包含声明的 packs/skills；`--strict-abilities` 会拒绝 |
| 包卡在 `verify_failed` | 看 `gateResults`/`documentResults`，补文档对象或通过 `facet sprint approve`/`judge` 处理门禁 |
| 实验没有 `decision` | 继续收集样本；`status` 中 `verdict.kind=collecting` 或 `guardrail_breached` 时不会自动切换模式 |
| 看板实验面板无内容 | 没有实验时面板显示「新建对照实验」表单；启动后展示样本/护栏/verdict 与停止/应用按钮，托管只读部署需用 CLI |
| 需要重做某阶段 | 先用 `stage-override` 调整方法；需要回退整段用 `facet sprint reopen` |
| 想同时用 TDD 和 fast-sprint 迭代 | 不要切 active；分别创建 Workstream（如 `tdd-alpha` + `sprint-beta`），共享 18 槽并行 |
| `WORKSTREAM_EXISTS` | 更换 `--id`，或确认后加 `--force` 覆盖；用 `facet workstream list` 查看现有工作流 |
| `WORKSTREAM_QUOTA_EXCEEDED` / `WORKSTREAM_USER_QUOTA_EXCEEDED` | 清理/归档旧工作流，或调高 `FACET_WORKSTREAM_QUOTA` / `FACET_WORKSTREAM_USER_QUOTA` |
| `WORKSTREAM_FORBIDDEN` | 当前登录用户不是该工作流 owner/所属 team 且非管理员；由 owner 操作或 `clone` 出新工作流 |
| `WORKSTREAM_ACTIVE_RUNS` | Workstream 仍有活跃 Run；等结束或确认后 `remove --force` |
| `WORKSTREAM_RUN_ACTIVE` / `WORKSTREAM_RUN_ACTIVE_CANCEL` | Run 内仍有 running 包，等待结束后再恢复/取消 |
| 工作流连续失败被暂停 | 查看 `pauseLog` 的 `circuit_breaker` 记录与 `health.consecutiveFailedRuns`；修复原因后 `facet workstream resume` |
| 模板升级后仍有必填缺失 | 用 `object-template upgrade ... --fill`，按 `plan.errors` 补全实例 blocks 并将 `status` 设为 `review/approved` |
| 工作流没有自动启动 | 确认 supervisor 在 sprint 泵模式且存在 `<dispatch>/workstreams/*.json`；也可手动 `facet workstream tick --id <id>` |
| Run 失败/受阻/待关注 | 看板最近 Run 点「重试 N 项」，或 `facet workstream recover --id <id> --dry-run` 后 `facet workstream retry --id <id> --note "<原因>"`；存在运行中包返回 `WORKSTREAM_RUN_ACTIVE`，另请检查 supervisor 是否在跑、工作流是否 paused |

## 9. 相关文档

- `docs/tide/development-philosophy.md`：开发哲学、八模式矩阵与选择决策树
- `docs/tide/fast-sprint.md`：Sprint 操作与模式扩展全量说明
- `docs/development-lanes.md` / `docs/development-flows.md`：三车道、流程模板与开发模式分工
- `packs/tide-guide/skills/tide-sprint/SKILL.md`：给智能体的操作技能
