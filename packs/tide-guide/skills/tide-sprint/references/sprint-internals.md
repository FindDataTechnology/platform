# Tide fast-sprint internals（agent 用）

本文是 `tide-sprint` 的 agent 侧完整手册：命令/flag 全表、开发模式插件 schema、状态机、运行态文件、只读 API 与故障排查。

## 1. 定位与边界

- `tide-sprint` 属于**开发模式插件**（schema `tide-development-mode/1`），共用一套 sprint 内核（worktree / 持久 ACP 会话 / 18 槽 / 额度续跑 / 串行集成 / 自动落地 / 看板）。
- `tide-dispatch` 是「OpenSpec change → backlog 波次」；`tide-sprint` 是「实时缺口扫描 → sprint 工作包」。两者不是同一套队列：fast-sprint 不读历史 `changes` / `task_ledger`，只读 `lib/goal-loop-scanner.js` 的实时扫描。
- deep 车道的目标契约、蓝图、厚 change 仍走 `tide-goal` / `tide-flow`；fast-sprint 是执行开发模式的加速面，不替代产品方向治理。

## 2. 命令与 flag

> 已装 `facet` CLI 含本改动时可直接用 `facet ...`；在源码树（如 `paas-tide` worktree）内用 `node facet/cli/facet.js ...` 等价调用。`facet mode use` 写的 active 文件与 supervisor 读的是同一路径（`~/.facet/dispatch/dev-mode`，`TIDE_DISPATCH_DIR` 可改）。

```bash
# 开发模式插件
facet mode list --repo . [--dir <modesDir>] [--file <activeFile>]
facet mode show --id <modeId> --repo . [--dir <modesDir>] [--file <activeFile>]
facet mode validate [--id <modeId>] [--strict-abilities] --repo . [--dir <modesDir>] [--file <activeFile>]
facet mode stats [--sprint-dir <sprintDir>]
facet mode use <modeId|none> --repo . [--dir <modesDir>] [--file <activeFile>]
facet mode init <modeId> [--from <baseId>] [--name <name>] [--description <desc>] [--version <ver>] [--repo .] [--dir <modesDir>] [--force]
facet mode export <modeId> [--out <bundle.json>] [--repo .] [--dir <modesDir>]
facet mode import <bundle.json> [--id <newId>] [--force] [--repo .] [--dir <modesDir>]
facet mode recommend [--goal "<goal>"] [--strategy balanced|reliability|speed] [--repo .] [--dir <modesDir>] [--sprint-dir <sprintDir>] [--no-history]

# 自定义对象模板作者面（同一 objects 对象库，供模式 documents[].template 固定引用）
facet object-template init <templateId> [--version 1.0.0] [--kind <kind>] [--object-type document] [--title <title>] [--description <desc>] [--repo .] [--root <objectsDir>] [--runtime] [--force]
facet object-template validate [<packageDir> | <id@version> | --all] [--repo .] [--root <objectsDir>] [--runtime] [--deep]
facet object-template publish <packageDir> [--repo .] [--root <objectsDir>] [--runtime]
facet object-template list [--repo .] [--root <objectsDir>] [--runtime]
facet object-template show <id[@version|@latest]> [--repo .] [--root <objectsDir>] [--runtime]
facet object-template diff <fromRef> <toRef> [--repo .] [--root <objectsDir>] [--runtime]
facet object-template replace <oldRef> <newRef> [--repo .] [--root <objectsDir>] [--runtime]

# Sprint 生命周期
facet sprint plan --repo . [--mode <modeId|recommend|auto|none>] [--goal "<goal>"] [--sprint-dir <sprintDir>] [--no-history] [--limit <1..200>] [--capacity <1..18>]
  [--blueprint <name>] [--domain <name>] [--include-changes] [--include-planned] [--retry-failed]
  [--id <sprintId>] [--name <label>] [--dir <sprintDir>] [--out <file>] [--dry-run]
facet sprint list  [--dir <sprintDir>]
facet sprint show  --id <sprintId> [--dir <sprintDir>]
facet sprint run   --id <sprintId> [--mode <modeId|none>] [--capacity <1..18>]
  [--harness <doubao-acp|...>] [--only pkt-001,pkt-002] [--force]
  [--auto-integrate|--no-auto-integrate] [--auto-land|--no-auto-land] [--land-remote <remote>]
  [--verify-command <cmd>] [--timeout-ms <ms>] [--dir <sprintDir>] [--dry-run]
facet sprint loop  [--repo .] [--mode <modeId|none>] [--limit <1..200>] [--capacity <1..18>]
  [--harness <doubao-acp|...>] [--id <sprintId>] [--name <label>] [--include-changes] [--include-planned] [--retry-failed]
  [--no-auto-integrate] [--no-auto-land] [--land-remote <remote>] [--verify-command <cmd>]
  [--timeout-ms <ms>] [--dir <sprintDir>]
facet sprint status --id <sprintId> [--dir <sprintDir>]
facet sprint recover --id <sprintId> [--dir <sprintDir>]
facet sprint cleanup --id <sprintId> [--dir <sprintDir>]
facet sprint approve --id <sprintId> --packet <pktId> --gate <gateId> [--by <who>] [--note <text>] [--revoke] [--dir <sprintDir>]
facet sprint owner --id <sprintId> --packet <pktId> --action <claim|assign|takeover|release> [--to <who>] [--by <who>] [--note <text>] [--dir <sprintDir>]
facet sprint judge --id <sprintId> --packet <pktId> --gate <gateId> [--command '<cmd>' | --harness <name>] [--rubric <text>] [--timeout-ms <ms>] [--dir <sprintDir>]
facet sprint integrate --id <sprintId> [--verify-command <cmd>] [--only ...] [--dir <sprintDir>]
facet sprint land --id <sprintId> [--remote gitee] [--verify-command <cmd>] [--dir <sprintDir>]
```

- `facet mode use <id>` 先 `loadDevModeSnapshot` 校验，再原子写入 active 模式文件（默认 `~/.facet/dispatch/dev-mode`；`TIDE_DISPATCH_DIR` 可改目录，`--file` 可覆盖）。`none` 写入关闭模式注入。
- active 模式来源优先级：`TIDE_DEV_MODE` / `TIDE_SPRINT_DEV_MODE` 环境变量 > `~/.facet/dispatch/dev-mode` > 默认 `fast-sprint`。
- `plan/loop` 在仓库存在 `modes/fast-sprint/mode.json` 时默认 `fast-sprint`；`--mode <id>` 指定其它模式；`--mode recommend`/`--mode auto` 调用 `mode recommend --goal` 并选用最匹配模式，输出 `modeRecommendation`（默认读取 `--sprint-dir` 或 `--dir` 对应的历史 sprint 记录做效果加权，`--no-history` 关闭）；`--mode none` 关闭模式注入回退旧行为。
- 内置模式：`fast-sprint`（Scrum）、`bdd`、`spec-driven`、`ddd`、`discovery`、`tdd`、`hybrid`（阶段级组合 Discovery→DDD→BDD→TDD→验证→DevOps，含 `method-review` judge 门禁）；`method.stageExecution` 可选 `single`（默认）/`serial`（`hybrid` 已启用）：`serial` 时 `runOnePacket` 按 `method.stages` 逐阶段执行，每阶段独立提示词、独立提交 worktree、仅评估当前阶段门禁，并维护 `packet.stageIndex`、`packet.stageResults` 与 `packet.stageHistory`（`facet sprint reopen --id ... --packet <pkt> --stage <stageId> [--by who] [--note text] [--force]` 可显式回退未集成包：备份旧 HEAD 到 `refs/facet/reopen/...`，`reset --hard` 到该阶段前提交，旧阶段结果快照入 `stageHistory`，清空该阶段及后续 gateResults/gateApprovals/documentResults 并重新 queued；默认 worktree 必须干净，integrated/landed 拒绝；下一阶段提示词会注入回退原因）；下一阶段提示词会注入已完成阶段交接（阶段摘要、commit、文档校验状态、阻断门禁）与当前阶段上次阻断上下文；`deriveStageProgress` 投影 `marker/summary/commitSha/gateBlocking/detail` 供 API/看板读取；中间阶段被阻断时包保持 `verify_failed` 并保留 worktree/session，`sprint approve` 通过中间门禁后状态回到 `queued`，下一轮 `sprint run/loop` 预检已完成阶段并跳过重复模型调用直接进入下一阶段；未完成阶段的 serial 包不参与 `cleanup`/磁盘回收/`integrate`/loop 后置集成，末阶段通过全量门禁才进入 `awaiting_integration`（末阶段门禁批准会把 `stageIndex` 推进到 `stages.length`）。阶段可选 `method`/`practices`/`role` 字段表达阶段级方法与责任角色，`role` 必须引用 `method.roles[].id`，会注入该阶段提示词并在 `stageProgress`/看板展示；推荐按目标关键词与 live gap 来源排序，并可在有历史 sprint 记录时叠加效果分（`finished>=3` 才生效，按完成率映射到 `[-2,2]`，候选带 `keywordScore`/`historyScore`/`history`，顶层带 `historySummary`），选择权仍在调用者。
- `run/loop` 未显式传的 `harness/autoIntegrate/autoLand/landRemote/timeoutMs` 继承模式 `execution` 默认值；显式 flag 覆盖模式默认值。
- `--auto-integrate` / `--auto-land` 与各自的 `--no-*` 成对；`loop` 默认自动集成，`--auto-land` 需显式（或模式默认）。

## 3. 开发模式插件（`modes/<id>/mode.json`）

目录布局：

```
modes/<id>/
├── mode.json
└── materials/...            # 辅助材料（正文 file 相对模式目录或内联 text）
```

manifest 关键字段（完整校验在 `lib/development-modes.js`）：

- `schema`: 必须为 `tide-development-mode/1`；`id` 与目录名一致；`name` / `version` 必填。
- `extends`: 可选基础模式 id（同 `modes/` 目录内），支持多级继承（最大深度 8、禁止自继承/环、缺基础 fail-closed）。继承规则：`planning`/`execution`/`prompt` 与对象字段递归合并；`materials` 按 id 覆盖或追加；`documents` 按 id 部分覆盖（`template` 字段合并）或追加，再走正常模板 pin 校验；`method` 顶层字段覆盖，`stages`/`gates`/`roles` 按 id 深合并（未写字段继承基础）、新 id 追加，`bindings` 递归合并。快照带 `extends` 与 `lineage`（如 `hybrid → acme-ability`），进入 `modePlugin`/`/api/tide/sprint` 与 `/sprint` 看板，并影响 prompt 与 digest；`facet mode init` 写入最小 extends manifest 并立即校验（已存在需 `--force`）。
- `planning.sources`: `["blueprints", "changes"]` 选择实时扫描来源。
- `planning.selection`: `round-robin`（按 `groupBy` 轮转避免同蓝图挤占）或 `priority`。
- `planning.groupBy`: `blueprint` / `change` / `story` / `source`（决定 story/change 如何组织进 sprint；写入 `sprint.storyGroups` 与 `packet.group`）。
- `planning.capacity` / `planning.limit`: 模式默认并发与单批上限（capacity 1..18，limit 1..200）。
- `execution`: `harness`、`autoIntegrate`、`autoLand`、`landRemote`、`timeoutMs`。
- `prompt`: 角色、约束、结果标记（如 `SPRINT_RESULT`）。
- `materials`: `[{id,title,file?|text?}]`；单份 ≤20k 字符、总计 ≤40k；`file` 必须在模式目录内，禁止路径穿越；缺失文件/非法 schema 均 fail-closed（`DEV_MODE_INVALID` / `DEV_MODE_NOT_FOUND`）。
- `documents`: 可选 `[{id,title?,stage,required,when?,path?,format?:"file"|"object",template:{id,version,digest}}]`；`path` 为相对路径（可用 `{sprintId}`/`{packetId}`/`{changeId}` 占位符，禁止绝对路径/`..`）；`format` 默认 `file`，`object` 必须声明 `path` 且交付物为 `<path>/instance.json`；`template.version` 必须精确 semver，`digest` 必须 `sha256:<64 lowercase hex>`；不接受 `@latest`、重复 id、非法 stage；`objects/registry/index.json` 存在时校验每个 pin 的 id/version/digest/弃用状态（`object` 缺 registry fail-closed）；FACET 不渲染模板，file 文档校验存在非空，object 文档由 `lib/development-doc-objects.js` 走 object-template 校验。
- `method`: 可选 `{id,name,description?,stageExecution?:"single"|"serial",stages:[{id,title,intent,exitCriteria?,method?,practices?,role?}],gates?:[{id,stage,title,type:"auto"|"manual"|"judge",required,description?,check?,command?,judge?:{command?|harness?,rubric?,timeoutMs?,auto?}}],roles?:[{id,title,responsibility}],bindings?:{memory?:{keyBy,scope?,read?,write?},a2a?:{channel?,notifyOn?,endpoint?,roleEndpoints?:Record<roleId,url>,ownerEndpoints?:Record<ownerId,url>}}}`；auto gate 的 `check` ∈ `result-done|documents-required|documents-stage|verify-command|integration-verify`，也可带 shell `command`；judge gate 的 `judge` 只能用于 `type:"judge"`，`command` 与 `harness` 互斥且必须提供其一（未声明表示仅人工审批），`rubric` ≤ 4000 字，`timeoutMs` 为 1000..3600000 整数，未知字段 fail-closed；声明 `stages` 后，`documents[].stage` 与 `gates[].stage` 必须引用已声明 stage；`bindings.memory.keyBy` 必须属于 pack-memory 的 domain key 闭集（如 `change`/`wave`），`a2a.notifyOn` ∈ `packet_blocked|packet_failed|verify_failed|packet_ready|packet_integrated`。method 不引入第二套调度器。

自定义对象模板作者面：`facet object-template init <id> [--version 1.0.0] [--title ...]` 在对象库 `objects/templates/<id>/<version>/` 生成 `template.json` + `blocks.schema.json` + `prompt.md` 脚手架（立即 validate）；编辑后 `validate <packageDir|id@version>` 或 `validate --all`，`publish <packageDir>` 写 `objects/registry/index.json`（同版本同内容 `already-published` 幂等，同版本不同内容 `TEMPLATE_VERSION_IMMUTABLE`）；`list`、`show <id[@version|@latest]>`、`diff <fromRef> <toRef>`、`replace <oldRef> <newRef>` 提供版本查看、字段/文件差异与旧版本 `deprecated`/`replacedBy` 标记。对象库根解析顺序：`--root` > `<--repo>/objects` > `--runtime` > `FACET_OBJECTS_ROOT` > `<DATA_ROOT>/objects`（已有 registry）> `<cwd>/objects`；`--runtime` 直接选择用户级运行态 overlay（`FACET_DATA_ROOT` > `DATA_ROOT` > `PLATFORM_DATA_DIR/facet` > `./data` 下 `objects/`），首次 `publish --runtime` 先从当前 release 内置 `objects/` 种子拷贝再发布（避免 overlay 遮蔽内置模板），随后 `/api/object-documents` 立即读到；模板包随 Git 管理可追溯。把 `show` 返回的 `digest` 固定到模式 `documents[].template`（`{id,version,digest}` + `format:"object"` + `path`）后，`mode validate` 校验 pin 与弃用状态，packet 启动时 `scaffoldObjectDocuments` 用同一对象库 `initInstance`，完成时 `validateObjectDocument` 按模板 blocks schema 校验实例；`facet object-template validate --all --repo .` 默认检查模板完整性/摘要与未发布孤儿，`--deep` 追加检查 instances 实例与 modes 文档计划。`publishTemplate` 在 registry 缺失时为对象库初始化空 `object-registry/1`，便于公司从零建立自定义对象库。

`facet mode validate --repo .` 干跑校验所有模式（或 `--id` 单个）；`facet mode show` 返回 `summary`（不含材料全文）与 `mode`（含材料全文）；`facet mode list` 同时返回 `active` / `activeFile`。

快照与注入：

- 规划时把模式 manifest 摘要、材料全文与 sha256、documents 与 method 写入 `sprint.modeSnapshot`，method/documents 同时计入 mode digest，可复现同一批次的规划契约。
- `buildPacketPrompt` 把材料全文、约束、结果标记、method 的阶段/退出标准/门禁/角色、packet 文档输出路径（`format=object` 时给出 `instance.json` 路径与对象文档产出规则）与 fd-memory/A2A 绑定说明注入每个 packet 提示词；`packet.documents` 保存已解析路径与 `format`；每个 packet 初始化 `documentResults`（pending/not_applicable）与 `gateResults`（pending）并记录 `memoryBinding`（scope/keyBy/keyValue）。
- `runOnePacket` 在确保 worktree 后、会话前调用 `scaffoldObjectDocuments`：为 applicable 的 `format=object` 文档调用 object-template `initInstance` 初始化 draft `instance.json`（已有则跳过不覆盖），结果记入 `packet.documentScaffold`。
- 运行时会话结束后 `evaluatePacketGates` 执行 auto 门禁并写 `documentResults`/`gateResults`：`result-done` 检查 DONE 且无 lastError；`documents-stage` 只检查 `stage === gate.stage` 的 applicable 必选文档（缺失则 `failed` 且 `blocking: gate.required`，该阶段无必选文档则 `skipped`）；`documents-required` 检查所有 applicable 必选文档 `present`（file 非空；object 必须通过 `validateObjectDocument`：模板 pin 一致、blocks schema、no-placeholder、refs-resolve、status 为 review/approved，否则 `invalid` 阻断）；`verify-command` 按配置执行（未配置则 skipped）；`command` 在工作树执行；`integration-verify` 留待串行集成后由 `applyIntegrationGateResults` 回写。任何 required blocking gate 失败把 packet 置 `verify_failed`，不进入集成；required manual/judge 未在 `packet.gateApprovals[gateId]` 批准时 pending 并阻断，可选 manual/judge 仅记录。`serial` 模式下 `evaluatePacketGates` 传 `stage` 只评估当前阶段门禁，结果 merge 进 `packet.gateResults`，阶段结果写 `packet.stageResults`；中间阶段被阻断时包停在该阶段，审批通过回 `queued`，下一轮预检已完成阶段后继续下一阶段，末阶段通过全量门禁才 `awaiting_integration`。用 `facet sprint approve --id <sprintId> --packet <pktId> --gate <gateId> [--by who] [--note text] [--revoke]` 写入 `{approved,by,note,at}` 与 `gateApprovalLog`（保留 legacy 布尔批准兼容）：批准最后一个阻断门禁使 `verify_failed` 回到 `awaiting_integration`（serial 中间阶段回 `queued`，末阶段回 `awaiting_integration` 并推进 `stageIndex` 到 `stages.length`），撤销 required 批准使 `awaiting_integration` 退回 `verify_failed`；auto gate 不可手批，`integrated`/`landed` 包审批冻结。judge 自动评审：`method.gates[].judge` 声明 `command`（外部评审器，stdin + env `TIDE_JUDGE_CONTEXT` 接收 `tide-judge-context/1`）或 `harness`（`facet chat --json --harness <name> --work <worktree> --prompt ...` 调用本地 ACP 模型），`facet sprint judge --id <sprintId> --packet <pktId> --gate <gateId> [--command '...' | --harness doubao] [--rubric text] [--timeout-ms n]` 执行评审。输出必须可解析为 `tide-judge-verdict/1`（`approved:boolean` 或 `decision:"approve"|"reject"`，可选 `summary`/`score`/`findings`）；命令非零、超时、harness 失败、无合法裁决都 fail-closed，只在 `packet.gateJudgeRuns` 追加失败记录，不改 `gateApprovals`/`gateResults`；有效裁决写 `gateJudgeRuns` 与 `gateResult.judge`，并经 `decideSprintGate` 写 `gateApprovals`/`gateApprovalLog`（`by=judge:<harness|command>`，note 含 summary/score/findings 数），通过解除阻断并驱动 `verify_failed → awaiting_integration`。内置 `hybrid` 的 `method-review` 默认 `judge:{harness:"doubao",rubric:"...",timeoutMs:600000,auto:true}`：`judge.auto:true` 时 `sprint run/loop` 在 `evaluateGatesWithAutoJudge` 处调用 `runJudgeGateAsync` 异步评审（不阻塞事件循环），拒绝/失败停在 `verify_failed`、写带 `auto:true` 的 `gateJudgeRuns` 并记录 `gateApprovals[gateId].approved=false`；`FACET_SPRINT_AUTO_JUDGE=0` 可关闭自动执行。`sprint integrate` / loop 后置集成跳过仍有非 integration 阻断门禁的 `verify_failed` 包。内置七种模式文档均为 `format=object`：`fast-sprint` 使用 `doc-change-summary` / `doc-architecture-spec`，`bdd` / `ddd` / `discovery` / `spec-driven` / `tdd` 分别使用专用模板 `doc-bdd-scenarios` / `doc-ddd-domain-model` / `doc-discovery-brief` / `doc-spec-driven-spec` / `doc-tdd-test-plan`，并共享 `doc-change-summary` 作为摘要对象；`hybrid` 复用全部五个专用模板且全部必选，并用五个阶段级 `documents-stage` 门禁（`discover-docs`/`model-docs`/`specify-docs`/`implement-docs`/`delivery-docs`）分别卡住对应阶段，`method-review` 为 specify 阶段的 judge 门禁，且 `hybrid` 声明 `method.stageExecution:"serial"` 逐阶段执行（`stageIndex/stageResults` 可在 `/sprint` 详情与 `/api/tide/sprint` packet 中查看）。`facet mode stats` 或 `GET /api/tide/sprint` 的 `modeStats` 给出按模式聚合的 `sprints/packets/completed/attention/finished/completionRate/attentionRate/retryRate/avgDurationSec/documentIssues/topGateFailures/a2a/stages`（`a2a` 从 packet.a2aLog 聚合 attempts/delivered/failed/skipped/deliveryRate/events/topFailures；推荐候选同步输出 `history.a2a` 并在 reason 追加投递证据）（无 `mode` 字段的旧 `facet-sprint/1` 记录自动归入 `fast-sprint`）；其中 `stages[stageId]` 聚合当前 `packet.stageResults` 与 `packet.stageHistory[].stageResults`：`attempts/passed/blocked/failed/other/resolved/passRate/blockRate/failRate/avgDurationSec/gateBlocking/topGateBlocking`，阶段 `title/method/role` 从模式 method.stages 元数据补全（只统计有记录的阶段；重复 gateBlocking id 同一次尝试只记一次；无 stage 的结果忽略）；`/sprint` 看板顶部显示当前模式历史完成率与阶段效果摘要，详情抽屉显示模式历史行和每个阶段的尝试/通过率/阻断率/失败率/平均耗时/高频阻断门禁。`recommendDevModes` 从历史模式统计读取 `stages`，为每个候选输出规范化 `history.stages`（字段 id/title/method/role/attempts/passed/blocked/failed/resolved/passRate/blockRate/failRate/avgDurationSec/topGateBlocking，忽略空 key 与非对象条目）并在 reason 追加“阶段证据 N 阶段，最低 <stage> 通过 X%（passed/resolved），阻断 Y%，均耗 Zs，高频阻断 gate×count”；阶段证据只解释不改分，历史完成率加权逻辑保持不变。本地 `/sprint` 看板详情直接提供 manual/judge 批准/撤销按钮、备注输入与审批记录；写面 `POST /api/tide/sprint/approve`（body `{sprintId,packetId,gateId,approved,by?,note?}`）仅在 `localPosture.localMode` 且 `writeEnabled` 时注册，带同源/身份校验与 400/401/403/404/409 错误映射；托管模式不挂该路由，GET 返回 `capabilities.approve=false`。人工责任层：`decideSprintOwnership`（`lib/sprint-ownership.js`）维护 `packet.ownership`（assignee/assignedBy/assignedAt/action/note）与 `packet.ownershipLog`（append-only at/action/from/to/by/note，最多保留 100 条，API 最近 20 条）：`claim` 认领无主包（同人重复认领返回 changed=false 不追加审计，他人已认领 409 `OWNERSHIP_CONFLICT`）；`assign` 由当前 owner 转交给 `--to`（无 owner 409 `OWNERSHIP_NOT_CLAIMED`，同人 409 `OWNERSHIP_UNCHANGED`）；`takeover` 接管已有 owner（`--to` 省略默认 `--by`，必须非空 `--note`，否则 400 `TAKEOVER_NOTE_REQUIRED`，原 owner 保留在审计 from）；`release` 释放回无主（`ownership=null`）；`integrated/landed/no_changes` 返回 409 `PACKET_CLOSED`。`facet sprint owner`、本地看板详情按钮与 `POST /api/tide/sprint/ownership`（body `{sprintId,packetId,action,to?,by?,note?}`）共用该内核；写路由仅在本地 loopback 无登录姿态注册并做同源校验，托管模式只读且 GET 返回 `capabilities.ownership=false`。
- `bindings.memory` 解析为 scope/key 并进入提示词；`run` 拉起子进程时设置 env `FACET_SPRINT_MEMORY_SCOPE` / `FACET_SPRINT_MEMORY_KEY_BY` / `FACET_SPRINT_MEMORY_KEY_VALUE`；`bindings.a2a` 在 `blocked`/`verify_failed`/`failed`/`packet_ready`（进入 `awaiting_integration`）/`packet_integrated`（手动或自动集成成功，payload 带 `integratedAt/integrationBranch/integrationHead`）生命周期事件调用 `maybeNotifyA2A` 发送 JSON-RPC `message/send`，后续 skipped 通知不覆盖已有非 skipped 的 `packet.a2aNotification`，端点按 `ownerEndpoints[packet.ownership.assignee]`（`routedBy=owner`，owner id 大小写不敏感/去空白/≤120 字符，配置必须 http(s) URL）→ `roleEndpoints[当前阶段责任角色]`（`role`）→ `bindings.a2a.endpoint`（`binding`）→ `FACET_A2A_ENDPOINT`（`env:default`）→ `FACET_A2A_ENDPOINT_<CHANNEL>`（`env:channel`）解析，无 endpoint 记录 skipped 不阻断；payload 带 `stage/stageTitle/stageStatus/stageRole/stageRoleTitle/stageResponsibility/owner/ownership/blockingGates`（owner/ownership 来自人工责任层，wire message 也会显式带 owner），结果记录 `routedBy/owner/roleId/endpoint`；`normalizePacket` 输出 `responsibility`（当前或阻断阶段 + 角色/职责），网络错误与 408/429/5xx 默认有界重试（`FACET_A2A_RETRY_ATTEMPTS` 默认 2、`FACET_A2A_RETRY_DELAY_MS` 默认 500ms 线性退避，4xx 不重试，结果带 `transportAttempts`），最近一次非 skipped 结果写入 `packet.a2aNotification`，每次投递（含 skipped）追加 `packet.a2aLog`（最近 50 条，API 投影最近 20 条，字段 at/attempt/event/ok/skipped/reason/status/routedBy/owner/roleId/endpoint/error/reply）；`facet sprint notify --id <sprintId> --packet <pktId> --event <packet_blocked|packet_failed|verify_failed|packet_ready|packet_integrated> [--dir dir]` 可手工补发并写审计。
- `sprint.storyGroups` 聚合 `key/count/storyIds/changeIds/packetIds`；`packet.group` 标出所属分组。

## 4. Story → Sprint 规划

- `sprint plan` 调用 `scanRepoGaps` 实时扫描：fast-sprint 的 `sources=["blueprints","changes"]` 会同时纳入蓝图非 verified ready 故事和活跃 `openspec/changes/*/tasks.md` 缺口，不需要额外 `--include-changes`。
- 默认按 `groupBy=blueprint` 轮转选取（`round-robin`），避免 18 个会话都落在同一蓝图；fast-sprint 默认 `capacity=18`、`limit=200`。
- 默认跳过同一 sprint 库中已被其它记录覆盖的候选（`queued/running/awaiting_integration/integrated/no_changes/blocked/needs_attention`，以及终态 `failed`），去重按 `record.repoRoot` 隔离；`interrupted` 不跳过，下一批可用新 worktree 重跑同一缺口；`merge_conflict` / `verify_failed` 也在后续批次新鲜重跑，但按候选累计失败次数有界（默认最多 2 次，`FACET_SPRINT_ATTENTION_REPLAN_RETRIES` 可调，达到上限后停止自动重入）；`failed` 包写入 `failureKind`/`failureRetryable`（`infra`/`systemic`/`transient` 可重试，`candidate`/未知终态），可重试类自动释放并受 `FACET_SPRINT_FAILED_REPLAN_RETRIES`（默认 2）约束，超限后停止自动重入；`--include-planned` 绕过去重；`--retry-failed` 显式释放全部历史 `failed`（不受分类和上限限制，仍不绕过其它跳过态）。`integrated` 以落地证明（`packet.landedAt/landedSha` 或记录级成功 `landedSha`）为准：`lastLandError` 批次中未落地的 `integrated` 会释放回规划并注入 `prior.landFailed` 提示；已落地 `integrated`/`no_changes` 但仍在实时缺口扫描中的候选默认获得 1 次收口包（`prior.closure`，`FACET_SPRINT_CLOSURE_PASSES` 默认 1，设 0 关闭），提示词要求 change 补完/归档、story 补可执行证据 change 并登记 `links.changes`（禁止手改 `status: verified`），收口包落地后仍命中则重新跳过。
- 每个 packet 记录 `objective/evidence/scope/acceptance/changedFiles/group/materials/documents` 等；sprint 记录在 `~/.facet/sprint/<sprintId>.json`（`--dir` 可改）。
- 批次名称：`sprintId` 是机器主键；`--name <label>` 可选写入 `sprint.name`（空白压缩、截断 80 字）。未显式命名时读取面动态推导（不迁移历史）：`storyGroups` ≤3 组用 `、` 拼标题（单个最多 28 字），>3 组取前两 + ` 等 N 个分组`，无分组回退 `<模式名> · MM-DD HH:mm`；`plan/list/show/status` 与 API 输出 `name` 与 `nameSource`（`explicit` / `auto`）。
- 工作包状态机：`queued` → `running` → `awaiting_integration`（有提交）/ `no_changes` / `blocked` / `failed` / `interrupted`；集成后 `integrated` / `merge_conflict` / `verify_failed` / `needs_attention`。sprint 级状态含 `paused_low_disk`、`paused_systemic_acp`。
- 磁盘保护：建新 worktree 前检查可用磁盘（`FACET_SPRINT_MIN_FREE_MB` 默认 3000MB），不足时先回收终态/失败干净/孤儿 worktree（保留分支/commit 与 `worktreeRemovedAt` 记账），有在跑会话时轮询可用空间（默认上限 1h）；仍不足进入 `paused_low_disk` 保留 `queued`。启动清理仅在低磁盘时等待，健康磁盘立即派发、清理后台串行；单棵删除受 `FACET_SPRINT_WORKTREE_CLEANUP_TIMEOUT_MS`（默认 300000ms）约束，超时终止子进程并记录 `worktreeCleanupTimedOutAt`，下次回收重试；终态/孤儿 worktree 按 `FACET_SPRINT_WORKTREE_CLEANUP_CONCURRENCY`（默认 4）并发回收；run 结果含 `cleanup` 统计（pending/scheduled/started/completed/failed/timedOut），调度/完成时同步写回 sprint 记录，供 `sprint.heartbeat` 的 `cleanup`/`record.cleanup` 实时读取；包 worktree 惰性创建但异步 `git worktree add` 受 `FACET_SPRINT_WORKTREE_CONCURRENCY`（默认 `min(capacity, 6)`）控制，避免 18 槽位串行排在一棵 2.6 万文件 worktree 的 checkout 后面。
- 系统级 ACP 熔断：窗口内系统级错误（如 `ACP "invalid argument"`、MCP readiness 超时）达到阈值即停止派发、修剪 Doubao CLI 本地存储、置 `paused_systemic_acp`；supervisor 冷却后复用同 sprint 续跑。瞬态错误退避重试，有 session 时同会话发「继续」。
- 自动集成/落地：完成包进入 `sprint/<id>/integration` 串行集成（`git diff --check` + 可选 `--verify-command`，失败回滚该包）；冲突默认从最新集成分支重试一次；`merge_conflict`/`verify_failed` 可在后续批次按候选有界自动重入（默认 2 次），或 `sprint run --force/--only` 手工重跑（新分支 `<branch>-r<n>`/新 worktree，保留 `retryHistory`/`manualRetries`）；`--auto-land` / `sprint land` 以显式 refspec fetch 远端 main，在独立 landing worktree 合并并 push（main 并发推进最多重试 4 次），成功给已集成包写 `landedAt/landedSha`；失败写 `integration.lastLandError` 且保留集成分支，未落地 `integrated` 包保持 `partially_integrated` 并由下一批自动释放重做（`prior.landFailed`）。

## 5. 运行态与看板

- 常驻泵：`scripts/tide-launch.sh` → `scripts/tide-sprint-supervisor.mjs`（`pump-mode=sprint` 时保持单实例 `facet sprint loop`）；supervisor 读取 active devMode 并传 `--mode <devMode>`，写 `sprint.heartbeat`（`devMode`/`capacity`/`limit`/`freeMb`/`minFreeMb`/`phase`/`cleanup`/`record.cleanup`）、`sprint-runner.json`；低磁盘自愈调用 `sprint cleanup --all-sprints`（兼容旧 release 时回退 `--id latest`）。
- 看板：`http://127.0.0.1:3155/sprint`（`#/dashboards` → Tide 快速冲刺看板），5 秒刷新；顶部以批次 `name` 为主标题、`sprintId` 为副标题，并展示开发模式/开发方法（阶段/门禁数）/辅助材料份数/文档计划/Story 分组数；「开发模式选择」面板展示 active、模式目录卡片（阶段链/门禁/文档/角色/能力缺失）与按目标推荐（前 5 候选分数/原因），本地可一键切换 active；卡片显示每包 `阶段 done/total`（当前阶段附阶段方法标签）`· 门禁 ok/required · 文档 present/required`，详情抽屉展示阶段进度（阶段方法/角色标签、实践要点、阶段摘要与阻断门禁）、方法门禁（含 check/detail/状态）、文档产出（路径 + present/missing/invalid/unverified，对象文档标注“对象实例”并展示校验错误）、分组、注入材料、记忆绑定与 A2A 上报；运行脉搏展示 `devMode`。
- 模式选择 API：`GET /api/tide/modes`（`tide-development-modes/1`，返回 `repoRoot/directory/active/activeFile/count/modes[]/capabilities.use`，每个模式带 `method`、`documents` 与由 `buildPackInventory`+`resolveAbilityBinding` 计算的 `abilityBinding`）、`GET /api/tide/modes/recommend?goal=...&strategy=balanced|reliability|speed[&noHistory=1][&repo=...]`（`tide-mode-recommendation/1`，复用 `recommendDevModes` 与 `loadModeHistory`）、本地同源 `POST /api/tide/modes/use`（body `{id, repo?}`；`rawId` 支持模式 id、`auto`/`recommend`→`auto`、`none`；模式 id 先 `loadDevModeSnapshot` 校验再原子写 `activeModeFile`；404 `DEV_MODE_NOT_FOUND`/400 校验失败；`capabilities.modeUse` 镜像 `writeEnabled`，托管不注册写路由）。写 active 只影响下一次 `sprint plan/auto`，已开始 sprint 的 `modeSnapshot` 不改。
- 只读 API：`GET /api/tide/sprint`（loopback 直接读，hosted 需登录）。参数：`?id=<sprintId>`、`?status=running,queued`、`?column=running|queued|done|attention`、`?view=summary`。响应：`selected`（含 `sprintId/name/nameSource/mode/modePlugin[含 method+bindings]/modeSnapshot?/storyGroups/packets[]`）、`sprints[]`（含 `sprintId/name/nameSource`）、`pipeline[]`、`runtime`（`pumpMode/devMode/heartbeat/phase/capacity/freeMb/minFreeMb/supervisor/runner/logTail`）、`guide`（含 `cli.modes/modeRecommend/modeUse/modeValidate`）；每个 packet 投影 `stageProgress`/`stageSummary`、`gateResults`/`gateProgress`、`documentResults`/`documentProgress`（旧记录缺 documents 时回退 modePlugin.documents 标 pending/unverified），`view=summary` 也带这些字段。
- 心跳文件：`~/.facet/dispatch/sprint.heartbeat`（`TIDE_DISPATCH_DIR` 可改）；日志 `/tmp/tide-sprint-supervisor.log`、`/tmp/tide-sprint-loop.log`（可用 env 覆盖）。

## 6. 常见错误与处理

| 现象 | 错误码/状态 | 处理 |
| --- | --- | --- |
| 模式 id 不存在 | `DEV_MODE_NOT_FOUND` | `facet mode list --repo .` 查可用 id；确认仓库有 `modes/<id>/mode.json` |
| manifest/材料越界/缺失/超长/documents 未固定模板/method 非法 stage 或 gate/extends 环或缺基础 | `DEV_MODE_INVALID` | 修 `modes/<id>/mode.json` / `materials/`；`facet mode validate --repo .` 绿后再 `facet mode use <id>` |
| 模式切换后当前批次没变 | 当前 sprint 的 `modeSnapshot` 固定 | 当前批次继续用旧快照；下一批自动用新 devMode，不手改 sprint JSON |
| 包完成但未进入集成 | `verify_failed` + `gateResults` blocking | 看 `lastError`/`gateResults`/`documentResults`：file 文档补齐非空，object 文档补全 `<path>/instance.json` 的 blocks 并把 `status` 设为 `review`/`approved`（或修复模板 pin/refs/占位符）、修验证命令/自定义 command、用 `sprint judge --id <sprintId> --packet <pktId> --gate <gateId>` 执行 judge 自动评审或用 `sprint approve --id <sprintId> --packet <pktId> --gate <gateId> --by <who> --note "..."` 批准 required manual/judge gate（`--revoke` 撤销；`integrate` 会跳过仍有阻断门禁的包）；`--force --only <pkt>` 重跑 |
| judge 评审失败/无裁决 | `JUDGE_NOT_CONFIGURED` / `JUDGE_CONFIG_CONFLICT` / `JUDGE_COMMAND_FAILED` / `JUDGE_COMMAND_TIMEOUT` / `JUDGE_HARNESS_FAILED` / `JUDGE_HARNESS_TIMEOUT` / `JUDGE_HARNESS_OUTPUT_INVALID` / `JUDGE_VERDICT_INVALID` | 看 `packet.gateJudgeRuns` 末条 `runner/rawTail/message`；配置 `gate.judge.command|harness` 或传 `--command/--harness`，确保输出严格 JSON 裁决（`approved`/`decision` + `summary`）；失败不改审批，修复后重跑 `sprint judge` |
| 无任务可派 | `reason: "no gaps"` | 确认蓝图/活跃 change 缺口；supervisor 冷却后再扫 |
| 磁盘不足 | `paused_low_disk` | `facet sprint cleanup --id <id>` 回收当前批终态 worktree，`facet sprint cleanup --all-sprints` 全局清扫历史批次（跳过活跃包/运行中批次）；等待在跑会话收尾；不要删 sprint 记录 |
| `running` 长期低于 18 | 调度/清理积压 | 按序看 `freeMb`/`cleanup.pending|timedOut|failed`、`record.byStatus`、`ps` 确认 runner 使用的 release 是否含 worktree 并发与清理并发代码（旧 runner 不热替换）、最后看 `/tmp/tide-sprint-loop.log`；不要删 running/queued 包 worktree |
| 系统级 ACP 失败 | `paused_systemic_acp` | supervisor 自动修剪本地存储并冷却重试；检查 `/tmp/tide-sprint-loop.log` 与 Doubao CLI storage |
| 合并冲突 | `merge_conflict` | 自动重试一次后仍冲突进入需关注；后续批次按候选有界自动重入（默认 2 次），或 `facet sprint run --id <sprintId> --force --only <pkt> ...` 手工在最新集成分支重跑（新分支 `<branch>-r<n>` / 新 worktree，记 `retryHistory`/`manualRetries`） |
| 落 main 失败 | `integration.lastLandError`；未落地 integrated 包 `landedAt=null` | 集成分支保留；sprint 状态为 `partially_integrated`，下一批规划会自动释放未落地候选重做（`prior.landFailed`），也可 `facet sprint land --id <sprintId>` 重试 |
| 包中断/超时 | `interrupted` | runner 重启时复用 worktree/session 续跑；下一批也会重新规划同一缺口 |

## 7. 验证命令

```bash
node --test test/development-modes.test.mjs test/development-gates.test.mjs test/development-judge.test.mjs test/facet-sprint.test.mjs test/tide-sprint-supervisor.test.mjs
node --test facet/sprint-routes.test.mjs
node --test packs/tide-guide/test-skills.test.mjs scripts/tide.test.mjs
node facet/cli/facet.js mode validate --repo .
```

## 8. 与其它技能的关系

- `tide-flow`：三车道（deep/demo/fix）与内置流程模板；需要快速迭代时转 `tide-sprint`。
- `tide-dispatch`：单个/批量 OpenSpec change 的 backlog 波次；不是 fast-sprint。
- `tide-status` / `tide-merge`：backlog 台账与 change gate/admit 合并；fast-sprint 的进度与合并看 `/sprint` 与 `facet sprint status/integrate/land`。
- `tide-goal` / `tide-explore`：目标契约与蓝图；fast-sprint 消费蓝图故事与活跃 change 缺口作为输入。


## 2026-12-29 扩展：能力装配 / 模式实验 / 阶段覆盖 / 模式市场
- `method.bindings.abilities`: `{packs?:string[], skills?:string[], note?:string}`（packs/skills 各 ≤20，ID 匹配 `[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}`，note ≤500）。`buildPackInventory(repoRoot)` 扫描仓库全部 `packs/*/manifest.json`，因此 skills-only 声明无需绑定所属 pack 也能正确解析；`resolveAbilityBinding` 接受 `inventory` 复用索引。`normalizeBindings` 校验并进入 modeSnapshot/digest；`buildSprintPlan` 通过 `resolveAbilityBinding(bindings,{repoRoot})` 扫描 `packs/<id>/manifest.json` 生成 `packet.abilityBinding = {packs,skills,note?,availablePacks,missingPacks,availableSkills,missingSkills}`；提示词注入 `Facet 能力装配绑定` 与 `能力装配缺失提示`，`sprint run` 子进程 env 注入 `FACET_SPRINT_ABILITY_PACKS`/`FACET_SPRINT_ABILITY_SKILLS`/`FACET_SPRINT_ABILITY_NOTE`。看板与 `/api/tide/sprint` 投影 `abilityBinding`。
- 跨 Sprint 模式实验（`lib/development-mode-experiments.js`，schema `tide-mode-experiment/1`，默认 `~/.facet/dispatch/mode-experiments.json`，可用 `--experiments-file` 或 `FACET_MODE_EXPERIMENT_FILE` 覆盖）：`facet mode experiment start <id> --modes bdd,tdd[:w] [--min-samples 3] [--fallback-mode fast-sprint] [--guardrail-min-completion-rate 0.5] [--guardrail-max-retry-rate 0.8] [--guardrail-max-attention-rate 0.6] [--strategy balanced|reliability|speed]`、`status [--id] [--sprint-dir]`、`stop [<id>] [--auto-apply]`、`apply [<id>]`、`report [<id>] [--out file] [--sprint-dir]`。`facet mode use auto`（`recommend` 归一化 auto）或 `facet mode experiment start ... --activate` 可把 active 切到 `auto`，supervisor 会把 `--mode auto` 原样传给 `sprint loop`；`sprint plan --mode auto|recommend` 发现运行中实验时，用 `fnv1a(<experimentId>:<sprintId>) % totalWeight` 确定性选变体（同 sprintId 复用 assign 记录），命中后跳过推荐器；分配写入实验状态与 sprint 记录 `modeExperiment:{experimentId,variant,assignedVariant,fallbackFrom?,guardrailReasons?,at}`（`--dry-run` 不落盘）。统计只汇总 `record.modeExperiment.experimentId` 匹配且 `variant` 匹配的 sprint（`aggregateModeStats` 隔离）；`evaluateExperiment` 为每个 variant 输出 `samplesRemaining/evaluatedSamples` 与顶层 `allSamplesReached`、`verdict`（`computeExperimentVerdict`：全部变体护栏突破且有 fallback → `fallback`/decision=fallback；部分护栏突破 → `guardrail_breached`/nextAction=review；样本不足 → `collecting`；样本达标按完成率/关注率/重试率/均耗排名 → `prefer` 或 `inconclusive`）；`startExperiment` 初始化 `result:null`，`stopExperiment` 停止前评估并持久化 `result`，`experimentStatus` 透出 `verdict/result/recentAssignments`（最多 10 条），`experimentReport` 输出 `tide-mode-experiment-report/1`（variant、verdict、assignments、scopedSprints）。仅 `stop --auto-apply` 或 `apply` 在存在 decision 时校验回写 active dev-mode（无 decision 抛 `MODE_EXPERIMENT_NO_DECISION`），不会静默切模式。`/api/tide/sprint` 顶层 `modeExperiments` 与 `/sprint` 实验面板消费同一投影。
- 内置模式默认能力：`modes/*/mode.json` 的 `method.bindings.abilities` 声明默认 packs/skills（fast-sprint/bdd/tdd → tide-guide tide-flow/tide-evidence；discovery → source-discovery/knowledge/tide-guide；spec-driven/ddd → tide-guide/architecture-artifacts；hybrid 组合四包；solution-design → architecture-artifacts/knowledge/tide-guide）。`facet mode validate` 对每个声明 abilities 的模式解析 inventory，输出 `abilities`、`warnings`、顶层 `abilityWarnings`；`--strict-abilities` 时任一缺失使 `ok=false` 并退出码 1。
- 阶段级动态覆盖（`lib/development-stage-overrides.js`）：`packet.stageOverrides[stageId] = {method?, role?, practices?, exitCriteria?, note?, by, at}` + `packet.stageOverrideLog`（append-only，最近 50 条，API 投影最近 20 条）。CLI `facet sprint stage-override --id <sprintId> --packet <pktId> --stage <stageId> [--method text] [--role roleId] [--practices 'a;b'] [--exit-criteria 'a;b'] [--note text] [--by who] [--clear] [--dir dir]`；本地 `POST /api/tide/sprint/stage-override`（body 同字段，`clear:true`；`capabilities.stageOverride`，同源/本地模式才注册，托管 404）。校验：stage 必须存在、role 必须已在 `method.roles` 声明；`integrated/landed` 冻结（409 `PACKET_ALREADY_INTEGRATED`）。`effectiveMethod` 叠加覆盖供 `deriveStageProgress`/`deriveStageResponsibility`/`methodPromptLines` 使用，门禁仍按原 method 声明执行，不删除/绕过。
- 模式市场（`lib/development-mode-market.js`，registry schema `tide-development-mode-registry/1`，bundle schema 复用 `tide-development-mode-bundle/1`）：`facet mode market publish <id> --out-dir dir [--base-url url] [--key private.pem] [--key-id id]` 写 `bundles/<id>-<version>.tide-mode.json` 与 `index.json`（sha256、可选 Ed25519 签名、由 manifest.extends/dependencies 与 documents[].template 自动提取 modes/templates 依赖）；`list --registry <url|file>`；`install <id> --registry <url|file> [--version range] [--force] [--public-key pem] [--key-id id] [--require-signature]`；`check [<id>]`；`update [<id>]`。安装步骤：读取 registry 校验 schema → `resolveInstallPlan` 递归解析模式依赖（已安装满足范围可视为满足；版本约束支持 `*`、精确、`^`、`~`、`>=`/`>`/`<=`/`<`、空格 AND、`||` OR；对象模板必须在 `objects/registry/index.json` 或 `objects/templates/` 存在，否则 `MODE_TEMPLATE_DEPENDENCY_MISSING`）→ 下载/读取 bundle → 校验 `entry.sha256`（`MODE_BUNDLE_CHECKSUM_MISMATCH`）、签名（`MODE_SIGNATURE_MISSING`/`KEY_MISSING`/`INVALID`，`--require-signature` 强制）、bundle id/version（`MODE_BUNDLE_ID_MISMATCH`/`VERSION_MISMATCH`）→ 复用 import 的备份/回滚安装。`update` 对比已安装 semver，仅升级更高版本并 `force=true`。
