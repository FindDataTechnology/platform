# Proposer recheck — bl-tide-optimization-carrier--1.7（2026-12-13 14:20 CST）

上一轮 verifier verdict 是 `unknown`（acceptance/openspec 均 pass，卡在
`ci: unknown — no CI run for commit b4fe21f5d`），本卡再派。本轮职责是提案岗骨架复核，
不实施、不提交；基线 HEAD `0e2033570`。

## 一、锚点复核对（对当前 HEAD 逐条成立）

| 断言 | 命令 | 输出 |
|---|---|---|
| 四项检查集 | `grep -n TIDE_GATE_CHECKS server/tide-task-fields.js` | `44:export const TIDE_GATE_CHECKS = Object.freeze([` |
| gate 组装点 | `grep -n "export async function runTideGate" server/tide-gate.js` | `163:export async function runTideGate(...)` |
| CI 探针 | `grep -n buildGithubCiProbe server/tide-gate-probes.js` | `367:export function buildGithubCiProbe(...)` |
| probes 恒接线点 | `grep -n gateProbesOf server/tide-dispatch.js` | `285:export async function gateProbesOf(...)` |
| 镜像 workflow 触发面 | `sed -n 12,16p .github/workflows/image-build-check.yml` | `on: push: branches: [main]` + `workflow_dispatch` |
| 最终 stage COPY 真实形态 | `grep -c "COPY --chown=node:node --from=builder" Dockerfile` / `grep -c "^COPY --from=builder" Dockerfile` | `36` / `0` |
| COPY 源行 | `sed -n '333p;388p;406,410p;419p;426p;430p' Dockerfile` | facet 模块清单 / `server` / `lib scripts supervisor bootstrap skills` / `dsh-profile-template` / `agent-runner` / `claude` |
| 清洗管线三闸 | `grep -n "SNAPSHOT_SKIP_LINE\|SNAPSHOT_SKIP_LINEAGE\|allow-behind-main\|dist-opensource\|gitleaks" scripts/make-public-snapshot.mjs` | `:137`（仅 REF=HEAD 生效）、`:164`（freshness）、`:214`（lineage）、`:267`（--out 只能在 dist-opensource）、`:1032`（缺 gitleaks 即 fail） |
| 事件存取锚点 | `grep -n "CREATE TABLE IF NOT EXISTS wave_events\|function listWaveEventsSince\|export function completeTask" lib/wave-ledger.js` | `:164` / `:1549` / `:2539` |
| 卡片 prompt | `grep -n "export function buildTidePrompt" server/tide-task-card.js` | `:344` |

结论：proposal/design 中的 path:line 无一漂移；「36 行真实形态 vs 0 行前缀正则」的负向对照仍成立。

## 二、本轮修订（spec 落后于 tasks 的两处缺口）

1. **record 增 scenario「无请求记录的 digest 拒绝 record」**：D4 第 1 步写了
   「无请求记录 → rc=2」，原 delta 只有「不同树拒绝」，没有钉「没有请求」这一前置。
2. **新增 Requirement「plan 与 status 为只读视图」**（2 条 scenario）：proposal What Changes
   第 2 条与 `tasks.md` 1.2 都承诺 `plan/request/record/status` 四子命令，原 delta 只钉了
   request/record；plan/status 的零副作用与「no verdict」输出无契约。design 同步补 D8。

未改 proposal/tasks.yaml：卡边界与测试载体不变，plan/status 的单测仍落在
`scripts/test-tide-image-gate.mjs`（1.2 卡）。

## 三、验收复跑

```bash
node scripts/check-optimization-skeletons.mjs add-image-gate-for-change-pipeline
# ✓ add-image-gate-for-change-pipeline        RC=0

npx openspec validate add-image-gate-for-change-pipeline --strict
# Change 'add-image-gate-for-change-pipeline' is valid    RC=0
```

## 四、点火状态（recon）

```bash
TIDE_DRIVE_REPO=$PWD node scripts/tide.mjs drive --first-dispatch --dry-run
# tide drive (first-dispatch): 1 launch(es), 0 skip(s), free=2 ...
#   → add-image-gate-for-change-pipeline (first_dispatch)
```

本 change 是唯一未进台账的候选（兄弟 1.1-1.6 的 change 均已有卡片）。未在本回合手动
`tide dispatch`：无「只注册不跑」模式（`--max-rounds` 最小 1），从卡片回合内起 lane 会
违反本卡「Do NOT build」并抢占在途波次预算；点火由舰队下一轮 `drive --first-dispatch` 接手。
