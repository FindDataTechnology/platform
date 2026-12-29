---
name: tide-sprint
description: 开发模式插件（fast-sprint / bdd / spec-driven / ddd / discovery / tdd / hybrid）：用实时缺口扫描把蓝图故事 / 活跃 change 组织成 sprint，按模式注入辅助材料、方法层（阶段/执行门禁/角色）与文档交付物（file 文件校验或 object 对象实例校验），绑定 fd-memory/能力装配/A2A，支持跨 Sprint 模式实验与阶段级覆盖，18 槽并发 worktree + 持久 ACP 会话自动集成落地，并在 /sprint 看板与只读 API 查看每包进度。当用户说快速迭代、快捷开发模式、开发模式插件、选/跑/看 sprint、看泵在跑什么、切换开发模式时使用。
allowed-tools: Bash(facet:*), Bash(tide:*), Bash(node:*), Bash(git:*)
license: MIT
metadata:
  author: finddata
  version: "1.46.0"
---
# 快捷开发模式（tide-sprint）

> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

`tide-sprint` 是开发模式插件驱动的快速迭代面：`modes/<id>/mode.json` 声明实时扫描来源、story 分组方式、并发/批量上限、执行默认值、提示词、辅助材料、固定模板文档计划与可选 `method`（阶段 `stages` / 可执行门禁 `gates` / 角色 `roles` / 记忆、能力装配（`abilities.packs/skills`）与 A2A `bindings`；`a2a.roleEndpoints` 可按阶段责任角色路由通知、`a2a.ownerEndpoints` 可按人工负责人路由通知（owner 端点优先于 role，通知 payload 带 `owner/ownership`，结果记 `routedBy=owner/owner/roleId/endpoint`；A2A 生命周期事件含 `packet_blocked`/`packet_failed`/`verify_failed`/`packet_ready`（进入 `awaiting_integration`）/`packet_integrated`（手动或自动集成成功），网络/408/429/5xx 默认重试 2 次、4xx 不重试，每次投递追加 `packet.a2aLog` 审计（含 `transportAttempts`），可用 `facet sprint notify --id <sprintId> --packet <pktId> --event <event>` 或本地 `/sprint` 看板「手工补发 A2A」（`POST /api/tide/sprint/notify`）补发；最终失败进入 `packet.a2aOutbox` 待补偿队列由 run/loop 自动补偿（`FACET_A2A_OUTBOX_MAX_ATTEMPTS` 默认 3、`FACET_A2A_OUTBOX_MAX_PER_CYCLE` 默认 5，超限标记 dead），响应支持 `tide-a2a-receipt/1` 结构化回执（写入 `a2aLog.receipt` 并计入 `modeStats.a2a.receipts`）））；`documents[].stage` 必须引用 method 声明的 stage。内置模式：`fast-sprint`（Scrum 敏捷交付）、`bdd`、`spec-driven`、`ddd`、`discovery`、`tdd`、`hybrid`（阶段级组合 Discovery→DDD→BDD→TDD→验证→DevOps）。阶段可选声明 `method` 与 `practices`，用于在同一模式内表达阶段级方法选择；未集成包可用 `facet sprint stage-override` 在运行期覆盖某阶段的 method/role/practices/exitCriteria/note（写入 `packet.stageOverrides` 与 `stageOverrideLog`，下一次阶段会话提示词/阶段责任/进度投影生效，不删除或绕过门禁，integrated/landed 冻结）；`method.stageExecution: "serial"` 可按阶段断点逐段执行（`hybrid` 已启用：每阶段独立提示词/提交/阶段门禁，记录 `stageIndex/stageResults`，阶段提示词注入已完成阶段交接（摘要/commit/文档状态）与当前阶段上次阻断上下文，中间门禁阻断时保留 worktree/session，审批后继续下一阶段；未集成包可用 `facet sprint reopen --id <id> --packet <pkt> --stage <stageId> [--by who] [--note text] [--force]` 回退到指定阶段重做（worktree 默认必须干净，旧提交与旧阶段结果存入 `stageHistory` 审计，integrated/landed 冻结）；未完成阶段的包不会被 cleanup/回收/集成）。内核共用 worktree、持久 ACP 会话、额度续跑、串行集成、自动落地与 `/sprint` 看板。它不是 backlog 波次（单 change 派发走 `tide-dispatch`），也不替代 deep 车道的目标契约与厚 change（见 `tide-flow`）。
## 何时用
- 用户要「快速迭代 / 快捷开发模式 / 开发模式插件 / 多 story 高并发实现 / 让泵自动消耗实时缺口」。
- 需要看泵当前开发模式、开发方法（阶段/门禁/角色）、story 如何分组成 sprint、注入了哪些辅助材料与文档计划、18 槽队列与自动落地状态。
- 需要在看板/HTTP 上看模式目录、按目标推荐或本地切换 active 模式：`/sprint` 顶部「开发模式选择」面板直接操作；API 为 `GET /api/tide/modes`、`GET /api/tide/modes/recommend?goal=...&strategy=balanced[&noHistory=1]`、本地同源 `POST /api/tide/modes/use`（body `{id:"ddd"|"auto"|"none", repo?}`）；切换只影响下一次规划，当前批次 `modeSnapshot` 不变。
- 需要新增/调整一个开发模式（可用 `facet mode init <id> --from <base>` 生成 extends 最小 manifest，或在 `modes/<id>/mode.json` 声明 `extends` 继承基础模式并按 id 覆盖/追加 `materials`/`documents`/`method`；再校验并切换）。
- 需要做跨 Sprint 模式对照实验：`facet mode experiment start/status/stop/apply/report`（`start --activate` 会同时把 active 模式切为 `auto` 供泵下一拍启用）；`facet mode use auto`（`recommend` 为别名）让 `sprint plan --mode auto/recommend` 命中运行中实验时按 sprintId 确定性分流并记录 `modeExperiment`，实验统计只汇总该实验的 sprint；`evaluateExperiment` 输出 `verdict`（`collecting`/`prefer`/`inconclusive`/`guardrail_breached`/`fallback`），样本达标后按 completionRate/attentionRate/retryRate 护栏判断并回退 `fallbackMode`；`stop [--auto-apply]` 保存 `result`，`apply [<id>]` 显式把裁决写回 active 模式（无裁决 `MODE_EXPERIMENT_NO_DECISION` fail-closed），`report [<id>] [--out file]` 输出 `tide-mode-experiment-report/1`；`/sprint` 看板「模式对照实验」面板可直接发起实验（填 ID/模式/目标/样本/回退模式/是否 activate）、停止并保存结论、按裁决应用；HTTP 等价 `GET /api/tide/modes/experiments`、本地同源 `POST /api/tide/modes/experiments/start|stop|apply`（start body `{id,modes:"bdd:1,tdd:1"|[...],goal?,minSamples?,fallbackMode?,guardrail?,activate?,repo?}`；stop `{id?,note?,autoApply?,repo?}`；apply `{id?,repo?}`，无 decision 409 `MODE_EXPERIMENT_NO_DECISION`）；看板实验面板提供「导出报告 JSON」按钮，等价 `GET /api/tide/modes/experiments/report?id=<exp>&download=1`（`tide-mode-experiment-report/1`，download=1 带附件名，未知实验 404）；`GET /api/tide/modes/stats` 返回 `tide-mode-stats/1`（`totalSprints` 与按模式的完成率/关注率/重试率/均耗/文档问题/高频门禁/A2A/阶段统计）；`/api/tide/sprint` 的 `modeExperiments` 与 `capabilities.modeExperiment` 展示 verdict/result/recentAssignments 与本地写面能力。
- 需要通过模式市场分发/安装/升级模式：`facet mode market publish/list/install/check/update`，支持 registry 索引、sha256、Ed25519 签名校验（`--public-key/--key-id/--require-signature`）、版本约束、模式继承依赖与对象模板依赖解析。
- 需要新增/调整公司自定义文档模板（用 `facet object-template init` 生成包 → 编辑 `blocks.schema.json`/`prompt.md` → `validate` → `publish` → 用 `show` 的 digest 固定进模式 `documents[].template`；同一对象库可被 HTTP 读面与对象实例校验共用；用户级运行态 overlay 用 `--runtime`，首次 `publish --runtime` 自动种子内置模板）。

## Input
`--mode` 缺省按当前 active 模式（未配置时默认 `fast-sprint`）推断；`--repo` 缺省当前目录；`--id` / `--packet` / `--stage` 缺省时先跑 `facet sprint status` 读取当前批次与候选包再确定。遇到多个活跃批次、多个同名模式或候选包不唯一（歧义）时，列出候选并请用户澄清/选择，不要猜。

## 一条命令
```bash
facet mode list --repo .                     # 可用模式、校验状态与 active 模式
facet mode show --id fast-sprint --repo .    # 规划策略/执行默认值/方法层(阶段/门禁/角色/绑定)/材料与文档摘要
facet mode validate [--strict-abilities] --repo .   # schema/材料路径/内容/documents(含模板 pin)/method/bindings 与能力装配校验（缺失进 abilityWarnings，strict 升级失败）
facet mode recommend --goal "做领域建模和限界上下文" --strategy reliability --repo .   # 给 AI/客户排序建议（默认附带历史完成率/重试率/耗时与 stages 阶段证据，reason 标注最低通过阶段/阻断率/均耗/高频阻断门禁与 A2A 投递健康；历史阶段与 A2A 证据只解释不改分，--no-history 关闭，--sprint-dir 指定历史目录）
facet mode stats --sprint-dir <dir>           # 按模式汇总 sprint 历史效果（sprints/完成率/重试率/耗时/文档问题/门禁失败 + stages 阶段级通过率/阻断率/平均耗时/高频阻断门禁；旧无 mode 记录归入 fast-sprint）
facet mode use fast-sprint --repo .          # 校验后写 active 模式，泵下一拍生效
curl -s 'http://127.0.0.1:3155/api/tide/modes?repo=.'                                # 模式目录 + active + 能力缺失
curl -s 'http://127.0.0.1:3155/api/tide/modes/recommend?goal=领域建模&strategy=balanced&repo=.'  # 按目标推荐
curl -s -X POST http://127.0.0.1:3155/api/tide/modes/use -H 'Content-Type: application/json' -d '{"id":"ddd","repo":"."}'  # 看板/HTTP 本地切模式（同源）
facet mode use auto --repo .                 # active 选择器：每批按运行中实验或推荐器选模式（recommend 为别名）
facet mode experiment start exp-bdd-tdd --modes bdd,tdd --min-samples 3 --fallback-mode fast-sprint --activate --repo .   # 启动实验并切 active=auto（泵下一批按 sprintId 确定性分流）
facet mode experiment status --sprint-dir <dir>   # 查看各变体分配数/样本量/隔离统计、verdict 与 recentAssignments
facet mode experiment stop [<id>] [--auto-apply]   # 停止实验并保存 verdict/result；显式 --auto-apply 才把 decision 写回 active 模式
facet mode experiment apply [<id>] [--file <activeFile>]   # 用实验裁决/已保存 result 显式应用为 active 模式（无 decision fail-closed）
facet mode experiment report [<id>] [--out file] [--sprint-dir <dir>]   # 输出 tide-mode-experiment-report/1 可追溯报告（变体/verdict/scopedSprints/分配）
facet mode market publish acme-ability --out-dir dist/modes --key private.pem --key-id acme --repo .   # 导出并发布到静态模式仓库 index.json（自动提取继承/模板依赖）
facet mode market list --registry dist/modes/index.json
facet mode market install acme-ability --registry dist/modes/index.json --public-key public.pem --key-id acme --require-signature --repo .   # 校验 sha256/签名/依赖后安装
facet mode market check [<id>] --registry <url|file> --repo .   # 检查已安装模式可升级版本
facet mode market update [<id>] --registry <url|file> --repo . --public-key public.pem --require-signature   # 升级并保留备份回滚
facet mode init acme-ability --from hybrid --name "Acme 能力建设" --repo .   # 基于现有模式脚手架自定义模式（extends 最小 manifest，继承后校验）
facet mode export acme-ability --out acme-ability.tide-mode.json --repo .   # 导出可分享模式包（mode.json + 材料，安全路径/覆盖备份）
facet mode import acme-ability.tide-mode.json --id acme-copy --repo .   # 导入模式包并校验继承与模板引用
facet object-template init doc-company-adr --title "公司架构决策记录" --repo .   # 脚手架自定义对象模板（objects/templates/<id>/<version>/）
facet object-template validate <packageDir|id@version> --repo .   # 单包/已发布版本校验；--all 模板完整性（--deep 追加实例/模式）
facet object-template publish <packageDir> --repo .               # 写入 objects/registry/index.json（发布后版本不可变）
facet object-template show doc-company-adr@1.0.0 --repo .         # 取 digest 后固定到 modes/<id>/mode.json 的 documents[].template
facet object-template list|diff <fromRef> <toRef>|replace <oldRef> <newRef> --repo .   # 版本列表/差异/旧版本弃用标记
facet object-template init doc-company-adr --title "公司架构决策记录" --runtime   # 用户级 DATA_ROOT/objects overlay（publish 首次自动种子内置模板）
facet object-template publish "$FACET_DATA_ROOT/objects/templates/doc-company-adr/1.0.0" --runtime   # 发布到运行态 overlay，/api/object-documents 立即读取
facet sprint plan --repo . --mode fast-sprint --dry-run
facet sprint plan --repo . --mode recommend --goal "先写规格和接口契约" --dry-run   # 按目标直接选模式
facet sprint loop --repo . --mode fast-sprint --capacity 18 --limit 200 --auto-land --land-remote gitee
facet sprint approve --id <sprintId> --packet pkt-001 --gate <gateId> --by <who> --note "..."   # 批准 required manual/judge 门禁（--revoke 撤销）
facet sprint stage-override --id <sprintId> --packet pkt-001 --stage discover --method "TDD 验证驱动发现" --role worker --practices "先写契约;再补实现" --note "阶段切换"   # 阶段级动态覆盖（--clear 清除）
facet sprint owner --id <sprintId> --packet pkt-001 --action claim --by alice   # 人工责任：claim/assign/takeover/release（assign 必须 --to；takeover 必须 --note 理由）
facet sprint judge --id <sprintId> --packet pkt-001 --gate <gateId> --harness doubao   # 执行 judge gate 自动评审（或 --command 外部评审器，写入 gateJudgeRuns/审批审计）
facet sprint status --id <sprintId>
```
仓库存在 `modes/fast-sprint/mode.json` 时 `facet sprint plan/loop` 默认加载 fast-sprint；`--mode <id>` 指定其他模式，`--mode none` 关闭模式注入回退旧行为；`--mode auto`（同 `recommend`）优先使用运行中的模式实验分流，否则走推荐器；`--experiments-file` 可指定实验状态文件。`facet mode use auto` 写入的 active 值由 supervisor 原样传给 `sprint loop --mode auto`，因此泵可自动运行跨 Sprint 实验或自动推荐，不需要改环境变量。常驻泵由 `scripts/tide-sprint-supervisor.mjs` 拉起 `loop`，通常不用手跑；源码树内可用 `node facet/cli/facet.js ...` 等价调用（需含开发模式改动的 CLI 版本）。

## 看进度与运行态
- 看板：`http://127.0.0.1:3155/sprint`（`#/dashboards` → Tide 快速冲刺看板）；顶部以批次 `name` 为主标题、`sprintId` 为副标题，并显示开发模式、开发方法（阶段/门禁数）、能力缺失包数、历史模式完成率与阶段效果摘要（阶段数及悬停通过/阻断/耗时）、辅助材料份数、文档计划与 Story 分组数；**「开发模式选择」面板**展示当前 active、8 个模式卡片（阶段链/门禁/文档/角色/能力缺失）与按目标推荐（策略 `balanced|reliability|speed`，前 5 候选带分数与原因），本地模式可一键切换 active（只影响下一次规划）；**「模式对照实验」面板**展示当前/最近实验目标、最小样本、回退模式、当前批次分配、verdict/原因、变体指标（完成率/关注率/重试率/均耗/样本进度/护栏）、最近分配记录与「停止并保存结论 / 按裁决应用并停止 / 应用结论 / 导出报告 JSON」按钮，并内嵌「新建对照实验」表单（ID、模式权重、目标、最小样本、回退模式、activate）；托管只读时写按钮禁用且只显示 CLI 提示；**「模式效果对比」面板**按历史 sprint 聚合展示各模式完成率/关注率/重试率/均耗/文档问题/高频失败门禁/A2A 投递及可展开的阶段明细（与 `/api/tide/modes/stats` 同源）；详情抽屉展示每个历史阶段的尝试、通过率/阻断率/失败率、平均耗时与高频阻断门禁，卡片显示每包阶段/门禁/文档进度与能力缺失红标签，详情显示阶段进度、方法门禁（含 check/detail）、文档产出（路径与 present/missing/invalid/unverified，对象文档显示 instance.json 与校验错误）、能力装配绑定（packs/skills 与 missingPacks/missingSkills 错误提示；skills-only 声明会在仓库全部 pack manifest 中解析）、记忆绑定、阶段覆盖表单（阶段选择/method/role/practices/exitCriteria/note/by 保存与清除 + `stageOverrideLog` 审计）与 A2A 上报结果。批次可用 `--name` 显式命名，否则按 `storyGroups` 自动命名；API/CLI 返回 `name` 与 `nameSource`（`explicit|auto`）。
- 只读 API：`GET /api/tide/sprint`（`?id=<sprintId>`、`?status=running,queued`、`?view=summary`）；另有 `GET /api/tide/modes`（模式目录 `tide-development-modes/1`，含阶段/门禁/文档/`abilityBinding`/`active`/`capabilities.use`）、`GET /api/tide/modes/recommend`（`tide-mode-recommendation/1`）、`GET /api/tide/modes/stats`（`tide-mode-stats/1`）、`GET /api/tide/modes/experiments`（`tide-mode-experiments-view/1`）、`GET /api/tide/modes/experiments/report?id=&download=1`（`tide-mode-experiment-report/1`）、本地同源 `POST /api/tide/modes/experiments/start|stop|apply`（模式实验读写面）与本地同源 `POST /api/tide/modes/use`（校验后原子写 `~/.facet/dispatch/dev-mode`；`auto/recommend`→`auto`，`none` 关闭；托管部署不注册写路由且 `capabilities.use=false`）；接口顶层含 `modeExperiments`（当前/最近实验 verdict/result/recentAssignments）、`modeStats`（按模式汇总的历史效果，其中每个模式的 `a2a` 从 packet.a2aLog 聚合 attempts/delivered/failed/skipped/deliveryRate/events/topFailures，`stages` 按当前 `stageResults` 与 `stageHistory[].stageResults` 聚合 attempts/passed/blocked/failed/resolved/passRate/blockRate/failRate/avgDurationSec/topGateBlocking），`selected.modePlugin` 含 `materials`、`documents`（含 `format`）与 `method`（含 bindings），packet 带 `documents`、`stageProgress`（含阶段结果投影 `marker/summary/commitSha/gateBlocking/detail`）、`responsibility`（当前/阻断阶段责任角色与职责）、`stageIndex/stageResults/stageHistory`（阶段回退审计记录）（serial 阶段执行游标与每阶段提交/门禁结果）、`gateResults`、`documentResults`（对象文档含 `object` 校验详情）、`documentProgress`（含 `invalid`）、`gateApprovals`/`gateApprovalLog`（人工/judge 裁决记录）、`gateJudgeRuns`（judge 自动评审运行记录）/`gateResults[].judge`（裁决摘要/findings/runner）、`capabilities.approve`（当前是否暴露本地审批写面）、`capabilities.ownership`（是否暴露本地人工责任写面）、`capabilities.stageOverride`（是否暴露本地阶段覆盖写面）、`capabilities.modeUse`（是否暴露本地模式切换写面）、`capabilities.modeExperiment`（是否暴露本地模式实验写面）、`ownership`/`ownershipLog`（人工负责人与认领/转交/接管/释放审计）、`abilityBinding`（packs/skills 及计划期 available/missing 检查）、`stageOverrides`/`stageOverrideLog`（阶段级覆盖与审计）、`modeExperiment`（批次级实验分配）、`memoryBinding`、`a2aNotification`（含 `routedBy(owner|role|binding|env:*)/owner/roleId/endpoint` 路由记录）；`selected` 与 `sprints[]` 均带 `name`/`nameSource`。
- 运行脉搏：`~/.facet/dispatch/sprint.heartbeat`（含 `devMode`/`capacity`/`freeMb`/`phase`/`record.cleanup`/`cleanup`）与 `sprint-runner.json`；模式优先级 `TIDE_DEV_MODE` / `TIDE_SPRINT_DEV_MODE` > `~/.facet/dispatch/dev-mode` > 默认 `fast-sprint`。
## Handle states
- **If 模式非法/材料缺失/路径越界**：`DEV_MODE_INVALID` / `DEV_MODE_NOT_FOUND` fail-closed，不派发；修 `modes/<id>` 后重跑 `facet mode validate --repo .`。
- **If 无新缺口**：`loop` 返回 `reason: "no gaps"`，不留空记录；supervisor 冷却后重扫。`failed` 会记录 `failureKind` 并分类处理：`infra`/`systemic`/`transient` 可重试类由后续规划自动重入（最多 `FACET_SPRINT_FAILED_REPLAN_RETRIES` 次，默认 2），`candidate`/未识别保持跳过；若确认要重试全部历史 `failed`（含候选失败），用 `sprint plan/loop --retry-failed` 显式释放，不绕过 `blocked/needs_attention`、重入上限或收口限制。
- **If 自定义对象模板校验/发布失败**：`facet object-template validate <packageDir|id@version> --repo .` 看 `errors`（schema/路径/缺失 prompt 等）；已发布版本不可原地修改，必须提升 `version` 后重新 `init`/编辑/`publish`；旧版本用 `replace <oldRef> <newRef>` 标记 deprecated 并更新模式 pin，重跑 `facet mode validate --repo .`。需要发布到用户级运行态 overlay 时用 `--runtime`（不能与 `--root`/`--repo` 同用；首次 publish 先从当前 release 内置 `objects/` 种子拷贝再发布；overlay 目录按 `FACET_DATA_ROOT` > `DATA_ROOT` > `PLATFORM_DATA_DIR/facet` > `./data` 的 `objects/` 解析）。
- **If 低磁盘**：`paused_low_disk` 保留 `queued`，等待回收/在跑会话收尾；`facet sprint cleanup --id <id>` 清当前批，`facet sprint cleanup --all-sprints` 全局清扫历史批次（跳过含活跃包/运行中批次）；不要手动删 sprint 记录。
- **If 系统级 ACP 故障**：`paused_systemic_acp`，supervisor 冷却后复用同 sprint；`interrupted` 包会按会话/新批次续跑。
- **If 包被门禁阻断**：状态为 `verify_failed`，看 `packet.lastError`、`gateResults` 与 `documentResults`（`documents-required`：file 文档缺失/空文件，或 object 文档 draft/占位符/schema/refs/模板 pin 校验失败；`documents-stage`：只检查绑定到该门禁 `stage` 的必选文档，缺失时把阻断归因到对应阶段（如 hybrid 的 `discover-docs`/`model-docs`/`specify-docs`/`implement-docs`/`delivery-docs`）；`result-done` 未标 DONE；自定义 `command` 失败；required manual/judge 未批准——judge gate 先看 `method.gates[].judge` 或 `--command/--harness`，用 `facet sprint judge --id <sprintId> --packet <pktId> --gate <gateId> [--command '...' | --harness doubao] [--rubric text]` 自动评审（裁决必须是严格 JSON：`approved` 或 `decision:approve|reject` + `summary/score/findings`；命令失败/超时/输出无效会 fail-closed 并写 `gateJudgeRuns`，不改审批状态）；也可用 `facet sprint approve --id <sprintId> --packet <pktId> --gate <gateId> --by <who> --note "..."` 人工批准，批准最后一个阻断门禁后自动回到 `awaiting_integration`（serial 模式中间阶段批准后回 `queued`，下一轮 `sprint run/loop` 跳过已完成阶段继续下一阶段；serial 末阶段批准后通过全量门禁并进入 `awaiting_integration`），`--revoke` 撤销；本地 `/sprint` 看板详情也直接提供 manual/judge 批准/撤销按钮、备注输入和审批记录展示，写面 `POST /api/tide/sprint/approve` 仅在本地 loopback 无登录模式注册并做同源校验，托管模式只读且 `capabilities.approve=false`；被门禁卡住的包不会被 `integrate` 合并）；修复后用 `--force --only <pkt>` 重跑。内置七种模式的文档都是 `format=object`：按提示词给出的 `docs/tide/sprints/<sprintId>/<packetId>-*` 目录补全 `instance.json` 的 `blocks` 并设 `status=review/approved`；BDD/DDD/Discovery/Spec-Driven/TDD 分别使用专用模板 `doc-bdd-scenarios` / `doc-ddd-domain-model` / `doc-discovery-brief` / `doc-spec-driven-spec` / `doc-tdd-test-plan`（摘要共享 `doc-change-summary`）；`hybrid` 同时绑定上述五个模板且全部必选，并在行为规格后设置 `method-review` judge 门禁（默认配置 `harness: "doubao"`、评审 rubric 与 `auto: true`，`sprint run/loop` 门禁评估时异步自动评审并写 `gateJudgeRuns`，拒绝/失败停在 `verify_failed`，`FACET_SPRINT_AUTO_JUDGE=0` 可关闭，也保留 `facet sprint judge` 手动重评或 `sprint approve`/看板人工批准），且声明 `stageExecution: "serial"` 逐阶段执行与阶段门禁；serial 模式被阶段门禁卡住时包停在该阶段并保留 worktree/session，阶段提示词会带已完成阶段交接与上次阻断上下文，审批后用 `sprint run/loop` 续跑下一阶段，不要手工集成未完成阶段的包；`file` 文档仍按声明路径写入且非空。
- **If 需要人工认领/转交/接管工作包**：用 `facet sprint owner --id <sprintId> --packet <pktId> --action <claim|assign|takeover|release> [--to who] [--by who] [--note text]`，或本地 `/sprint` 看板详情的人工责任按钮（`POST /api/tide/sprint/ownership`，仅本地 loopback 无登录模式注册并做同源校验，托管模式只读 `capabilities.ownership=false`）；`claim` 只能认领无主包（他人已认领返回 `OWNERSHIP_CONFLICT`），`assign` 由当前 owner 转交给 `--to`，`takeover` 接管已有 owner 必须填写 `--note` 理由且旧 owner 保留在审计 `from`，`release` 释放回无主；`integrated/landed/no_changes` 冻结；`ownership`/`ownershipLog` 随 GET API 与看板展示。
- **If 需要运行期切换某阶段方法/实践/角色**：用 `facet sprint stage-override --id <sprintId> --packet <pktId> --stage <stageId> [--method text] [--role roleId] [--practices 'a;b'] [--exit-criteria 'a;b'] [--note text] [--by who] [--clear]`，或本地 POST `/api/tide/sprint/stage-override`（同源）；`role` 必须在 method.roles 中声明，覆盖不删除/绕过门禁，下一次阶段会话生效，`integrated/landed` 冻结；需要重做整段时再配 `facet sprint reopen`。
- **If 模式市场安装/升级失败**：`MODE_BUNDLE_CHECKSUM_MISMATCH`/`MODE_SIGNATURE_*` 表示包内容或签名不可信（检查 registry sha256、公钥 `--public-key` 与 `--key-id`）；`MODE_DEPENDENCY_MISSING`/`MODE_TEMPLATE_DEPENDENCY_MISSING` 补齐 registry 中的父模式或先发布对象模板；`DEV_MODE_EXISTS` 表示目标模式已存在，升级用 `facet mode market update` 或 `--force`。
- **If 合并冲突**：自动从最新集成分支重试一次，仍冲突标 `merge_conflict` 进入需关注；后续批次按候选有界自动重入，或用 `facet sprint run --id <sprintId> --force --only <pkt>` 手工重跑。
- **If 自动落 main 失败**：集成分支保留，sprint 保持 `partially_integrated`，看 `integration.lastLandError`；未落地的 `integrated` 包会被下一批规划自动释放重做（带 `prior.landFailed` 提示），也可用 `facet sprint land --id <sprintId>` 重试。
- **If 已落地/`no_changes` 但缺口仍在**：默认给 1 次收口包（`prior.closure`，`FACET_SPRINT_CLOSURE_PASSES` 可调，0 关闭），change 补完/归档，story 补可执行证据 change 并登记 `links.changes`（禁止手改 `status: verified`）；收口包落地后仍命中则重新跳过。

## Output
向用户报告：当前模式（id/名称/材料份数/Story 分组/能力装配缺失）、批次 `name`（无显式名用自动名）与 `sprintId`、状态计数、运行中/需关注包、是否自动集成/落地、实验 verdict 与是否已显式 apply，以及下一步命令或看板链接。开发哲学/模式选择/阶段组合/实验闭环的 canonical 手册见 `docs/tide/development-philosophy.md`。

## Guardrails
- 规划只读实时蓝图/OpenSpec 缺口，不读历史 changes 台账；sprint 记录是可复现快照（含材料全文 hash），不手改记录 JSON。
- 开发模式只声明差异，不是新执行内核：队列/会话/集成/落地/看板保持共享；`method` 的阶段/门禁/角色/绑定由共享内核在 packet 完成与集成阶段执行，不引入第二套调度器；`documents` 固定模板引用并可在 FACET 做 file 存在/非空或 object 实例校验（template pin、schema、占位符、refs、review 状态），但不渲染模板。
- 不在共享主树直接跑包；每个包独立 worktree，集成只在 `sprint/<id>/integration`。
- 不回写已开始 sprint 的 `modeSnapshot`；换模式用 `facet mode use <id>` 等下一批；单包阶段调整只写 `packet.stageOverrides`（带审计），不改模式快照。
- 模式市场默认校验 sha256；签名条目必须提供匹配公钥（`--require-signature` 可强制所有条目必须已签名）；安装依赖与模板缺失 fail-closed，不静默跳过。

## Entry types
- **模糊**（「继续迭代 / 看泵在跑什么 / 帮我选个开发模式」）→ 先跑 `facet mode show --repo .` 与 `facet sprint status`，按现场状态推荐模式或批次，再请用户确认是否切换/继续。
- **点名**（「用 fast-sprint 跑 `--limit 3`」「reopen pkt-012 到 implement 阶段」）→ 直接执行对应 `facet sprint ...` 命令并报告结果。

内部判定/flag 全表与完整操作手册见 references/sprint-internals.md（agent 用）；入口自检细节见 `tide-onboard`。