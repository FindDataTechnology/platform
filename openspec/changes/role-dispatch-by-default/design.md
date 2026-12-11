# Design: role-dispatch-by-default

## Context

2026-12-11 用户三次点破：「你派 ACP 是派执行岗吗？」「CI 你也该给验证岗/协调岗做，不是我」「为什么不知道按这种模式工作，要提醒才这样——这是机制问题」。

根因不是记性，是**最省力的路径（协调者自己 `node --test`）永远可用且不留痕**：台账里「验证岗产的证据」和「协调者手跑的证据」长得一模一样。

机制部件已由协调者落地（commit `66b3edbc8` byRole 标记 + 合规探针、`fae2ea757` tide-regate --role verifier、`524d0b3c7` verifier prompt），但 change 的 7 个 task 未勾、探针的 override 语义与 spec 文字（「带理由的显式记录」）不一致、测试只覆盖 3 条路径。本设计把 **spec 的 SHALL ↔ 实现 ↔ 测试** 一一钉死，并列出本簇白名单外、尚未接线的两处（G1/G2）与两个 task（3.1/3.2）。

## Goals / Non-Goals

- Goal：让「实施用实施岗、验证用验证岗」成为**唯一满足闸的路径**，代劳路径可计算地被点名。
- Goal：口径可判定——「需真验证」= `ci` pass 或 `acceptance` 带 browser-steps 证据；纯 file-whitelist 不要求 verifier。
- Non-Goal：不动业务代码；不新增表/迁移；不把 LLM verifier lane 的可用性当前提（实测 2/2 产 0 notes）。
- Non-Goal：不在本簇改 `server/tide-dispatch.js`、`scripts/tide.mjs`、`scripts/tide-run-backlog.mjs`、`packs/tide-guide/**`（白名单外，见 G1–G4）。

## Decisions

**D1 — byRole 写在 producer、判在 reader，零迁移。**
`task_events.detail` 是 JSON 列，追加 `byRole` 不需要 schema 变更；历史事件没有该字段，读侧按 `unknown` 处理（无法证明是验证岗产的，不给绿）。

**D2 — 「需真验证」判据收窄到真世界回答过的检查。**
`ci: pass`，或 `acceptance` 的 items 里出现 `evidence.browser` / `kind: "browser-steps"`。本地 `node --test` 两者都产不出，因此协调者手跑天然落在「需真验证」的判定里，这正是要抓的漂移。

**D3 — override 必须带理由才放行（本次收紧）。**
旧实现 `coordinatorOverride: true` 即放行，等于把闸变成开关；spec 写的是「带理由的显式记录」。现接受 `coordinatorOverride: "…"`、`{reason}`、`override: …`、`overrideReason`；**裸 `true` 记红**，且理由为空串/空白同样不算。放行的 override 仍进 `overrides[]` 输出（「仍记录」）。

**D4 — `--change` 过滤对「判不出」返回 unknown(2)，不给假绿。**
批次收尾只想判刚收编的那几个 change。命名了 change 却没有可判的 done 任务（或台账不可读）→ exit 2。理由：`pass` 必须是「这些 change 的验收证据是验证岗产的」，而不是「我没找到要判的行」。

**D5 — verifier 的判据是 provenance，不是另一套 checks。**
`tide-regate --role verifier` 跑与 dispatch 完全相同的机械闸，只改 stamp 并落 `notes/verify-*.md`。这是实测折衷（LLM verifier lane 2/2 产 0 notes），但足以让「谁产的证据」可审计。

**D6 — 探针的纯判定抽成导出函数。**
`needsVerification` / `overrideReasonOf` / `judgeTask` 无 fs/db 依赖，单测直接调；CLI 用 `import.meta.url === argv[1]` 守卫，import 不会执行 `process.exit`。

## Traceability: spec ↔ implementation ↔ test

| spec（capability role-dispatch-contract） | 实现 | 测试 | 结论 |
|---|---|---|---|
| R1 验收证据 MUST 带 `byRole`（implementer/verifier/coordinator） | dispatch：`server/tide-dispatch.js:384`（签名默认 implementer）/`:386`（写入）/`:666`（`task.gate` 落库）；backlog lane：`scripts/tide-run-backlog.mjs:707`；主会话手跑：`scripts/tide-regate.mjs:74-75,92`（缺省 `coordinator`）；verifier：`scripts/tide-regate.mjs:100-108`（note 带 `byRole: verifier`） | `test-probe-role-dispatch-compliance.mjs`「byRole 落库 + 读回」（真 `lib/wave-ledger` 写 → 探针进程读） | 满足 |
| S1.1 协调者代跑被标记 | `probe-role-dispatch-compliance.mjs:judgeTask`（byRole≠verifier → violation） | 「FAIL: coordinator verified…」、「FAIL text mode names the change」 | 满足 |
| R2 真实 CI/真机 MUST 由 verifier 产出（除非带理由 override） | `scripts/probe-role-dispatch-compliance.mjs:needsVerification` + `judgeTask` | 「pure: only a real-world check…」「pure: implementer evidence…」 | 满足 |
| S2.1 本地测试冒充验收被拒（exit 1 点名 change） | `emit()` 打印 `→ change(s): …` 并列 `changes[]` | 「FAIL text mode names the change: → change(s): c1」 | 满足 |
| S2.2 验证岗证据满足闸（exit 0） | `judgeTask` byRole=verifier → ok | 「PASS: verifier-role produced the evidence」 | 满足 |
| S2.3 override 无理由不算放行（本次新增） | `overrideReasonOf` + `overrideAsserted` | 「FAIL: a bare override:true…」「pure: override excuses only when…」 | 满足 |

## Evidence（真实运行，非口述）

```text
$ node --test scripts/test-probe-role-dispatch-compliance.mjs
ℹ tests 13  ℹ pass 13  ℹ fail 0  (duration_ms ~1.25s)

$ node scripts/probe-role-dispatch-compliance.mjs --db /tmp/rdb-demo/tide.db   # coordinator 样本
✗ role-dispatch-compliance: fail — 1 done task(s) verified outside the verifier role …
   · bl-add-login (add-login) — done with real-check evidence produced by byRole=coordinator …
   → change(s): add-login                                            exit=1
# 追加 verifier 事件后 → ✓ pass, exit=0
# 追加 coordinatorOverride:{reason} 后 → ✓ pass + 「override recorded: … reason: …」, exit=0
# 追加 override:true（无理由）后 → ✗ fail「override asserted WITHOUT a reason」, exit=1
```

红绿对照（变异验证）：把 `judgeTask` 的 override 条件临时改回旧语义（裸 `true` 也放行），「bare override」用例立刻红（`actual: 0, expected: 1`）；还原后 13/13 绿。证明该用例不是空转。

## Gaps（本簇白名单外，未改，附精确补丁）

**G1 `dispatchOffered` 丢 byRole**（`server/tide-dispatch.js:796` 收下、`:807` 未转发）。
`dispatchOffered` 路径派出的 verifier 证据会被 stamp 成 `implementer`。补丁：在 `:807` 的 `dispatchTask({...})` 实参里加一行 `byRole,`。

**G2 `tide dispatch` 不透传 `--role`**（`scripts/tide.mjs:603` 的 flag 白名单无 `role`）。
于是 `tide dispatch --role verifier` 静默降级为实施岗——「验证岗独立派发」的 CLI 入口实际不通。补丁：白名单加 `"role"`（`tide-run-backlog` 已支持 `--role`）。

**G3 task 3.1 批次收尾提示未接线**（`scripts/tide-run-backlog.mjs`）。补丁：在 `finish()` 的 `closeWave` 之前调一次探针，`--change <已收编 change ids>`，`fail` 打「须补一次 `--role verifier` 派发」、`unknown` 打「判不出，不记绿」，不影响退出码。

**G4 task 3.2 tide-guide 文档未写**（`packs/tide-guide/skills/tide-dispatch/SKILL.md`）。补丁：加一节「谁做：实施岗默认、验证岗独立一趟」，写明默认 `--role implementer`、验证另起一趟、收编前跑 `probe-role-dispatch-compliance --change <id>`（G2 未修前 CLI 那行要注明先修 G2）。

## Risks / Tradeoffs

- **历史台账会大面积变红**：无 `byRole` 的旧 done 事件按 `unknown` 记红。这是有意的诚实（无法证明是验证岗产的），但接入 CI 前应先用 `--change` 限定本轮收编范围，避免一次红灯掩盖真信号。
- **override 变严是行为变更**：过去裸 `true` 能过的样本现在红。已用新 Scenario（S2.3）把它写进契约，避免「测试比 spec 严」。
- **provenance ≠ 独立复核**：`tide-regate --role verifier` 与 dispatch 共用同一套 checks，它证明「谁产的」，不证明「换了人重跑」。真独立复核仍要 LLM verifier lane 可用（另账）。

## Migration

- 零 schema 迁移、零数据回填；上线顺序：producer（byRole 写入）先于 reader（探针入 CI）。
- 回滚：探针是独立脚本，不进运行时路径；删除/不调用即回滚，台账多出的 `byRole` 字段对旧读侧无影响。
