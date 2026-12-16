# Verify evidence — bl-openspec-change-metadata--verify (2026-12-15, wave backlog-1797292082255-2bys98)

Baseline pinned: fa2155f1e464865bc58b67064c74a5167af43564; HEAD 7dcd2e5e6（交付提交，`server/tide-gate-probes.js` / `server/tide-gate-probes.test.js` vs 基线 0 diff）。

## ① CI（公开仓真实结果）

```
gh run list --repo FindDataTechnology/platform --commit fa2155f1e464865bc58b67064c74a5167af43564 --limit 5 --json headSha,conclusion,status,databaseId
→ []
```

结论：**no-run（结构性）**——基线 commit 不在公开仓（与既往轮一致），不是 fail。验证岗不推库造 run。

## ② acceptance（真实判点，逐 Scenario）

命令：`node tmp/run-acceptance-metadata.mjs`（驱动仓库真实 `buildOpenSpecProbe` → 真 `openspec validate --strict --json`，fixtures `tmp/tide-verify-metadata.XD8N0p/openspec/changes/`）真实输出：

```
PASS S1 s1-missing-schema → {"status":"fail","reason":"缺少或无效的元数据字段：schema — 请在 .openspec.yaml 中补全后重试",...}
PASS S2 s2-missing-created → {"status":"fail","reason":"Change must have at least one delta. No deltas found..."}   // 不走元数据分支
PASS S3 s3-bad-created → {"status":"fail","reason":"缺少或无效的元数据字段：created (YYYY-MM-DD 格式) — 请在 .openspec.yaml 中补全后重试",...}
PASS S4 s4-valid-metadata → {"status":"pass","output":"valid"}
PASS S4 real change openspec-change-metadata → {"status":"pass","output":"valid"}   // 真树真 change
ALL SCENARIOS PASS
```

5/5 真打绿（4 条 Scenario，S4 加打真 change 一次）。

负向对照（判据甄别力）：`node tmp/run-mutation-check.mjs`（禁用元数据检测的探针副本 tmp/mutation/tide-gate-probes.js）：

```
RED(as expected) s1-missing-schema → skip_specs is set but .openspec.yaml is not valid change metadata...
RED(as expected) s3-bad-created → skip_specs is set but .openspec.yaml is not valid change metadata...
MUTATION KILLED (2/2 red)    rc=0
```

单元测试：`node --test server/tide-gate-probes.test.js` → 18/18 pass, 0 fail。

## ③ openspec

`openspec validate openspec-change-metadata --strict` → `Change 'openspec-change-metadata' is valid`, rc=0。

## 结论

- acceptance: PASS（5/5 真判点 + 突变 2/2 恰红 + 18/18 单测）
- openspec: PASS（strict rc=0）
- ci: **no-run**（`[]`，基线不在公开仓）→ 完成判据「CI 绿 + acceptance 真打点」不齐 → 不判 pass，卡片停 unknown/block。
- file-whitelist: fixtures/证据脚本均在白名单路径（tmp/tide-verify-metadata.XD8N0p/、tmp/mutation/、tmp/run-*.mjs）；本卡未改任何 feature 代码。

复跑台账：`node scripts/tide-regate.mjs bl-openspec-change-metadata--verify --role verifier --db /Users/chengsishi/.facet/tide.db`

## ④ 台账复跑（真输出）

```
node scripts/tide-regate.mjs bl-openspec-change-metadata--verify --role verifier --db /Users/chengsishi/.facet/tide.db
→ bl-openspec-change-metadata--verify [running] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 10 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit fa2155f1e yet (nor for its pushed base eebb65a33 / ad348eea2，复跑一次仍 rc=1、结论不变)
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  review row: already block (round 1) — no duplicate filed
REGATE_RC=1
```

- rc=1 = block，原样保留，不升级。ci unknown 与 acceptance 的 verify-verdict 项（verify.md 含 verdict: block，机械判 fail）均属真状态：本轮完成判据「CI 绿 + acceptance 真打点」中 CI 半边结构性不可得（基线不在公开仓），故诚实停 block。
- 公开仓近期 run 全部是其它 SHA 的 snapshot 线（85ac1cdd1 / e94fddae0 等），fa2155f1e 与其推送基座 eebb65a33 均无 run——no-run 属实，非等待中。
