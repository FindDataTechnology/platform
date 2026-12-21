# Verifier evidence — bl-tide-portable-onboarding--5.2

- card: 5.2 (kind=verify) — 「skill-sync(command-succeeds)」
- baseline: 0f6ca5cca69c7b165226cca9e7c0050fc0cb8896
- branch: drive/portable-onboarding
- role: tide-verifier
- at: 2026-12-15 (second round on new baseline)

## 1. CI — no-run（真实返回）

命令（原样）:
```
gh run list --repo FindDataTechnology/platform --commit 0f6ca5cca69c7b165226cca9e7c0050fc0cb8896 --limit 5 --json headSha,conclusion,status,databaseId
```
真实输出:
```
[]
```

结论: **no-run**。基线提交 0f6ca5cca 在公开仓无 CI run（结构性 no-run，与前几轮同因）。基线是本地整合提交，未推公开仓 → 拿不到 run id。

## 2. Acceptance — skill-sync 真绿

命令（原样）:
```
node scripts/check-tide-skill-sync.mjs --fix
```
真实输出:
```
✓ tide-guide 安装副本与 pack 正本一致（7 技能 · version 1.7.0 · /Users/chengsishi/.claude/skills）
```
退出码: **0**

`--fix` 未产生任何树内改动（`git status --porcelain` 为空）：7 技能 1.7.0 已在基线同步态。判定: **PASS**。

## 3. Regate（终判）

命令:
```
node scripts/tide-regate.mjs bl-tide-portable-onboarding--5.2 --role verifier --db /Users/chengsishi/.facet/tide.db
```
真实输出:
```
bl-tide-portable-onboarding--5.2 [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 0f6ca5cca yet (nor for its pushed base f4c59574a)
  acceptance: pass
  openspec: pass
  review row: already block (round 2) — no duplicate filed
```
退出码: **2**（unknown — 证据不足，绝不升级成 pass）

## 4. Verdict

- **机械判据 skill-sync: PASS**（真实命令 + 真实输出，exit 0，7 技能 1.7.0）。
- **CI: no-run**（公开仓 0f6ca5cca 结构性 no-run）→ gate exit 2 unknown。
- change 完成判据（CI 绿 + acceptance 打到真实判点）不满足: CI 结构性 no-run，本卡 gate unknown，change 不得进 merged。
- tasks.md 5.2 保持未勾（env-gated，本机只有 claude-code 一类 harness）。

## 5. 未动 / 解除条件

- 未动: 无代码改动、未勾任何复选框、未提交。
- 解除条件: ① 把交付提交推进公开出片仓 FindDataTechnology/platform（快照路径，非 force），拿到该 SHA 的 CI run 且 conclusion=success；② 真机轮跑第二类 harness 的 5.2 语义验收并勾 tasks.md 5.2。