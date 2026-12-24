# land-fleet-workspace-shared-agent-declaration — Verify

- 变更: `land-fleet-workspace-shared-agent-declaration`
- 卡片: `bl-land-fleet-workspace-shared-agent-declaration--verify`
- 波次: `backlog-1797804218104-nt5q4n`
- 角色: tide-verifier（只产证据，不改功能代码、不勾实施任务、不合并、不提交）
- 验证时间: 2026-12-21（Asia/Shanghai）
- 声明基线: `2924a4aa8b8b0836c54d6a0885ff247e9c8cbd1a`
- 实测 HEAD: `953de6213a8b7926256d7b3ba30f5413a5aa4784`（分支 `drive/land-fleet-workspace-shared-agent-declaration`；`2924a4aa..HEAD` 仅新增 `agent-runner/compose.js` 与 `tmp/verify-land-fleet-ws-probe.mjs` 的交付）
- 明细证据: `openspec/changes/land-fleet-workspace-shared-agent-declaration/notes/verify-20261221-061000.md`

## 总判

Acceptance 的 6 条 Scenario 均打到真实判点（真 sqlite / 真 HTTP / 真 provisioner / 真 FS），探针 16/16 PASS；但硬判据「CI 绿」不成立（指定基线与 HEAD 在公开仓均不存在，CI 结构性 no-run）。核心流程的 ego-browser 真登录态亦不可用（BLOCKED(needs-environment)）。按完成判据，本 change 保持 ready，不得进 merged。本文不写 `verdict: pass`。

## 1. CI

命令（卡片指定，原样执行）：

```
gh run list --repo FindDataTechnology/platform --commit 2924a4aa8b8b0836c54d6a0885ff247e9c8cbd1a --limit 5 --json headSha,conclusion,status,databaseId
```

真实输出：

```
[]
RC=0
```

补证（确认不是超时或鉴权失败）：

```
$ gh api repos/FindDataTechnology/platform/commits/2924a4aa8b8b0836c54d6a0885ff247e9c8cbd1a --jq .sha
{"message":"No commit found for SHA: 2924a4aa8b8b0836c54d6a0885ff247e9c8cbd1a","status":"422"}
GH_API_RC=1

$ gh api repos/FindDataTechnology/platform/commits/953de6213a8b7926256d7b3ba30f5413a5aa4784 --jq .sha
{"message":"No commit found for SHA: 953de6213a8b7926256d7b3ba30f5413a5aa4784","status":"422"}

$ gh run list --repo FindDataTechnology/platform --branch drive/land-fleet-workspace-shared-agent-declaration --limit 5 --json headSha,conclusion,status,databaseId,workflowName,createdAt
[]
BRANCH_RC=0

$ gh auth status
github.com
  ✓ Logged in to github.com account scs001 (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token scopes: 'delete_repo', 'gist', 'read:org', 'repo', 'workflow'

$ git remote -v
gitee  git@gitee.com:FindDataTechnology/fd-craw-private.git
github git@github.com:FindDataTechnology/platform.git
origin git@gitee.com:FindDataTechnology/fd-craw-private.git
$ git branch -r --contains 2924a4aa8b8b0836c54d6a0885ff247e9c8cbd1a
（空）
```

判定：**CI = no-run / BLOCKED(ci-no-run)**。无 run id、无 conclusion；GitHub API 对基线与 HEAD 都是 422，交付提交未推公开仓。按硬约束不计绿。解除条件：把基线或 HEAD 推到 `FindDataTechnology/platform`，使该 commit 有可引用的 CI run（绿）后复跑上述命令。

## 2. openspec strict

```
$ openspec context --json
{"root":{"path":"/Users/chengsishi/finddata/paas-wt-pgn1-drive-land-fleet-workspace-shared-agent-declaration-wt","source":"nearest","role":"openspec_root"},...}

$ openspec validate land-fleet-workspace-shared-agent-declaration --strict
Change 'land-fleet-workspace-shared-agent-declaration' is valid
VALIDATE_RC=0

$ grep -c '^### Requirement:' openspec/changes/land-fleet-workspace-shared-agent-declaration/specs/shared-agent-workspace/spec.md
2
$ grep -c '^#### Scenario:' openspec/changes/land-fleet-workspace-shared-agent-declaration/specs/shared-agent-workspace/spec.md
6
```

## 3. Acceptance per Scenario

统一判点命令：

```
node tmp/verify-land-fleet-ws-probe.mjs
```

真实输出（16/16 PASS，RC=0；完整输出见同目录明细证据）：

```
PASS  S1 声明落到运行域且读回同形（real sqlite file）
      {"file":"/var/folders/rp/.../verify-fleet-ws-w3V1PZ/s1.db","workspace":{"root":"/srv/disk","members":["m1","m2"]}}
PASS  S2 旧行（workspace NULL）读回 null，不是 {}
      {"legacy":null,"undeclared":null}
PASS  S3 舰队声明驱动运行时落盘（real DB provisioner → compose → real FS）
      {"fleetId":"fleet_1797804565127_yu0wk7","dataDir":"/var/folders/rp/.../srv-shared-disk","tenant":"owner@x.com","workspaceSource":"fleet"}
PASS  S4 agent 级覆盖胜且 workspaceSource=agent
      {"root":"/srv/agent","workspaceSource":"agent","alias":"agent"}
PASS  S4b 旧 tenant 不得盖过 owner；owner 缺失时 fail-closed 为空
      {"tenantFromOwner":"owner@x.com","missingOwner":"refuse","legacy":"off","withTenant":"claim"}
PASS  B1 舰队声明（声明内无 tenant）不再被静默跳过：claim 而非跳过；无 owner 则 refuse 且不给租约键
      {"claimTenant":"owner@x.com","envKey":"owner@x.com","missingOwnerMode":"refuse","keysWithheld":true}
PASS  S7 列表读面（真 HTTP GET /api/fleets）透传 workspace，未声明为 null
      {"declared":{"root":"/srv/disk","members":["m1","m2"]},"undeclared":null}
PASS  S8 坏声明不得开盘：空白/非字符串 root 两级都丢弃，合法盘根 trim 后照旧
      {"rejected":13,"trimmedRoot":"/srv/disk"}
PASS  S9 同盘同键：agent 级 tenant 走同一归一，两条消费路径给出同一个认领 tenant
      {"agentTenant":"owner@example.com","fleetTenant":"owner@example.com","sameKey":true}
PASS  S5 agent 单独声明照旧生效（除租约键外与基线 3a6976f 逐字节相同）
      {"identicalExceptUnit":true,"workspaceSource":"agent","unit":"ws-5ecc1654858fdb83"}
PASS  S6 未声明不改变行为（descriptor 无 workspace 键）
      {"hasWorkspace":false,"byteIdenticalToBaseline":true}
PASS  S10 同一块盘一个 unit（agent 身份不得进入租约键）
      {"sharedDiskUnit":"ws-f1cc94e19867347f","soloUnit":"ws-e7d3fe35b95bf963","otherDiskUnit":"ws-f849fd9acee14a81"}
PASS  S11 舰队级 arm 也按盘定键（同盘同键：两支舰队 / 桌面席位 / turn 与 runner）
      {"fleetAUnit":"ws-400d427c8266ba98","fleetBUnit":"ws-400d427c8266ba98","seatUnit":"ws-400d427c8266ba98","turnUnit":"ws-400d427c8266ba98"}
PASS  S12 agent 级手写 unit 也不得把同一块盘拆成两把锁
      {"fleetUnit":"ws-f414c9df9fef36e3","overrideUnit":"ws-f414c9df9fef36e3","soloUnit":"ws-f414c9df9fef36e3"}
PASS  S13 旧条目/手写描述符的 tenant 也走同一归一：runner 与 turn 同盘同一命名空间
      {"claimTenant":"owner@example.com","turnTenant":"owner@example.com","unit":"ws-1b9a8aa3453d2f17","childTenant":"owner@example.com"}
PASS  S14 旧条目坏 root 不得开盘：真 FS 入口回落私有 data 目录
      {"soloFellBack":[".../s14-bad-_/s14-key-bad-_/data",".../s14-bad-42/s14-key-bad-42/data",".../s14-bad-empty/s14-key-bad-empty/data"],"keptDisk":".../s14-shared-disk","podDataDir":".../s14-pod/pod-p/data"}

── summary: 16/16 PASS, 0 FAIL
PROBE_RC=0
```

逐 Scenario 对拍（spec delta 共 6 个 Scenario）：

| Scenario（spec.md 行） | 真判点（探针行 + 判据） | 真实输出 | 判定 |
|---|---|---|---|
| L1 声明落到运行域且读回同形（spec.md:7） | `tmp/verify-land-fleet-ws-probe.mjs:65` 真 sqlite 文件写→`getFleet` 读回；`:253` 真 express `createFleetRoutes` + `app.listen` + `fetch GET /api/fleets` | root 原样、members 保留、无 `tenant`/`unit`；列表声明同形、未声明 `null` | PASS |
| L2 从未声明的旧行读回 null（spec.md:12） | `tmp/verify-land-fleet-ws-probe.mjs:78` 真 raw insert 留 NULL → 迁移后读，并 `notDeepEqual(...,{})` | `{"legacy":null,"undeclared":null}` | PASS |
| L3 舰队声明驱动运行时落盘（spec.md:21） | `tmp/verify-land-fleet-ws-probe.mjs:97` 真 `createFleetDatabase` + 真 `provisionFleetFromTemplate`（成员无 agent 级声明）→ `composeDescriptor` → `materializeAgentHome` → 真 FS 目录 + 写文件 | `dataDir` = 声明盘根，`workspaceSource:"fleet"` | PASS（计算落点 + 真 FS；真 runner 进程级仍 BLOCKED，同 tasks 2.2） |
| L4 agent 覆盖胜且留痕（spec.md:26） | `tmp/verify-land-fleet-ws-probe.mjs:171` 两级同时声明且不一致 | `{"root":"/srv/agent","workspaceSource":"agent","alias":"agent"}` | PASS |
| L5 agent 单独声明照旧生效（spec.md:31） | `tmp/verify-land-fleet-ws-probe.mjs:369` 与基线 `3a6976f` 的 `lib/agent-serving.js` 逐字节 A/B | `{"identicalExceptUnit":true,"workspaceSource":"agent"}` | PASS（差异仅租约键由盘根派生，见 tasks 8.6/10.6，属已登记行为差集） |
| L6 未声明不改变行为（spec.md:36） | `tmp/verify-land-fleet-ws-probe.mjs:385` | `{"hasWorkspace":false,"byteIdenticalToBaseline":true}` | PASS |

附加判点：`S8`/`B1`/`S14` 证明坏 root 两级丢弃、旧 runner 条目回落私有 data；`S9`–`S13` 证明 tenant/unit 在所有消费路径同一认领键。它们直接覆盖本基线新增的 `agent-runner/compose.js` 交付（`agent-runner/compose.js:437`、`:451`、`:550`、`:1032`–`:1048`）。

## 4. 逐文件回归（非 CI 替代）

命令：`for f in ...; do node --test "$f"; done`（逐文件单跑，未跑全量）。真实结果：

```
test/fleet-workspace-on-run-domain.test.mjs       pass 19 / fail 0 / skip 0
test/fleet-workspace-roundtrip.test.mjs           pass 4  / fail 0 / skip 0
test/fleet-turn-shared-workspace.test.mjs         pass 12 / fail 0 / skip 0
test/hosted-workspace.test.mjs                    pass 10 / fail 0 / skip 0
test/facet-fleet-from-cast.test.mjs               pass 46 / fail 0 / skip 0
agent-runner/test/shared-claim-lifecycle.test.mjs pass 0  / fail 0 / skip 1（既有环境门控）
agent-runner/test/workspace.test.mjs              pass 1  / fail 0 / skip 0
test/compose-resident-view.test.mjs               pass 4  / fail 0 / skip 0
test/release-claims-on-cell-stop.test.mjs         pass 5  / fail 0 / skip 0
scripts/test-agent-serving.mjs                    pass 79 / fail 0 / skip 0
test/trial-residue-filter.test.mjs                pass 2  / fail 0 / skip 0
test/fleets-room-decision-route.test.mjs          pass 3  / fail 0 / skip 0
test/fleets-overview-coverage.test.mjs            pass 3  / fail 0 / skip 0
test/fleet-promotion-running-state.test.mjs       pass 3  / fail 0 / skip 0
test/acp-report-lands-rows.test.mjs               pass 5  / fail 0 / skip 0
test/fleets-overview-owner-identity.test.mjs      pass 4  / fail 0 / skip 0
test/fleet-service-write-allowlist.test.mjs       pass 7  / fail 0 / skip 0
scripts/test-facet-fleets.mjs                     pass 11 / fail 0 / skip 1（既有环境门控）
→ 合计 228 pass / 2 skip / 0 fail；每文件 RC=0
```

## 5. 核心流程（ego-browser 复用真登录态）

**BLOCKED(needs-environment)**。按 `ego-browser` 技能先跑 `ego-browser skill` → `zsh:1: command not found: ego-browser`（RC=127）；应用内只有 `Chrome/159 ... HeadlessChrome` 在 `127.0.0.1:9222`，标签页为 `about:blank` / `chrome://omnibox-popup.top-chrome/`，没有已登录的 platform 舰队页。`FACET_BROWSER_BASE_URL=http://127.0.0.1:3155` 返回的是「谦面 Facet — 智能体市场」，非舰队控制台。常见平台端口均无法连接：

```
3000/3001/3100/5173/7800/8080/8081/9000 → curl: (7) Failed to connect ... http=000
$ curl -sS http://127.0.0.1:9222/json/list | grep '"url"'
"url": "about:blank"
"url": "chrome://omnibox-popup.top-chrome/"
```

本 change 的 `2924a4aa..HEAD` diff 只有 `agent-runner/compose.js` + 探针 + notes，0 个 `web/` 文件；可观测契约在服务层，已由 S7（真 HTTP）与 S3/S14（真 FS）打到。不伪造录屏/截图。

解除条件：一台已起服、有真登录态的 platform 实例，用 ego-browser 复用登录态跑「建舰队 → 声明 workspace → 成员起实例 → 看 dataDir」，产出录屏/截图。

## 6. 逐任务判定

| 项 | 判定 | 依据 |
|---|---|---|
| CI 绿（硬判据） | FAIL（BLOCKED ci-no-run） | 指定命令 `[]`；基线与 HEAD 在 GitHub API 均 422；无 run id |
| Acceptance S1–S6 | PASS | 6/6 真判点，探针 16/16；逐文件回归 228 pass / 2 skip / 0 fail |
| openspec strict | PASS | RC=0；2 Requirement / 6 Scenario |
| 核心流程 ego-browser | BLOCKED(needs-environment) | CLI 未接线、无 platform 服务、无已登录页面 |
| 完成判据（CI 绿 ∧ acceptance 真判点） | 未满足 | acceptance 满足，CI 判不出绿 |

结论：change 保持 ready，不得进 merged。本文不写 `verdict: pass`。

## 7. 复跑清单

```bash
cd /Users/chengsishi/finddata/paas-wt-pgn1-drive-land-fleet-workspace-shared-agent-declaration-wt
gh run list --repo FindDataTechnology/platform --commit 2924a4aa8b8b0836c54d6a0885ff247e9c8cbd1a --limit 5 --json headSha,conclusion,status,databaseId
openspec validate land-fleet-workspace-shared-agent-declaration --strict
node tmp/verify-land-fleet-ws-probe.mjs
node --test test/fleet-workspace-on-run-domain.test.mjs
node --test test/fleet-workspace-roundtrip.test.mjs
node --test test/fleet-turn-shared-workspace.test.mjs
node --test test/hosted-workspace.test.mjs
node --test test/facet-fleet-from-cast.test.mjs
node --test agent-runner/test/workspace.test.mjs
node --test scripts/test-agent-serving.mjs
```

## 8. 最终 re-gate（原样输出）

```
$ node scripts/tide-regate.mjs bl-land-fleet-workspace-shared-agent-declaration--verify --role verifier --db /Users/chengsishi/.facet/tide.db
  ci branch point: recorded base 0f41c5298 drifted past the lane fork (not an ancestor of 2924a4aa8); judging the true branch point 797e50ea8
bl-land-fleet-workspace-shared-agent-declaration--verify [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 11 path(s) outside derived scope — recorded, not blocking
  ci: unknown — CI: in_progress [base recomputed: 0f41c5298 → 797e50ea8]
  acceptance: pass
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
REGATE_RC=2
```

按任务要求原样报告退出码 `2`（unknown，证据不足，绝不升级成 pass）。门禁重算到分支点 `797e50ea8` 后看到一条 `in_progress` 的 CI，因此 `ci: unknown`；这仍不是绿，与 §1 中卡片指定 `2924a4aa8` 的 `[]`/no-run 事实并存。未写 `verdict: pass`，卡片保持未过。
