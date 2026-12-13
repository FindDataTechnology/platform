# 骨架复核轮 — bl-tide-optimization-carrier--1.7（2026-12-13，HEAD `55b0bad2b`）

本卡再次派发。四件骨架已在基线落库；本轮按提案岗纪律做**真实修订**，不是只复跑：
①台账判词计数刷新（`36`→`37`，分布补 `add-facet-pack-dashboard-ia=2`）；②`wave_events`
计数刷新（`wave.closed=2179`→`2654`）；③`as of HEAD` 锚点从 `c02606850` 刷新到 `55b0bad2b`
（design ×2、tasks.md ×1）；④proposal 的「基线」改记本卡任务卡基线 `55b0bad2b`（保留初版
提案基线 `c92de345b` 作沿革）。不实施、不提交、不合并。

## 一、验收复跑（真实输出，2026-12-13 17:0x）

```bash
node scripts/check-optimization-skeletons.mjs add-image-gate-for-change-pipeline
# ✓ add-image-gate-for-change-pipeline        EXIT=0

npx openspec validate add-image-gate-for-change-pipeline --strict
# Change 'add-image-gate-for-change-pipeline' is valid        EXIT=0
```

四件齐：`proposal.md` / `design.md` / `tasks.md` / `tasks.yaml`（另含 `specs/tide-image-gate/spec.md` delta）。

`tasks.yaml` 机读复核（YAML 解析 + needs 闭包）：

```bash
node -e '…YAML.parse(tasks.yaml)…'
# {"tasks":6,"ids":["1.1","1.2","1.3","1.4","2.1","3.1"],"missing":[]}  RC=0
```

6 张卡（4 implement + 1 review + 1 verify），`needs` 无悬空引用。本卡只立账，不勾
1.1-3.1（那是后续实施/审核卡）。

## 二、锚点复核对（对 HEAD `55b0bad2b` 逐条重跑）

| 断言 | 命令 | 输出 |
|---|---|---|
| 四项检查集 | `sed -n '44,49p' server/tide-task-fields.js` | `file-whitelist / ci / acceptance / openspec` |
| gate 组装 | `grep -n "export async function runTideGate" server/tide-gate.js` | `163:` |
| CI 探针 | `grep -n "export function buildGithubCiProbe" server/tide-gate-probes.js` | `367:` |
| probes 恒接线 | `grep -n "export async function gateProbesOf" server/tide-dispatch.js` | `285:` |
| 卡片 prompt | `grep -n "export function buildTidePrompt" server/tide-task-card.js` | `344:` |
| completeTask | `grep -n "function completeTask" lib/wave-ledger.js` | `2539:` |
| acceptance 无 image kind | `grep -n image facet/acceptance/acceptance.js` | 0 命中 |
| COPY 真实形态 | `grep -c '^COPY --chown=node:node --from=builder' Dockerfile` / `grep -c '^COPY --from=builder' Dockerfile` | `37` / `0` |
| 最终 stage | `grep -n '^FROM ' Dockerfile` | `33: builder` / `276: runtime` |
| 镜像面 COPY 行 | `sed -n '314p;333p;344p;388p;406,414p;423p;430p;434p' Dockerfile` | web/dist / facet 模块表 / facet web/dist / server / lib+scripts+product-blueprints+supervisor+bootstrap+skills / dsh-profile-template / agent-runner / claude |
| 清洗三闸 | `sed -n '137p;163p;214p;222p;267p;1032p' scripts/make-public-snapshot.mjs` | SKIP_LINE_CHECK / freshness / LINEAGE_CHECK / 旧账注释 / dist-opensource 闸 / gitleaks 闸 |
| `--init` 块 | `grep -n 'if (DO_INIT)' scripts/make-public-snapshot.mjs` | `1099:`（块止 ~1122；design `:1099-1122` 成立） |
| 事件表 | `grep -n "CREATE TABLE IF NOT EXISTS wave_events" lib/wave-ledger.js` | `164:` |
| workflow 触发 | `sed -n '13,16p' .github/workflows/image-build-check.yml` | `push: branches:[main]` + `workflow_dispatch` |
| **缺口仍存在（负向自证）** | `grep -n image server/tide-gate.js server/tide-gate-probes.js server/tide-dispatch.js` | 0 命中（gate 三文件均无 image） |
| **实施面未提前落地** | `ls scripts/lib/image-gate.mjs scripts/tide-image-gate.mjs server/tide-image-gate-probe.test.js` | 三文件均 `No such file or directory` |

## 三、台账计数刷新（本轮实际改动）

```bash
sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM wave_reviews WHERE reasons LIKE '%image%';
  SELECT COUNT(*) FROM wave_reviews WHERE reasons LIKE '%image-build%';"
# 37 / 23（早前落库值 36 / 23）
sqlite3 ~/.facet/tide.db "SELECT change_id,COUNT(*) FROM wave_reviews
  WHERE reasons LIKE '%image%' GROUP BY change_id ORDER BY 2 DESC LIMIT 6;"
# add-human-tide-board=6, add-tide-harness-usage-skill=3,
# land-fleet-workspace-shared-agent-declaration=3, platform-data-migration-cheap5=3,
# add-facet-pack-dashboard-ia=2, flotilla-multi-device-session-layer=2
sqlite3 ~/.facet/tide.db "SELECT kind,COUNT(*) FROM wave_events GROUP BY kind;"
# wave.closed=2654, drive.proposal_suggestions=1（仍零条镜像判定事件）
```

proposal.md 的 Why 段已按上述输出更新；结论不变：判词只能把镜像构建写进 reasons，
gate 没有这个检查面。

## 四、蓝图侧检查

```bash
node scripts/check-product-blueprint.mjs changes --strict
# ✘ 4 处违反 — 均不在本 change（data-ontology.yaml history future、3 个其他 change 缺 story 声明）
```

本 change `story: none + story_exempt_reason` 被机检接受，未点名。

## 五、结论与交付

- 骨架四件齐、`check-optimization-skeletons` rc=0、strict rc=0；锚点在当前 HEAD 全部成立。
- 本轮改动：`proposal.md`（计数/分布/基线刷新）、`design.md`（as-of HEAD ×2）、
  `tasks.md`（as-of HEAD）、本笔记。
- 未实施本 change 的 1.1-3.1；本卡只立账，不勾实施任务、不提交。
- 本卡可交 gate。
