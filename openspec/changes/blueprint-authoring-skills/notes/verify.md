# Verify — blueprint-authoring-skills（gate evidence 槽）

- task: `bl-blueprint-authoring-skills--verify`（wave `backlog-1797933441493-ulloeb`；台账行内仍记旧 `backlog-1797780979636-vezyk1`）
- role: tide-verifier（只产证据：**未改功能代码、未勾实现任务、未改验收标准、未提交、未合并**）
- tree: `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`
- tree HEAD: `8e5ef295e3dd7ccf8af21c8eda5041a7bb6703e9`（`tide(bl-blueprint-authoring-skills): blueprint-authoring-skills 交付`）
- 任务卡基线: `cf19b4a16197350478f8b36ad9bb366e9fd3b7e6`（HEAD 的父提交；`git merge-base --is-ancestor cf19b4a HEAD` → 0，派单树与真实树一致）
- 活 pack: `/Users/chengsishi/finddata/fleet-packs` HEAD `f7d0b81`，`tide/tide-coding-roles/manifest.json` sha256 `e57562dab337`
- at: 2026-12-22 18:11 CST
- **verdict: block** —— acceptance 半边 13/13 真实判点全绿，CI 半边是 **no-run**，完成判据不成立

本文件**不写通过行**：按卡面规则「判不出 pass 时必须不写那一行」，卡片停在未过。理由与解除条件见 §7。

---

## 1. CI（公开仓真实 run）—— **no-run**

### 1.1 卡面指定命令（原样执行，未超时，无需重试）

```bash
$ gh run list --repo FindDataTechnology/platform \
    --commit cf19b4a16197350478f8b36ad9bb366e9fd3b7e6 \
    --limit 5 --json headSha,conclusion,status,databaseId
[]
RC=0
```

`[]` = 该提交在公开仓**没有任何 run**。no-run 不是绿。

### 1.2 为什么是 no-run（三条实证）

```bash
$ gh api repos/FindDataTechnology/platform/commits/cf19b4a16197350478f8b36ad9bb366e9fd3b7e6 --jq '.sha'
{"message":"No commit found for SHA: cf19b4a16197350478f8b36ad9bb366e9fd3b7e6","status":"422"}   # HTTP 422

$ git ls-remote github 'refs/heads/drive/blueprint-authoring-skills'   # 空
$ git ls-remote github 'refs/heads/drive/*'                            # 空
$ gh pr list --repo FindDataTechnology/platform --head drive/blueprint-authoring-skills --state all --json number,state
[]
```

`.github/workflows/ci.yml:9-12` 触发器只有 `pull_request` 与 `push: branches: [main]` ⇒ 分支未推 github、无 PR，本树结构上不可能有 CI run。

### 1.3 main 上的绿不能代判本 change（判点树不同）

```bash
$ gh run list --repo FindDataTechnology/platform --workflow CI --limit 5 --json headSha,conclusion,databaseId
[{"headSha":"e22d4ce8923559823c5a9eb762504d6d2d7d63da","conclusion":"success","databaseId":51024409520}, …]
```

`e22d4ce` = `github/main` HEAD，`CI` **51024409520 success**（2026-12-22T09:38:49Z）。逐文件比 blob：

| 文件 | 判点树（HEAD） | github/main `e22d4ce` | 结论 |
|---|---|---|---|
| `server/tide-topology.js` | `06d2218cc7` | `0642ea4320` | **不同**（`git diff` → `1 file changed, 175 insertions(+), 1 deletion(-)`） |
| `server/tide-topology.test.js` | `a18651c911` | `432a594d20` | 不同 |
| `scripts/unit-shard.mjs` | `b4309ef93d` | `b4309ef93d` | 相同（但本 change 未改它） |

```bash
$ git show github/main:server/tide-topology.js | grep -c "TIDE_BLUEPRINT_SERVER"   # 0
$ grep -c "TIDE_BLUEPRINT_SERVER" server/tide-topology.js                          # 3
$ git show github/main:server/tide-topology.js | grep -c "WRONG_SERVER"            # 0
$ git show github/main:server/tide-topology.js | wc -l                             # 492
$ wc -l < server/tide-topology.js                                                  # 666
```

⇒ 那次 success 的树**不含本 change 的 175 行判官**，main 绿不能代判。

### 1.4 结构性缺口：本 change 的判官在公开 CI 里零执行（即使接通 CI 也一样）

```bash
$ sed -n '22p' server/tide-topology.test.js
// workspace-only: reads the sibling ../fleet-packs tree, which exists only in

$ mkdir -p /tmp/ci-shape-verify/repo/server && cp server/tide-topology.test.js /tmp/ci-shape-verify/repo/server/
$ node -e '… import scripts/unit-shard.mjs … workspacePresent / declaresWorkspaceOnly …'
workspacePresent = false
declaresWorkspaceOnly(tide-topology.test.js) = true
```

`scripts/unit-shard.mjs:231-232` 在 `workspacePresent()===false` 时把该文件**整个从分片摘掉**（逐个点名，不静默）。公开 CI checkout 只有本仓、无兄弟 `docs/` + `openspec/` ⇒ **公开 CI 零执行这 34 条判据**。这不是本 change 的红，而是「判官不在 CI 车道」的既有形状；它意味着「CI 绿」无法给本 change 的 acceptance 盖章。

### 1.5 退到 pushed base 也不绿（这是 base 的红，**不是**本 change 的红）

`tide-regate` 的 CI 探针把判点退到本分支的 branch point `db56623b7`（`git merge-base --is-ancestor db56623b7 HEAD` → 0，确是祖先），映射到 gitee/main 快照提交 `9691566e78 snapshot: paas gitee/main db56623b77`，其 run：

```bash
$ gh run view 51022600485 --repo FindDataTechnology/platform
X main CI · 51022600485            # conclusion: failure
✓ lint/contracts/typecheck/locales/build、dsh contracts、tier plan、e2e 1-4/4、unit 1-6/8、unit 8/8
X unit (shard 7/8)
$ gh run view 51022600485 --log-failed | grep -E "✖|ECONNREFUSED"
✖ 2.1 a rebound descriptor reaches composition through the live listener (in-place redeploy pins the NEW ref) (30214ms)
  [TypeError: fetch failed] { [cause]: Error: connect ECONNREFUSED 127.0.0.1:48504 }
  · FAIL scripts/test-agent-runner.mjs
```

红因是 `scripts/test-agent-runner.mjs` 的 fetch 超时（ECONNREFUSED 127.0.0.1:48504），与 blueprint / topology 判据无关。**我不把它记成这个 change 的失败**：只说「这条回退路径上的 CI 也是 fail，读不成绿」。

---

## 2. openspec（strict）

```bash
$ openspec context --json     # root.path = 本 worktree
/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt

$ openspec validate blueprint-authoring-skills --strict
Change 'blueprint-authoring-skills' is valid
STRICT_RC=0
```

---

## 3. Acceptance —— 13 条 Scenario 逐条打到真实判点（**13/13 PASS**）

判官 = `openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs`：读**活 pack** + `effectiveMcpTools` 物化面 + 每条自带负例形状。不是「本地单测代判」——每条 Scenario 都有正向断言与可红自检。

```bash
$ node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
pack sha256 = e57562dab337
scenarios=13 pass=13 fail=0
spec deltas: blueprint-authoring-skills=10/10 covered, tide-proposer-recon=3/3 covered
coverage=OK — every Scenario in both spec deltas is judged by a block that ran
PROBE_RC=0
```

| # | Scenario（spec 原名） | 判点 | 真实返回 | 判定 |
|---|---|---|---|---|
| 1 | 只读叶在案、写面零命中（R1S1） | `TIDE_ROLE_TOOLS["tide-proposer"]` + 序列化 `effectiveMcpTools` 扫写面（`server/tide-topology.js:68`） | duty face = `["memory_query","memory_read_page","memory_write_page","blueprint_drafts_list"]`；`banned in serialized = [] (want [])`；自检 (b) `ok=false codes=["TIDE_ROLE_MCP_TOOLS_WIDEN"]` | PASS |
| 2 | 蓝图面只开给提案岗（R1S2，含编制外角色） | 逐岗 `effectiveMcpTools` + 非名册植入自证 | 六岗 duty face 均恰为记忆三件；`planted non-roster 'tide-ghost': materialized=true judge reds=1 (want 1)` | PASS |
| 3 | 省略 server 清单不得按整包默认放行（R1S3） | 角色省去 `resources.mcpServers` → 先断言运行时真下发、再断言判红（`:477,487,498`） | reviewer `effective = {"fd-memory":[…3],"blueprint-author":["blueprint_drafts_list"]}`；六个非提案岗各得一条 `TIDE_ROLE_MCP_TOOLS_WIDEN \| role 'tide-…' omits resources.mcpServers…`（提案岗不被误伤）；反向对照 `control (all narrowed)` 零 widen | PASS |
| 4 | pack 先扩、topology 未跟上判红（R2S1） | 旧 duty face 校验已声明该叶的 pack | `TIDE_ROLE_MCP_TOOLS_WIDEN \| role 'tide-proposer' tool 'blueprint_drafts_list' exceeds its duty-level tool face` | PASS |
| 5 | topology 先授、pack 未声明判红（R2S2） | pack 副本删 `blueprint-author` | `TIDE_ROLE_MCP_TOOLS_REQUIRED`，点名 `tide-proposer` + `blueprint_drafts_list` | PASS |
| 6 | server 清单与 mcpTools 同面，两个单边各自判红（R2S3） | ①proposer 删清单 ②reviewer 加清单不收窄（`:411-498`） | ①`REQUIRED`（叶永远不到）②`WIDEN`（非提案岗凭空获得）；两侧物化结果同断言 | PASS |
| 7 | 缺整张清单按整包放行同样判红（R2S4） | reviewer 省 `resources.mcpServers` | `effective={"fd-memory":[…3],"blueprint-author":["blueprint_drafts_list"]}`；`TIDE_ROLE_MCP_TOOLS_WIDEN \| role 'tide-reviewer' omits resources.mcpServers…`；反向对照 `widen rows = 0 (want 0)` | PASS |
| 8 | 蓝图叶挂错 server 判红（含重复声明）（R2S5） | 叶移到 `fd-memory` / 双 server 各一份（`:443`） | `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER \| … declares blueprint leaf 'blueprint_drafts_list' on server 'fd-memory' — the blueprint read face must ride 'blueprint-author'`（两半各自红） | PASS |
| 9 | 第二 server 的叶不被记忆义务误判（R3S1） | 记忆义务只施加于 `fd-memory`（`:451`） | 提案岗 `ok=true`，无 `must keep 'memory_query'` / `'memory_read_page'` 误打到 `blueprint-author` | PASS |
| 10 | 记忆 server 掉工具仍判红（R3S2） | 删 `fd-memory` 的 `memory_query` / `memory_read_page` | `TIDE_ROLE_MCP_TOOLS_REQUIRED \| role 'tide-proposer' must keep 'memory_read_page'`（两条各红） | PASS |
| 11 | 工具面不超范围（RECON1） | 四面扫浏览器族（`proposerForbiddenTool` `:81`）+ 搜索族五面 | `browser-class hits = [] (want [])` ×4；self-check (a) `codes=["TIDE_ROLE_MCP_TOOLS_REQUIRED","TIDE_ROLE_MCP_TOOLS_FORBIDDEN"]`；自带 `websearch` 反例命中 0 | PASS |
| 12 | 搜索族四账一致判红且四面各自可达（RECON1b） | 五个单面形状各自 pinned | `declared-server-only / declared-leaf-only / delivered-server-only / delivered-leaf-only rows = 1`（每面可达）；`websearch` 反例 `= 0` | PASS |
| 13 | 蓝图只读叶是唯一授权，写面仍关闭（RECON2） | duty face 与 pack `mcpTools["blueprint-author"]` 子集对拍 | `duty blueprint = ["blueprint_drafts_list"] pack blueprint = ["blueprint_drafts_list"]`；写面零命中 | PASS |

覆盖闸非装饰：`coverage=OK` 由运行时解析两份 spec delta 的 `#### Scenario:` 标题双向对拍（`missing`/`orphan`/`unlinked`/`unclaimed`），少一块即 `RC=1`。

### 3.1 判据在真实数据上确实会红（verifier 侧独立负对照，未改功能代码）

只改 pack 副本 `/tmp/fp-verify-neg`（`cp -R` 活 pack），给 `tide-reviewer` 的 `resources.mcpServers` + `mcpTools` 各塞一份 `blueprint-author: ["blueprint_drafts_list"]`：

```bash
$ FP_PACKS_ROOT=/tmp/fp-verify-neg node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
FAIL  R1S2  蓝图面只开给提案岗
FAIL  R3S1  第二 server 的叶不被记忆义务误判
scenarios=13 pass=11 fail=2
NEG_RC=1
```

活 pack sha256 复读仍 `e57562dab337`（未被改）。

---

## 4. 套件（workspace 车道）

```bash
$ node --test server/tide-topology.test.js
ℹ tests 34 / suites 0 / pass 34 / fail 0 / cancelled 0 / skipped 0
TEST_RC=0

$ node --test scripts/test-unit-shard-coverage.mjs
ℹ tests 8 / suites 0 / pass 8 / fail 0
GATE_RC=0
```

---

## 5. 核心流程（ego-browser 复用真登录态）—— **N/A，不出示任何截图**

```bash
$ grep -rn "validateTideTopology" --include=*.js --include=*.mjs . | grep -v node_modules | grep -v "^./openspec/changes"
./server/tide-topology.js:361:export function validateTideTopology({ … } = {}) {      # 定义
./server/tide-topology.test.js:43 …                                              # 只有测试 / 探针调用

$ grep -rn "tide-topology" --include=*.js --include=*.mjs . | grep -v node_modules | grep -v test | grep -v "^./openspec/changes"
./lib/pack-manifest.js:2739:            // cliVerbs: … (server/tide-topology.js      # 仅注释提及
```

零生产 importer ⇒ 无 HTTP/UI 面可登录、可点。ego-browser 跑不出核心流程证据，本轮**不出示任何截图/录屏**（出示即伪造）。

---

## 6. 逐任务判定

| tasks.md 条目 | 判定 | 证据 |
|---|---|---|
| 1.1 立四件套 | PASS | §2 strict valid / rc 0 |
| 1.2 登记另两段落点 | PASS（仅记账） | 无新增断言；宿主技能目录本轮未复核 |
| 1.3 补 MODIFIED delta（旧 Scenario 名原样保留） | PASS | strict rc 0；`specs/tide-proposer-recon/spec.md` 含旧名 `工具面不超范围` + 3 Scenario |
| 2.1–2.26（只读叶 / 双书 / 记忆义务 / 清单同面 / 缺省清单 / 挂错 server / 浏览器族 / 搜索族 / 编制外角色） | PASS（本地真实包） | §3 探针 13/13 + §4 套件 34/34；红对照逐条见 `notes/implement-20261222-round*.md` |
| 3.1 strict 收口 | PASS | §2 |
| 3.2 端到端真机演练五步 | **BLOCKED(needs-environment)** | 需活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面），本机无在跑舰队会话。**未勾、未伪造** |
| 3.3 归档 | 未做（归主理人） | 走 `openspec archive` 通道，本岗不归档 |

---

## 7. 为什么停在 block（解除条件）

`verdict` 停在 block 只因**完成判据的 CI 半边**，不是因为判据红：

1. **本 change 的交付树没有任何 CI run**，且结构上不可能有：分支未推 `github`、无 PR、`ci.yml` 只听 `pull_request` 与 `push: main`；卡面判点 `cf19b4a` 在上游 422。
   - 解除 A：把本分支推 `github` 并开 PR（或合并进 `main`），让 `CI` 对本树出 completed/success 真 run，报 run id + 结论。
2. **即便接通，公开 CI 也零执行这 34 条判据**（`server/tide-topology.test.js:22` workspace-only，`scripts/unit-shard.mjs:231` 在无兄弟目录时整文件摘除）。
   - 解除 B：给本 change 在公开 CI 车道安排能跑真判据的入口（fixture 内联进仓，或 CI 里 checkout `fleet-packs` 使 `workspacePresent=true`）；否则「CI 绿」只能证明 lint 与别的分片。
3. `tasks.md` 3.2 五步真机链需活舰队运行时 —— BLOCKED(needs-environment)，未勾。

---

## 8. 复跑清单（逐条可复制）

```bash
cd /Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt

# 1) CI（卡面指定命令）
gh run list --repo FindDataTechnology/platform --commit cf19b4a16197350478f8b36ad9bb366e9fd3b7e6 \
  --limit 5 --json headSha,conclusion,status,databaseId          # → []（no-run）
gh api repos/FindDataTechnology/platform/commits/cf19b4a16197350478f8b36ad9bb366e9fd3b7e6   # → 422
git ls-remote github 'refs/heads/drive/*'                        # → 空
git show github/main:server/tide-topology.js | grep -c TIDE_BLUEPRINT_SERVER  # → 0

# 2) openspec
openspec validate blueprint-authoring-skills --strict            # → valid / rc 0

# 3) acceptance（13 Scenario 真实判官 + 覆盖闸）
node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs   # → 13/13, coverage=OK, rc 0

# 4) 负对照（只改 pack 副本，判据会红）
rm -rf /tmp/fp-verify-neg && cp -R /Users/chengsishi/finddata/fleet-packs /tmp/fp-verify-neg
node -e 'const fs=require("fs");const p="/tmp/fp-verify-neg/tide/tide-coding-roles/manifest.json";const m=JSON.parse(fs.readFileSync(p,"utf8"));const rev=(m.roles||m.agents).find(r=>r.id==="tide-reviewer");rev.resources.mcpServers=[...(rev.resources.mcpServers||[]),"blueprint-author"];rev.mcpTools={...(rev.mcpTools||{}),"blueprint-author":["blueprint_drafts_list"]};fs.writeFileSync(p,JSON.stringify(m,null,2))'
FP_PACKS_ROOT=/tmp/fp-verify-neg node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs  # → FAIL R1S2/R3S1, rc 1

# 5) 套件与车道闸
node --test server/tide-topology.test.js                          # → 34/34
node --test scripts/test-unit-shard-coverage.mjs                  # → 8/8

# 6) 台账
node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```

## 9. 台账结算（FINAL STEP，原样输出）

```bash
$ node scripts/tide-regate.mjs bl-blueprint-authoring-skills--verify --role verifier --db /Users/chengsishi/.facet/tide.db
[paths] PLATFORM_DATA_DIR and the store override are both unset; 'data' pins to …/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt/data (repo root, not cwd). Set PLATFORM_DATA_DIR to place writable state deliberately.
[tide-regate] browser base URL: http://127.0.0.1:19223 (cluster-steel)
  ci branch point: recorded base 9d687ef29 drifted past the lane fork (not an ancestor of 844160764); judging the true branch point db56623b7
bl-blueprint-authoring-skills--verify [blocked] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 5 path(s) outside derived scope — recorded, not blocking
  ci: fail — CI: failure [base recomputed: 9d687ef29 → db56623b7]
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
  blocked transition skipped: already_blocked
REGATE_RC=1
```

`1 = block（fail）`。五项里 openspec / lint / file-whitelist 过，`ci` 与 `acceptance` 不过——`acceptance` 不过是「本文件没有通过行」的直接后果，`ci` 不过见 §1。

### 9.1 台账行的两处陈旧记录（不影响判定，但会让复算走偏，报给调度岗）

```bash
$ node -e '… task_ledger where task_id=…'
{"task_id":"bl-blueprint-authoring-skills--verify","kind":"verify","change_id":"blueprint-authoring-skills",
 "repo":"/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt",
 "base_sha":"844160764a09627ac1cbc5070de19f25e3e5de52",          # 非本卡 cf19b4a，非树 HEAD 8e5ef29
 "wave_id":"backlog-1797780979636-vezyk1",                       # 非本卡 backlog-1797933441493-ulloeb
 "status":"blocked","attempt":1}
```

- `repo` 已指向真实 lane worktree（上一轮那条「指到已删路径」已修好）。
- `base_sha` / `wave_id` 仍是第一轮的旧值 ⇒ regate 的 ci 探针按 `844160764a` 判、而不是本树的 `8e5ef29`，并把判点退到 `db56623b7` 的 gitee/main 快照（run 51022600485，fail）。这一退路本身就是错的：`844160764a` 不是这一轮的判点。
- 处置建议：把该行 `base_sha` 修成 `cf19b4a16197350478f8b36ad9bb366e9fd3b7e6`、`wave_id` 修成 `backlog-1797933441493-ulloeb`。**本岗不改台账**（属调度/主理人）。

## 10. 本轮产物

- `openspec/changes/blueprint-authoring-skills/notes/verify.md`（本文件，gate evidence 槽）
- `openspec/changes/blueprint-authoring-skills/notes/verify-20261222-181113.md`（同一内容的带时间戳副本）
