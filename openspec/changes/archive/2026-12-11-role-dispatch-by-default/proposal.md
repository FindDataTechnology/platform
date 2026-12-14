# Proposal: 让「实施用实施岗、验证用验证岗」成为机制默认，而非协调者自觉

## Why（2026-12-11 用户两次点破）
用户先问「你派 ACP 是派执行岗吗？」再问「CI 你也该给验证岗/协调岗做，不是我」再问「为什么你不知道按这种模式工作，要提醒才这样——这是机制问题」。

**根因不是我不记得，是机制缺三样东西，让漂移成为默认**：
1. **没有「协调者不得代劳」的可检测判据**：主会话可以直接 `node --test` 把一条 change「验收」了，台账不区分「验证岗产的证据」vs「协调者自己跑测试」。于是最省力的路径（我直接跑）永远存在且不被记录为越界。
2. **prompt 反向诱导**：`tide-run-backlog` 的 `promptFor` 对每个 worker 说「CI is the judge，你 CANNOT verify it here」——机制主动把 CI 验证排除出角色，逼协调者代劳。
3. **无自检回读**：`probe-idle-with-backlog` 抓「该派没派」，但没有闸抓「该派给验证岗却自己做了」。

## What Changes
把「谁做」变成台账契约 + 可计算闸：
- **证据来源标记**：task 的验收证据（`task.gate` event / notes）记录 `byRole`（implementer/verifier/coordinator）。协调者（无 role 的主会话）产生的验收证据必须标 `byRole: coordinator`。
- **验收闸（新）**：一条 change 的 task 要 `done` 且其验收涉及「真实 CI / 真机 / acceptance 探针」时，证据的 `byRole` MUST 是 `verifier`（或显式 `coordinator-override` 带理由）。协调者自己 `node --test` 不算——因为本地绿≠真验证（本轮实测：本地绿/CI 红抓出 3 个）。
- **default 派发**：`tide dispatch` 不再有裸路径当默认（role 闸已做实施侧）；验证侧新增 `--role verifier` 且「批次收编后自动建议/要求一次 verifier 派发」。
- **self-check**：新增探针 `probe-role-dispatch-compliance.mjs`——扫台账，凡「done 但其验收证据 byRole=coordinator 而非 verifier」的 change 列为红（除非有 override 记录）。

## Impact
- 让正确路径（角色派发）成为**唯一满足闸的路径**，错误路径（协调者代劳）可计算地被点名。
- 不动业务，只动 tide 的职责归属契约与闸。

## 判据（先红后绿）
1. 造一个「协调者 node --test 验完、无 verifier 证据」的 done change → 新探针 exit 1 点名它。
2. 同一 change 走 `--role verifier` 派发产出证据后 → 探针 exit 0。
3. `tide dispatch` 无 role 时默认绑实施岗（已做）；验证批次收编后无 verifier 证据 → 提示/阻断。
