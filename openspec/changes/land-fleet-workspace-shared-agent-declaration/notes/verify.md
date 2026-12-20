# land-fleet-workspace-shared-agent-declaration — Verify

- 变更: land-fleet-workspace-shared-agent-declaration
- 基线（卡片声明）: `16b39d72d1278248a008cade447b80db06e22f27`
- 实测 HEAD: `7b0cdf838ed787ff1f69ad1d751e1225c43dfb82`（分支 `drive/land-fleet-workspace-shared-agent-declaration`；baseline..HEAD 仅新增 notes，无代码差异）
- 角色: tide-verifier
- 时间: 2026-12-20 22:47
- 明细证据: `openspec/changes/land-fleet-workspace-shared-agent-declaration/notes/verify-20261220-224747.md`

## CI

```
$ gh run list --repo FindDataTechnology/platform --commit 16b39d72d1278248a008cade447b80db06e22f27 --limit 5 --json headSha,conclusion,status,databaseId
[]
RC=0
```

补证（同一判事的其他入口）：
- HEAD `7b0cdf838e` 同命令 → `[]`；分支 `drive/land-fleet-workspace-shared-agent-declaration` → `[]`
- `gh api repos/FindDataTechnology/platform/commits/16b39d72d1…` → `No commit found for SHA` (HTTP 422)；`7b0cdf838e…` 同 422
- `git branch -r --contains 16b39d72d1…` → 空；`git remote -v` 显示交付提交只在 gitee origin，未推 github
- 公开仓 CI 自身在跑（`CI @ cdc5793052` = failure id 50631680903、`CI @ eb654dde36` = success id 50626893705），故不是「仓里没 CI」

**ci = no-run（不是绿，也不是超时/鉴权失败）**

## Acceptance per Scenario

统一复跑：`node tmp/verify-land-fleet-ws-probe.mjs` → **10/10 PASS, 0 FAIL (RC=0)**

| Scenario | 真实判点 | 真实输出 | 判定 |
|---|---|---|---|
| 1 声明落到运行域且读回同形 | `tmp/verify-land-fleet-ws-probe.mjs:64`（真 sqlite 写→读）+ `:252`（真 express `createFleetRoutes` + `app.listen` + `fetch GET /api/fleets`） | `{"workspace":{"root":"/srv/disk","members":["m1","m2"]}}`；列表 `{"declared":{"root":"/srv/disk","members":["m1","m2"]},"undeclared":null}` | PASS |
| 2 旧行读回 null | `:77`（raw insert 留 NULL → 迁移后读回，含 `notDeepEqual(…,{})`） | `{"legacy":null,"undeclared":null}` | PASS |
| 3 舰队声明驱动运行时落盘 | `:96` 真 `createFleetDatabase` + 真 `provisionFleetFromTemplate`（成员无 agent 级声明）→ `composeDescriptor` → `materializeAgentHome` → 真 FS 写入并验证落在声明盘 | `{"dataDir":"…/srv-shared-disk","tenant":"owner@x.com","workspaceSource":"fleet"}` | PASS |
| 4 agent 覆盖胜且留痕 | `:170` | `{"root":"/srv/agent","workspaceSource":"agent","alias":"agent"}` | PASS |
| 5 agent 单独声明照旧 | `:329`（对基线 `3a6976f` 逐字节 A/B） | `{"byteIdenticalToBaseline":true,"workspaceSource":"agent"}` | PASS |
| 6 未声明不改变行为 | `:340` | `{"hasWorkspace":false,"byteIdenticalToBaseline":true}` | PASS |

附加：S8 `:285` 13 个坏声明形态两级丢弃、合法盘根 trim 后照旧；B1 `:209` claim 不跳过、无 owner refuse 且不给租约键。

Scenario 3 的边界：本轮已不止「计算出的落点」——S3 真的 `statSync(spec.dataDir).isDirectory()`、真的往 dataDir 写文件并断言出现在声明盘根、并断言不再建私有 `<home>/data`（`probe:156-160`）。仍不成立的是「真 runner 进程实例化 + 跑一轮 turn」，保持 BLOCKED(needs-environment)，解除条件同 tasks 2.2。

## 回归（逐文件单跑）

`on-run-domain` 11/11、`roundtrip` 4/4、`turn-shared` 12/12、`hosted` 10/10、`facet-fleet-from-cast` 46/46、`shared-claim-lifecycle` 0 pass/1 skip（自带既有跳过）→ **83 pass / 1 skip / 0 fail**。邻居 7 文件 27 pass；`scripts/test-unit-shard-coverage.mjs` 8/8。

一次未复现的 RC=1：首批串跑时 `test/facet-fleet-from-cast.test.mjs` 返回 RC=1，但那轮输出未捕获（grep 模式写错）；随后单跑 46/46、连跑 3 次全 46/46 RC=0。疑似 flake，原因未定位，本岗不下结论。

## 核心流程（ego-browser 真登录态）

**BLOCKED(needs-environment)**：本机无 platform 应用监听（`lsof -iTCP -sTCP:LISTEN` 只有 tide facet `:3210`、steel-browser `:9223` 等），`pgrep -fl "Google Chrome"` 为空，无 `data/` 租户库 —— 无登录态可复用。且本 change 交付零 `web/` 文件（`git diff --name-only a2a5a98b55..16b39d72d1 | grep -c '^web/'` = 0），UI 面无增量。
解除条件：已起服且可登录的 platform 实例上跑「建舰队 → 声明 workspace → 成员起实例 → 看 dataDir」。

## 规格面

`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）；delta 2 Requirement / 6 Scenario。

## tide-regate（台账留痕）

```
$ node scripts/tide-regate.mjs bl-land-fleet-workspace-shared-agent-declaration--verify --role verifier --db /Users/chengsishi/.facet/tide.db
bl-land-fleet-workspace-shared-agent-declaration--verify [running] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — CI: in_progress [base recomputed: 57a856921 → 778083249]
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  lint: pass
  review row: already block (round 1) — no duplicate filed
EXIT=1
```

门禁 `ci: unknown — in_progress` 指的是 `main @ 2f1a5fce…` 的一条无关 `CI`（id 50638738522），本 change 的 commit 四路查询全为 `[]`（见上「CI」节）；`acceptance: fail` 的唯一项是 `verify-verdict`，即本文件的结论行是 blocked 而非 pass —— 与判不出 pass 的事实一致，不修改门禁、不补写通过行。

## 结论

- Acceptance：6/6 打到真实判点（PASS）。
- CI：**no-run**（commit 不在公开仓，run id 不存在）。
- 核心流程：BLOCKED(needs-environment)。
- 完成判据「CI 绿 **且** acceptance 打到真实判点」**未同时成立** → change 保持 ready，不得进 merged。

verdict: blocked(ci-no-run)
