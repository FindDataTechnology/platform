# 实施记录 · 第六十九轮 · 2026-12-23

- 基线：`eceedf872951ba9f56579367a483e879e85ac1ed`（worktree HEAD == 基线）
- 分支：`drive/blueprint-authoring-skills`
- pack：干净副本 `/tmp/fp-head-r68`（`../fleet-packs` HEAD `f7d0b81` 的 `git archive`，
  `manifest.json` sha256 前 12 位 `90065df2b165`；工作树当时仍有并行会话未提交改动）

## 本轮发现

第六十八轮把「平台 starter 注册表里的 Browser 类 server 一律命中」的判据写进了
`RECON1` 块的函数体（读 `market-starters.json` + 四账一致红对照，全部真跑），
但没有在 `COVERS["tide-proposer-recon"].RECON1` 里声明它对应哪条 Scenario。

结果：干净基线上，探针的**判断面全绿**（`scenarios=17 pass=17 fail=0`），
**覆盖闸红**（`coverage=FAIL ... missing=[平台 starter 注册表里的 Browser 类 server 一律命中]`）、
`RC=1`。这不是 spec 写错，也不是套件红；是探针自己的台账与 spec 的 Scenario 集不同步。

## 处置

1. **拆块**：把该段从 `RECON1` 里搬出来，独立成 `scenario("RECON1d", "平台 starter 注册表里的
   Browser 类 server 一律命中", …)`，断言与红对照逐字保留。
2. **登记**：`COVERS` 加 `RECON1d → 该 Scenario` 一行。
3. **没有改断言内容**：块内 `mcpServers.push({ registryName, allowTools: ["snapshot"] })` 在 HEAD 上
   本来就是对的（`git show HEAD:… | grep -n` → `:1158`），拆块只搬位置、不改语义。实测
   `effective=["snapshot"]` 且 `codes=["TIDE_ROLE_MCP_TOOLS_FORBIDDEN"]` 是原判据的真实读数，
   不是本轮修出来的。

为什么拆块而不是只往 `RECON1` 的数组里加标题：标题加进 `RECON1` 也能让覆盖闸变绿，但删掉那段
代码时 `RECON1` 其余断言仍绿、覆盖闸仍按「已声明」记账——声明活着，判官没了
（`verification-chain-must-reach-the-judge`）。拆成独立块后，删块 ⇒ `unlinked=[RECON1d]` ⇒ 覆盖红。

## 验证（全部真跑，`FP_PACKS_ROOT=/tmp/fp-head-r68`）

```
node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
  → [RECON1d] registry Browser starters = ["puppeteer"], unmatched = [] (want [])
  → [RECON1d] registry starter 'puppeteer' four-book: effective=["snapshot"]
               ok=false codes=["TIDE_ROLE_MCP_TOOLS_FORBIDDEN"] (want false)
  → scenarios=18 pass=18 fail=0
  → spec deltas: blueprint-authoring-skills=13/13 covered, tide-proposer-recon=5/5 covered
  → coverage=OK / RC=0

FP_PACKS_ROOT=/tmp/fp-head-r68 node --test server/tide-topology.test.js
  → tests 50 / pass 50 / fail 0 / skipped 0 / RC=0
openspec validate blueprint-authoring-skills --strict     → valid / RC=0
node --test scripts/test-unit-shard-coverage.mjs          → 见下方收口复跑
```

## 红对照（块承重，删除即红）

```
cp 备份 → perl 整块删除 scenario("RECON1d", …) → node …/probe-scenarios.mjs
  → scenarios=17 pass=17 fail=0
  → coverage=FAIL tide-proposer-recon: missing=[平台 starter 注册表里的 Browser 类 server 一律命中]
                           tide-proposer-recon: unlinked=[RECON1d]
  → NODE_RC=1
cp 还原 → cmp → RESTORED_IDENTICAL（RECON1d 出现 4 次）
```

注意：删除块时 `scenarios=` 那行仍是 `fail=0`——覆盖闸就是为这种「判断缺席但不报红」
存在的；只看 `fail=0` 会漏。

## 边界说明

- 不改 `server/tide-topology.js`、不改 `server/tide-topology.test.js`、不改两份 spec delta：
  本轮只修探针的覆盖台账（把已存在的判据绑到它声称覆盖的 Scenario 上）。
- 3.2 仍 `BLOCKED(needs-environment)`（五步真机链需活舰队运行时），3.3 归档归主理人，均不勾。
- 未提交（本轮规则，由 Tide 门结算）。改动面：`notes/probe-scenarios.mjs`、`tasks.md`、
  `proposal.md`、本文件。
