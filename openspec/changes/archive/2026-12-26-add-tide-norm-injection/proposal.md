---
story: none
story_exempt_reason: "纯工具/测试基建：tide 机制 change（规范注入）——机制面，服务的是所有故事的书写与命名纪律；tide.yaml 现有故事无一承诺「worker 默认携带词汇/技术规范」，新增故事须主人先批蓝图修订（本轮 out_of_scope）"
---
# Proposal: add-tide-norm-injection

## Why（用户 12-12 原话）

「tide 的机制里缺一个规范的机制，包括技术规范和词汇规范——grilling 是有的，
我们的系统（CONTEXT.md 语言节 / constraints / AGENTS.md）也有，但 tide 不是默认有。」

**复核事实**（本工作树对 `origin/main`=`85ee4de47`；pack 对 `fleet-packs@main`=`eb22904b`）：

1. **词汇规范零引用**（负向对照已做）：`fleet-packs/tide/tide-coding-roles/{template,manifest}.json`
   全文 grep `词汇`、`_Avoid_`、`CONTEXT`（`_Avoid_` 命中 0 次）——11 件技能与六岗 persona 都
   没有指向根 `CONTEXT.md`「品牌与公开面」Language 节或 `paas-tide/CONTEXT.md` Language 节
   （该节 20 组「正名 / _Avoid_ 反名」，例：`**集群主人 (Owner)**` :5 避免「用户、管理员、操作员」）。
   `tide-constraint-reflex` 标题即「五条工作区硬约束」但五条全是判断纪律，无一条是词汇。
2. **技术规范只有指针，且指针只对「会读仓内文件」的 harness 有效**：
   `tide-repo-discipline` 自述「索引，不是规则书」，正文每条只给「踩到长什么样 → 怎么改 →
   判据在哪个文件哪一节」；`tide-constraint-reflex` 同型。persona 依赖 worker 去读
   `AGENTS.md` / `constraints/*.md`。但 `agent-runner/compose-acp.js:60-63` 只物化
   persona 文件 + skills 目录，不复制仓内 `AGENTS.md`/`constraints/`；`doubao` 的 catalog 记录
   `install: null`（`lib/harness-catalog.js` 实测输出）→ 无 instructionsFile、无 skillsDir，
   `materializeAcpWorkspace` 把它记为 `unmapped: ["persona","skills","mcpServers"]` 仅 warn
   后 bare 运行——指针类技能在该 harness 上等于不存在。（claude 只自动读 CLAUDE.md、
   paas-tide 仓无 CLAUDE.md 一条：**未取证**，不在本 change 判据里用。）
3. **已漂移三处**（均对上字节）：
   a. reviewer 的三维之③写「工作区**四条**硬约束」（`tide-coding-roles/template.json:99-100`），
      而 `finddata/constraints/` 实有 **5** 个约束文件（`subproject-task.md` 后加未跟进）；
      同一句还抄在 `tide-coding-fleet/template.json` 的 reviewer `promptTemplate`。
      pack 自己的 `tide-constraint-reflex` 已写「五条」——同一包内 4 vs 5 并存。
   b. `scripts/tide-run-backlog.mjs:1040-1048` 的 `ROLE_AGENTS` 有第 7 岗 `planner→tide-planner`
      且 `PACK_AGENT_ROLES` 把它当合法 role 白名单（`:1051`），但 `tide-coding-roles/manifest.json`
      的 `agents[]` 只有六岗（`tide-dispatch/proposer/implementer/reviewer/verifier/steward`），
      无 `tide-planner`。卡若声明 `role: tide-planner`：`unroutableCardRolesOf` 放行，
      但 facet 侧 `selectPackAgent(pack,'tide-planner')` 必 throw（facet.js:6086-6096 逻辑：
      `agents.find` 无命中 → 抛「 pack 没有 --role …」）。负向控制：pack 真身喂给该函数时
      六岗全命中——该类白名单与 pack agent 全集从未对拍过（下面 c 无闸即此因）。
   c. **无任何闸**检查 persona ↔ constraints ↔ pack ↔ 拓扑一致性：`scripts/check-tide-skill-sync.mjs`
      只字节比对「pack source ↔ 已安装副本」；`server/tide-topology.js::validateTideTopology`
      只比 MCP 工具面/技能名/harness 声明；`scripts/verify-tide-pack-facts.mjs` 是**手跑**的
      事实核对（`FLEET_PACKS_ROOT` 默认硬编码本机路径，`scripts/no-workspace-absolute-baseline.txt:27`
      已豁免），未进 CI 任一 workflow。
4. **规范内容已经存在**：根 `CONTEXT.md` Language 节（20+ 组正名/_Avoid_）、`paas-tide/CONTEXT.md`
   Language 节（20+ 组）、`finddata/constraints/*.md`（5 条）、`AGENTS.md`。本 change 不造新规范，
   只造**注入通道**与**漂移闸**。

## What Changes

1. **新内联技能 `tide-norm-carrier`（放 pack）**：把「词汇规范 + 技术规范」做成 worker
   默认携带的**正文级**载体——词汇节内联根 `CONTEXT.md` 与 `paas-tide/CONTEXT.md` 的
   Language 正名/_Avoid_ 对（技能正文即副本，含生成来源与刷新判据）；技术规范节保持索引，
   但给每条的「判据命令」与「源文件缺失时怎么办」（指向 pack 内副本或报 BLOCKED）。
   不内联 constraints 全文（防第二真源），只内联**触发+停手动作+判据命令**。
2. **注入哪些岗位**：`implementer` / `reviewer` / `verifier` / `proposer` 四岗
   `resources.skills` 增 `tide-norm-carrier`（dispatcher 与 steward 不增——它们不写产品代码/文案；
   理由写 design）。**注入预算**：`buildPackSystemPrompt` 的 `PACK_PROMPT_SKILL_BUDGET=24_000`
   字符/session（facet.js:5989），当前 implementer 已声明 5 件共 ~17.6k，reviewer 3 件 20.3k——
   本 change SHALL 把承载技能写成 ≤2.5k 字符，并在 tasks 里各岗核一次预算不越界。
3. **reviewer 增词汇维度 + 4→5 漂移修复**：`tide-review-role` spec 的三维扩为四维
   （spec 一致性 / 代码质量 / 工作区五条硬约束 / 词汇），persona 与 fleet `promptTemplate`
   同改；「四条」→「五条」并点名 `subproject-task` 为第五条的**既有 spec 修正**
   （MODIFIED，旧 Scenario 原名保留）。
4. **新漂移闸 `scripts/check-tide-norm-drift.mjs`**：形态照抄 `verify-tide-pack-facts.mjs`
   （只读 pack 真身 + 调 paas 已有实现，零网络零 token），判四组一致性：
   ① `ROLE_AGENTS`/`PACK_AGENT_ROLES` 的每个 role 值在 pack `agents[].id` 里存在（解 3b，双向）；
   ② persona/技能正文里所有「N 条硬约束」常量的 N == `finddata/constraints/*.md` 实有数（解 3a）；
   ③ 声明了 `tide-norm-carrier` 的岗位集合 == design 点名的四岗（防漏挂/多挂）；
   ④ `tide-norm-carrier` 的词汇对与根/paas-tide `CONTEXT.md` Language 节对拍（条数与正名集合；
   不一致 = 漂移即红）。闸要进 CI（gates job 加一步；pack 检出缺失时 `::warning` 跳过，
   照抄 `check-skill-pointer-validity` 的现有 skip 口径），并配一条负向自证（注入漂移必红）。
5. **跨仓分工**：pack 侧改动（技能正文、persona、`resources.skills`、fleet `promptTemplate`、
   `template.json`→`cast` 真铸）全部走 tasks.yaml 的**跨仓卡**（`repo: /path/to/fleet-packs`，
   语法沿用 `--repos` 的单仓子卡形态）；paas 侧（闸脚本、CI step、`server/tide-topology.js`
   若需同步技能名）在本仓卡。两仓各自 change 落 task，单边落 = `unpaired_cross_repo`
   （沿用 `evaluateCrossRepoPairing` 既有语义，不造新机制）。

## Capabilities

### New Capabilities

- `tide-norm-injection`: worker 默认携带词汇/技术规范的载体契约——四岗技能注入、
  词汇对来源与刷新判据、预算上限、指针对仓内文件的降级规则。

### Modified Capabilities

- `tide-review-role`: 三维 → 四维（增词汇维），「四条硬约束」→「五条」（`subproject-task`
  后加）。旧 Requirement 全部 Scenario 原名保留，用户 12-12 已判「改审核岗 = 改编制」。

## 判据（每条的负向对照）

- 漂移闸 ①：把 `ROLE_AGENTS.planner` 临时删掉或把 pack 的 `tide-reviewer` 改名 →
  `check-tide-norm-drift.mjs` rc=1 并点名；还原 → rc=0。
- 漂移闸 ②：临时给原 reviewer 字符串写「四条」不动 constraints → 必红；把 constraints
  临时加第 6 个文件不动字符串 → 必红（证明常量跟随真实文件数变化，而非恒等于字面量）。
- 漂移闸 ④：把一个 `_Avoid_` 改一个字 → 必红。
- 注入生效：`verify-tide-pack-facts.mjs` 式物化探针——用 `materializeAcpWorkspace` 物化
  implementer 后，`.claude/skills/tide-norm-carrier/SKILL.md` 存在且正文含至少 3 组正名/_Avoid_；
  `buildPackSystemPrompt` 产出的 prompt 里出现 `集群主人` 与 `_Avoid_`（证明正文进了系统提示）。
- 预算：四岗各自 `buildPackSystemPrompt` 的技能注入字符数 ≤24_000（现有预算常量，不新设）。
- harneess 降级：本 change MUST NOT 声称 doubao 上规范「可见」——doubao `install: null`，
  规范只能进 prompt（`--runner facet` 走 ACP systemPrompt），不进磁盘；该事实写进 notes，
  不写成 pass。（tide 真派 doubao 时 `PACK_PROMPT_SKILL_BUDGET` 渠道是否生效 = 未取证，
  留待真跑卡验证。）

## Impact

- **paas-tide 仓**：`scripts/check-tide-norm-drift.mjs`（新）、`scripts/test-check-tide-norm-drift.mjs`（新，
  负向自证）、`.github/workflows/ci.yml`（gates job 加 step）、`server/tide-topology.js`（若
  `TIDE_SKILL` 常量或技能白名单需要补，见 design）、`openspec/specs/tide-norm-injection/`、
  `openspec/specs/tide-review-role/`。
- **fleet-packs 仓**（跨仓）：`tide/tide-coding-roles/template.json` 的 `skills[]`+`agents[].persona`+`resources.skills`；
  `tide/tide-coding-fleet/template.json` reviewer `promptTemplate`；两包 `manifest.json` **只由
  `tooling/cast_fleet_template.py` 派生**（禁手改，见 tide-pack-change 技能）。
- **不改**：`finddata/constraints/`（工作区根，非仓）、根 `CONTEXT.md`、`AGENTS.md`——本 change
  只消费它们。
- **in-flight 靠边**：`openspec list` 中 `tide-blueprint-change-impact` 涉及 planner 岗的
  change 骨架——本 change 的闸 ① 会把「planner 在 ROLE_AGENTS 但不在 pack」判红；若那条
  change 先落 pack 加 planner agent，闸自动转绿。两条 change 对同一事实的两种处置（加 agent
  或删映射）**先落者为准**，另一方 rebase 时按闸输出调整，不互相假设。
