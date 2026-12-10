# Design

## Context

见 proposal.md — Why。四个实锤决定了改动形状：

- `scripts/tide.mjs:369` 波次渲染只读 `waveId/fleetId/status/counts`，但 `wave-ledger.js:875` 已把 `card` 解析进行（`card.title` 可用）——**渲染缺口，不是数据缺口**。
- `tide list` 有 `changeId` 但放内部 id 在首列；`tide show` 人读模式直接 `JSON.stringify`。
- 四份 skill 共 290 行（dispatch 113 / merge 91 / status 59 / ask 27），gate 四态表、`assertMergeAllowed`、`env_gated_pending`、queueHealth 判读、并行度三要素全写在人读正文。
- pack 源 version 1.3.0，`~/.claude/skills/tide-*` 安装副本 1.2.0，四份全差一个字节；没有同步闸。
- 调研期间 `tide` 命令被并行会话改 `facet/cli/facet.js`（未提交 +16 行）打挂：`facet: Dynamic require of "fs" is not supported`——说明 CLI 冒烟没有回归测试。

现有契约：`openspec/specs/tide-cli-surface/spec.md` 明确要求 help 退 0、`--json` 机器面、人读输出保留；`facet-tide-distribution` 要求独立 npm 包 + README 讲 gate 语义。

## Goals / Non-Goals

**Goals:**
- 人读默认输出带任务身份，一眼识别是哪个 change、状态、能不能合、下一步
- 四份 skill 正文 ≤60 行人读骨架，内部语义只在 references/，信息不丢
- skill 安装漂移可机检、可一行修复
- CLI 帮助面与渲染有 node --test 回归测试进 CI
- 开源分发（facet-tide / tide-guide）与安装面同步

**Non-Goals:**
- 不改 gate 判定逻辑（`assertMergeAllowed` / `runTideGate` 语义不变）
- 不改台账 schema（`wave_ledger` / `task_ledger` 结构不变，只消费已有字段）
- 不碰 `facet/cli/facet.js` bundle（并行会话在途产物，归出片链重建）
- 不改 `--json` 结构化契约（只增 `changes[]`，不删字段、不改类型）
- 不改 dispatch/gate/ask 的行为语义（只改读面与文档）

## Decisions

### D1 人读层在渲染函数做，不在台账层加字段

**选择**：在 `waveSummary()` 增 `changes[]`（由 `listTaskLedger(waveId)` 的 `changeId`/`card.title` 归并），人读渲染函数用它；台账 schema 不动。

**备选**：改 `task_ledger` 加 `title` 列 → 否，card 已有 title，加列要迁移、要改 schema、无收益。

### D2 更改名前置、内部 id 后置

**选择**：`facet-components  ready=1/1  [closed]  (backlog-1796902416147 · tide-backlog)`；任务行 `facet-components  · [ready]  gate=unknown  (bl-facet-components)`。counts 段末尾的 `/N` 是**该波次的任务总数**（`ready=1/1` = 1 个任务、1 个 ready；多桶时 `done=2 ready=1/3`），空波次打 `—  tasks=0`。

**理由**：人的扫描路径从左到右，先看到「哪个 change」才决定要不要细看；id 仍保留在行尾供 copy（`tide show <id>` / `tide ask <id>`）。

**备选**：id 在前、名字用括号补——人仍要先解码 id，没解决问题。

### D3 默认 10 条 + `--all`

**Decision**: status/list 人读默认最近 10 个波次；`--all` 全量；`--json` 永远全量。

**理由**：实测台账 32 个波次，历史波次多为 closed/0 任务，是噪音；脚本消费走 `--json`，不受影响。

### D4 show 人读给摘要头 + 折叠事件

**选择**：人读模式先打 5 行摘要（任务名 / 状态 / gate 人话 / 下一步 / runCwd），事件默认列最近 10 条；完整 JSON 与全事件仍在 `--json`。

**理由**：worker/operator 最常问「现在能不能合、为什么不能」，摘要头直接回答；事件轨迹是排查用，不必默认 30 行。

### D5 技能骨架统一，不搞花活

**选择**：四份统一五段骨架（何时用 → 一条命令 → 真实输出 → 人会犯的错 → 失败怎么办），正文 ≤60 行；黑名单术语的压力全部下沉 `references/`。

**理由**：`skill-authoring-discipline` 已有「复用优先、正文只写怎么做+什么算做到」的纪律；本次只补「人读/agent 读分层」这一条，不新造工作流。

### D6 漂移闸只比 hash + version，不比全文

**选择**：`check-tide-skill-sync.mjs` 逐文件对 pack 源与安装副本做 sha256 + frontmatter version 比对；漂移时打印一行 `node scripts/check-tide-skill-sync.mjs --fix`。

**理由**：现状漂移恰好就是 version 一个字节；hash 已覆盖任何内容差异，version 额外给出人可懂的原因。全量 diff 输出反而淹没重点。

**修正（实施期实测）**：原设计写的是打印 `facet install tide-guide`，但那条命令对第一方 guide pack **必失败**（`Agent not found`，`packs/tide-guide/README.md` 有两条实测），且 `facet connect` / `installFirstPartyPack` 只写 `SKILL.md`、不落 `references/`——打印一条跑不通的修复命令，正是本变更要消灭的「文档撒谎」。故修复命令改为闸自带 `--fix`（逐字节物化整棵技能树 + 删残留），发版后的 `facet connect` 与它不冲突。

### D7 负例自证必须写进测试

**选择**：同步闸测试构造「安装副本改一个字节」夹具，断言脚本非零退出；CLI 测试用真正调用 wrapper 的方式验三个 help 用例（当前 broken bundle 会让它真红）。

**理由**：工作区硬约束 `criterion-must-fire-on-real-data` 与 `verification-chain-must-reach-the-judge`——绿测试不是证据，判据要在真实数据上触发过。

**实施补记**：帮助面用例的负例**真跑过**——往 `scripts/tide.mjs` 顶部注入 `throw new Error('Dynamic require of "fs" is not supported')` 后，三个帮助用例逐个红（23 例中 15 红），恢复后全绿。`tide.mjs` 因此改成**惰性导入**（`await import("./tide.mjs")`），否则一个坏 import 会让整份文件红，看不出是哪条断言在判。

### D8 不碰 facet bundle，等并行会话收口

**选择**：本变更只改 `scripts/tide.mjs` 源、skill 源、specs 与测试；`facet/cli/facet.js` 由并行会话提交后自然恢复，CLI 测试届时转绿。

**理由**：工作区纪律「多会话并发写同仓：不在脏树上提交、不碰别人的在途文件」。当前 bundle 是别人的未提交改动，碰了会互相踩。

**实施补记**：本 worktree 的 `facet/cli/facet.js` 是干净的（并行改动在别的 worktree），测试从第一跑就是绿的；本条降级为「不主动触碰」而非「等它恢复」。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 并行会话的 bundle 修复晚于本变更验收 | CLI 冒烟测试会一直红；验收清单标注「等 bundle 恢复后再跑」，不假绿 |
| 人读行变长，窄终端换行 | change 名通常短；样例用 `facet-components` 实测；换行可接受（比解码 id 好） |
| references/ 下沉后 agent 找不到内部语义 | 正文末尾保留一行指针「内部判定见 references/*.md」，agent 能按需加载 |
| 重装 pack 覆盖用户对安装副本的本地改动 | 安装副本本就不是真源；漂移闸报出改动，用户确认后再重装 |
| `--json` 新增 `changes[]` 破坏下游严格 schema | 只增字段不改类型；下游按 OpenAPI 宽容解析；如严格校验则拖一个版本过渡 |

## Migration Plan

1. 源侧实现：`scripts/tide.mjs` 人读渲染 + `waveSummary.changes[]` + 默认限量 + `show` 摘要头。
2. 测试：`scripts/tide.test.mjs`（help 三用例 + 渲染函数 + 限量），`scripts/check-tide-skill-sync.mjs` + 自身负例测试。
3. Skill 改写：四份正文压到 ≤60 行，内部语义搬 references/，样例输出按新 CLI 实跑结果抄。
4. 验证：在现有 32 波次台账上跑 `tide status` / `list` / `show`，人读输出逐条对拍；黑名单词扫正文；漂移闸负例。
5. 分发：-pack 重装同步安装副本；-dist-opensource snapshot 重切；-facet-tide 与 tide-guide 各 bump patch；-CHANGELOG 记人读面变更。
6. 回归：等并行会话的 `facet/cli/facet.js` 收口后跑全套 `tide.test.mjs`；CI 绿再 merge。

## Open Questions

无（所有影响 specs / 任务拆解的问题均已在设计阶段定）。
