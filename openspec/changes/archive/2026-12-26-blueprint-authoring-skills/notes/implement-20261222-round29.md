# blueprint-authoring-skills — 第二十九轮（基线 0ed5c8c504，波次 backlog-1797902262216-db7bo0）

## 结论：重派复核，零功能 diff；全部代码任务判据仍全绿

工作树 `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt` 在分支 `drive/blueprint-authoring-skills`，HEAD == 基线 `0ed5c8c5040a6b0dd0d7866bc7aed5cc6296b849`（`tide(bl-blueprint-authoring-skills): blueprint-authoring-skills 交付`）。`git diff --name-only HEAD` 仅 `.facet-acp-sessions.json`（会话状态文件，非本轮改动）。change 的代码、测试与探针改动均已在此前轮次合入基线，本轮未改任何功能代码（零功能 diff）。

关键实现指针：
- `server/tide-topology.js:64` — `TIDE_MEMORY_SERVER = "fd-memory"`
- `server/tide-topology.js:68` — `TIDE_ROLE_TOOLS["tide-proposer"]` 含 `blueprint_drafts_list`，其余岗位仍为记忆三件
- `server/tide-topology.js:363` — 记忆义务按 `server === TIDE_MEMORY_SERVER` 收窄
- `server/tide-topology.js:379-400` — `resources.mcpServers` 清单 × `mcpTools` 同面判官（REQUIRED / WIDEN）

## 复跑（真实输出）

| 判据 | 命令 | 输出 |
|---|---|---|
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| 探针（绿） | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `pack sha256 = e57562dab337`（活 pack HEAD `65fae67`），`scenarios=7 pass=7 fail=0` / `RC=0` |
| 聚焦套件 | `node --test --test-name-pattern="proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned\|server list and mcpTools" server/tide-topology.test.js` | `tests 6 / pass 6 / fail 0` / `RC=0` |
| full 单文件 | `node --test server/tide-topology.test.js` | `tests 30 / pass 29 / fail 1`（唯一红 = R6 别簇，与上轮同一红集） |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` / `RC=0` |

### 唯一红（别簇，不翻）

`real tide packs validate: 7 roles, 3 runtime presets, supervisor, 0 handoffs`（`server/tide-topology.test.js:52`）：断言 `tide-reviewer.resources.skills` 恰为 3 件，活 pack 已为 4 件（多 `tide-norm-carrier`）。归属 `add-tide-norm-injection`，按 `subproject-task` 本簇不改；见 tasks.md 残余 R6。

## 负例（证明判据仍可红）

把活 pack 复制到 `/tmp/fp-negctl-29`，给 `tide-reviewer` 的 `resources.mcpServers` 追加 `blueprint-author` 并在 `mcpTools` 声明 `["blueprint_drafts_list"]`：

```
FP_PACKS_ROOT=/tmp/fp-negctl-29 node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
PASS  R1S1
FAIL  R1S2  蓝图面只开给提案岗
PASS  R2S1
PASS  R2S2
FAIL  R2S3  server 清单与 mcpTools 必须同面
FAIL  R3S1  第二 server 的叶不被记忆义务误判
PASS  R3S2
scenarios=7 pass=4 fail=3
RC=1
```

负例只在 `/tmp` 副本；活 pack 未被改动，复读 `tide-coding-roles/manifest.json` sha256 仍为 `e57562dab3370a065640e147ab592f296d6986fa8b1ea9c282958756ca0697a7`。

## 未做（如实）

- **3.2 BLOCKED(needs-environment)**：五步真机链（brainstorm → 构造师 → 技能作者 → 装配岗 → proposer 引用）要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` 与 owner 批准面），本机 8GB 没有；解除条件 = 在有舰队运行时的机器上跑并留档 `notes/`。未伪造、未勾。
- **3.3 归主理人**：归档走 `openspec archive`，先备份 `openspec/specs`；本岗不做、未勾。
- 未跑全量单测（8GB 机器约束）；按本轮规则未 commit（由 Tide 门结算）。