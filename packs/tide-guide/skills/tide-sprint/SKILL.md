---
name: tide-sprint
description: 开发模式插件（fast-sprint / bdd / spec-driven / ddd / discovery / tdd / hybrid / solution-design）：每个模式是完整开发哲学与流程契约（编排策略 orchestration + 阶段/门禁/角色 + 文档对象 + 记忆/能力/A2A 绑定）；Workstream 固定 mode 快照绑定仓库/领域范围并生成 Run（只有 batch 的 Run 才叫 Sprint），多工作流并行共享全局 18 槽与串行落地锁；支持跨 Sprint 模式实验、阶段覆盖（含阶段文档追加/替换）、模式文档产出台账与 /sprint 看板/API。当用户说快速迭代、快捷开发模式、选/跑/看 sprint、并行多个开发模式、workstream、看泵在跑什么、切换开发模式时使用。
allowed-tools: Bash(facet:*), Bash(tide:*), Bash(node:*), Bash(git:*)
license: MIT
metadata:
  author: finddata
  version: "1.57.0"
---
# 快捷开发模式（tide-sprint）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。
`tide-sprint` 是开发哲学与并行执行面：**Mode** 是完整流程契约（`orchestration` 策略 `batch|per-item|scope-stream|exploration-round` + 阶段/门禁/角色 + 文档对象 + 记忆/能力/A2A 绑定）；**Workstream**（`tide-workstream/1`）固定一个 Mode 快照与仓库 `scope`（blueprint/domain），多个 Workstream 可并行且互不覆盖全局 active，原子 claim 工作项（`<dispatch>/claims`）、共享全局 18 槽（`<dispatch>/slots`）与串行落地锁（`<dispatch>/locks`）；**Run** 是 Workstream 的执行体（复用 `facet-sprint/1` 记录与 `/sprint` 看板），只有 `batch` 策略（如 fast-sprint）的 Run 才叫 **Sprint**；TDD/BDD 是单工作项 Run、DDD 是领域流、Discovery 是探索轮。没有 Workstream 文件时旧单 Sprint 泵不变，`facet mode use` 只是旧路径回退模式。Mode manifest（`modes/<id>/mode.json`）还声明扫描来源/分组/并发/执行默认值/提示词/材料/文档计划与可选 `method`（阶段/门禁/角色/绑定）；8 个内置模式均带辅助材料，7 个方法模式的执行手册按 `stages` 绑定阶段、提示词只注入当前阶段匹配素材；内置 `tdd`/`bdd`/`ddd`/`discovery`/`spec-driven`/`hybrid` 均启用 `stageExecution: "serial"` 阶段断点串行（每阶段独立提示词/提交/阶段文档门禁，审批后续跑）；TDD 的 red→green→refactor→verify→land 是真正逐阶段循环（red 必选测试计划 `red-docs`），BDD/DDD/Discovery/Spec-Driven 各自按阶段链推进，且 BDD `scenario-review`、DDD `domain-review`、Discovery `evidence-review`、Spec-Driven `spec-review`、Solution-Design `solution-review`、Hybrid `method-review` 为 required judge（doubao auto，可用 `sprint judge`/看板重评或人工覆盖）；会改代码的模式均声明 `verify-command`；前四者无 Sprint 概念，Spec-Driven 默认 batch。
## 何时用
- 「快速迭代 / 快捷开发模式 / 开发模式插件 / 多 story 高并发 / 让泵自动消耗实时缺口」；或同一仓库同时用不同 mode/领域并行迭代（不切 active，用 Workstream：`per-item`（tdd/bdd）每个 Run 1 项并自动补位，`scope-stream`（ddd）按领域推进，`exploration-round`（discovery）按探索轮推进）。
- 看泵当前模式/阶段门禁/材料/文档计划/18 槽队列/自动落地；在看板 `/sprint` 顶部「并行工作流（Workstreams）」面板或 `GET /api/tide/workstreams` 看 Workstream 与 `globalSlots`，在「开发模式选择」切旧路径 active（只影响下一次规划），在「模式对照实验」/「模式效果对比」做实验与统计；新增模式用 `facet mode init <id> --from <base>`（extends 最小 manifest），跨 Sprint 实验用 `facet mode experiment ...`，市场分发用 `facet mode market ...`，自定义文档模板用 `facet object-template ...`（`publish` 后用 `show` 的 digest 固定到模式 `documents[].template`）。
## Input
`--mode` 缺省用 active（未配置默认 `fast-sprint`）；`--repo` 缺省当前目录；`--id`/`--packet`/`--stage` 缺省先跑 `facet sprint status` 再定；多活跃批次/同名模式/候选不唯一属于歧义（多个候选）时列候选请用户选，不要猜。
## 一条命令
```bash
facet mode list|show --id fast-sprint|explain <id> --strict|compare [--strict]|validate [--strict-abilities] --repo .   # 目录/详情/阶段契约与就绪检查/对照/校验
facet mode recommend --goal "做领域建模和限界上下文" --strategy reliability --repo .   # AI/客户排序建议（附历史效果/阶段证据，--no-history 关闭）
facet mode use <id|auto|none> --repo .              # 旧单 Sprint 泵 active 回退模式，下一拍生效（auto=按实验/推荐）
facet workstream create --id tdd-alpha --mode tdd --repo . --blueprint alpha --max-slots 2   # 固定 mode 快照；TDD 每 Run 1 项、最多 2 个 Run（无 Sprint）
facet workstream create --id sprint-beta --mode fast-sprint --repo . --blueprint beta --max-items 18   # batch 策略的 Run 才叫 Sprint
facet workstream pause|resume|remove|recover|retry --id tdd-alpha [--run <id>] [--packets a,b] [--force] [--dry-run]   # 生命周期；recover/retry 重排失败/受阻包（集成失败切 fresh -rN 分支，串行阶段未完原地续跑，写恢复审计），supervisor 自动续跑
facet workstream edit|clone|archive --id tdd-alpha [--new-id tdd-alpha-2] [--priority 5 --tags a,b] [--auto-recover true] [--recover-attempts 2 --recover-backoff-ms 30000 --breaker-failures 5] [--reason text]   # 可变字段审计编辑/mode 不可变需 clone/归档
facet workstream cancel|auto-recover|run|documents --id tdd-alpha [--run <runId>] [--workstream tdd-alpha] [--mode fast-sprint] [--template doc-change-summary] [--dry-run] [--note "..."]   # documents 输出运行态模式文档台账（按 mode/Workstream/Run/template 聚合 pin、自动起草、verify 回执、模板漂移）
facet object-template upgrade <instanceDir> <id@version> [--fill] [--out <dir>] && facet object-template migrate --repo . --to <id@version> [--from <id@version>] [--fill] [--write]   # 取消未落地 Run/自动恢复+熔断/Run 时间线/对象实例升级计划与批量迁移（默认 dry-run）
curl -s http://127.0.0.1:3155/api/tide/workstreams && curl -s "http://127.0.0.1:3155/api/tide/workstreams/run?id=<runId>&workstream=tdd-alpha" && curl -s "http://127.0.0.1:3155/api/tide/document-ledger?workstream=tdd-alpha&mode=tdd&template=doc-change-summary"   # workstreams 含 documentLedger；Run 时间线/包门禁/文档；台账按 mode/Workstream/Run/template 聚合
curl -s -X POST http://127.0.0.1:3155/api/tide/workstreams/create -H 'Content-Type: application/json' -d '{"id":"tdd-alpha","mode":"tdd","blueprint":"alpha","maxSlots":2}'   # 本地同源写面
curl -s 'http://127.0.0.1:3155/api/tide/modes?repo=.' # 模式目录/active/能力缺失/readiness 就绪度+explain 阶段契约；推荐见 /api/tide/modes/recommend?goal=..&strategy=balanced&repo=.
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/use -H 'Content-Type: application/json' -d '{"id":"ddd","repo":"."}'
facet mode experiment start exp-bdd-tdd --modes bdd,tdd --min-samples 3 --fallback-mode fast-sprint --activate --repo .   # status|stop [--auto-apply]|apply|report [--out file]
facet mode market publish <id> --out-dir dist/modes --key private.pem --key-id acme --repo .   # bundle 内嵌引用的对象模板，install/update 一键发布到目标 repo；list|install|check|update --registry <url|file> [--public-key ... --require-signature]
facet mode init <id> --from hybrid --name "Acme 能力建设" --repo .   # extends 脚手架；另可 facet mode export|import 分享/导入模式包
facet object-template init doc-company-adr --title "公司架构决策记录" --repo . && facet object-template validate <packageDir|id@version> --repo . && facet object-template publish <packageDir> --repo . && facet object-template list|diff <fromRef> <toRef>|replace <oldRef> <newRef> --repo .   # 自定义对象模板（--runtime 用户级 overlay）/校验/不可变发布/版本管理
facet sprint plan --repo . --mode fast-sprint --dry-run   # --mode recommend --goal "..." 直接选模式
facet sprint loop --repo . --mode fast-sprint --capacity 18 --limit 200 --auto-land --land-remote gitee
facet sprint approve --id <sprintId> --packet pkt-001 --gate <gateId> --by <who> --note "..."   # --revoke 撤销
facet sprint judge --id <sprintId> --packet pkt-001 --gate <gateId> --harness doubao   # judge 自动评审（或 --command）
facet sprint stage-override --id <sprintId> --packet pkt-001 --stage discover --method "TDD 验证驱动发现" --role worker --practices "先写契约;再补实现" --add-documents '<json|@file>' --replace-documents '<json|@file>' --note "..."   # 阶段级覆盖（文档需求追加/替换，固定 template pin；--clear）
facet sprint owner --id <sprintId> --packet pkt-001 --action claim|assign|takeover|release --by alice [--to bob] [--note ...] && facet sprint reopen --id <sprintId> --packet pkt-001 --stage <stageId> [--by who] [--note text] [--force]   # 人工责任与阶段回退重做
facet mode stats --sprint-dir <dir> && facet sprint status --id <sprintId>   # 模式历史效果（含自动评审通过/驳回/异常统计）与当前批次状态
```
仓库有 `modes/fast-sprint/mode.json` 时 `facet sprint plan/loop` 默认加载 fast-sprint；`--mode <id>` 指定其他模式，`--mode none` 回退旧行为，`--mode auto`（= `recommend`）优先实验分流再推荐；`--experiments-file` 可指定实验状态文件。常驻泵由 `scripts/tide-sprint-supervisor.mjs` 拉起 `loop`；源码树内可用 `node facet/cli/facet.js ...` 等价调用。
## 看进度与运行态
- 看板 `http://127.0.0.1:3155/sprint`：顶部「并行工作流（Workstreams）」面板（槽位 `active/18`、工作流卡片含 health/priority/tags/recoveryPolicy/tokens/成本/阻塞门禁、活跃 Run 的每包阶段 `当前/总阶段` 与阻塞门禁、最近结束 Run 的阶段完成进度与状态及可恢复包「重试 N 项」按钮、编辑/克隆/归档/暂停恢复/删除/自动恢复、Run 时间线与取消、点「查看」跳转 Run 详情，底部「模式文档产出台账」按 mode/Workstream/Run/template 展示实际文档/pin/自动起草/verify/模板漂移）；「开发模式选择」面板（active、8 模式卡片、就绪徽标、阶段契约折叠（每阶段素材/文档/门禁）、阶段链/门禁/文档/角色/能力缺失、按目标推荐与本地切换）；「模式对照实验」面板（实验目标/样本/分配/verdict/变体指标/最近分配、停止并保存/按裁决应用/应用/导出报告 JSON/新建表单，托管只读禁用写按钮）；「模式效果对比」面板（历史完成率/关注率/重试率/均耗/文档问题/高频失败门禁/A2A/阶段明细）；详情抽屉含每包阶段与门禁进度、文档产出（file/object 实例校验）、能力装配、记忆绑定、阶段覆盖表单与审计、A2A 路由结果。
- 只读 API：`GET /api/tide/sprint`（`?id`/`?status`/`?view=summary`；顶层含 `workstreams`、`globalSlots`、`modeExperiments`、`modeStats`、`selected.modePlugin`、`capabilities.approve|ownership|stageOverride|modeUse|modeExperiment`、`abilityBinding`、`stageOverrides`、`ownership`/`ownershipLog`、`gateResults`/`documentResults`、`memoryBinding`、`a2aNotification`）；`GET /api/tide/workstreams`（`tide-workstreams-view/1`，含 `workstreams[]`、`globalSlots`、`landLocks`、`capabilities.write|recover`）；`GET /api/tide/document-ledger`（`tide-mode-document-ledger/1`，支持 `?workstream=&mode=&template=`）、`GET /api/tide/modes`、`GET /api/tide/modes/recommend`、`GET /api/tide/modes/stats`（`tide-mode-stats/1`）、`GET /api/tide/modes/experiments`、`GET /api/tide/modes/experiments/report?id=&download=1`；本地同源写面 `POST /api/tide/workstreams/create|action`（action 含 `pause|resume|remove|recover|archive|cancel|auto-recover|edit|update|clone`，create 支持 `priority/tags/recoveryPolicy/owner/team`，owner/team 归属校验，配额 `FACET_WORKSTREAM_QUOTA/FACET_WORKSTREAM_USER_QUOTA`）、`POST /api/tide/modes/use`、`POST /api/tide/modes/experiments/start|stop|apply`、`POST /api/tide/sprint/approve|ownership|stage-override|notify`（托管模式只读且 `capabilities=false`）；无 decision 应用实验返回 409 `MODE_EXPERIMENT_NO_DECISION`。
- 运行脉搏：`~/.facet/dispatch/sprint.heartbeat`（含 `devMode`/`capacity`/`freeMb`/`phase`/`record.cleanup`/`cleanup`，有 Workstream 时含 `workstreamMode`/`workstreams`/`runners`）与 `sprint-runner.json`（另有 `workstream-runners.json`、`<dispatch>/logs/<runId>.log`）；模式优先级 `TIDE_DEV_MODE` / `TIDE_SPRINT_DEV_MODE` > `<dispatch>/dev-mode` > `fast-sprint`。
## Handle states
- **If 工作流/模式错误:** `WORKSTREAM_NOT_FOUND` 用 `facet workstream list --repo .` 查 id；`WORKSTREAM_EXISTS` 换 id 或 `--force`；`WORKSTREAM_STRATEGY_INVALID` 检查策略枚举；`WORKSTREAM_FIELD_IMMUTABLE` 改 mode/repo/strategy 请 clone；`WORKSTREAM_ACTIVE_RUNS` 用 `remove --force` 或等 Run 结束；`WORKSTREAM_RUN_ACTIVE` 等待运行中包结束再 recover/cancel；`WORKSTREAM_FORBIDDEN` 非 owner/team/管理员；`WORKSTREAM_QUOTA_EXCEEDED`/`WORKSTREAM_USER_QUOTA_EXCEEDED` 清理旧工作流或调配额；连续失败熔断后看 `pauseLog` 并 `resume`；没有自动启动时确认 supervisor 为 `sprint` 泵且 `<dispatch>/workstreams/*.json` 存在，或手动 `facet workstream tick --id <id>`；`DEV_MODE_INVALID`/`DEV_MODE_NOT_FOUND` fail-closed，修 `modes/<id>` 后重跑 `facet mode validate`。
- **If 无新缺口/失败重试:** `loop` 返回 `reason: "no gaps"` 不留空记录，冷却后重扫；`failed` 记录 `failureKind`，`infra/systemic/transient` 自动重入（最多 `FACET_SPRINT_FAILED_REPLAN_RETRIES` 默认 2，`candidate` 保持跳过），确认重试全量用 `--retry-failed`（不绕过 `blocked/needs_attention`）。
- **If 模板校验/发布失败:** `validate` 看 `errors`；已发布版本不可原地改，升 `version` 重发；旧版本用 `object-template replace <old> <new>` 标 deprecated 并更新模式 pin；已有实例用 `object-template upgrade <instanceDir> <toRef> [--fill] [--out dir]`（无 `--out` 为 dry-run 计划，看 `schemaDiff/errors`）或 `object-template migrate --repo . --to <id@version> [--from ...] [--fill] [--write]` 批量迁移（默认 dry-run）；`--runtime` 不能与 `--root`/`--repo` 同用，overlay 按 `FACET_DATA_ROOT` > `DATA_ROOT` > `PLATFORM_DATA_DIR/facet` > `./data` 解析。
- **If 低磁盘/ACP 故障/合并冲突/落地失败:** `paused_low_disk` 保留 `queued` 等回收（`facet sprint cleanup --id <id>` 或 `--all-sprints`，不要手删记录）；`paused_systemic_acp` 冷却复用同 sprint；`merge_conflict` 自动重试一次仍冲突进入需关注，可 `--force --only <pkt>` 重跑；落地失败看 `integration.lastLandError`，保留集成分支并 `facet sprint land --id <sprintId>` 重试。
- **If 包被门禁阻断:** 看 `packet.lastError`/`gateResults`/`documentResults`（`documents-required`/`documents-stage`/`result-done`/command/required manual|judge 未批）；judge gate 先看 `method.gates[].judge` 或 `--command/--harness` 严格 JSON 裁决（失败/超时/无效 fail-closed 写 `gateJudgeRuns`）；人工用 `facet sprint approve ...` 或看板按钮（`--revoke` 撤销；serial 中间阶段批准回 `queued`，末阶段批准进 `awaiting_integration`）；内置模式文档均为 `format=object`，按提示词目录补全 `instance.json` 的 `blocks` 并设 `status=review/approved`；`hybrid` 五模板必选并设 `method-review` judge（`FACET_SPRINT_AUTO_JUDGE=0` 可关）；修复后 `--force --only <pkt>` 重跑。
- **If 人工责任/阶段覆盖/市场错误:** `facet sprint owner ...` 或看板按钮（`claim` 仅无主，`assign` 需 `--to`，`takeover` 需 `--note`，`integrated/landed/no_changes` 冻结）；阶段覆盖 `facet sprint stage-override ...` 或本地 POST（`role` 必须在 `method.roles`，`addDocuments/replaceDocuments` 必须带合法 template pin/digest 且 id 不重复，不绕门禁）；`mode compare` 的 `stageDocuments`/`documentsByStage` 给出每模式每阶段文档矩阵；市场 `MODE_BUNDLE_CHECKSUM_MISMATCH`/`MODE_SIGNATURE_*` 查 registry sha256/公钥/key-id，`MODE_DEPENDENCY_MISSING`/`MODE_TEMPLATE_DEPENDENCY_MISSING` 补父模式或先发布模板（bundle 内嵌模板会在 install/update 时自动发布并校验 digest，同版本异内容仍 `TEMPLATE_VERSION_IMMUTABLE`），`DEV_MODE_EXISTS` 用 `market update` 或 `--force`。
- **If 已落地/`no_changes` 但缺口仍在:** 默认 1 次收口包（`prior.closure`，`FACET_SPRINT_CLOSURE_PASSES` 可调，0 关闭），story 补证据 change 并登记 `links.changes`（禁止手改 `status: verified`），收口后仍命中重新跳过。
## Output
- 报告当前模式（id/名称/材料份数/Story 分组/能力缺失）、批次 `name`+`sprintId`（Workstream 则 `workstreamId`/`runKind`）、状态计数、运行中/需关注包。
- 报告自动集成/落地状态、实验 verdict 与是否已显式 apply、Workstream/全局槽位摘要，以及下一步命令或看板链接。
## Guardrails
- 规划只读实时蓝图/OpenSpec 缺口，不读历史 changes 台账；sprint 记录是可复现快照（材料全文 hash），不手改记录 JSON。
- 开发模式只声明差异，不是第二套执行内核：队列/会话/集成/落地/看板共享；`method` 阶段/门禁/角色/绑定由共享内核在 packet 完成与集成执行；`documents` 固定模板 pin 并校验 file/object 实例，但不渲染模板。
- 不在共享主树直接跑包；每包独立 worktree，集成只在 `sprint/<id>/integration`；不回写已开始 sprint/Workstream 的 `modeSnapshot`；多模式并行新建 Workstream（不靠切 active）；单包阶段调整只写 `packet.stageOverrides`（带审计）。
- 不按 Workstream 各开 18 槽：全局并发由 `<dispatch>/slots` 租约限制 18，落地走共享锁；Sprint 只是 batch 策略的 Run 名称，不是所有模式的前提。
- 模式市场默认校验 sha256，签名条目须匹配公钥（`--require-signature` 强制全部签名）；bundle 可携带引用对象模板并一键安装，未携带且目标 repo 缺失时仍 fail-closed；阶段覆盖为每阶段原子覆盖记录（再次覆盖替换该阶段旧覆盖，`--clear` 清除），追加/替换文档只影响该包该阶段的提示词与门禁文档计划。
## Entry types
- **模糊**（「继续迭代 / 看泵在跑什么 / 帮我选个开发模式」）→ 先跑 `facet mode show --repo .` 与 `facet sprint status`，按现场状态推荐模式/批次，再请用户确认。
- **点名**（「用 fast-sprint 跑 `--limit 3`」「reopen pkt-012 到 implement 阶段」）→ 直接执行对应命令并报告。
内部判定/flag 全表与完整操作手册见 references/sprint-internals.md（agent 用）；入口自检细节见 `tide-onboard`。
