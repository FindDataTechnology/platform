# Verifier evidence — bl-tide-plan-judge-synthesis--3.1

- verdict: **unknown**（exit 2，缺 CI 判点；acceptance 真绿）
- byRole: verifier (tide-regate --role verifier)
- at: 2026-12-15
- baseline: 056ce1a309b574549e432e1fdaea8292fd701e8d（HEAD 同基线，零漂移）

## card acceptance（in-flight-changes-build-clean, command-succeeds）

命令与真实输出（复跑即可核）：

```
node --test test/tide-plan-judge-synthesis.test.mjs
→ tests 18 / pass 18 / fail 0   (含正例 mixed 合成、负例1b/2/3/3b、
   存量在途计划 54ms 全合成、admit hint 5 探针)
node --test test/tide-admit.test.mjs
→ tests 13 / pass 13 / fail 0   (1.1 回归不破)
```

交付面：`git diff 056ce1a30 -- server/tide-task-plan.js scripts/tide.mjs test/tide-plan-judge-synthesis.test.mjs` → 空（交付在基线，0 diff）。

## CI（公开仓真 CI）

```
gh run list --repo FindDataTechnology/platform --commit 056ce1a309b574549e432e1fdaea8292fd701e8d --limit 5 --json headSha,conclusion,status,databaseId
→ []
```

该 lane（drive/plan-judge-syn 推 gitee 镜像、未落 main、无 PR）结构性 no-run，与历轮一致（见 notes/verify-20261215-*.md 同结论）。fail/pending 均不是——是零 run。

## regate

```
node scripts/tide-regate.mjs bl-tide-plan-judge-synthesis--3.1 --role verifier --db /Users/chengsishi/.facet/tide.db
→ file-whitelist: pass / ci: unknown (CI: in_progress) / acceptance: pass / openspec: pass
→ REGATE_EXIT=2（unknown；绝不升级 pass）
```

## 结论

- acceptance 判点真实命中：18/18 + 13/13，两套全绿，交付零 diff。
- 完成判据硬约束「CI 绿」不满足：基线 commit 在公开仓零 run → ci unknown → 卡保持 block/unknown，不得进 merged。
- 解除条件：分支落公开仓产生真实 CI run（或调度岗按既有 lane 缺陷改接线）后重派复跑 CI + regate，勿重写任何交付物。
