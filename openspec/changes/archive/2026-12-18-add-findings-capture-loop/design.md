# Design: add-findings-capture-loop

## Context

- 判词已落账且带分级前缀：`wave_reviews`（DDL `lib/wave-ledger.js:216-228`）由
  `recordReview`（`:719-743`）写入；`tide review-state ... --reasons` 是唯一写入口
  （`scripts/tide.mjs:1258-1341`），block 必须带 reasons（`:728-730` 的硬校验）。
  实测 549 行 / 495 行带 reasons / 392 block（复跑见 proposal）。
- 读面只有三处：看板展示（`scripts/tide-blueprint.mjs:420-470,731-733`）、
  rework 取最新 verdict（`scripts/tide-drive.mjs:184,226`）、admit（`lib/wave-ledger.js:754`）。
  没有任何读者把 reasons 聚合成「改进项」。
- 归档路径：`scripts/tide-archive-sweep.mjs:69-100` 判据（卡终态 + strict）→ `:88`
  `openspec archive`，全文无 `review` 字样——归档是 findings 的「最后一站」，但站台上没有采集器。
- 建议通道：`drive.proposal_suggestions` 由 `scripts/tide-drive.mjs:632-676` 的蓝图缺口
  扫描生产，detail 只有 `{gaps,covered,claimed}`；提案岗输入契约见
  `.facet/pack/tide-coding-roles/tide-proposer/system-prompt.md:3`。

## Goals / Non-Goals

**Goals**

- 归档时把该 change 的 block 判词、失败 gate、升级事件采集为**分级 findings**，
  落 `wave_events` 改进箱（kind=`drive.improvement_findings`），幂等、可复跑。
- `tide drive` 每轮把「改进箱里未消费的 findings」并入 `drive.proposal_suggestions`，
  让提案岗在既有单通道里同时看到「蓝图缺口」与「评审发现的机制缺口」。
- 消费留痕：提案岗立账后 `tide findings consume` 标记，下一轮建议不再重复。
- 分级/去重/开闭计算全部纯函数化，`node --test` 零副作用覆盖。

**Non-Goals**

- 不自动生成 change skeleton（提案岗的写面；drive 只产建议）。
- 不改 `wave_reviews` / `task_events` schema；不改归档判据。
- 不采集 pass 判词（通过不是改进项），不采集 notes/ 正文（不在台账、不可靠）。
- 不做跨仓库 findings 聚合（单台账内闭环；跨仓是后续 change）。

## Decisions

**D1：纯函数模块 `scripts/lib/findings-loop.mjs`（无 sqlite/无文件 IO）。**
`classifyFinding(text, {source})` → `{severity, category, fingerprint}`：

| 前缀（大小写不敏感） | severity |
|---|---|
| `BLOCK*` / `MUST*` / `FATAL*` / `BLOCKER*` | `blocker` |
| `SHOULD FIX*` / `SHOULD*` / `MAJOR*` | `should-fix` |
| `NIT*` / `MINOR*` / `NOTE*` | `nit` |
| 无前缀 | source=`gate` → `blocker`；source=`review` → `should-fix`；source=`escalation` → `should-fix` |

category 关键词表：`ci|flake|workflow|runner|gh run` → `ci`；`openspec|spec|scenario|strict|delta`
→ `spec`；`gate|acceptance|exit code|rc=` → `gate`；`whitelist|scope|path|文件` → `scope`；
`session|harness|timeout|env|acp` → `runtime`；其余 `process`。

**D2：指纹对易变 token 归一，保证跨轮去重。**
`fingerprint = sha1(`${changeId}|${normalized}`).slice(0,12)`；`normalized` 先把
`\b[0-9a-f]{7,40}\b` 换成 `<sha>`、`\b\d{10,13}\b` 换成 `<ts>`、`/Users/...` 与 `/home/...`
换成 `<path>`，再折叠空白。理由：同一缺口在后续轮常以不同 sha/时间戳重述，按原文哈希会
把同一条 finding 重复立项。

**D3：归档采集只读三类证据，写一条 wave 级事件。**
- `wave_reviews`：`change_id=? AND verdict='block'` 的 `reasons` 数组，逐条一条 finding。
- `task_events`：`kind='task.gate'` 且 detail JSON `verdict` 为 `fail` 的行，取
  `checks[]` 里 `status!='pass'` 的项（name + detail）；detail 解析失败跳过并告警。
- `task_events`：`kind='task.escalated'` 的 detail（reason/verdict）。
落 `wave_events(wave_id='drive', kind='drive.improvement_findings', detail={changeId,findings,capturedAt})`。
`task_events` 的 task_id 是硬外键（`lib/wave-ledger.js:127-135` 注释），归档是 change 级动作，
即使该 change 一张卡都没有也要能落账——所以必须 wave_events，不能 task_events。

**D4：幂等与降级。**
写入前查 `SELECT detail FROM wave_events WHERE kind='drive.improvement_findings' ORDER BY id DESC`
里是否已有同 `changeId`——有则跳过。findings 为空不写。采集任何异常只 `console.warn`
并继续归档（与 `tide-drive` 的 gap scan best-effort 同风格，`:678-680`）。`--report-only`
只打印将采集的条数，不写。

**D5：建议合并是「替换自己那一节」而不是重写整条事件。**
`tide drive` 每轮：
1. 读改进箱：每个 changeId 取最新一条 `drive.improvement_findings`；
2. 读消费：所有 `drive.findings_consumed` 的指纹集合；
3. `openFindings()` 过滤后按 severity（blocker→should-fix→nit）、at 降序排序，取前 20；
4. 与 gap scan 的 `gaps` 合并成新 detail `{gaps,covered,claimed,findings}`；
   与上一条 `drive.proposal_suggestions` 的 `gaps` 和 `findings` 指纹序列逐项比较，
   两者都未变则不写（幂等），任一变化写一条。
5. `--json` 增 `suggestions: {gaps, findings}`；`--dry-run` 只打印。

**D6：消费动词最小面。**
`tide findings list [--json]` 只读；`tide findings consume <fingerprint> --change <newChangeId>`
写 `drive.findings_consumed`（detail=`{fingerprint,consumedBy,at}`）。重复消费同一指纹
rc=1 且不重复写；指纹不在开放清单 rc=2 不写。提案岗立完 change 后逐条调用。

## Risks

| Risk | Mitigation |
|------|------------|
| 392 条历史 block 判词一次涌入建议 | 只采集「归档时」的 change（8 个历史归档不回溯）；drive 建议按 severity 排序取前 20；消费后剔除 |
| 同一缺口多轮重述重复立项 | D2 指纹归一 + D4 每 change 去重 + D6 消费留痕 |
| 采集把绝对路径带进台账/提案 | D2 归一化把 `/Users/*`、`/home/*` 换成 `<path>`；提案引用时再走既有绝对路径棘轮 |
| 归档被采集失败拖死 | D4 best-effort：异常只告警，归档继续 |
| 建议事件被两个生产者互相覆盖 | 单写者：gap scan 与 findings 合并逻辑都在 `tide-drive` 的同一函数里落一条事件；archive-sweep 只写独立 kind 的改进箱 |
| reasons 是人类文本，分类误判 | 分级只影响排序与展示；每条 finding 保留原文与来源，人工 triage 仍是最终裁决 |

## Migration

无 schema 迁移。上线后首次 `tide drive` 会读到一个空改进箱（历史归档不回溯），
新增事件从下一次 `tide-archive-sweep --apply` 开始产生；`drive.proposal_suggestions`
的旧 detail（只有 gaps）被新代码按「findings=[]」兼容读取，无需回填。
