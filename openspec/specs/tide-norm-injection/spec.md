# tide-norm-injection Specification

## Purpose
「tide 的机制里缺一个规范的机制，包括技术规范和词汇规范——grilling 是有的， 我们的系统（CONTEXT.md 语言节 / constraints / AGENTS.md）也有，但 tide 不是默认有。」

## Requirements

### Requirement: 规范承载技能 `tide-norm-carrier` 内联声明

`tide-coding-roles` pack 的 `template.json` SHALL 在 `skills[]` 新增技能 `tide-norm-carrier`，正文（`content`）以 YAML frontmatter（name/description）开头，正文总长 MUST ≤2_500 字符（预算依据见 `facet/cli/facet.js` 的 `PACK_PROMPT_SKILL_BUDGET`，24_000 字符/session）。

#### Scenario: 技能内联且长度受控

- **WHEN** 检查 `fleet-packs/tide/tide-coding-roles/manifest.json` 的 `skills[]`
- **THEN** 存在 `name: "tide-norm-carrier"` 且 `content` 非空、含可解析 frontmatter、正文长度 ≤2_500

### Requirement: 承载技能含词汇与指针两种形态

`tide-norm-carrier` 正文 SHALL 含两节：**词汇规范节**内联根 `CONTEXT.md`「品牌与公开面」Language 节与 `paas-tide/CONTEXT.md` Language 节的「正名 / _Avoid_ 反名」对（每对一行，节首注明来源与刷新判据）；**技术规范节**保留指针形态（`AGENTS.md` 章节标题、`constraints/<name>.md`、`docs/runbooks/<name>.md`），每条 MUST 带可复跑的判据命令。技术规范 MUST NOT 整段复制权威源正文（防第二真源）。

#### Scenario: 词汇对与来源一致

- **WHEN** 运行 `node scripts/check-tide-norm-drift.mjs`
- **THEN** 技能词汇节的正名集合与根 `CONTEXT.md` Language 节 + `paas-tide/CONTEXT.md` Language 节的正名集合并集逐项相等（条数差 >0 或任一正名缺失即红）

#### Scenario: 源缺失时报 BLOCKED 不自造

- **WHEN** worker 在目标仓里找不到技能指针指向的 `AGENTS.md` 章节或 `constraints/<name>.md`
- **THEN** 技能正文要求报 BLOCKED 并点名缺失文件；该行为 MUST NOT 被 gate 判为 pass（gate 只认判据命令的退出码）

### Requirement: 四岗默认注入规范承载技能

`tide-coding-roles` pack 的 `implementer` / `reviewer` / `verifier` / `proposer` 四岗 `resources.skills` SHALL 各含 `tide-norm-carrier`；`tide-dispatch` 与 `tide-steward` MUST NOT 声明它。`server/tide-topology.js` 中凡按技能名做 duty 校验的常量 MUST 与 pack 声明双处一致（沿用既有双账纪律，不新增第三处）。

#### Scenario: 四岗声明、两岗不声明

- **WHEN** 检查 pack `agents[]` 的 `resources.skills`
- **THEN** 四岗各含 `tide-norm-carrier`；`tide-dispatch`、`tide-steward` 不含

#### Scenario: 注入预算不越界

- **WHEN** 用 `buildPackSystemPrompt` 分别对四岗组装系统提示
- **THEN** 每岗技能正文注入总字符数 ≤24_000；任一岗越界即红并点名词

#### Scenario: 物化后正文真落地

- **WHEN** 用 `materializeAcpWorkspace` 以 `harnessName: "acp-claude-code"` 物化 implementer
- **THEN** 工作区 `.claude/skills/tide-norm-carrier/SKILL.md` 存在、frontmatter 可解析、正文含至少 3 组 `_Avoid_` 对

### Requirement: 漂移闸四组一致性

paas-tide 仓 SHALL 提供 `scripts/check-tide-norm-drift.mjs`（只读 pack manifest + 调本仓已有实现，零网络零 token），判四组：①`PACK_AGENT_ROLES` 与 pack `agents[].id` 双向包含；②persona/技能/`promptTemplate` 中的「N 条硬约束」常量 == `finddata/constraints/*.md` 实有文件数；③声明 `tide-norm-carrier` 的岗位集合 == 四岗；④词汇节正名集合 == 两份 CONTEXT Language 节并集。退出码 0=全绿 / 1=至少一组不成立（逐组点名）/ 2=用法或环境错误（pack 或 constraints 目录缺失，MUST NOT 静默绿）。

#### Scenario: 四组全绿

- **WHEN** role 集合对齐、约束数 5、四岗声明、词汇对一致
- **THEN** `node scripts/check-tide-norm-drift.mjs` 退出 0

#### Scenario: 岗位集合漂移必红

- **WHEN** 夹具把 `ROLE_AGENTS` 临时删去 `planner` 一行或把 pack 某岗 id 改名
- **THEN** 闸 rc=1 并点名 `planner`/该岗；还原后 rc=0（负向自证落 `scripts/test-check-tide-norm-drift.mjs`，进 unit 车道）

#### Scenario: 约束数漂移必红

- **WHEN** 夹具把 reviewer 文本临时改成「四条」或向 constraints 临时加第 6 个文件
- **THEN** 闸 rc=1 并打出两个数字

### Requirement: 漂移闸进 CI 且缺检出明说跳过

闸 SHALL 进 CI gates job：先跑 `--self-test`（四组负向夹具，红绿自证不依赖真 pack）；真 pack 存在时判四组、任一红 rc=1；pack 检出缺失时按 `check-skill-pointer-validity` 既有口径打 `::warning` 并 rc=0（环境事实，明说跳过，MUST NOT 静默绿）。

#### Scenario: pack 缺检出时明说跳过

- **WHEN** CI runner 上 `FLEET_PACKS_ROOT` / `TIDE_PACK_DIR` 不存在
- **THEN** 打 `::warning` 并以 rc=0 结束；同一 runner 上 `--self-test` MUST 仍跑夹具

#### Scenario: 真 pack 在时红不豁免

- **WHEN** pack 检出存在且任一组不成立
- **THEN** step MUST rc=1，MUST NOT 以 warning 放行

### Requirement: doubao 类 harness 的落地面诚实标注

本 change MUST NOT 声称规范在无 instructionsFile / 无 skillsDir 的 harness（`doubao` 的 catalog `install` 为 `null`）上「可见」。物化探针在 `materializeAcpWorkspace` 返回的 `unmapped` 含 `skills` 时 MUST 记「规范未落地（bare harness）」；doubao 上规范是否经 `--runner facet` 的 ACP systemPrompt 通道到达模型作为独立 env-gated 卡，未取证前 MUST NOT 写成 pass。

#### Scenario: bare harness 不冒充落地

- **WHEN** 对 `doubao` 物化并检查 `unmapped`
- **THEN** `unmapped` 含 `skills`（或 `persona`），产物 MUST 记「未落地」事实；漂移闸的物化探针 MUST NOT 对 bare harness 给出「正文落地」结论
