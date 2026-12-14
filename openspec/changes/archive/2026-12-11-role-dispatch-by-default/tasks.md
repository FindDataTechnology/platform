# Tasks

## 1. 证据来源标记
- [x] 1.1 task.gate event + notes 加 byRole 字段；tide-regate/verifier lane 写 verifier，主会话手跑写 coordinator。verify: 事件含 byRole
  - dispatch 路径：`server/tide-dispatch.js:384`（`gateEventDetail(gate, evidence, byRole = "implementer")`）→ `:386` 写 `byRole` → `:666` `recordTaskEvent(taskId, "task.gate", …)`；`dispatchTask` 入参 `:433`。
  - backlog lane：`scripts/tide-run-backlog.mjs:707`（`byRole: ROLE === "verifier" ? "verifier" : "implementer"`）。
  - 主会话手跑：`scripts/tide-regate.mjs:74-75`（`--role` 缺省 `coordinator`）→ `:92` 写入 `detail.byRole`。
  - verifier 侧 durable note：`scripts/tide-regate.mjs:100-108`（`openspec/changes/<id>/notes/verify-*.md`，正文含 `byRole: verifier`）。
  - 验证：`node --test scripts/test-probe-role-dispatch-compliance.mjs` → 13/13 pass；其中「byRole 落库 + 读回」用真 `lib/wave-ledger` 写入、探针进程读回，断言 `byRole` 存活往返。
  - 注：`dispatchOffered` 未转发 `byRole`（`server/tide-dispatch.js:807`）与 `tide dispatch` 未透传 `--role`（`scripts/tide.mjs:603`）是两处仍需修的通路，文件在本簇白名单外 —— 见 design.md G1/G2。
- [x] 1.2 单测：byRole 落库 + 读回
  - 验证：`node --test scripts/test-probe-role-dispatch-compliance.mjs` → `✔ byRole 落库 + 读回: wave-ledger writer → probe reader (same sqlite file)`（真 sqlite 文件 + 真 `recordTaskEvent` + 探针子进程；coordinator → exit 1，改写 verifier → exit 0）。

## 2. 合规探针
- [x] 2.1 scripts/probe-role-dispatch-compliance.mjs：扫「done 但验收 byRole=coordinator 且需真验证（涉及 CI/探针）」的 change，exit 1 点名。verify: 造协调者代劳样本 → 红；verifier 样本 → 绿
  - 判定抽成纯函数：`scripts/probe-role-dispatch-compliance.mjs:48` `needsVerification`、`:90` `judgeTask`（CLI 由 `:213` `invokedDirectly` 守卫，import 不执行）。
  - 「需真验证」= `ci: pass` 或 `acceptance` 证据跑过 browser-steps（`:48-57`）；纯 file-whitelist 不要求 verifier。
  - 点名 change：`:195` 汇总 `changes[]`，文本模式打印 `→ change(s): …`。
  - 验证（CLI 实跑，`--db /tmp/rdb-demo/tide.db`）：coordinator 样本 `✗ … · bl-add-login (add-login) … → change(s): add-login` exit=1；追加 verifier 事件 `✓ pass` exit=0。
  - 验证（测试）：`✔ FAIL: coordinator verified a real-check change by hand`、`✔ FAIL text mode names the change: → change(s): c1`、`✔ PASS: verifier-role produced the evidence`。
- [x] 2.2 override 记录（coordinator-override + 理由）可放行，但仍记录
  - `:70` `overrideReasonOf` 接受 `coordinatorOverride: "…" | {reason} | override: … | overrideReason`；`:81` `overrideAsserted` 让**裸 `true` 和空白理由记红**（旧实现 `coordinatorOverride === true` 即放行，与 spec「带理由的显式记录」不符，已移除）。
  - 放行时仍记录：`emit()` 输出 `overrides[{taskId, changeId, byRole, reason}]`，文本模式打印 `· override recorded: … — reason: …`。
  - 验证：`✔ PASS: coordinator with a reasoned override (recorded, allowed)`（断言 JSON `overrides[0].reason`）、`✔ FAIL: a bare override:true (no reason) does not excuse the coordinator`；CLI 实跑 `override recorded: bl-add-login (add-login) — reason: verifier pack 不在本机，人工按同一闸复核` exit=0。
  - 变异对照：临时把放行条件改回「裸 true 也过」，该用例立刻红（`actual: 0, expected: 1`）；还原后 13/13 绿 —— 用例非空转。

## 3. 派发默认与提示
- [ ] 3.1 批次收编流程：无 verifier 证据时提示/要求一次 --role verifier 派发（build 进 tide-run-backlog 或 conductor 的批次收尾）
  - **BLOCKED（白名单外）**：需改 `scripts/tide-run-backlog.mjs`（`finish()` 里 `closeWave` 前），本簇白名单只允许 `scripts/probe-role-dispatch-compliance.mjs` + `openspec/changes/role-dispatch-by-default/`。
  - 探针侧已备好收尾用法（`--change <ids>`；命名但无可判行 → exit 2，不给假绿，`:185`），接线补丁见 design.md G3。
  - 解除条件：授权改 `scripts/tide-run-backlog.mjs`（或由协调者按 G3 补丁落地）。
- [ ] 3.2 文档：tide dispatch 的 role 默认（实施岗）+ 验证岗独立派发，写进 tide-guide 技能
  - **BLOCKED（白名单外）**：需改 `packs/tide-guide/skills/tide-dispatch/SKILL.md`；且文档要写的 `tide dispatch --role verifier` 目前**不通**（`scripts/tide.mjs:603` 不透传 `role`），先修 G2 再写文档才诚实。
  - 解除条件：授权改 `packs/tide-guide/**` + `scripts/tide.mjs`（G2），或由协调者一并落地（补丁文字见 design.md G4）。

## 4. 验证
- [x] 4.1 三负例红绿（协调者代劳红 / verifier 绿 / override 记录放行）；openspec validate --strict 绿
  - 三负例：`✗` coordinator 代劳（exit 1，点名 change）/ `✓` verifier（exit 0）/ `✓` 带理由 override（exit 0 + `overrides[0].reason` 记录）；另加三个负例：implementer（红）、无 byRole 的 pre-contract 证据（红）、裸 `override:true`（红）、`--change` 无可判行（unknown=2）。
  - 验证：`node --test scripts/test-probe-role-dispatch-compliance.mjs` → `ℹ tests 13 / ℹ pass 13 / ℹ fail 0 / duration_ms 1348`。
  - 验证：`openspec validate role-dispatch-by-default --strict` → `Change 'role-dispatch-by-default' is valid`（exit 0）。
  - 验证：`node_modules/.bin/biome check scripts/probe-role-dispatch-compliance.mjs scripts/test-probe-role-dispatch-compliance.mjs` → `Checked 2 files in 60ms. No fixes applied.`（仅 biome 版本 schema 提示，无规则问题）。
