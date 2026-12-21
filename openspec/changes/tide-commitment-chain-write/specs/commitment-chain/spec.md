# commitment-chain delta（tide-commitment-chain-write）

## ADDED Requirements

### Requirement: 写面记录只经纯函数生成且只追加

承诺链写面 MUST 由 `lib/commitment-chain-write.js` 纯函数生成新文档：`initChainDoc` 建骨架，`appendVerifyCondition` / `appendEvidence` / `appendDecision` 追加记录，`setChangeState` 改状态与交付点。Evidence MUST 以 `makeEvidenceId` 内容寻址，同内容重复写入 MUST 幂等（`added:false`、文档不变）；VerifyCondition 同 id MUST 拒绝；Decision 编号 MUST 从 `dec:<change-id>/1` 递增。非法输入 MUST 抛错且不产出文档。

#### Scenario: Evidence 内容寻址幂等

- **WHEN** 对同一条 VerifyCondition 以完全相同字段连续写入两次 Evidence
- **THEN** 第二次 `added:false`、文档原样返回，文件字节不变，`evidence` 仍只有一条

#### Scenario: 非法输入被拒

- **WHEN** `vc-add` 重复 id、或 `evidence-add` 指向不存在的 vc、或 `decision-add --verdict reject` 不带 `--reason-code`
- **THEN** 写面拒绝（exit 1），`commitment.json` 字节不变

### Requirement: 写 CLI 定位 change 目录并回报 lint

`scripts/tide-commitment-write.mjs` MUST 提供 `init | vc-add | evidence-add | decision-add | set-state`，按 `--root` / `TIDE_OPENSPEC_LOCAL_ROOT` 在 `openspec/changes/<change-id>/commitment.json` 落盘；`init` MUST NOT 覆盖已存在的 `commitment.json`，change 目录不存在时 MUST 拒绝。写成功后 MUST 立刻以 `lintChain` 回报 `chain.ok / missing / violations`（写成功 exit 0，即使链暂缺环）；用法或读文件失败 MUST exit 2。写面 MUST NOT 改变只读 CLI 与硬闸的既有行为。

#### Scenario: 写面从零建出一条 ok 链

- **WHEN** 在夹具 change 目录依次运行 `init`、`vc-add`、`evidence-add`、`decision-add`、`set-state --state decided`
- **THEN** 每步 exit 0 且回报 `chain` 读数，最终 `--change <id> --json` 为 `ok=true`、exit 0

#### Scenario: 拒绝覆盖

- **WHEN** `commitment.json` 已存在时再运行 `init`
- **THEN** exit 1、提示已存在，文件内容不变