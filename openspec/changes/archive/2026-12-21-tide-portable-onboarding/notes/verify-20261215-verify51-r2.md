# verify 卡 bl-tide-portable-onboarding--5.1 · 2026-12-15

- 基线: b3b14cc8b028d64b3c3c3e226c9a8de4efb499c3（drive/portable-onboarding）
- 角色: tide-verifier（重派复跑轮，未改任何实现面）

## 判据 1 · openspec-strict（command-succeeds）— PASS
```
$ openspec validate tide-portable-onboarding --strict
Change 'tide-portable-onboarding' is valid
rc=0
```

## 判据 2 · openspec-verdict（output-contains "Change 'tide-portable-onboarding' is valid"）— 人工比对 PASS，gate 机械 fail
命令真实输出逐字含判词（见上）。regate 的 output-contains 评估恒 fail 属已知机械缺陷（evidenceOf 喂空 output，见永忆 tide-regate-output-contains-mechanical-fail），不构成真实断言红。

## CI — unknown（no-run）
```
$ gh run list --repo FindDataTechnology/platform --commit b3b14cc8b028d64b3c3c3e226c9a8de4efb499c3 --limit 5 --json headSha,conclusion,status,databaseId
[]
```
公开仓该 commit 零 run（422/无 run 同因族）。与 5.2 同因：ci unknown 不升 PASS。

## 场景级真判点复跑 — 全绿
```
$ node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs
ℹ pass 18 / fail 0 / skipped 0     rc=0
$ node scripts/check-tide-skill-sync.mjs --fix
✓ tide-guide 安装副本与 pack 正本一致（10 技能 · version 1.8.1 · /Users/chengsishi/.claude/skills）   rc=0
```

## regate（最终步）
```
$ node scripts/tide-regate.mjs bl-tide-portable-onboarding--5.1 --role verifier --db /Users/chengsishi/.facet/tide.db
verdict block (missing: ci,acceptance)
  file-whitelist: pass
  ci: unknown — CI: in_progress
  acceptance: fail — openspec-verdict（output-contains 机械恒 fail，非真红）
  openspec: pass
regate_rc=1
```

## 结论
**BLOCKED（ci unknown）** — 本卡两条 openspec 判据人工复核均真绿（rc=0 + 判词逐字命中），场景级真判点 18/18 + skill-sync 真绿；唯一缺口是公开仓零 CI run。解除条件：基线提交进入公开仓并产出真实 CI run（重派只需复跑 CI 查询）。regate rc=1 原样上报。
