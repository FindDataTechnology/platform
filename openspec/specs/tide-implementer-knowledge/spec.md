# tide-implementer-knowledge Specification

## Purpose
定义实施岗的三层知识面契约：仓规反射（`tide-repo-discipline`）、约束反射（`tide-constraint-reflex`）、范式件使用契约（`tide-components-contract`）——三件内联技能作为索引与触发表，权威在 `AGENTS.md`/`constraints/`/`docs/runbooks/`/facet-components 包，不复制正文。

## Requirements

### Requirement: 实施岗拥有三件知识技能

`tide-coding-roles` pack SHALL 内联声明三件技能并令 implementer 的 `resources.skills` 引用：
- `tide-repo-discipline`：本仓开发纪律速查（新增测试必须进车道、Dockerfile COPY 白名单、本机绿≠CI 绿、冲突解决纪律、git add 纪律、worktree 纪律）
- `tide-constraint-reflex`：五条工作区硬约束的触发反射（何时会踩、看到什么信号、停手做什么）
- `tide-components-contract`：facet-components 范式件使用契约（读 capability-index 选组件、schema 写配置、不 fork、CSS 变量注入）

#### Scenario: 三件技能内联且被引用

- **WHEN** 检查 pack manifest
- **THEN** `skills[]` 含三件且各有非空 content；`agents[tide-implementer].resources.skills` 含全部三件（与原 tide-openspec-workflow 共四件）

#### Scenario: 其他岗不受影响

- **WHEN** 对比变更前后 proposer/dispatch/reviewer/verifier/steward 的 skills
- **THEN** 逐字段一致（三件只进 implementer）

### Requirement: 技能是索引不复制正文

每件技能的每条规则 SHALL 指向权威源（`AGENTS.md` 的章节标题、`constraints/<name>.md`、`docs/runbooks/<name>.md`、或 facet-components 包的 fix 路径）；技能正文 MUST NOT 整段复制权威源文本（防第二份真源漂移）。指针 SHALL 使用「文件名 + 章节标题」形态，MUST NOT 使用行号。

#### Scenario: 指针形态

- **WHEN** 检查技能正文中的引用
- **THEN** 全部是「文件 + 章节标题」形态（如 `AGENTS.md`「Gotchas」），无行号引用

#### Scenario: 指针有效性可检

- **WHEN** 跑指针有效性检查（对每个指针的标题在源文件中 grep 存在性）
- **THEN** 全部命中；任一失效即报出（源文件章节被改名/移动时抓得到）

### Requirement: 仓规技能覆盖真实踩坑形态

`tide-repo-discipline` SHALL 至少覆盖本仓一周内真实发生的五类形态：① 新测试未进车道（`unit-shard.mjs` 的 `UNIT_DIRS` 谓词盲区）；② Dockerfile COPY 白名单漏文件（镜像 crashloop）；③ 本机绿≠CI 绿（残留进程/符号链接假绿）；④ 冲突解决禁 `--theirs`/`-X theirs` 整文件回退；⑤ `git add` 禁 `-A/-u`、只 add 自己文件。每条 SHALL 给「违规现象 / 正确做法 / 判据在哪」三列。

#### Scenario: 五类全覆盖

- **WHEN** 逐条核技能正文与五类形态
- **THEN** 每类均可在技能中找到三列条目

#### Scenario: 判据指向可执行

- **WHEN** 涉「测试进车道」条目
- **THEN** 给出验证命令（如 `node --test scripts/test-unit-shard-coverage.mjs` 或谓词检查），可复制执行

### Requirement: 范式件契约与承载技能互引

`tide-components-contract` SHALL 与 `tide-platform-map`（若存在）互相指路：前者教「用对姿势」（不 fork、props 契约、schema 校验、CSS 变量），后者教「查什么有可拼」（catalog 物种）。两者 MUST NOT 重复同一段内容。若 `tide-platform-map` 尚未落地（在途 change），本技能独立可用，指路行降级为可选。

#### Scenario: 互引不重复

- **WHEN** 对比两技能正文
- **THEN** 无大段重复；各有向对方的单行指路（或该行按条件省略）

### Requirement: persona 指引与阻塞信号对齐

implementer persona SHALL 增一条开工前置：「开工前必读 resources.skills 中的 repo-discipline 与 constraint-reflex；做 UI 任务必读 components-contract」；其「阻塞处理」五类信号 SHALL 与 `tide-constraint-reflex` 的触发信号一致（同一组信号两处同数，防漂移）。

#### Scenario: 前置可查

- **WHEN** 检查 persona
- **THEN** 含开工前置句与三技能名

#### Scenario: 两处同数

- **WHEN** 对比 persona 的阻塞五类与 constraint-reflex 的触发信号
- **THEN** 一一对应（枚举名可不同，语义须同）

### Requirement: 真跑验收可见纪律生效

验收 SHALL 包含一轮真实 implementer 运行：其产出中可见至少一处纪律生效的证据（如新增测试被加入车道并跑绿、提交前有过残留进程检查、或 UI 任务引用了 capability-index），命令与输出摘录进 notes。MUST NOT 以「技能已声明」代替。

#### Scenario: 一条纪律真生效

- **WHEN** 真跑一轮实施任务
- **THEN** notes 中有至少一条「技能规则 → 实际行为」的对应证据
