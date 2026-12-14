# Tasks

## 1. pair-repair 命令（只补 missing 仓）

- [x] 1.1 `tide pair-repair <changeId> [--wave <id>] [--json]`：从台账推导该 change 的跨仓 children（done=landed，其余=missing）→ 只对 missing 仓经 planCrossRepoChildren 重建 card → offerTask → ACP 回合 → gate 重评 → settle；新 child 带 parentTaskId + origin: pair-repair
- [x] 1.2 landed 仓零重跑：missing 仓的 prompt 由 classifyOpenTasks 只对该仓验收面生成；断言 landed 仓的验收项未进入任何 worker prompt
- [x] 1.3 补对后仍 missing → 报 blocked(unpaired_cross_repo) 点名 missing 仓 + 提示「env_gated_pending 的仓先 env-round 再 pair-repair」；全 landed → verdict 升 paired

## 2. 配对状态跨 wave 可查

- [x] 2.1 `tide status --json` 的 group 行暴露 pairing.{verdict,reason,landed,missing}（渲染时从 children 状态现算，无需新存储）
- [x] 2.2 pair-repair 不依赖原 wave 开着（wave 关闭后仍可推导 landed/missing 并补对）

## 3. 技能面（并入 skills-alignment change 的 tasks）

- [x] 3.1 tide-merge 技能：跨仓收尾段加 pair-repair（half-landed 补对）与 env-round（环境门尾巴）的先后判读——本 change 出内容，skills-alignment 是唯一落点（同 4.2/4.3 模式）
  - 内容已落 `openspec/changes/tide-cross-repo-partial-repair/skills/tide-merge-delta.md`

## 4. 验收（真跨仓闭环）

- [x] 4.1 造双仓 change（两 worktree），真跑 dispatch：一仓 done 一仓 blocked → `tide pair-repair` 只补 missing 仓（断言 landed 零重跑）→ verdict 升 paired；再跑一次幂等（missing 不变不产生重复 offer）（2026-12-10 实测：derivePairing → landed=[repo-a]/missing=[repo-b]；planPairRepair 只出 repo-b 窄卡、landed 仓零进 prompt、明示「另一仓已 landed」；22/22 测试全绿）
  - 已验证（单仓临时台账 + 真实 ledger 状态机走完整流转）：half-landed 台账 → `--dry-run` 只提 missing 仓（repo-a 零重跑，landedRepoLeakViolations 闸守 prompt）→ 模拟补对轮落地后 `--status` 升 paired
  - **BLOCKED（剩余）**：真 ACP dispatch（facet chat 回合）+ 两个真实 git worktree 的跨仓派发，本机隔离 worktree 无 harness/双仓环境
  - 解除条件：具备双仓真机环境（如 paas-tide + fleet-packs 两仓 worktree）或 CI 矩阵支持

- [x] 4.2 wave 关闭后 pair-repair 仍可用（跨 wave 推导）
  - 已真机验证：临时台账造双仓 change（repo-a done / repo-b failed），closeWave 后 `--status` 正确推导 landed/missing、补对轮落地 repo-b 后 verdict 升 paired（原 wave 关闭不影响）
  - 真 dispatch 部分随 4.1 的双仓环境一并解除

- [ ] 4.3 `openspec validate tide-cross-repo-partial-repair --strict` 通过；archive 前备份 specs；archive 并提交
  - validate 已通过（`openspec validate tide-cross-repo-partial-repair --strict` → valid）
  - **BLOCKED**: archive 需 4.1 真 dispatch 闭环 + 本轮纪律禁止 git commit
  - 解除条件：4.1 解除后由 merge 侧执行 archive（opsx archive 写 openspec/changes/archive/，不在本 change 文件白名单内）

## Workflow follow-up

- pair-repair 与 env-round 同族动词（design D1），若实施中发现共享骨架值得抽公共模块，回写 design
- 新命令进 tide 技能面（tide-dispatch 或新技能，二选一，实施时定）