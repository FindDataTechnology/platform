# blueprint-authoring-skills — 第二十六轮（基线 98a1364ae，波次 backlog-1797894033607-pvantx）

## 结论：一处真实判据过期，已修；功能代码零改动

本轮为实施岗重派。change 的代码任务（1.1–2.12、3.1）此前已落盘并勾选。复跑时探针 R1S2 **在真实数据上转红**，原因不是契约被破坏，而是判据把「其余五岗」写死成 5 人，而 pack 已进第七岗 `tide-operator`。

## 事实（修前）

| 项 | 值 |
|---|---|
| 活 pack | `../fleet-packs` HEAD `65fae67`，`tide-coding-roles/manifest.json` sha256 前 12 位 `e57562dab337` |
| 编制 | 7 岗：dispatch / proposer / implementer / reviewer / verifier / steward / operator |
| 探针 | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` → `FAIL R1S2`，`scenarios=7 pass=6 fail=1`（`expected 5 other roles, got 6`） |
| 契约本身 | 仍成立：其余 6 岗 duty face 恰为记忆三件、`effectiveMcpTools` 只含 `fd-memory`、零 `blueprint_` |

判据违反 `criterion-must-fire-on-real-data` 的反面：它不是「不会红」，而是**在人群变化时红错了对象**——把编制扩充误报成蓝图面越权。

## 修法（最小）

1. `notes/probe-scenarios.mjs` R1S2：人群改为 `rolesManifest.agents.filter((a) => TIDE_PERMISSION_ROLES.includes(a.id) && a.id !== "tide-proposer")`，人数断言由 `TIDE_PERMISSION_ROLES.length - 1` 派生，不再有魔数 5。
2. `specs/blueprint-authoring-skills/spec.md` R1 正文与 R1 S2 的 WHEN：把「其余五个岗位（… steward）」改为「除提案岗外的全部岗位（… steward / operator）」。
3. `proposal.md` / `design.md`：「五岗」旁注改为「其余岗位」，避免第二份真源漂移。
4. `tasks.md`：勾 2.12 并写验证行；补残余 R6（别簇红）。

`server/tide-topology.js` 与 `server/tide-topology.test.js` 本轮**零改动**。

## 复跑（真实输出）

| 判据 | 命令 | 输出 |
|---|---|---|
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| 探针（绿） | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=7 pass=7 fail=0` / `RC=0` |
| 聚焦套件 | `node --test --test-name-pattern="proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned\|server list and mcpTools" server/tide-topology.test.js` | `tests 6 / pass 6 / fail 0` / `RC=0` |
| full 单文件 | `node --test server/tide-topology.test.js` | `tests 30 / pass 29 / fail 1`（唯一红 = R6 别簇，与上轮同一红集） |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` / `RC=0` |

## 负例（证明修后的 R1S2 不是空转）

把活 pack 复制到 `/tmp/fp-negctl`，给 `tide-reviewer` 的 `resources.mcpServers` 追加 `blueprint-author` 并在 `mcpTools` 声明 `["blueprint_drafts_list"]`：

```
FP_PACKS_ROOT=/tmp/fp-negctl node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
FAIL  R1S2  蓝图面只开给提案岗
FAIL  R2S3  server 清单与 mcpTools 必须同面
FAIL  R3S1  第二 server 的叶不被记忆义务误判
scenarios=7 pass=4 fail=3
RC=1
```

活 pack 未被改动（负例只在 `/tmp` 副本）。

## 未做（如实）

- **3.2 BLOCKED(needs-environment)**：五步真机链要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` 与 owner 批准面），本机 8GB 没有；解除条件 = 在有舰队运行时的机器上跑并留档 `notes/`。未伪造。
- **3.3 归主理人**：归档走 `openspec archive`，先备份 `openspec/specs`；本岗不做。
- **R6**：`real tide packs validate…` 的 reviewer skills 断言（3 vs 4，`tide-norm-carrier`）属注入那条 change，本簇不翻。
- 未跑全量单测（8GB 机器约束）；未提交（由 Tide 门结算）。
