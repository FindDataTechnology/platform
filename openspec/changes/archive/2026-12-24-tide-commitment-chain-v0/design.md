# Design: tide-commitment-chain-v0

## Context

- 动机见 proposal：Tide 只有 `spec`、`change` 是一等公民，`verify-condition`、`evidence`、`decision` 只是附属物。本设计回答三件事：五类一等公民长什么样、它们之间什么话合法（领域语言）、这份声明怎么维护。
- 现状锚点：
  - 判定标准原型：`openspec/changes/<change>/acceptance.yaml`（`{story, scenario, kind, target}`）；
  - 证据原型：`openspec/changes/<change>/notes/verify-<ts>.md` + `task_events.task.gate`；
  - 裁决原型：`tide admit --change <id>` 输出与 merge admission 事件。
- 不能破的既有契约：`openspec/specs/tide-verified-completion/spec.md`（`done` 只由 gate `pass` 产生、`unknown` 不折算）、`us-tide-steward-three-rows`（三行齐备才放行）。v0 是给这些已存在的裁判补「实体身份 + 关系断言」，不是另起一套。

## Goals / Non-Goals

**Goals**
- 冻结 `tide-commitment/v0`：五类一等公民、A1–A12 关系断言、维护策略。
- 用纯函数 `lintChain(doc)` + 只读 CLI 把断言变成可跑的读数（缺环与违规逐条给 A 编号）。
- 零写入：不改台账、不改状态机、不阻断任何现有流程。

**Non-Goals**
- 不重写 PG 台账 schema，不接 landed 硬闸，不动 `tide-regate` / `tide admit` / 派发。
- 不做 UI、不做通用审批流 / BPM、不要求全领域形式化证明。
- 不设计 Meta Team 的元规范（下一步）。
- v0 不规定持久化落盘形态（见 Open Questions）。

## 声明 v0（冻结候选）

### 五类一等公民

| 公民 | ID 形态 | 生产者 / 签发者 | 生命周期 | 被引用后冻结的字段 | 失效方式 |
|---|---|---|---|---|---|
| **Spec** 承诺 | `spec:<capability>` | proposer（人拍板） | `draft → active → superseded → retired` | ID、版本号、契约正文 | 新版 superseded；退役 retired，仅历史可读 |
| **Change** 行动 | `change:<change-id>` | proposer / 派发 | `proposed → in_progress → verifying → decided → landed \| abandoned` | ID、绑定的 Spec 集合 | 废弃 abandoned；落地后只读 |
| **VerifyCondition** 判定标准 | `vc:<scope>/<key>`（改判据用 `@n` 后缀） | verifier / spec owner | `active → stale → retired` | ID、`kind` / `target` / `expect` / `bound_to` | 过期 stale；被新版本替代 retired |
| **Evidence** 事实 | `ev:sha256:<12hex>`（内容寻址） | 验证执行器（gate / 探针 / CI） | 只追加，无状态 | 全部字段 | 不失效；其 `vc` retired 后不得被新 Decision 引用 |
| **Decision** 裁决 | `dec:<change-id>/<n>` | 具名主体：岗位 `role` 或人 | `issued → active → expired \| revoked \| superseded` | ID、`issuer` / `verdict` / `cites` / `rationale` / `issued_at` | 过期或 `revoke`（追加事件，不删原记录） |

**必需 VerifyCondition** = 该 Change 引用的 Spec 所绑定的 VerifyCondition ∪ 该 Change 自身绑定的 VerifyCondition（按 ID 去重）。

### 关系断言（领域语言，A1–A12）

| 编号 | 断言 | 谁判 |
|---|---|---|
| A1 | 归属：每个 Change MUST 引用 ≥1 个存在且 active 的 Spec | `lintChain` |
| A2 | 可判定：active Spec / verifying Change 解析后 ≥1 条合法 VerifyCondition（`kind`+`target`+`expect`+`bound_to`） | `lintChain` |
| A3 | 单点绑定：每条 Evidence 恰好绑定 1 条 VerifyCondition，带 `commit` / `run_id` / `observed` / `reproduce` | `lintChain` |
| A4 | 事实只追加：Evidence 内容寻址，不可改不可删，同内容重复写入幂等 | `lintChain` + 存储约定 |
| A5 | 裁决引用：`approve` 引用 ≥1 条 Evidence，`vc` 集合覆盖该 Change 全部必需 VerifyCondition 且每条 `observed=pass` | `lintChain` |
| A6 | 新鲜度：被引 Evidence 的 `commit` MUST 等于或可追溯到 Change 当前交付 commit | `lintChain` |
| A7 | 唯一放行：无 active、未过期、未被 revoke 的 `approve` Decision 的 Change MUST NOT landed | `lintChain`（下一竖切片接硬闸） |
| A8 | 撤销不删史：撤销 MUST 追加 `revoke` Decision，原 Decision 与 Evidence MUST 保留可查 | `lintChain` |
| A9 | 证据共享：同一条 Evidence 可被多个 Decision / Change 引用，引用关系 MUST 可反查 | `lintChain` |
| A10 | 三值判定：`observed` ∈ {`pass`,`fail`,`undetermined`}；`undetermined` MUST NOT 折算为 pass 或 fail | `lintChain` + 既有 gate |
| A11 | 拒因分类：`reject` MUST 带 `reason_code` ∈ {`implementation-defect`,`verify-defect`,`env-flake`,`spec-gap`} | `lintChain` |
| A12 | legacy 不伪造：缺 Evidence 的历史 change MUST 记 `legacy-missing`，MUST NOT 补造 Evidence / Decision | CLI 影子读数 |

### 系统目标与非目标（Tide 级）

- **目标**：每一次软件变更都沿「承诺（Spec）—行动（Change）—标准（VerifyCondition）—事实（Evidence）—裁决（Decision）」闭合，可查询、可复现、可审计、可回流反例。
- **非目标**：不做通用审批流；不以模型自评代替独立判定；不可判的显式 `undetermined`，不折算通过。

### 维护策略

- 版本：`tide-commitment/v0`；加可选字段升 minor（v0.x），改断言 / 语义升 major（v1.0）；旧字段至少保留 1 个 minor 的兼容读取期。
- ID 永不复用；退役不删除。
- Evidence 永久只追加，归档随 change 目录走，不做压缩重写。
- 词表冻结后，任何字段增删须走一份新的 change，不得口头改。

## Decisions

### D1 五类，不多不少
「承诺 P 由行动 C、按标准 V、凭事实 E、由 D 裁决」是任意一次可核验判定的最小语法：缺 V 不能判，缺 E 不能答「凭什么」，缺 D 不能答「谁负责、能否撤销」。被否：把 V 拆成 check+threshold（v0 过重）；把 E 与 D 合成「审批记录」（事实与权责混淆，撤销会污染事实）。

### D2 VerifyCondition 必须可执行；人的判断走 Decision
VC 必须有 `kind` / `target` / `expect`，纯自然语言陈述非法；模型自评或 LLM-as-judge 打分不得作唯一判定点——这是「生成器与验证器解耦」的最小落地。被否：允许 `kind: manual` 人工口供；人工判断的合法位置是 Decision（署名、理由、可 revoke）。

### D3 Evidence 与 Decision 分离：不可变、内容寻址、可被多对象引用
Evidence 只记事实（`ev:sha256:<12hex>`，同内容同 ID），是否放行只由 Decision 说。被否：证据留在 change 的 notes 文本里（不能被独立引用 / 反查）；把 verdict 写进 Evidence（事实与裁决混为一体）。

### D4 Decision 是可撤销的权责事件
Decision 必须有具名 issuer、verdict、cites、rationale；撤销 = 追加 revoke 事件，原记录不删（A8）。被否：用 change 的 status 字段表示批准（不留主体、时间、依据与范围）。

### D5 v0 不改状态机：链是既有事实的投影（影子、只读）
`tide-verified-completion` 与 `tide admit` 的判据原样保留；`tide-commitment-chain` 只读输入链文档、输出读数与 exit code，不写任何东西。被否：立刻建 PG 新表 + 改派发（成本大、收益未证，且会与在途卡冲突）。

### D6 迁移期不补造证据（A12）
历史 change 只有 notes 没有 `ev:` → 标 `legacy-missing`，缺环保持可见；不得为了「链好看」补 Evidence / Decision。被否：按历史笔记批量生成 Evidence（伪造 provenance，破坏模型可信度）。

### D7 声明本体是能力规格，不是文档
`tide-commitment/v0` 的词表、断言、维护策略写进 `commitment-chain` 能力规格（归档进 `openspec/specs/commitment-chain/spec.md`），不是随手 markdown：它要被 `openspec validate --strict` 与 `lintChain` 当契约读。

## Risks / Trade-offs

- [词表过重、卡死流程] → v0 只读影子，不接硬闸；CLI 只答「缺哪几环」。
- [断言实现与词表漂移] → lint 纯函数 + 每条断言一个红 / 绿用例；`openspec validate --strict` 守 spec 本体。
- [旧 acceptance.yaml / notes 双轨] → v0 只认带 `ev:` ID 的为 Evidence；笔记只触发 `legacy-missing`，不混算。
- [把声明写成又一篇无人读的文档] → spec 里每条 Requirement 都绑定 `lintChain` 的 A 编号与 Scenario，可判红。

## Migration Plan

1. 本 change：冻结词表 + `lib/commitment-chain.js`（schema / lint / missing）+ `scripts/tide-commitment-chain.mjs`（只读 CLI）+ 测试。
2. 下一 change（竖切片）：选一条真实 change 走通五段链，把 A7 接成 landed 硬闸；`vc:` / `ev:` / `dec:` 的落盘形态在那一份里定并冻结。
3. 回滚：本 change 只新增文件，删除即回滚，零存量数据变更。

## Open Questions

- v0 的 `vc:` / `ev:` / `dec:` 持久化落盘形态（独立文件 vs change 目录内 YAML）不在本 change 范围；由下一竖切片 change 决定并在实现前冻结。（已由 `tide-commitment-chain-gate` D1 冻结：`openspec/changes/<change-id>/commitment.json`。）