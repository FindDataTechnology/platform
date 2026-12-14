# 调度岗巡检记录 — 2026-12-14

## 1. inspect 数字与处置

**tide inspect --apply 执行结果：**
- running 卡：1 张（当前卡 bl-tide-dispatcher-inspection--1.1）
- 开放会话：1 个（claude，当前卡）
- orphan-runner 回收：0
- budget-leak 关闭：0
- stale-offered 回收：0
- evidence_ref 回填：0
- stale-merge 解除：0
- over-ceiling：0（live=1, maxLive=18）
- node-lease 告警：0（未在 k3s 环境，kubectl 不可用）
- board-probe：未运行（非 30 分钟窗口）

**结论**：巡检面清，无需愈合。

---

## 2. drive --dry-run skip 审查

**本轮 planned（6 个）：**
| changeId | mode | priority | 备注 |
|---|---|---|---|
| add-acp-turn-watchdog | rework | 0 | 含 verify 卡 blocked（streak=4） |
| add-tide-harness-usage-skill | rework | 0 | 两张 implement 卡 force-redo |
| tide-deliverable-must-be-reachable | rework | 0 | 1.1 force-redo |
| tide-card-flow-pipeline | pool | 20 | 最高优先级，merge blocked |
| fix-ci-ci-20261213 | pool | 10 | 1.1 ready |
| add-drive-plan-visible-deferred | pool | 0 | 1.1 ready |

**本轮 skipped（5 个，均为「no non-merge work pending」）：**
| changeId | 备注 |
|---|---|
| add-collector-repo-gates | 仅剩 merge(ready) + review/verify(queued/blocked)，admit 不可合 |
| tide-board-per-operator | 仅剩 merge(queued) + implement(blocked)，admit 不可合 |
| tide-budget-aware-ordering | 仅剩 merge(ready)，admit 不可合 |
| tide-bundle-coherence-gate | 仅剩 merge(queued)，admit 不可合 |
| tide-optimization-carrier | 仅剩 merge(blocked) + review/verify(queued)，admit 不可合 |

**可疑项标注：**
- ⚠️ **tide-budget-aware-ordering / tide-bundle-coherence-gate / tide-optimization-carrier** 三个 change 只有 merge 卡在等，且 admit 均不可合。merge 卡长期 queued/ready 无人收口，属「合并队列饿死」形态。建议：人工确认是否缺 review/verify segment，或直接关账。
- ⚠️ **add-collector-repo-gates** 有 merge(ready) 但 admit 不可合（跨 3 波聚合），实施卡均 blocked——需判断是等 CI 还是判据缺口。
- ⚠️ **tide-board-per-operator** implement(1.1 blocked) 长期未动，merge(queued) 等待。admit 不可合。

**蓝图缺口提示（drive 自带）：** video-creation, wanxing, erp, ecommerce 四域无人认领（covered: 12, claimed: 5）。

---

## 3. ci-only 卡会话数（b7 口径：应为 0）

**当前带有 `missing: ["ci"]` 的非 done 卡：36 张**（含 implement/review/verify/merge）。

其中 **已有开放 session_budget 行的 ci-only 卡：0 张**。

**结论**：符合 b7 口径（0 个新 worker 会话在烧 ci-only 卡）。当前 1 个活会话属于本巡检卡本身。

---

## 4. lane 形态：live vs TIDE_LANE_TARGET vs 预留槽

| 指标 | 数值 | 说明 |
|---|---|---|
| TIDE_SESSION_MAX_LIVE (ceiling) | 18 | 环境变量 |
| TIDE_LANE_TARGET (aim) | 18 | 环境变量，等于 ceiling |
| 当前 live sessions | 1 | 仅本卡 |
| free slots (ceiling - live - reserved) | 17 | reserved=0（无可合 merge 卡） |
| 本轮 planned lanes | 6 | 远低于 free |
| merge 卡 ready/queued 总数 | 42 | 其中 admit 可合：0 |
| merge 卡 blocked 总数 | 12（含 queued） | 含 tide-card-flow-pipeline 等 |

**判读：**
- 池子**严重欠载**（live=1 ≪ target=18），但 planned 仅 6，因为：
  1. 绝大多数 change 只有 review/verify/merge 卡在等（pool 轮不派）
  2. 仅有的 6 个可派 change 中 3 个是 rework（force-redo），3 个是 pool
- **合并队列饿死**：42 张 merge 卡悬而未决，admit 全部不可合。steward 轮每轮跑但无事可做（admit not passing）。
- **预留槽保护 0 张可合卡**（RESERVED=min(2, admissible=0)=0），白扣产能的逻辑已生效。

**建议：**
1. 排查为何 review/verify 卡大量积压（judgementPending=true 但无 blocked 判断卡可触发 rework）。
2. 针对「只有 merge 卡、admit 不可合」的 change，人工决定：补齐 segment / 关账 / 重写 tasks.yaml。
3. 若确需填池，需 proposer 拆出新 implement 卡（plan gap）或修任务优先级。

---

**记录时间**：2026-12-14 $(date -u +"%H:%M UTC")
**记录人**：tide-dispatch agent（自动巡检回合）