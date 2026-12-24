# Review + Verify (combined judge) — bl-tide-intra-change-parallel-wiring--review-verify — round 2

- **verdict: block (打回)**
- change: `tide-intra-change-parallel-wiring` · wave: `backlog-1798081080522-0xnq7w`
- branch: `drive/intra-change-parallel-wiring` · baseline `e2fa7dafff` · HEAD `ed24abc0d0`
- reviewer: 审核岗 · at 2026-12-24 local

## 验收命令（复跑原文）

```
$ npx openspec validate tide-intra-change-parallel-wiring --strict
Change 'tide-intra-change-parallel-wiring' is valid          # rc=0

$ node --test scripts/test-tide-intra-change-parallel.mjs scripts/test-tide-drive.mjs
ℹ tests 106 | ℹ pass 106 | ℹ fail 0 | duration_ms 23685        # rc=0
```

上一轮 M1（整 change 进程守卫）/ M3（计划面 policyOf 与 Math.min(3, …)）/ S5（死树复用）/ S6（runCardWave 死状态）已在本分支修复并可复跑；
本轮仍有下列 MUST / 硬约束项未过。

## MUST（打回）

### R1 = 上一轮 M2（未修）：spec delta 整段复制既有能力，挂错能力目录
- `openspec/changes/tide-intra-change-parallel-wiring/specs/tide-intra-change-parallel-wiring/spec.md:1-26`
  与 `openspec/specs/tide-intra-change-parallel/spec.md:8-30` 逐字相同；H1 写成 `# tide-intra-change-parallel`，
  `## ADDED Requirements` 放进新能力目录 `tide-intra-change-parallel-wiring`。
- 归档会在 `openspec/specs/` 造出第二份同名契约目录；应为既有能力 `tide-intra-change-parallel` 的
  `## MODIFIED Requirements`（或删掉重抄的两条 Requirement）。
- tasks.md:10-11 自述「未做（越界，需另一张卡）」——但判词按 change 当前状态，缺陷仍在。

### R2 硬约束 `pattern-change-needs-blueprint-story` 未过
```
$ node scripts/check-product-blueprint.mjs changes        # rc=1
ERROR openspec/changes/tide-intra-change-parallel-wiring/acceptance.yaml us-tide-intra-change-parallel.A1:
  蓝图侧故事「us-tide-intra-change-parallel」.links.changes 不含 change「tide-intra-change-parallel-wiring」 [ACCEPTANCE_RELATION_UNREGISTERED]
ERROR ... .A2 / .A3 同上
ERROR openspec/changes/tide-intra-change-parallel-wiring/proposal.md:
  proposal 缺 `## Stories` 段 [STORIES_SECTION_MISSING]
ERROR story「us-tide-intra-change-parallel」.links.changes:
  单侧登记：change「tide-intra-change-parallel-wiring」的 stories: 含它，但蓝图侧 story「us-tide-intra-change-parallel」.links.changes 不含该 change [RELATION_ONE_SIDED]
```
- 蓝图 `product-blueprints/tide.yaml:1081-1111` 的 `links.changes` 只有 `tide-intra-change-parallel`。
- 解除：story `links.changes` 补 `tide-intra-change-parallel-wiring`，proposal 补 `## Stories` 段。

### R3 卡级树基点分支名错（tide- 前缀被保留），卡树永远不基于 drive/<change>
- `scripts/lib/pull-plan.mjs:293` `changeSlug = cardSlugOf(changeId, 60)` → `tide-intra-change-parallel-wiring`（不剥 `tide-`）；
  集成分支是 `drive/<laneSlug(changeId)>` = `drive/intra-change-parallel-wiring`（`lib/delivery-land.js:56-59 driveBranchFor`）。
- `scripts/tide-run-backlog.mjs:1576-1579` `baseOf()` 查 `drive/${id.changeSlug}` → 真实 change（全部 `tide-*`）恒 false → 回退 `origin/main`。
- `scripts/tide-slot-worker.mjs:342-345` 同病（`driveBranch` 用 `cardSlugOf`），且与 :591/:605 恢复面用的 `drive/${laneSlug}` 不一致。
- 实测（真 git 仓）：
  ```
  repo: main + drive/demo-wiring（含 card1 交付 card1.txt）
  ensureCardDispatchTree({ repo, changeId: "tide-demo-wiring", taskId: "bl-tide-demo-wiring--1.2" })
  → branch drive/tide-demo-wiring--1-2 ; has card1.txt = false ; base 9f6503f9 ≠ drive/demo-wiring 6a616d8e
  ```
- 后果：同 change 后一张卡的 worker 看不到前一张卡已合入 `drive/<change>` 的交付（注释「宿基点：drive/<change> 已存在就从它开」对真实 id 为假）。
- 解除：`cardLaneIdentity` 的 changeSlug 与 `laneSlug`/`driveBranchFor` 同规则（剥 `tide-`），并补一条带 `tide-` 前缀的用例。

### R4 计划面发布 needs 未满足的卡（review/verify 等待卡被发成可领条目）
- `scripts/tide-drive.mjs:1837-1860` `batchableCardsOf` 收 `queued` 行且 `needs: []` 硬写；
  `scripts/tide-drive.mjs:3465-3498` 交给 `planCardLaneEntries`；`scripts/lib/pull-plan.mjs:213-270` 的 `verdictOf` 不查 needs。
- 实测（纯函数，与生产同形）：
  ```
  cards = [{taskId: bl-c--1.1, needs: []}, {taskId: bl-c--1.2, needs: [bl-c--1.1]}]
  planCardLaneEntries(... verdictOf: intraChangeClaimVerdict)
  → entries: [ 'bl-c--1.1', 'bl-c--1.2' ]
  ```
- 后果链：pull 面空闲槽领到 cu 这张卡 → 起 `--only-task bl-c--1.2` lane → 该卡还没 offered
  （`scripts/tide-run-backlog.mjs:6629-6632` ownTaskIds 收窄；`:6681-6692` 无 offer 直接 break）→
  lane <30s 空退 → `scripts/tide-slot-worker.mjs:694-697` 记 10min 共享冷却，槽位白烧。

## 已复核通过（本轮/上轮修复）

- M1：`scripts/tide-drive.mjs:1754-1756` `laneCoversChange` 逐字 argv 判 lane 类型；`:3322-3324` pull 面 `guardChangeLevel=false`；
  用例「M1 端到端：真进程的卡级 lane 活着 → 该 change 判不活、那张卡判活」通过。
- M3：`scripts/tide-drive.mjs:3474-3498` 传 `policyOf: policyOfCard`；`scripts/lib/pull-plan.mjs:344-355` `capsOfPolicy` 读策略；
  `scripts/tide-run-backlog.mjs:7470` 不再压 `Math.min(3, …)`。
- S4：`scripts/tide-run-backlog.mjs:1618-1696` `dispatchIntraChangeWaves` 导出，主循环与测试同入口；Map 形状判词已修。
- S5：`scripts/tide-run-backlog.mjs:1551+` 卡树建前验 `gitHealthy`、死树隔离；`scripts/tide-slot-worker.mjs:323-355` 同口径。
- S6：`runCardWave` 无死 Set / 死 Promise。
- 词汇：本轮 diff 无 CONTEXT.md Language `_Avoid_` 反名命中。
- 硬约束：crawl-through-platform / subproject-task / surveillance-subscribes-not-polls 本 change 不适用（无抓取/单仓/pull 面仍是计划轮询既有形态，未新增 sleep 值守）。

## 真台账复核（tasks.md 3.1 的 live 判据）

`~/.facet/tide.db` 本机 sqlite 无本 wave 行（行在 PG `tide`）；本轮仍是合入前，live `intra_change_concurrency` 尚无新样本，
按「本地绿不判真端点」记 unknown，待合并后一轮复核。

## 越界改动

无。本轮 diff（baseline `e2fa7dafff..ed24abc0d0`）= `scripts/{tide-run-backlog,tide-slot-worker}.mjs`、
`scripts/test-tide-intra-change-parallel.mjs`、`openspec/changes/…/tasks.md`，均在 `tasks.yaml` 1.1 files 白名单内。

## 解除条件

1. R1：删掉 `specs/tide-intra-change-parallel-wiring/` 重抄，或改成既有能力 `tide-intra-change-parallel` 的 `## MODIFIED`。
2. R2：`product-blueprints/tide.yaml` story `us-tide-intra-change-parallel.links.changes` 补本 change；
   `proposal.md` 补 `## Stories` 段；`node scripts/check-product-blueprint.mjs changes` 对本 change 零错。
3. R3：`cardLaneIdentity` 的 changeSlug 与 `laneSlug`/`driveBranchFor` 同规则；补带 `tide-` 前缀的建树用例。
4. R4：计划面按「offered（needs 已满足）或显式 needs 判定」过滤；补一条 needs 未满足的卡不进 entries 的用例。
5. 合并后补一次真台账 `intra_change_concurrency > 1` 复核。