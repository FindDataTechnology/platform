---
lane: deep
stories: [us-tide-verify-evidence-not-verdict, us-tide-evidence-per-change]
---

## Stories

- us-tide-verify-evidence-not-verdict — 验证岗产证据，verdict 由确定性 gate 给
- us-tide-evidence-per-change — 每张卡的证据按 change 组织

# Proposal: tide-commitment-chain-write — 写面：链记录只经内核纯函数生成，写后即报 lint

## Why（词表和落盘都冻结了，但每条链仍靠一次性脚本手写）

- 上一 change（`tide-commitment-chain-gate`）冻结了落盘形态、`--change` 读面与 A7 硬闸，但「五段记录怎么来」仍是 Open Question：目前 4 条真实链全靠临时 node 脚本拼 JSON——Evidence 指纹手算、Decision 编号手排、写错了要等读面才发现。声明成本高，第 4 步基线里 M1 声明覆盖率只有 2.0%（2/100 活跃 change）。
- **benchmark**：frontier = 「内容寻址只追加账本」+「写面自己就是校验器」；gap = 写面缺位，声明链靠手写；lead_criterion = 用写 CLI 从零建出一条 `ok=true` 的链（`--change` 读到 green），且非法输入 / 重复 / 覆盖一律拒绝且文件字节不变。
- **为什么现在**：指标基线已出（M1=2/100），推高 M1 的前提是让新 change 声明链变便宜；不给写面，范式进不了日常。
- **非目标**：不做编辑器 / UI / DB 落库；不改只读 CLI、A7 硬闸、`tide admit --json` 键集；不要求存量 change 补链；不自动填 Evidence（谁跑谁写）。

## What Changes

1. **写面纯函数**（`lib/commitment-chain-write.js`，零 IO）：`initChainDoc`、`appendVerifyCondition`（同 id 拒绝，改判据换 `@n`）、`appendEvidence`（`makeEvidenceId` 内容寻址，同内容重复写入幂等 `added:false`）、`appendDecision`（编号 `dec:<change-id>/<n>` 自动递增；approve 必带 cites、reject 必带 reason_code、revoke 必带存在的 revokes）、`setChangeState`（state / head / ancestors）。非法输入抛错且不产出文档。
2. **写 CLI**（`scripts/tide-commitment-write.mjs`）：`init | vc-add | evidence-add | decision-add | set-state`；按 `--root` / `TIDE_OPENSPEC_LOCAL_ROOT` 定位 `openspec/changes/<change-id>/commitment.json`，只认已存在的 change 目录；`init` 不覆盖已有文件；tmp+rename 原子写；写后立刻 `lintChain` 回报 `chain.ok / missing / violations`（写成功 exit 0，即使链暂缺环）；拒绝 exit 1、用法/IO 错 exit 2。
3. **自举 dogfood**：本 change 自己的 `commitment.json` 由这套写 CLI 逐步生成（init → vc-add → evidence-add → decision-add → set-state），`tide-commitment-chain --change tide-commitment-chain-write` 读 ok=true；M1 +1。

## Capabilities

### New Capabilities
- 无

### Modified Capabilities
- `commitment-chain`: 增加写面（纯函数 + CLI）及其「只追加 / 幂等 / 写后回报 lint」契约。

## Impact

- 新增：`lib/commitment-chain-write.js`、`scripts/tide-commitment-write.mjs`、`test/tide-commitment-chain-write.test.mjs`、`openspec/changes/tide-commitment-chain-write/`（含本 change 的 `commitment.json`）。
- 不改：`scripts/tide-commitment-chain.mjs`（只读 CLI）、`server/tide-task-plan.js`、`scripts/tide.mjs`、`scripts/tide-inspect.mjs`、PG 台账 schema、`--json` 键集。
- 回滚：删除新增文件与本 change 目录即可；写面不被任何既有流程调用，零运行时风险。