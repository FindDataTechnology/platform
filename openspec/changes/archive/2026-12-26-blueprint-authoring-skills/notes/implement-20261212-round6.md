# 实施记录 · 第六轮（实施岗，2026-12-12，基线 `cf8ea6a27`，分支 `drive/blueprint-auth`）

> 本轮规则：不 commit（Tide 门结算白名单文件）、不合并 main、不跑全量。产品代码 `server/tide-topology.js` 零改动（两次变异后均原样还原，`git status --short server/tide-topology.js` 为空）。

## 1. R1 S1 的第三面补套件判官（tasks 2.9）

- 缺口：`pack: the proposer's blueprint face …` 只判 pack 物化面（`effectiveMcpTools` 序列化扫描）。duty face 本身混入写面时（`TIDE_ROLE_TOOLS["tide-proposer"]` 追加 `blueprint_save`、pack 不声明），套件里只有粗判 `real tide packs validate` 会红（`TIDE_ROLE_MCP_TOOLS_REQUIRED`），读面用例仍绿——Scenario 1 写的是「任何工具面」，三面里有一面无专属判官。
- 落地：`server/tide-topology.test.js:356-364`，在 duty face 断言处加 `for (const banned of ["blueprint_save","blueprint_validate"]) assert.ok(!proposerFace.includes(banned))`。改的是既有用例，不新增用例数。
- 红绿：
  - 绿：`node --test --test-name-pattern="proposer's blueprint face" server/tide-topology.test.js` → `tests 1 / pass 1 / fail 0`
  - 红：`server/tide-topology.js:48` 的 proposer duty face 追加 `"blueprint_save"` → 同命令 `tests 1 / pass 0 / fail 1`，`AssertionError: proposer duty face must not carry the write face blueprint_save`
  - 还原：`cp /tmp/tide-topology.round6.js server/tide-topology.js` → `git status --short server/tide-topology.js` 空，同命令回 `pass 1`

## 2. R3 S1 在当前基线上的正反两面（tasks 2.10）

- 正向：平台侧 CLI-verb 授予随 `e920769a3` 进基线（`TIDE_ROLE_CLI_VERBS` 含 `tide-dispatch: ["drive","status"]` / `tide-proposer: ["blueprint"]`），活 pack（`eb22904`，manifest sha256 `87cda3344e2f`）上 `validateTideTopology` 对该输入 `ok=true errors=0`——2.5 记录的 `TIDE_ROLE_CLI_VERB_WIDEN` 漂移已不在本树。
- 反向：把 `server/tide-topology.js:302` 的 `if (server === TIDE_MEMORY_SERVER)` 改 `if (true)` → 探针 `FAIL R3S1`（`scenarios=6 pass=5 fail=1`，`must keep 'memory_query'` / `'memory_read_page'` 打到 `blueprint-author`）、套件 `memory duty is pinned` `pass 0 / fail 1`。还原后两者皆绿（`tests 2 / pass 2 / fail 0`）。
- 结论：收窄后的 THEN 既可判绿也可判红，且「全绿」没有重新进入 THEN——cliVerbs 不是本 Requirement 的维度。

## 3. 本轮复跑（真实输出）

| 命令 | 输出 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| `node --test server/tide-topology.test.js` | `tests 29 / pass 28 / fail 1`（唯一红 = `:459` `cli verbs: today's pack declares none`，`merge-steward-lane` 的 pending 判据，残余 R1） |
| 本变更判据用例（`proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned`） | `tests 5 / pass 5 / fail 0` |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 29 / pass 7 / fail 16 / skipped 6`（红数不增） |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0`（用例在 `server/` 车道内） |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `pack sha256 = 87cda3344e2f`，`scenarios=6 pass=6 fail=0` / `RC=0` |

## 4. 未做（如实）

- **3.2 端到端真机演练：BLOCKED(needs-environment)**。五步要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面），本机 8GB、无在跑舰队会话；本次不伪造演练证据。解除条件 = 在有舰队运行时的机器上按五步跑一遍，产物落 `notes/`。
- **3.3 归档**：归主理人（合并后、先备份 `openspec/specs`，走 `openspec archive`）。本岗不归档、不手改正式规格目录。
- **残余 R1 的唯一红 `:459`**：断言「今天的 pack 一个 cliVerbs 都没声明」，而活 pack 已声明 dispatch/proposer 两岗；该用例是 `merge-steward-lane`（13/14）的 pending 判据，主语不是本 change，按 `subproject-task` 不替它翻判官，报回调度岗。
- **残余 R4（无生产调用方）**：`validateTideTopology` 仍只被测试与探针调用；公开 CI 树无 `../fleet-packs`，该测试文件被 `scripts/unit-shard.mjs` 按 `workspace-only` 整体摘掉——判官只在 workspace 车道，按 `closed-loop-must-have-probe-and-reader` 只报未闭环。
