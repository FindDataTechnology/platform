# 骨架复核轮 — bl-tide-optimization-carrier--1.7（2026-12-13，HEAD `ae4c105b6`）

本卡再派；四件骨架已在基线落库且工作树 clean（`git status --short -- openspec/changes/add-image-gate-for-change-pipeline` 为空）。
本轮只做提案岗复核，不改提案内容、不实施、不提交。复跑环境：仓根，`export PATH=/opt/homebrew/bin:$PATH`。

## 一、验收复跑（真实输出）

```bash
node scripts/check-optimization-skeletons.mjs add-image-gate-for-change-pipeline
# ✓ add-image-gate-for-change-pipeline        EXIT=0

npx openspec validate add-image-gate-for-change-pipeline --strict
# Change 'add-image-gate-for-change-pipeline' is valid    EXIT=0
```

四件齐：`proposal.md` / `design.md` / `tasks.md` / `tasks.yaml`（另含 `specs/tide-image-gate/spec.md` delta）。
`tasks.yaml` 共 6 张卡：1.1 纯函数、1.2 CLI、1.3 gate 第五检查+事件、1.4 卡片提示、2.1 review、3.1 verify；
2.1 `needs` 覆盖 1.1-1.4，3.1 `needs` 2.1，无环。每条卡 acceptance 均为可执行命令。

## 二、锚点复核对（对 HEAD `ae4c105b6` 重跑）

| 断言 | 命令 | 输出 |
|---|---|---|
| 四项检查集 | `grep -n TIDE_GATE_CHECKS server/tide-task-fields.js` | `44:export const TIDE_GATE_CHECKS` |
| gate 组装 | `grep -n "export async function runTideGate" server/tide-gate.js` | `163:` |
| CI 探针 | `grep -n "export function buildGithubCiProbe" server/tide-gate-probes.js` | `367:` |
| probes 恒接线 | `grep -n "export async function gateProbesOf" server/tide-dispatch.js` | `285:` |
| 卡片 prompt | `grep -n "export function buildTidePrompt" server/tide-task-card.js` | `344:` |
| COPY 真实形态 | `grep -c '^COPY --chown=node:node --from=builder' Dockerfile` / `grep -c '^COPY --from=builder' Dockerfile` | `37` / `0` |
| 镜像面 COPY 行 | `sed -n '333p;388p;406,414p;423p;430p;434p' Dockerfile` | facet / server / lib+scripts+product-blueprints+supervisor+bootstrap+skills / dsh-profile-template / agent-runner / claude |
| 清洗三闸 | `grep -n 'SNAPSHOT_SKIP_LINE_CHECK\|SNAPSHOT_SKIP_LINEAGE_CHECK\|allow-behind-main\|must live under dist-opensource\|gitleaks unavailable' scripts/make-public-snapshot.mjs` | `137` / `164` / `214` / `267` / `1032` |
| 事件表 | `grep -n "CREATE TABLE IF NOT EXISTS wave_events" lib/wave-ledger.js` | `164:` |

proposal / design 的 path:line 与「37 行真实形态 vs 0 行前缀正则」负向对照均未漂移。

## 三、蓝图侧检查

```bash
node scripts/check-product-blueprint.mjs changes --strict
# 未点名本 change（story: none + story_exempt_reason 被接受）
# 4 处既有违反均在其它 change / product-blueprints/data-ontology.yaml，不属本卡白名单
```

## 四、点火状态（本回合不点火）

```bash
TIDE_DRIVE_REPO=$PWD node scripts/tide.mjs drive --first-dispatch --dry-run
# → add-image-gate-for-change-pipeline (first_dispatch)
```

本回合不执行 `tide dispatch`：`--max-rounds` 最小 1，会在本机拉起实施 lane，违反本卡
「Do NOT build」；点火由舰队下一轮 `drive --first-dispatch` 接手（与
`notes/2026-12-13-round-verify-head8216081f0.md` 同口径）。

## 五、结论

骨架四件齐、strict 过、负向对照在 spec 内可执行、锚点对当前 HEAD 成立。本卡可交 gate。
