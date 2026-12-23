# Verify — blueprint-authoring-skills（gate evidence 槽）

- task: `bl-blueprint-authoring-skills--verify`
- role: tide-verifier（只产证据：未改功能代码、未勾实现任务、未改验收标准、未提交、未合并）
- tree: `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`
- tree HEAD / 卡面基线: `b1546e1bd2ea511f04785e983a2a8d8e7c0deaa2`
- 判据用 pack: fleet-packs `f7d0b81` 干净导出（`/tmp/fp-clean-verify-20261224`），manifest sha256 前 12 位 `90065df2b165`
- at: 2026-12-24 02:00 CST（2026-12-23T18:00:58Z）
- verdict: block —— acceptance 21/21、strict、套件 53/53 全绿，但公开仓对基线 commit **无任何 CI run**，且公开 main 的 CI 当前是 failure；完成判据（CI 绿 + acceptance 打到真实判点）不成立

本文件不写通过行。逐条命令与真实输出见同目录 `verify-20261224-020058.md`。

## 摘要

| 面 | 结果 | 证据 |
|---|---|---|
| CI（卡面指定 commit） | **no-run** | `gh run list --repo FindDataTechnology/platform --commit b1546e1bd2… --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（rc 0）；`gh api …/commits/b1546e1bd2…` → `422 No commit found` |
| CI（分支 / PR） | **无** | `--branch drive/blueprint-authoring-skills` → `[]`；`gh pr list --head drive/blueprint-authoring-skills --state all` → `[]`；`git ls-remote --heads github 'refs/heads/drive/*'` 空 |
| CI（公开 main 现状） | **failure** | run `51391233430`（sha `94be0a1b89`）`CI: failure`，失败 job `unit (shard 2/8)` / `unit (shard 8/8)`；该 sha 上本 change 目录 404、`server/tide-topology.js` 与 HEAD 差 75 行 |
| openspec | **pass** | `openspec validate blueprint-authoring-skills --strict` → `valid` / `STRICT_RC=0` |
| acceptance（Scenario 探针） | **pass 21/21** | `FP_PACKS_ROOT=/tmp/fp-clean-verify-20261224 node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` → `scenarios=21 pass=21 fail=0`、`14/14 + 6/6 covered`、`coverage=OK` / `PROBE_RC=0` |
| 负对照（探针会红） | 成立 | 干净 pack 副本给 `tide-reviewer` 加 `blueprint-author: ["blueprint_drafts_list"]` → `scenarios=21 pass=8 fail=13` / `NEG_RC=1` |
| 套件（干净 pack） | **pass 53/53** | `FP_PACKS_ROOT=/tmp/fp-clean-verify-20261224 node --test server/tide-topology.test.js` → `tests 53 / pass 53 / fail 0` / `TEST_CLEAN_RC=0` |
| 独立判点（自写脚本，不依赖探针） | pass | `/tmp/verify-indep-20261224/indep3.mjs`：活 pack `ok=true`；写叶两处放宽 → 物化 `blueprint_save`/`blueprint_validate` 且 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`；home 未 pin → `… entry is unpinned (fullSurface / no allowTools) …` |
| 车道闸 | pass | `node --test scripts/test-unit-shard-coverage.mjs` → `8/8` / rc 0 |
| 核心流程（ego-browser） | N/A | 无 UI/HTTP 面；`validateTideTopology` 零生产 importer（仅探针命中），未出截图/录屏 |

## 逐任务判定

| tasks.md | 判定 | 证据 |
|---|---|---|
| 1.1 / 1.3 / 3.1 | PASS | strict valid / rc 0 |
| 1.2 | PASS（记账） | 干净 pack `f7d0b81` manifest 含 `blueprint-author: ["blueprint_drafts_list"]` |
| 2.1–2.43（41 条已勾） | PASS（判据层面） | 探针 21/21 + 套件 53/53 + 六个独立判点 |
| 3.2 端到端真机演练五步 | BLOCKED(needs-environment) | 需活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面）；本机无在跑舰队会话；未勾、未伪造 |
| 3.3 归档 | 未做（归主理人） | 走 `openspec archive` 通道 |

## 为什么停在 block（解除条件）

1. **CI 不绿（决定性）**：基线 `b1546e1bd2` 在公开仓不存在（422），分支/PR 都没有 → no-run；本 change 的 `origin` 是 gitee 私有 `fd-craw-private`（有本 change），公开 `FindDataTechnology/platform` 无。
   - 解除 A：把该分支推到公开仓开 PR（或让 gitee main 的 snapshot 落到公开 main）并让 `CI` 出 `success`，回填 run id + 结论。
   - 解除 B（结构性）：`server/tide-topology.test.js:25` 声明 `workspace-only`，`scripts/unit-shard.mjs:205` 在无兄弟 `../fleet-packs` 时整文件摘除 ⇒ 本 change 的判据在公开 CI 零执行。不解决这一条，「CI 绿」永远不覆盖本判据。
   - 现状补充：公开 main 最新快照 `94be0a1b89` 的 CI 本身是 **failure**（`unit (shard 2/8)`、`unit (shard 8/8)`），即便以 main 代替也不绿。
2. **3.2 真机演练**：BLOCKED(needs-environment)，需在有舰队运行时的机器上跑五步并落 `notes/`。

## 复跑清单

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt
export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH

# 1) CI
gh run list --repo FindDataTechnology/platform --commit b1546e1bd2ea511f04785e983a2a8d8e7c0deaa2 --limit 5 --json headSha,conclusion,status,databaseId   # → []
gh api repos/FindDataTechnology/platform/commits/b1546e1bd2ea511f04785e983a2a8d8e7c0deaa2 --jq .sha                                                      # → 422
gh run list --repo FindDataTechnology/platform --commit 94be0a1b892fff106ec970c022df0b0da8758a1f --limit 10 --json workflowName,conclusion                # → CI: failure (51391233430)
gh run list --repo FindDataTechnology/platform --branch drive/blueprint-authoring-skills --limit 5 --json databaseId,conclusion                            # → []

# 2) openspec
openspec validate blueprint-authoring-skills --strict   # → valid / rc 0

# 3) acceptance（干净 pack + 探针 + 负对照）
rm -rf /tmp/fp-clean-verify-20261224 && mkdir -p /tmp/fp-clean-verify-20261224
git -C /Users/chengsishi/finddata/fleet-packs archive f7d0b81 | tar -x -C /tmp/fp-clean-verify-20261224
FP_PACKS_ROOT=/tmp/fp-clean-verify-20261224 node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs   # → 21/21 coverage=OK rc 0
FP_PACKS_ROOT=/tmp/fp-neg-verify-20261224  node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs   # → 8/21 rc 1

# 4) 套件与车道闸
FP_PACKS_ROOT=/tmp/fp-clean-verify-20261224 node --test server/tide-topology.test.js   # → 53/53 rc 0
node --test scripts/test-unit-shard-coverage.mjs                                      # → 8/8 rc 0
node /tmp/verify-indep-20261224/indep3.mjs                                             # → A ok=true / E,F FORBIDDEN

# 5) 台账（FINAL STEP）
node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```

## 台账结算（FINAL STEP，原样输出）

```bash
$ node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
[paths] PLATFORM_DATA_DIR and the store override are both unset; 'data' pins to …/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt/data (repo root, not cwd). Set PLATFORM_DATA_DIR to place writable state deliberately.
[browser-steps] WARNING: cluster steel (fd-prod/steel 10.43.132.107:9223) unreachable — falling back to LOCAL http://127.0.0.1:3155; evidence is NOT from the cluster browser
[tide-regate] browser base URL: http://127.0.0.1:3155 (local-fallback)
  ci branch point: recorded base 64e7263db drifted past the lane fork (not an ancestor of 844160764); judging the true branch point 844160764
bl-blueprint-authoring-skills--verify [blocked] → verdict block (missing: acceptance)
  file-whitelist: pass — 622 path(s) outside derived scope — recorded, not blocking
  ci: pass
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
  blocked transition skipped: already_blocked
REGATE_RC=1
```

`1 = block（fail）`。台账：`task_events` 新 `task.gate` 行 id `447800`（`verdict: block` / `missing: ["acceptance"]` / `byRole: verifier`）；`wave_reviews` 已有 block 行（round 1）未重复落行。

### 为什么 gate 的 `ci: pass` 不能当成本 change 的 CI 绿

gate 采纳的那条 run 写在 `task.gate` 证据里：

```
runId 51372539893 · reason: "image-build-check: success (ancestry: 844160764 ⊆ 3cacf511c) [base recomputed: 64e7263db → 844160764]"
```

`gh run view 51372539893` → `workflowName: image-build-check`、唯一 job `build-check`、`conclusion: success`、`headSha: 8f080a18dd…`（`snapshot: paas gitee/main 3cacf511cd`）。

即：gate 判的是**祖先快照上的容器镜像构建检查**，不是本树的 `CI`（unit/lint）工作流，也不执行本 change 的任何判据（`server/tide-topology.test.js` 是 `workspace-only`，公开 CI 整文件摘除）。judged sha `844160764` 本身在公开仓 422。所以：

- 卡面要求的 `gh run list --commit b1546e1bd2…` = `[]`（no-run）；
- 公开 main 的 `CI` 工作流最新快照 `94be0a1b89` = **failure**；
- gate 的 pass 来自 `image-build-check` 的祖先快照，属「证据没到判事环」，不能替代。

按卡面判据（CI 绿 + acceptance 打到真实判点）本条仍不成立，故本文件不写通过行。
