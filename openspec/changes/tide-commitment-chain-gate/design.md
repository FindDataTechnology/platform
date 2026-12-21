# Design: tide-commitment-chain-gate — 把声明接进准入：落盘、读面、硬闸与首条真实链

## Context

- v0（`tide-commitment-chain-v0`）交付了纯函数 `lintChain`（A1–A12）与只读 CLI（`--file` 读一份调用方自己造的 JSON）。它能判一份链，但不回答三个问题：**链放哪**、**从哪读**、**判不过会怎样**。
- 本 change 是五步路线的第 2 步（真实 change 竖切片）：落盘形态冻结 + `--change` 读面 + A7 硬闸接入合并准入 + 用 v0 自己作为第一条真实链 dogfood。

## Decisions

### D1 落盘形态：`openspec/changes/<change-id>/commitment.json`（随 change 归档）

- 选它而不是独立的 `vc:/ev:/dec:` 三张表或自建目录：change 目录是 openspec 的天然聚合根，归档（`archive/YYYY-MM-DD-<id>/`）自动带走，整个 change 的证据链在一个地方可审计；不引入新存储与迁移。
- `change.id` / `change.specs` 允许省略：change 目录就是事实来源（`change:<change-id>`、`specs/<capability>/` → `spec:<capability>`），避免 proposal/spec 目录与 commitment.json 两处抄写漂移；已写明值不被覆盖，显式优先。
- 归档后查找规则：active 根优先，其次 `archive/` 下 `<id>` 或 `*-<id>` 目录。

### D2 `--change` 读面复用同一套 `buildOutput`

- `--file` 与 `--change` 输出同一个投影（schema/ok/specs/change/verifyConditions/evidence/decisions/missing/violations），消费方不用区分来源；`--change` 用 `resolveOpenspecRoots()`（同 `tide admit` 的 archive 查找），所以测试可以继续用 `TIDE_OPENSPEC_LOCAL_ROOT` 隔离夹具。
- 未声明 `commitment.json` 或读/解析失败 → exit 2（用法/输入错误），不是「链不 ok」的 exit 1：没声明不等价于坏链（D3）。

### D3 硬闸是 opt-in：未声明 = 存量判据原样

- 把「没有 commitment.json」当缺链拦下会瞬间冻结全部存量 change（Tide 里绝大多数 change 没有 v0 链，属于 `legacy-missing` 语义，A12 明确要求不补造）。所以硬闸只在**声明了** `commitment.json` 的 change 上生效：`loadCommitmentGate` 未声明返回 `null`，`mergeGateFor` 对 `commitment === null` 走原路径、byte-for-byte 不变。
- 声明了则 fail-closed：读不出、JSON 损坏、lint 有 violation 或缺环，一律 `ok:false` → `mergeGateFor` 的 `missing` 追加固定段名 **`commitment-chain`**。
- 为什么追加在既有 `missing[]` 而不是给 `--json` 加键：`tide-merge-admission-cli` 把 `--json` 键集钉死为 8 个（`test/tide-admit.test.mjs` 逐字断言），扩键是另一个 spec delta；`missing` 的段名语义就是「欠什么」，`commitment-chain` 让 `tide admit` 人读行直接印出缺失项，`tide-drive` 对 `— 可合` 的消费（`admitOk`）自动被挡住。
- 位置在 verify 段之后、F11 ci-only 降级之前：`onlyCiGateGaps` 只看 `:gate` 后缀，`commitment-chain` 不是 gate 缺口，所以 ci-only 降级不会替缺链兜底，也不用改 F11 判据。
- `tide-inspect.mjs` 的 stale-merge 判定也传同一把尺子：否则「admission NOW passes」会把被缺链挡住的 merge 卡误判为要清理的 stale 卡（同一判据两处用不同尺子就是 bug 源）。

### D4 硬闸挂载点与「landed」的现实语义

- Tide 的 `landed` 不是持久状态字（change 归档 + 台账行），准入的唯一收口是 `tide admit` 判词与 `tide-drive` 对 `ok` 的消费（steward 模式 `admitOk` 才触发 merge 收口）。所以 A7 硬闸在 `mergeGateFor` 落地就等于卡住 landed：判不过 → 不可合 → 不进 steward 合并收口。
- `tide-regate --merged HEAD` 这类「交付已在树」的确定性收口也受 `admitOk` 门控（drive 里先查 `c.admitOk`），不再单独加闸。档位保持「一个判据、一个来源」（`mergeGateFor`）。

### D5 dogfood：v0 自己就是第一条真实链

- `openspec/changes/tide-commitment-chain-v0/commitment.json` 用 v0 `tasks.yaml` 的三条验收命令做 3 条 active VerifyCondition，各配一条本机实跑的 pass Evidence（`ev:sha256:2abb9d950ad9` / `784ba86d964e` / `8eb9ac984be9`），1 条 `dec:.../1` approve Decision 引用三条（A5 覆盖齐全），`change.head` = 当前 HEAD `7e1cfba570` 与 Evidence.commit 一致（A6）。
- 诚实边界：工作树含未提交新增文件，Evidence 的 `note` 字段写明 `worktree dirty`；Decision 的 `issuer` 是 `role:tide-verifier`、rationale 写明由 main-agent 本机代行、未走台账波次；`change.state=decided` 而非 `landed`，此裁决只授权下一步落地，不假装已合入。
- 为什么用它而不是另挑一条历史 change：v0 的验收命令与本 change 的读面一一对应，证据可复现（reproduce 字段即命令），把「声明自己的链」作为第一份样本最自洽。
- 本 change 自己也带一份 `commitment.json`（`openspec/changes/tide-commitment-chain-gate/commitment.json`）：3 条 VC 对应 `tasks.yaml` 的 1.1 / 1.2 / 2.1 验收命令，同样 3 Evidence + 1 approve；它**省略** `change.id` 与 `change.specs`，用来在真实数据上实测 D1 的目录补全（读回 `change:tide-commitment-chain-gate`、`["spec:commitment-chain"]`）。

### D6 与 frontier 的对比和取舍

- frontier 做法（形式化验证内核：判真与放行强绑定；SLSA：无 attestation 不得发布）都是「判据不进则出不去」。Tide 之前的 gap 是判据存在但准入路径不消费；本 change 用最小改面（一个可选参数 + 一个 missing 段名 + 两处调用点）把消费接上，且不打破存量契约。
- 为什么不做更重的方案（DB 表 / 独立服务 / 全量 change 强制补链）：v0 原则是「先影子、再硬闸、后自动化」；linter 未沉淀出稳定断言前全量强制只会制造大批假缺链。更简单的方案（只在 CLI 检查、不接准入）不达 lead_criterion——缺链仍可合。更重的方案（PG 表）超出竖切片，且会把「词表冻结」拖进迁移。

## Anti-goals（做错即失败）

- 让未声明 `commitment.json` 的存量 change 改变 admit 结果或 `--json` 键集（任何回归都算失败）。
- 让缺链 / 坏链 / 读不出链的**已声明** change 依然「可合」或 exit 0。
- 硬闸写盘、改 change 文件或写台账（`loadCommitmentGate` / CLI 必须纯读）。
- 把 `commitment.json` 做成第二份 proposal（重复维护 spec 清单且与 `specs/` 目录漂移——用目录补全规避，但显式写了就以显式值为准）。

## Risks / Trade-offs

- `resolveOpenspecRoots` 在 admit 里多跑一次扫描（每 change 一次 `existsSync` + 少数 `readdirSync`）；相对台账读是小头，必要时可复用 `admit` 已算的 `openspecRoots`（本实现已复用）。
- 文档漂移：`commitment.json` 的 `change.head` 不会自动跟随新 commit；A6 正是为此（重跑证据需刷新 commit）。
- 解析失败 fail-closed 可能误伤手写 JSON 的 change；错误信息经 `loadCommitmentGate.error` 与 `--change` 的 stderr 暴露。

## Migration Plan

- 纯增量、opt-in：未声明者零行为变化；回滚 = 删除新增文件并撤回 `mergeGateFor` / `tide.mjs` / `tide-inspect.mjs` 三处接线。
- 归档路径随 change 目录自动成立，无需迁移脚本。

## Open Questions

- `commitment.json` 的**写面**（谁生成、是否由 `tide` 子命令自动落链、波次收口时是否自动补 Evidence）留到后续 change；本切片只冻结读面与准入判据。
- A9 的跨 change 证据共享反查（同一 `ev:` 被多个 change 引用）目前是纯函数 `citationsOf`，尚无全局索引；等第二条真实链出现后再定。