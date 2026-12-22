# Verify — blueprint-authoring-skills（gate evidence 槽）

- task: `bl-blueprint-authoring-skills--verify`
- role: tide-verifier（只产证据：未改功能代码、未勾实现任务、未改验收标准、未提交、未合并）
- tree: `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`
- tree HEAD: `7618b42d6f068049f304d2d4764a8033051468b5`（`tide(bl-blueprint-authoring-skills): blueprint-authoring-skills 交付`）
- 任务卡基线: `978025b2fdf11a7e9ed0c424d61b3f9c64c9afef`
- 活 pack: `/Users/chengsishi/finddata/fleet-packs` HEAD `f7d0b81`，`tide/tide-coding-roles/manifest.json` sha256 `e57562dab337`
- at: 2026-12-23 02:41 CST
- verdict: block —— acceptance 14/14 真实判点全绿；本树无公开仓 run；regate 的 ci 绿来自 gitee/main 快照的 branch_point 回退，不能代判本 change，完成判据不成立

本文件不写通过行。逐条命令与真实输出见同目录带时间戳的详版。

## 摘要

| 面 | 结果 | 证据 |
|---|---|---|
| CI（卡面指定） | no-run | `gh run list --repo FindDataTechnology/platform --commit 978025b2fdf11a7e9ed0c424d61b3f9c64c9afef --limit 5 --json headSha,conclusion,status,databaseId` → `[]`；同 sha `gh api .../commits/<sha>` → 422 |
| CI（HEAD/分支） | no-run | `--commit 7618b42d6f...` → `[]`；`--branch drive/blueprint-authoring-skills` → `[]`；`git ls-remote github 'refs/heads/drive/*'` 空 |
| CI（regate 的 branch_point 回退） | pass，但**不代判** | `gitee/main` `fd0d5546271` → 公开快照 `abe654fd3`，run `51135140076` **success**（`gh run view`）；快照 subject 是 `snapshot: paas gitee/main fd0d554627`，不是 `978025b2f` 的树。regate 用 `branch_point` 关系把它记为 `ci: pass`；本文件不把这条绿算作本 change 的 CI |
| openspec | pass | `openspec validate blueprint-authoring-skills --strict` → `Change 'blueprint-authoring-skills' is valid` / `STRICT_RC=0` |
| acceptance | pass（14/14） | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` → `scenarios=14 pass=14 fail=0`、两份 delta 覆盖 `10/10 + 4/4`、`coverage=OK` / `PROBE_RC=0` |
| 套件（workspace 车道） | pass | `node --test server/tide-topology.test.js` → `tests 37 / pass 37 / fail 0 / skipped 0` / `TEST_RC=0` |
| 聚焦判据 | pass | 13 条按名点名 → `tests 13 / pass 13 / fail 0` / `FOCUS_RC=0` |
| 负对照（判据会红） | 成立 | 给 `/tmp/fp-verify-20261223` 的 `tide-reviewer` 植入 `blueprint-author: ["blueprint_drafts_list"]` → 探针 `scenarios=14 pass=6 fail=8` / `NEG_RC=1`；活 pack sha256 仍 `e57562dab3370a065640e147ab592f296d6986fa8b1ea9c282958756ca0697a7` |
| 车道闸 | pass | `node --test scripts/test-unit-shard-coverage.mjs` → `tests 8 / pass 8 / fail 0` / `GATE_RC=0` |
| 无 pack 形状 | 记录（红数不增） | `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` → `tests 37 / pass 7 / fail 16 / skipped 14` / `NOPACK_RC=1`（带 pack 的用例缺夹具，属既有形状） |
| 核心流程（ego-browser） | N/A | 本 change 无 UI/HTTP 面；`validateTideTopology` 无生产 importer；临时平台实例 `3311` 未监听。未出截图/录屏（出示即伪造） |

## 逐任务判定

| tasks.md | 判定 | 证据 |
|---|---|---|
| 1.1 / 1.3 / 3.1 契约与 strict | PASS | strict valid / rc 0 |
| 2.1–2.32（只读叶 / 双书 / 记忆义务 / 清单同面 / 缺省清单 / 挂错 server / 浏览器族 / 搜索族 / 编制外角色） | PASS（本地真实包） | 探针 14/14 + 套件 37/37；负对照 `pass=6 fail=8` |
| 3.2 端到端真机演练五步 | BLOCKED(needs-environment) | 需活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面）；本机无在跑舰队会话。解除条件：在有舰队运行时的机器上跑五步链，证据落 `notes/` |
| 3.3 归档 | 未做（归主理人） | 走 `openspec archive` 通道；本岗不归档 |

## 为什么停在 block（解除条件）

1. **CI**：卡面基线 `978025b2f` 不在公开仓（422），分支未推 github、无 PR；`.github/workflows/ci.yml:8-11` 只触发 `pull_request` / `push: main`。
   - 解除 A：把本分支推 github 并开 PR（或合并进 `main`），让 `CI` 对本树出 completed/success 真 run，回填 run id + 结论。
2. **判官不在公开 CI 车道**：`server/tide-topology.test.js:23-24` 声明 `workspace-only`；`scripts/unit-shard.mjs:231-234` 在无兄弟 `../fleet-packs` 时整文件摘除（逐个点名）。公开 CI 对 37 条判据零执行。
   - 解除 B：给本 change 在公开 CI 安排能跑真判据的入口（fixture 内联进仓，或 CI 里 checkout `fleet-packs`）。
3. **核心流程**：本 change 无 UI/HTTP 面（`validateTideTopology` 只被测试/探针调用），ego-browser 无对象可点。
4. **3.2 真机演练**：需活舰队运行时，BLOCKED(needs-environment)，未勾。

## 复跑清单

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt

# 1) CI（卡面指定命令 + 反证）
gh run list --repo FindDataTechnology/platform --commit 978025b2fdf11a7e9ed0c424d61b3f9c64c9afef --limit 5 --json headSha,conclusion,status,databaseId   # → []
gh api repos/FindDataTechnology/platform/commits/978025b2fdf11a7e9ed0c424d61b3f9c64c9afef                                                               # → 422
gh run list --repo FindDataTechnology/platform --branch drive/blueprint-authoring-skills --limit 10 --json headSha,conclusion,status,databaseId            # → []
git ls-remote github 'refs/heads/drive/*'                                                                                                                 # → 空

# 2) openspec
openspec validate blueprint-authoring-skills --strict          # → valid / rc 0

# 3) acceptance（14 Scenario 真实判官 + 覆盖闸）
node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs   # → 14/14, coverage=OK, rc 0

# 4) 负对照（只改 pack 副本，判据会红）
rm -rf /tmp/fp-verify-20261223 && cp -R /Users/chengsishi/finddata/fleet-packs /tmp/fp-verify-20261223
node -e 'const fs=require("fs");const p="/tmp/fp-verify-20261223/tide/tide-coding-roles/manifest.json";const m=JSON.parse(fs.readFileSync(p,"utf8"));const rev=m.agents.find(a=>a.id==="tide-reviewer");rev.resources.mcpServers=[...(rev.resources.mcpServers||[]),"blueprint-author"];rev.resources.mcpTools={...(rev.resources.mcpTools||{}),"blueprint-author":["blueprint_drafts_list"]};fs.writeFileSync(p,JSON.stringify(m,null,2))'
FP_PACKS_ROOT=/tmp/fp-verify-20261223 node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs   # → FAIL×8, rc 1

# 5) 套件 / 聚焦 / 车道闸
node --test server/tide-topology.test.js                                        # → 37/37
node --test --test-name-pattern="…13 条按名…" server/tide-topology.test.js       # → 13/13（完整 pattern 见详版）
node --test scripts/test-unit-shard-coverage.mjs                               # → 8/8

# 6) 台账
node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```

## 台账结算（FINAL STEP，原样输出）

```bash
$ node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
bl-blueprint-authoring-skills--verify [running] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — CI: in_progress
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
  blocked transition skipped: not_ready
REGATE_RC=1
```

`1 = block（fail）`。`file-whitelist` / `openspec` / `lint` 过；`acceptance` 不过——`acceptance` 不过是本文件没有通过行的直接后果。

本文件首次结算（18:42Z）时 `ci: unknown — CI: in_progress`；随后快照 run `51135140076` 转 success，第二次结算（18:44Z）`ci` 读成 `pass`。但它的 `judged` 虽写 `978025b2f`，`snapshotPin` 的 `snapshotBaseSha` 是 `fd0d5546271`、快照 subject 是 `snapshot: paas gitee/main fd0d554627`——这是 **branch_point 回退**，CI 跑的是 `gitee/main` 树，不是本 change 的交付树。卡面「一条 change 只有同时满足 CI 绿与 acceptance 打到真实判点才算完成」里的 CI 绿，本文件只认**本树**的 run；因此 verdict 仍为 block。

### 台账行的真实落点（Postgres 后端）

`~/.facet/tide.db` 是 SQLite 的旧副本；本会话的 `TIDE_PG_*` 使 `configureWaveLedgerDb` 走 PG。以下为 PG 侧的 `getTask` / `listReviews` / `listTaskEvents` 真实返回：

```json
{
  "task": {"baseSha":"978025b2fdf11a7e9ed0c424d61b3f9c64c9afef","waveId":"backlog-1797963558365-92g0yt","status":"running"},
  "review": {"id":4555,"reviewer":"tide-verifier","verdict":"block","round":1,"at":1797964457075,"reasons":["missing: ci, acceptance","ci: unknown — CI: in_progress","acceptance: fail — 1 acceptance item(s) not pass: verify-verdict"]},
  "gate_18:42Z": {"verdict":"block","missing":["ci","acceptance"],"byRole":"verifier","ci":{"status":"unknown","reason":"CI: in_progress","evidence":{"runId":51135140076,"judged":"978025b2fdf11a7e9ed0c424d61b3f9c64c9afef","snapshotSha":"abe654fd3a8262098c5edf7e99cb155c6908c084","snapshotBaseSha":"fd0d5546271e289bdc1fa8a38b6c03467c8702ae","relation":"branch_point"}},"acceptance":"fail","openspec":"pass","lint":"pass"},
  "gate_18:44Z": {"verdict":"block","missing":["acceptance"],"byRole":"verifier","ci":{"status":"pass","reason":"CI: success","evidence":{"runId":51135140076,"judged":"978025b2fdf11a7e9ed0c424d61b3f9c64c9afef","snapshotSha":"abe654fd3a8262098c5edf7e99cb155c6908c084","snapshotBaseSha":"fd0d5546271e289bdc1fa8a38b6c03467c8702ae","relation":"branch_point"}},"acceptance":"fail","openspec":"pass","lint":"pass"}
}
```

`ci` 的 `judged` 是 `978025b2f`，但 `snapshotBaseSha` 是 `fd0d5546271`、快照 subject 是 `snapshot: paas gitee/main fd0d554627 …`——这是**另一棵树**的 run。regate 在快照跑完后按 `branch_point` 关系把它读成 `pass`；本文件把这半边记为「回退绿，不代判」。
