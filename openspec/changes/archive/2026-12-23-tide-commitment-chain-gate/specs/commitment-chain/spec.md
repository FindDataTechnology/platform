# commitment-chain delta（tide-commitment-chain-gate）

## ADDED Requirements

### Requirement: 承诺链落盘于 change 目录且可由目录补全

声明了 v0 链的 change MUST 在 `openspec/changes/<change-id>/commitment.json` 存放一份 `tide-commitment/v0` 文档；归档时 MUST 随 change 目录迁入 `openspec/changes/archive/YYYY-MM-DD-<change-id>/`。`change.id` 与 `change.specs` 可省略：读取方 MUST 以 change 目录补全（`change:<change-id>`、`specs/<capability>/` → `spec:<capability>`），已写明的值 MUST NOT 被目录覆盖。

#### Scenario: 省略 id 与 specs 的链被补全

- **WHEN** `openspec/changes/<id>/commitment.json` 省略 `change.id` 与 `change.specs`，而目录下有 `specs/commitment-chain/spec.md`
- **THEN** 读取后 `change.id` 为 `change:<id>`、`specs` 为 `["spec:commitment-chain"]`，lint 照常判五段链

#### Scenario: 已写明的值不被覆盖

- **WHEN** 文档显式写了 `change.id` 与 `change.specs`
- **THEN** 读取结果保持显式值，不替换为目录推导值

#### Scenario: 归档后仍找得到

- **WHEN** change 已迁入 `openspec/changes/archive/2026-12-21-<change-id>/commitment.json`
- **THEN** 按 change id 查找仍返回归档目录里的这一份文件

### Requirement: --change 读面只读可判定

`scripts/tide-commitment-chain.mjs --change <change-id> [--json]` MUST 在 openspec 根（active 优先，其次 archive）找到该 change 的 `commitment.json`，并输出与 `--file` 相同的五段链、missing 与 violations；`ok=true` MUST exit 0，否则 MUST exit 1。change 未声明 `commitment.json` 或文件读/解析失败 MUST exit 2 并在 stderr 说明。该命令 MUST 只读：不写任何文件、台账或事件。

#### Scenario: 读到并判绿

- **WHEN** change 目录有合法的 `commitment.json` 且运行 `--change <id> --json`
- **THEN** 输出 `ok=true`、`change.id` 与 `specs` 已补全、exit 0，运行前后夹具目录内容与 mtime 不变

#### Scenario: 未声明不叫坏链

- **WHEN** change 目录没有 `commitment.json`
- **THEN** exit 2、stderr 点名 `commitment.json`，不输出 ok=false 的链读数

### Requirement: [A7] 声明了承诺链的 change 缺链不得准入

声明了 `commitment.json` 的 change，若链 lint 非 ok（缺环、violation、读/解析失败），`mergeGateFor` MUST 在 `missing` 追加段名 `commitment-chain` 并判 `ok=false`；`tide admit --change <id>` MUST 报不可合并 exit 1，`tide-inspect` 的 stale-merge 判定 MUST 用同一判据。未声明 `commitment.json` 的存量 change MUST 保持原判据不变，`tide admit --json` 的键集 MUST 仍是八个。

#### Scenario: 坏链不可合

- **WHEN** change 三证据（implement/review/verify）齐备但声明的 `commitment.json` 缺 decision
- **THEN** `tide admit --change <id> --json` 的 `ok=false`、`missing` 含 `commitment-chain`、exit 1，键集仍为 archived/changeId/envGatedPending/evidence/missing/nextActions/ok/verifySource，人读行报「不可合」

#### Scenario: 未声明保持原样

- **WHEN** 同一组台账证据、change 目录没有 `commitment.json`
- **THEN** `tide admit` 仍 `ok=true`、`missing=[]`、exit 0

#### Scenario: 链补齐后可合

- **WHEN** 把 `commitment.json` 换成五段齐全且 Evidence 覆盖全部必需 VerifyCondition 的链
- **THEN** `tide admit` 回到 `ok=true`、`missing=[]`、exit 0