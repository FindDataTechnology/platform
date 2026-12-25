# Review: land-fleet-workspace-shared-agent-declaration (tide-reviewer 2026-12-16)

verdict: pass

## ① spec 一致性（逐条对拍）

Delta = 2 Requirement / 6 Scenario（`grep -c '^### Requirement:'`=2、`'^#### Scenario:'`=6），与 tasks.md 1.1 声明一致。

| Scenario | 断言锚点 | 实测 |
|---|---|---|
| R1: fleet 级声明进运行域且读回同形 | test/fleet-workspace-on-run-domain.test.mjs:37 `deepEqual(f_new.workspace, {root,members})` | ✓ root 原样、members 不丢、**无** tenant/unit |
| R2: 从未声明的旧行读回 null | 同文件:34 `assert.equal(...workspace, null, "旧行必须是 null")` | ✓ |
| R3: 舰队声明驱动运行时落盘 | :110-127 `enabled===true` / `shared.root="/srv/shared"` / `workspaceSource==="fleet"` / `spec.dataDir=="/srv/shared"` | ✓ |
| R4: agent 级覆盖胜且留痕 | :139-141 `shared.root="/srv/agent"` + `workspaceSource==="agent"` | ✓ |
| R5: agent 单独声明照旧生效 | :227-237 区域 test 名 "agent-level declaration alone" + probe S5 byteIdenticalToBaseline | ✓ |
| R6: 未声明不改变行为 | :145 `none.workspace===undefined` + probe S6 byteIdenticalToBaseline | ✓ |

`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid` rc=0。

## ② 代码质量

- lib/agent-serving.js:446 `resolveSharedWorkspace()` 纯函数，`enabled` 是唯一触发器（`agentShared = agentWorkspace?.enabled === true ? agentWorkspace.shared : null`），malformed 声明被丢弃不传播 ✓
- :655 组合记录发 `workspaceSource` 契约名；:660 `sharedSource` 仅作同值兼容别名，注释写明删除时机 ✓
- `server/routes/fleets-db.js:3533` 旧行 `row.workspace ? JSON.parse : null` —— 读回 null 而非 {} ✓
- 无重复逻辑、无新依赖；无 `consider` 式空话。

## ③ 工作区五条硬约束

- 只改点名文件：`git diff 0e557df82 HEAD -- <all claimed files>` 输出 1 行（零内容）→ 交付全在祖先链 9a9875da9，工作树无未提交实现 diff；唯一工作树改动 `.facet-acp-sessions.json` 是测试运行写入的会话索引（transient，tasks.md 3.1 已声明），非交付面。
- 全量测试已跑（真实输出见下）。
- 未合并 main、未 commit、未动生产 tag（本轮回只读验收）。
- 未跑全量测试=否——受影响的单文件测试全部复跑。

## ④ 词汇

产品/工程文案未踩 CONTEXT.md `_Avoid_` 反名；delta 术语（声明/运行域/组合环）与 spec 原文一致。

## 复跑命令与真实输出

```
node --test test/fleet-workspace-on-run-domain.test.mjs   → tests 9, pass 9, fail 0
node --test test/fleet-workspace-roundtrip.test.mjs test/fleet-turn-shared-workspace.test.mjs \
  test/hosted-workspace.test.mjs test/facet-fleet-from-cast.test.mjs \
  agent-runner/test/shared-claim-lifecycle.test.mjs       → tests 73, pass 72, skipped 1, fail 0
node tmp/verify-land-fleet-ws-probe.mjs                   → summary: 8/8 PASS, 0 FAIL, rc=0
node --test scripts/test-unit-shard-coverage.mjs          → tests 8, pass 8, fail 0
```

（hosted-workspace 输出中的 `meter emit failed: fetch failed` 是 metering 未配置的预期 inert 路径，断言仍通过。）

## 遗留项（不阻塞 PASS）

- 2.2 真机收敛判据 BLOCKED(needs-environment)：tasks.md 已如实标注，解除条件=装好依赖的真 runner / CI 仓 diff 声明盘根与运行时 materialized dataDir。单测只验证计算出的 spec.dataDir，不替代运行时实证。
- 1.2 归档 sync 属归档轮职责（openspec/specs/ 不在本变更写域）。