# Spec Delta

## MODIFIED Requirements

### Requirement: 六岗编制与职责互斥

潮汐舰队 MUST 由恰好六个权限角色组成，每个角色的职责边界互斥且在 persona 与 manifest 中同时声明：

| 角色 | MUST 能做 | MUST NOT 能做 |
|---|---|---|
| 调度岗 dispatch | 开波次、核定任务与簇、计算 eligible set、执法 WIP 上限 | 写代码、合并、裁决验收 |
| 提案岗 proposer | 从蓝图与代码扫描立 change | 实施 change、合并、归档 |
| 实施岗 implementer | 在锁定分簇与文件白名单内改代码、推分支 | 跨簇改动、合并 main、改他人分支 |
| 审核岗 reviewer | 审 spec 一致性、审工作区四条硬约束 | 改代码、合并、裁决业务价值 |
| 验证岗 verifier | 产 CI/探针/ego 证据、判完成判据 | 改代码、合并、修改验收标准 |
| 主理人 steward | 串行合并 main、发起并收口升级对话 | 越过验证岗自证完成、并行合并两批 |

六个权限角色 MUST NOT 被理解为每一波必须启动六个常驻回合。运行时拓扑 MUST 由 1 个 conductor（兼调度与主理人权限）、N 个 ACP worker（实施）与确定性 gate 组成；conductor 的合并动作 MUST 以 gate 证据为前提，MUST NOT 因合并权限合并而跳过证据。

#### Scenario: 岗位越界被拒

- **WHEN** 实施岗尝试向 `main` 提交，或其工具面中出现合并类能力
- **THEN** 该回合 MUST 被拒绝并记录越界事件，波次台账该岗位标记为 `blocked`

#### Scenario: 六岗缺一不得开波

- **WHEN** 舰队声明中的权限角色集合不足六个
- **THEN** 开波 MUST fail-loud 拒绝，列出缺失角色

#### Scenario: 不得以六个常驻回合运行

- **WHEN** 一波的运行时物化要求六个岗位各起一轮常驻回合
- **THEN** 判定为把权限角色误当运行时拓扑，须改为 conductor + ACP worker + gate

#### Scenario: conductor 合并仍需证据

- **WHEN** conductor 在 gate 未给出 pass 时尝试合并
- **THEN** 合并 MUST 被拒绝，台账记录缺失的证据项

### Requirement: 实施岗以外部 coding harness 执行

实施岗 MUST 在其 agent 声明中写 `harness: "claude-code"`（`lib/harness-catalog.json` 在册且 verified），代码执行 MUST 由该 harness 的真实进程承担；平台内 MUST NOT 自建 spawn 构建器或执行器协议。一个实施任务 MUST 对应一个 ACP session，session MUST 在租约工作台内启动，岗位 persona 与工具面 MUST 在 session 启动前物化到该工作台，MUST NOT 依赖 ACP 的 per-session persona。

#### Scenario: harness 未在册即拒绝发布

- **WHEN** 实施岗声明的 harness 名不在 `harness-catalog.json` 中，或该 harness 未 verified
- **THEN** pack 发布 MUST 被拒，错误点名 harness 名与状态

#### Scenario: 执行确为真进程

- **WHEN** 实施岗完成一个回合
- **THEN** 回合记录 MUST 带该 harness 的进程证据（ACP 会话标识或等价物），仅有平台内模拟不得计为完成

#### Scenario: 一任务一 session

- **WHEN** 一个实施任务被领取
- **THEN** 只启动一个 ACP session，其工作目录是租约工作台，且可读到该任务卡与该岗位 persona

#### Scenario: session 消失不等于代码失败

- **WHEN** ACP session 被杀死或进程退出
- **THEN** 本次尝试按租约过期/中断结算，任务回到可领取状态，不计入代码失败

### Requirement: 分簇锁（cluster lock）

实施岗成员 MUST 携带 `clusterId`。任一分簇在任一时刻 MUST NOT 有超过一名 active 实施岗。若分簇被拆成多个文件不相交的任务切片，每个切片 MUST 持有各自独立的工作台租约，且切片之间的文件白名单交集 MUST 为空；文件白名单相交的切片 MUST NOT 并行。

#### Scenario: 并发领取同一分簇被拒

- **WHEN** 第二名实施岗尝试领取已被领取的分簇
- **THEN** 领取 MUST fail-loud 拒绝，返回持有者身份与领取时间

#### Scenario: 文件不相交切片可并行

- **WHEN** 同一分簇被拆成两个文件白名单交集为空的切片
- **THEN** 两个切片 MAY 各自持有独立工作台租约并行执行，分簇锁不误判为双领

#### Scenario: 文件相交不得并行

- **WHEN** 两个切片的文件白名单存在交集
- **THEN** 它们 MUST 保持串行，第二个切片进入等待而不是领取

#### Scenario: 锁释放后可再生效

- **WHEN** 持有者回合结束、标记 `merged` 或 `blocked` 释放锁
- **THEN** 该分簇 MUST 可被重新领取

### Requirement: 波次台账

波次状态 MUST 以与舰队同库的本地事务性台账为权威，至少含 wave、cluster、changeIds、task 引用、claim（agent/role/branch/startedAt）、status、escalations[]。fd-memory 的 shared 页面 MUST 只是该台账的投影，可用于召回与叙事，MUST NOT 作为 claim、lease 或完成判定的权威。`lib/applied-ledger.js`（pack 应用台账）MUST NOT 被复用为波次台账。

#### Scenario: 台账可重建

- **WHEN** 从权威台账读取某波次的全部记录
- **THEN** MUST 能无歧义重建该波次的每个 claim、每个 change/task 的状态与全部升级记录

#### Scenario: 双写被拒

- **WHEN** 同一 change 同时出现在两个不同分簇的 claim 中
- **THEN** 台账写入 MUST 被拒绝并点名冲突的两簇

#### Scenario: 投影落后不改变判定

- **WHEN** fd-memory 投影尚未写入或读取失败
- **THEN** claim、lease 与完成判定 MUST 仍以权威台账为准，MUST NOT 因投影缺失而放行或阻断

## ADDED Requirements

### Requirement: 角色技能随包物化，不得只靠 persona 口令

每个运行时角色 MUST 在 pack 的 `skills` 中声明其职责所需的技能，并用 `resources.skills` 收窄到本岗。涉及 OpenSpec 的角色（conductor、proposer、worker、reviewer、verifier、steward）MUST 带 `tide-openspec-workflow` 技能；技能正文 MUST 随包发布，并在 session 启动前物化到工作台的 `.claude/skills/<name>/SKILL.md`。物化失败或所需技能缺失时，角色 MUST fail-loud 拒绝开波或领取，MUST NOT 仅凭 persona 中的命令名猜用 `openspec`。

#### Scenario: 无技能不得开波

- **WHEN** pack 的 `skills` 为空或某角色所需的 `tide-openspec-workflow` 未声明
- **THEN** 开波/领取 MUST 被拒绝，错误点名缺失技能，不进入执行

#### Scenario: 技能随包落到工作台

- **WHEN** 角色 session 启动
- **THEN** 工作台 `.claude/skills/tide-openspec-workflow/SKILL.md` 存在，frontmatter 含 name 与 description，正文可被角色读取

#### Scenario: 带资源的技能不能被截断

- **WHEN** 技能声明 `files`（`scripts/`、`references/`、`assets/`）
- **THEN** ACP 工作台 MUST 写全树，不只 `SKILL.md`；缺任一文件或路径越界时判红，MUST NOT 让角色拿到「有说明书没脚本」的技能

#### Scenario: 负例——persona 提到命令不等于有技能

- **WHEN** manifest 的 `skills` 为空但 persona 里写了 `openspec validate --strict`
- **THEN** 判定为「有口令无知识」，发布门 MUST 判红并要求补技能正文

### Requirement: 逐岗工具面按证据职责最小授权

每个角色 MUST 声明自己的 MCP 工具面与内置工具面，按「本岗要产出什么证据」授权，MUST NOT 六岗同面。conductor MUST 只有派发与只读舰队工具，MUST NOT 改代码或开浏览器；worker MUST 有代码工具与浏览器交互面，MUST NOT 合并、归档或改舰队编制；reviewer/verifier MUST 只读代码面，verifier 可开浏览器，二者 MUST NOT push；steward MUST 只有合并/归档/看板面，MUST NOT 改代码或开浏览器。`fleet`/`fleet-architect` 的自动 bridge 行 MUST 同样按角色收窄，MUST NOT 让执行岗拿到 `fleet_apply`。浏览器 lane 缺失时，需要浏览器的角色 MUST fail-loud 或走 `request_input`，MUST NOT 以「看代码」冒充 UI 验收。

#### Scenario: 执行岗拿不到舰队编制权

- **WHEN** manifest 生成 worker 的 MCP 行
- **THEN** worker 的 `fleet-architect` 工具面为空，调用 `fleet_apply` 被拒；conductor 只保留 `fleet_list`/`fleet_spec_read`/`fleet_turns_read`

#### Scenario: 只读审核不能被内置工具绕过

- **WHEN** reviewer/verifier 的 session 启动
- **THEN** `Edit`/`Write`/`NotebookEdit`/`git push` 在工具面被拒绝，只读由工作台与凭据双重保证，不只是 persona 文字

#### Scenario: 浏览器缺失不得静默

- **WHEN** `playwright` lane 未供给且 verifier 需要跑核心流程
- **THEN** verifier MUST 报 `BROWSER_NOT_WIRED` 或用 `request_input` 请人登录/接管，MUST NOT 声称已验收

