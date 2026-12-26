# 任务：add-tide-norm-injection（规范注入）

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

## 1. 闸、pack 与 CI

- [x] 1.1 写 `scripts/check-tide-norm-drift.mjs`（四组一致性：ROLE_AGENTS↔pack agents / 「N 条硬约束」↔constraints 实有数 / 承载技能岗位集 / 词汇对↔CONTEXT Language 节）+ `scripts/test-check-tide-norm-drift.mjs`（四组各一条负向夹具；`--self-test` 跑同一组夹具） — **verify**: `node scripts/check-tide-norm-drift.mjs --self-test` rc=0；`node --test scripts/test-check-tide-norm-drift.mjs` 全绿
- [ ] 1.2 pack 侧（跨仓，fleet-packs sibling 检出）：①`tide/tide-coding-roles/template.json` `skills[]` 加 `tide-norm-carrier`（≤2500 字符，词汇节内联两份 CONTEXT Language 对，技术节指针+判据命令）②四岗 `resources.skills` 加它，dispatcher/steward 不加 ③reviewer persona「四条硬约束」→「五条」并点名 subproject-task ④`tide/tide-coding-fleet/template.json` reviewer `promptTemplate` 同改 ⑤`cast_fleet_template.py` 真铸两包 + `--check` 绿 ⑥提交 sha 与两次 `--check` 输出抄进 `notes/norm-injection-pack.md` — **verify**: 卡的四条 command 判据全绿
- [ ] 1.3 CI gates job 加 `Norm drift (pack when checked out)` step：先 `--self-test`，真 pack 在则判四组，不在则 `::warning` 跳过 — **verify**: YAML 可解析；grep 到新 step

## 2. 审核与真跑

- [ ] 2.1 审核：四维（含词汇）spec delta 逐条对拍；桩点 = 闸夹具红绿 + spec 文件词汇维 scenario — **verify**: 无 must-fix；review 行落台账
- [x] 2.2（env-gated）真跑一轮 doubao harness 的 implementer，核 `--runner facet` 的 systemPrompt 通道上承载技能是否到达模型（提示词里出现 `_Avoid_`）；未取证就写「未取证」，不写 pass — **verify**: `notes/` 有 doubao 记录（见 `notes/2026-12-26-doubao-acp-real-session.md`：两轮真会话均 ok:true，system prompt 落盘含 `_Avoid_`，模型输出引用 `_Avoid_` 与 `subproject-task`）
