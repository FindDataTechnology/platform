# Verifier evidence — bl-tide-regate-block-transition--3.1

- verdict: **BLOCKED(ci-unreachable)** — acceptance 4/4 真判点通过，CI 结构性 no-run
- byRole: verifier
- at: 2026-12-16 (baseline f6d1ec8196391d2b6d4ab6db6401cbc0c1d5e3c4, branch drive/regate-block-t)
- card acceptance: `stock-transitioned(command-succeeds)` → `node --test scripts/test-tide-regate-block-transition.mjs`

## 1. CI（真判点：公开仓 gh）

```
gh run list --repo FindDataTechnology/platform --commit f6d1ec8196391d2b6d4ab6db6401cbc0c1d5e3c4 --limit 5 --json headSha,conclusion,status,databaseId
→ []
gh api repos/FindDataTechnology/platform/commits/f6d1ec819... → 422 "No commit found for SHA"
gh api repos/FindDataTechnology/platform/commits/cb8ea6827  → 422 (pushed base 也不在)
gh api repos/FindDataTechnology/platform/branches/drive/regate-block-t → 404
gh run list --repo FindDataTechnology/platform --limit 3 → 仅 main 的 run（bd1f4b27d, success）
```

结论：**zero run**。基线提交不在公开仓，分支未推公开仓。CI 无法判绿 → 本卡不能判 PASS。

## 2. Acceptance — 四个 Scenario 全部打到真判点

探针：`/tmp/verify-regate-probe/probe2.mjs`（可复跑；驱动真 CLI `scripts/tide-regate.mjs --db <scratch>` + 干净 scratch git 仓，判据由 Scenario 变量单独造成）

```
node /tmp/verify-regate-probe/probe2.mjs
```

| Scenario | 真实返回 | 判定 |
|---|---|---|
| S1 block 判词落状态（正例） | verdict=block, rc=1, status ready→blocked, gate_settled=[fail], transitions 含 `ready->blocked` | PASS |
| S1b 重复 regate block 幂等 | 第二跑 verdict=block、状态仍 blocked、gate_settled 仅 1 条 | PASS |
| S2 unknown 不动（负例） | verdict=unknown, rc=2, status 仍 ready, gate_settled=[] （连跑两次同形） | PASS |
| S3 merge 卡豁免（负例） | verdict=block, rc=1, status 仍 ready, gate_settled=[] | PASS |
| S3b 对照（非 merge 同形卡） | 同形卡 status→blocked | PASS（证明豁免非空心） |

### Scenario 4：存量由 inspect 转换（真台账）

生产台账 **report-only**（不改）：
```
node scripts/tide-inspect.mjs --db ~/.facet/tide.db --json
→ regateBlockHeal: 15 张 ready+block 非 merge 卡；regateBlockSkipped: [bl-gate-snapshot-pin-discipline--merge, why=merge_admission]
```
台账副本 **apply**（`cp ~/.facet/tide.db /tmp/verify-3.1-ledger.db` 后跑）：
```
node scripts/tide-inspect.mjs --db /tmp/verify-3.1-ledger.db --apply --json
→ healed: 15 张 → blocked；skipped: 1 张 merge
sqlite3 /tmp/verify-3.1-ledger.db: bl-add-facet-pack-dashboard-ia--3.1 = blocked，
  task.gate_settled={"verdict":"fail",...}、task.transition={"from":"ready","to":"blocked","reason":"gate_complete"}
第二次 --apply → regateBlockHeal: []（幂等）
生产台账复读仍 ready×3 → 未被污染
```
结论：Scenario 4 打到真台账判点，PASS（副本上执行；生产 apply 归调度/主理人面）。

## 3. 单元/回归

```
node --test scripts/test-tide-regate-block-transition.mjs → tests 28 / pass 28 / fail 0
node --test test/tide-admit.test.mjs                       → tests 13 / pass 13 / fail 0
npx openspec validate tide-regate-block-transition --strict → "is valid"
```

## 4. 最终 gate（本卡）

```
node scripts/tide-regate.mjs bl-tide-regate-block-transition--3.1 --role verifier --db ~/.facet/tide.db
→ [running] verdict unknown (missing: ci)
  file-whitelist: pass — 1 path outside derived scope — recorded
  ci: unknown — no CI run for commit f6d1ec819 yet (nor for its pushed base cb8ea6827)
  acceptance: pass
  openspec: pass
EXIT=2（unknown，绝不升 pass）
wave_reviews: block row 已在（reviewer=tide-verifier, round 1，本轮不再重复 filing）
```

## 结论

- 功能面 4/4 Scenario 在真判点通过，28/28 + 13/13 绿，openspec strict 通过。
- **完成判据未满足**：CI 零 run（基线不在公开仓 FindDataTechnology/platform，分支未推）。按硬约束「CI 绿 + acceptance 打到真实判点」缺 CI 半，**本卡不 PASS，change 保持 ready 不得进 merged**。
- 解除条件：把基线/分支推到公开仓并出绿 run，然后重跑本卡 regate（只需复跑，无需改代码）。
