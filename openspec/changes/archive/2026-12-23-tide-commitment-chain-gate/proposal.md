---
lane: deep
stories: [us-tide-verify-evidence-not-verdict, us-tide-steward-three-rows, us-tide-evidence-per-change]
---

## Stories

- us-tide-verify-evidence-not-verdict — 验证岗产证据，verdict 由确定性 gate 给
- us-tide-steward-three-rows — 合并只认 implement/review/verify 三行齐备
- us-tide-evidence-per-change — 每张卡的证据按 change 组织、可被合并门读到

# Proposal: tide-commitment-chain-gate — 竖切片：落盘形态冻结 + `--change` 读面 + A7 硬闸 + 首个真实 dogfood 链

## Why（v0 把词表冻结成了只读影子，缺链还拦不住任何一次 landed）

- 上一 change（`tide-commitment-chain-v0`）冻结了五类一等公民与 A1–A12，但落地形态是「影子」：链文档从哪来（`--file` 由调用方自己造）、`vc:/ev:/dec:` 存哪（Open Question）、没有任何一条真实 change 走过五段链；A7 只在一份手写 JSON 里判，`tide admit` / 合并准入对它一无所知——缺链的 change 照样「可合」。声明不接通判据就只是装饰。
- **benchmark**：frontier = 形式化验证的「独立内核判真后才放行」+ SLSA provenance 的「无 attestation 不得发布」；gap = V0 的 lint 能判，但准入路径（`mergeGateFor` → `tide admit` → `tide-drive` 的 admitOk）没有消费它；lead_criterion = 任意声明了链的 change，缺环 / 违规时 `tide admit` 必须答「不可合」并 exit 1，而全部存量未声明 change 判据不变（0 回归）。
- **为什么现在**：路线第 2 步（真实 change 竖切片）是整套范式的第一次实证；没有这一刀，后面的元层记录与指标没有可度量的对象。v0 的 Open Question（落盘形态）也必须在实现前冻结。
- **非目标**：不做写链编辑器 / UI / DB 落库；不动 PG 台账 schema；不重写 `tide admit --json` 键集（仍 8 键）；不要求存量 change 补链（opt-in）。

## What Changes

1. **冻结落盘形态**：声明了 v0 链的 change MUST 在 `openspec/changes/<change-id>/commitment.json` 放一份 `tide-commitment/v0` 文档；归档时随 change 目录迁入 `archive/YYYY-MM-DD-<change-id>/`。`change.id` 与 `change.specs` 可省略，读取方按 change 目录补全（`specs/<capability>/` → `spec:<capability>`），已写明值不覆盖（`lib/commitment-chain-store.js`）。
2. **`--change` 读面**：`scripts/tide-commitment-chain.mjs --change <change-id> [--json]` 按 openspec 根（active 优先、其次 archive）读同一份链；输出形状与 `--file` 相同；未声明 / 读失败 exit 2。只读不变。
3. **A7 硬闸（opt-in）**：`mergeGateFor({ commitment })` 新增可选入参；`loadCommitmentGate(changeId)` 返回 `null`（未声明 = 存量判据原样）或 lint 结果（声明则 fail-closed：读/解析失败也 `ok:false`）。非 ok → `missing` 追加段名 `commitment-chain`（挡在 F11 ci-only 降级之前）；`tide admit` 与 `tide-inspect` 的 stale-merge 判定用同一把尺子；`--json` 键集仍八个。
4. **首个真实 dogfood 链**：`openspec/changes/tide-commitment-chain-v0/commitment.json`——3 条 active VerifyCondition（v0 的三条验收命令）+ 3 条本机实跑 pass Evidence（`ev:sha256:` 内容寻址）+ 1 条 approve Decision；`change.state=decided`。本 change 自己也带一份 `commitment.json`（省略 `change.id` / `change.specs`，由目录补全），两条链 `tide-commitment-chain --change <id>` 均读 `ok=true`。

## Capabilities

### New Capabilities
- 无

### Modified Capabilities
- `commitment-chain`: 增加落盘形态（change 目录 `commitment.json` + 目录补全）、`--change` 读面、A7 硬闸 opt-in 判据。

## Impact

- 新增：`lib/commitment-chain-store.js`、`test/tide-commitment-chain-store.test.mjs`、`test/tide-commitment-chain-gate.test.mjs`、`openspec/changes/tide-commitment-chain-v0/commitment.json`、本 change 目录（含本 change 自己的 `commitment.json`）。
- 修改：`scripts/tide-commitment-chain.mjs`（`--change`）、`server/tide-task-plan.js`（`mergeGateFor` 可选 `commitment`）、`scripts/tide.mjs`（admit 载入链）、`scripts/tide-inspect.mjs`（stale-merge 同尺）、`openspec/changes/tide-commitment-chain-v0/design.md`（Open Question 指向本 change）。
- 不改：PG 台账 schema、`--json` 键集、`tide-regate`、存量未声明 change 的 admit 判据。
- 回滚：删除本 change 新增文件并撤回三处接线即可；未声明 `commitment.json` 的 change 行为始终不变，无存量数据迁移。