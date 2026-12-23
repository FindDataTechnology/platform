# 实施岗 round 56 — 蓝图面「恰为一条只读叶」补 home-server 判官

基线 `5c803006c5`，分支 `drive/blueprint-authoring-skills`。

## 发现（改前实测，真实 pack 只读副本）

契约侧有两句在真实数据上原本没有判官：

- `specs/blueprint-authoring-skills/spec.md` R1：「该岗的蓝图面 MUST 恰为这一条工具」；
- `specs/tide-proposer-recon/spec.md` RECON2：「两者都恰为 `["blueprint_drafts_list"]`」。

两个形状改前都返回 `ok=true errors=[]`，而 `effectiveMcpTools` 真的下发叶：

1. `blueprint-author.allowTools` 与提案岗 `mcpTools` 同时追加 `blueprint_save` / `blueprint_export`；
2. `tide-reviewer` 保留 `blueprint-author`（home server）并收窄到 `blueprint_drafts_list`，四处账一致。

原因：server 层扫描 `if (server === TIDE_BLUEPRINT_SERVER) continue;` 跳过了 home 本身；角色层只判「server 名是否为 home」，不判叶集合，也不判 owner。

## 处置

- `server/tide-topology.js`：新增 `TIDE_BLUEPRINT_LEAF` 与 `blueprintFaceViolation()`；补两处判官：
  - home server 的 `allowTools` 出现非 `blueprint_drafts_list` 的 `blueprint_*` 叶 → `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`（server 面；单独放宽也红，且不伪造角色行）；
  - 角色把多余蓝图叶收窄到 home server → 同码点名角色（role 面）；
  - 非提案岗把 `blueprint_drafts_list` 收窄到 home server（四处账一致）→ 同码点名 single-owner。
- `server/tide-topology.test.js`：新增 `red: the blueprint face is exactly one read-only leaf — a write face or a third leaf reds on the home server too`，三形状各自先证运行时真的物化，再证判红；活 pack 绿半边断言 allowlist 恰为一条。
- `notes/probe-scenarios.mjs`：R1S1 增加两枚叶的四账一致 + allowlist-only 两半；R1S2 增加 roster 非提案岗收窄到 home 读叶的 validator 半边（只靠探针本地扫描会漏）。
- spec delta 的 R1 S1/S2 与 RECON2 补可执行反向对照；Requirement 正文未加长（首版曾触发 >500 字 strict 告警，按手册把口径收回 Scenario，未删旧场景）。

## 判据

- `node --test server/tide-topology.test.js` → 35/35 全绿。
- `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` → 13/13，`coverage=OK`（10/10 + 3/3）。
- `openspec validate blueprint-authoring-skills --strict` → valid。
- `node --test scripts/test-unit-shard-coverage.mjs` → 8/8。
- 车道闸/无 pack 形状：`35 / 7 / 16 / 12`（红数不增，只多一条 skip）。

## 红对照

- server 面空转（`for (const tool of [])`）→ 套件新用例 0/1，探针 `FAIL R1S1`。
- role/single-owner 面空转（`else if (false)`）→ 套件新用例 0/1，探针 `FAIL R1S2`。
- 三次变异均 `cp` 还原、`cmp` identical。
