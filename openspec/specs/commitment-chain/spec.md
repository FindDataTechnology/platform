# commitment-chain Specification

## Purpose
可验证承诺链是 Tide 的领域模型底座：把「承诺（Spec）—行动（Change）—判定标准（VerifyCondition）—事实（Evidence）—裁决（Decision）」定义为五类有独立 ID 与生命周期的一等公民，用可机器校验的关系断言 A1–A12 锁定它们之间的合法关系与流转，使每一次软件变更都沿一条可查询、可复现、可审计的链闭合。

## Requirements

### Requirement: 五类一等公民各有独立 ID 与生命周期

`Spec`（`spec:<capability>`）、`Change`（`change:<change-id>`）、`VerifyCondition`（`vc:<scope>/<key>`，改判据加 `@n`）、`Evidence`（`ev:sha256:<12hex>`）、`Decision`（`dec:<change-id>/<n>`）MUST 各有唯一 ID、签发/生产主体、生命周期与不可变字段；对象间 MUST 以 ID 引用，Change MUST 引用 ≥1 个 active Spec（A1）。ID MUST NOT 复用。生命周期：Spec `draft→active→superseded→retired`；Change `proposed→in_progress→verifying→decided→landed|abandoned`；VerifyCondition `active→stale→retired`；Evidence 只追加；Decision `issued→active→expired|revoked|superseded`。

#### Scenario: 五段链可查

- **WHEN** 运行 `node scripts/tide-commitment-chain.mjs --file <chain.json> --json`
- **THEN** 输出五段节点（specs / change / verifyConditions / evidence / decisions），每节点带独立 ID 与状态；任一段为空时 `missing[]` 点名该段

#### Scenario: 无 ID 的附属材料不算一等公民

- **WHEN** 链文档只有 change 对象，而 notes/verify 文本没有 `ev:` ID、没有 `vc:`、没有 `dec:`
- **THEN** `missing` 列出 `verify-condition` / `evidence` / `decision` 三段，`ok=false`，不得把纯文本当证据或裁决

### Requirement: [A2] VerifyCondition 必须可执行

每条 active `VerifyCondition` MUST 带 `kind`、`target`（真实命令、探针或端点）、`expect`（可判定的期待值）与 `bound_to`（所属 Spec / Change 的 ID）。缺任一要素、或只有自然语言陈述没有可执行判定点的 MUST 判非法；模型自评或 LLM-as-judge 打分 MUST NOT 作为唯一判定点。被 Evidence 引用后 `kind` / `target` / `expect` MUST 冻结；要改 MUST 新建版本 ID 并把旧条目标 `retired`。

#### Scenario: 纯文字条件被拒

- **WHEN** 一条 VerifyCondition 只有 statement，无 kind / target / expect
- **THEN** `lintChain` 报 `A2` violation 并点名该条

#### Scenario: 改判据新建版本

- **WHEN** 已被 Evidence 引用的条件需要改 target
- **THEN** 旧 ID 保留并标 `retired`，新条用 `vc:<scope>/<key>@2`，旧 Evidence 仍绑定旧 ID

### Requirement: [A3][A4][A9] Evidence 只追加、内容寻址

`Evidence` MUST 恰好绑定一条 `VerifyCondition`（`vc`），并带 `commit`、`run_id`、`observed`∈{`pass`,`fail`,`undetermined`}、`reproduce` 与执行上下文（harness、时间）；ID MUST 由内容 sha256 派生（`ev:sha256:<12hex>`）。Evidence 写入后 MUST 不可修改、不可删除；同内容重复写入 MUST 幂等返回同一 ID。同一条 Evidence 可被多个 Decision 或 Change 引用，引用关系 MUST 可反查。

#### Scenario: 同内容重复写入幂等

- **WHEN** 同一 vc、同一 commit、同一 run 的相同 observed 再写一次
- **THEN** 返回同一 `ev:sha256:` ID，不产生第二条

#### Scenario: 改证据被拒

- **WHEN** 试图修改或删除已落盘的 Evidence
- **THEN** 拒绝并报 `A4` violation

#### Scenario: 一条证据被多处引用可反查

- **WHEN** 两个 Decision 的 `cites` 都包含同一 `ev:` ID
- **THEN** 按该 ID 反查得到两个引用者，不报重复或冲突（A9）

### Requirement: [A5][A11] 裁决必须引用完整证据

`Decision` MUST 有具名 `issuer`（岗位或人）、`verdict`∈{`approve`,`reject`,`defer`,`escalate`,`revoke`}、非空 `rationale`、`issued_at` 与 `cites`。`approve` MUST 引用 ≥1 条 Evidence，且所引 Evidence 的 `vc` 集合 MUST 覆盖该 Change 解析后的全部必需 VerifyCondition、每条 `observed=pass`；缺一条即该 Decision 非法。`reject` MUST 带 `reason_code`∈{`implementation-defect`,`verify-defect`,`env-flake`,`spec-gap`}。

#### Scenario: 证据不覆盖不得 approve

- **WHEN** change 有 3 条必需 vc，approve Decision 只引用了 2 条 pass Evidence
- **THEN** `lintChain` 报 `A5` violation，该 Decision 判非法

#### Scenario: reject 必须归因

- **WHEN** reject Decision 缺 `reason_code` 或其值不在闭集
- **THEN** 判非法并报 `A11` violation，点名缺失字段

### Requirement: [A6][A7][A8] 无有效 approve Decision 不得 landed

`Change` 进入 `landed` MUST 以一条 active、未过期、未被 revoke 的 `approve` Decision 为前提；被引 Evidence 的 `commit` MUST 等于或可追溯到该 Change 当前交付 commit（A6），早于 base 的 MUST 重新产出。无 Decision、过期、撤销或证据不覆盖 MUST NOT landed（A7）。撤销 MUST 追加 `revoke` Decision（`revokes` 指向原 Decision ID）并保留原 Decision 与 Evidence，MUST NOT 删除历史（A8）。

#### Scenario: 缺裁决不放行

- **WHEN** Change 无 approve Decision 却要 landed
- **THEN** `lintChain` 报 `A7` violation、`missing` 含 `ring:"decision"`、CLI exit 1

#### Scenario: 撤销后失去落地资格

- **WHEN** 原 approve Decision 被一条 `revoke` Decision 指向
- **THEN** 该 Change 失去落地资格，原 Decision 与 Evidence 仍可查（A8）

#### Scenario: 旧 commit 的证据不顶用

- **WHEN** 引用的 Evidence.commit 不是该 Change 当前交付 commit 且不可追溯
- **THEN** 报 `A6` violation，不得据此 approve

### Requirement: [A10][A12] 三值判定与 legacy 不伪造

VerifyCondition 的判定 MUST 只产出 `pass` / `fail` / `undetermined` 三值；`undetermined` MUST NOT 被任何环节折算为 `pass` 或 `fail`（A10）。迁移期历史 change 缺 Evidence MUST 标 `legacy-missing` 并保持缺环可见，MUST NOT 补造 Evidence 或 Decision（A12）；输入带 `legacyNotes` 且无 `ev:` Evidence 时，`missing` 该项 reason MUST 为 `legacy-missing`。

#### Scenario: 判不出不折成通过

- **WHEN** 一条 VerifyCondition 的执行结果为 `undetermined`（如探针未接线）
- **THEN** 不得把它写成 `pass` 或 `fail`；依据它的 approve Decision 判非法

#### Scenario: 历史缺证不补造

- **WHEN** 链文档 `evidence: []` 且 `legacyNotes: ["notes/verify-1797803410850.md"]`
- **THEN** `missing` 含 `{ring:"evidence", reason:"legacy-missing"}`、`ok=false`，不生成任何 Evidence / Decision 记录

### Requirement: 链文档形状、lint 与只读 CLI

链文档 MUST 是 JSON 对象 `{schema:"tide-commitment/v0", change:{id, specs:[...], head, ancestors?:[...]}, verifyConditions:[...], evidence:[...], decisions:[...]}`（`legacyNotes` 可选）；`lintChain(doc)` MUST 逐条检查 A1–A12 并返回 `{ok, violations:[{code, path, message}], missing:[{ring, reason}]}`，缺项 MUST fail-closed 报 violation 而非跳过。`scripts/tide-commitment-chain.mjs --file <path> --json` MUST 只读（不写台账、不改任何文件）；`ok=true` exit 0，否则 exit 1。

#### Scenario: 规则可按编号追

- **WHEN** 传入 `decisions: []` 的链文档
- **THEN** `violations` 含 `code:"A7"`，`missing` 含 `ring:"decision"`，CLI exit 1

#### Scenario: 只读

- **WHEN** 对比运行前后的工作区与台账
- **THEN** 无任何写入、无事件

### Requirement: 声明版本与维护策略

声明版本 MUST 用 `tide-commitment/v0` 标识；新增可选字段 MUST 升 minor（v0.x），改变既有断言或语义 MUST 升 major（v1.0）；旧字段 MUST 至少保留 1 个 minor 版本的兼容读取期。ID MUST NOT 复用，Evidence 只追加不删改，退役对象保留可查。

#### Scenario: 改断言升 major

- **WHEN** 修改 A5 的覆盖规则而非新增可选字段
- **THEN** 声明版本号升为 `tide-commitment/v1.0`

#### Scenario: 新增可选字段只升 minor

- **WHEN** 给 Decision 增加可选字段 `expires_at` 且不改任何断言
- **THEN** 版本号为 `tide-commitment/v0.1`
