# Implementer evidence — role-dispatch-by-default（2026-12-11）

角色：实施岗（tide-implementer），分支 `tide/roledisp`，基线 `f0e4d93f1`。
本 note 只记**实施侧**事实；验收证据须由验证岗（`tide-regate --role verifier` / `--role verifier` 派发）另出。

## 改了什么

| 文件 | 改动 |
|---|---|
| `scripts/probe-role-dispatch-compliance.mjs` | override 改为**必须带理由**（裸 `true` 记红，旧 `coordinatorOverride === true` 放行已删）；放行的 override 进 `overrides[]` 继续记录；新增 `--change <id[,id2]>` 过滤（命名但无可判行 → exit 2，不给假绿）；判定抽成可导出的纯函数 `needsVerification` / `overrideReasonOf` / `judgeTask`；文本模式点名 `→ change(s): …` |
| `scripts/test-probe-role-dispatch-compliance.mjs` | 5 → 13 用例：纯判定 4 条 + 进程级 7 条（含 `--change` 三态、裸 override 红）+ **真边界** 1 条（`lib/wave-ledger` 写入 → 探针进程读回） |
| `openspec/changes/role-dispatch-by-default/specs/role-dispatch-contract/spec.md` | 新增 Scenario「override 无理由不算放行」（把收紧写进契约，避免测试比 spec 严） |
| `openspec/changes/role-dispatch-by-default/design.md` | 新增：D1–D6 决策、spec↔实现↔测试对照表、G1–G4 白名单外缺口与补丁 |
| `openspec/changes/role-dispatch-by-default/tasks.md` | 勾 1.1 / 1.2 / 2.1 / 2.2 / 4.1，逐条附 path:line + 复跑命令 + 真实输出；3.1 / 3.2 标 BLOCKED（白名单外） |

未改（白名单外，仅报回）：`server/tide-dispatch.js`、`scripts/tide.mjs`、`scripts/tide-run-backlog.mjs`、`packs/tide-guide/**`。

## 复跑命令与真实输出

```text
$ cd /Users/chengsishi/finddata/paas-tide-roledisp-wt
$ node --test scripts/test-probe-role-dispatch-compliance.mjs
✔ pure: only a real-world check (ci pass / browser-steps) needs a verifier
✔ pure: implementer evidence on a real check is a violation
✔ pure: missing byRole (pre-contract evidence) cannot prove a verifier
✔ pure: override excuses only when it carries a reason, and is recorded
✔ FAIL: coordinator verified a real-check change by hand (the drift this closes)
✔ FAIL text mode names the change: → change(s): c1
✔ PASS: verifier-role produced the evidence
✔ PASS: coordinator with a reasoned override (recorded, allowed)
✔ FAIL: a bare override:true (no reason) does not excuse the coordinator
✔ PASS: a done task with no real check (pure whitelist) needs no verifier
✔ --change judges only the named change; nothing judgeable is UNKNOWN, not green
✔ UNKNOWN: missing ledger ⇒ exit 2, never a false pass
✔ byRole 落库 + 读回: wave-ledger writer → probe reader (same sqlite file)
ℹ tests 13   ℹ pass 13   ℹ fail 0   ℹ duration_ms 1348

$ openspec validate role-dispatch-by-default --strict
Change 'role-dispatch-by-default' is valid                      (exit 0)

$ node_modules/.bin/biome check scripts/probe-role-dispatch-compliance.mjs scripts/test-probe-role-dispatch-compliance.mjs
Checked 2 files in 60ms. No fixes applied.                     (仅 biome 2.5.11 vs 2.6.9 schema 提示，无规则命中)
```

CLI 四态（`--db /tmp/rdb-demo/tide.db`，同一 task 依次追加最新 `task.gate`）：

```text
(a) byRole=coordinator
✗ role-dispatch-compliance: fail — 1 done task(s) verified outside the verifier role …
   · bl-add-login (add-login) — done with real-check evidence produced by byRole=coordinator (not verifier, no override)
   → change(s): add-login                                            exit=1

(b) byRole=verifier
✓ role-dispatch-compliance: pass
   → change(s): add-login                                            exit=0

(c) byRole=coordinator + coordinatorOverride:{reason:"verifier pack 不在本机，人工按同一闸复核"}
✓ role-dispatch-compliance: pass
   → change(s): add-login
   · override recorded: bl-add-login (add-login) — reason: verifier pack 不在本机，人工按同一闸复核   exit=0

(d) byRole=coordinator + override:true（无理由）
✗ role-dispatch-compliance: fail — … override asserted WITHOUT a reason — an unreasoned override is not an override
   → change(s): add-login                                            exit=1
```

红绿对照（变异验证，非空转）：把 `judgeTask` 放行条件临时改回 `overrideReason || overrideAsserted(detail)`（旧语义），
`✔ FAIL: a bare override:true` 变红 `actual: 0, expected: 1`；还原后 13/13 绿。

## 本机跑测说明

该 worktree 无 `node_modules`（8GB 机，按纪律不装全量依赖）：为跑单文件测试，建了 gitignored 软链
`node_modules -> /Users/chengsishi/finddata/paas/node_modules`（仓内 `.gitignore:6` 明确许可软链形态）。CI 自带依赖，不受影响。

## BLOCKED（白名单外，需协调者/主理人裁决）

1. **G1** `server/tide-dispatch.js:807`：`dispatchOffered` 收下 `byRole`（`:796`）却未转发给 `dispatchTask` → 该路径永远 stamp `implementer`。补丁：实参加 `byRole,`。
2. **G2** `scripts/tide.mjs:603`：flag 白名单无 `role` → `tide dispatch --role verifier` 静默降级为实施岗，「验证岗独立派发」的 CLI 入口实际不通。补丁：白名单加 `"role"`。
3. **G3** task 3.1：批次收尾提示未接线（`scripts/tide-run-backlog.mjs` `finish()`）。探针已备 `--change` 用法，补丁见 design.md G3。
4. **G4** task 3.2：`packs/tide-guide/skills/tide-dispatch/SKILL.md` 未写角色默认与验证趟（且 G2 未修时文档会写成假话）。补丁文字见 design.md G4。

解除条件：授权本簇改上述文件，或由协调者按 design.md 的补丁落地后回勾 3.1 / 3.2。
