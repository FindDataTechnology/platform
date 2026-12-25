# 实施记录 · 第五轮（实施岗，2026-12-12，基线 `3f24850a3`）

> 本轮只收 review §5/§6 两条 should-fix（tasks 2.8）。产品代码零改动（变异后已还原）；未提交（本轮规则：Tide 门结算）。

## 1. R1 S2 的 duty-face 半边补套件判官（review §5）

- 缺口：`pack: the proposer's blueprint face …` 用例只断言其余五岗的 `effectiveMcpTools`（pack 物化面）。往 `TIDE_ROLE_TOOLS["tide-reviewer"]` 塞 `blueprint_drafts_list` 而 pack 不声明时，套件里只有粗判 `real tide packs validate` 会红，专属读面用例仍绿。
- 落地：五岗循环内加 `assert.deepEqual([...TIDE_ROLE_TOOLS[agent.id]].sort(), 记忆三件)`（`server/tide-topology.test.js:365-375`）。
- 红绿：
  - 绿：`node --test --test-name-pattern="proposer's blueprint face" server/tide-topology.test.js` → `tests 1 / pass 1 / fail 0`
  - 红：把 `server/tide-topology.js:49` 的 reviewer duty face 追加 `blueprint_drafts_list` → 同命令 `pass 0 / fail 1`，`actual` = `["blueprint_drafts_list","memory_query","memory_read_page","memory_write_page"]`（`test.js:370`）
  - 还原：`cp /tmp/tide-topology.orig.js server/tide-topology.js`；`git status --short server/tide-topology.js` 输出为空，同命令回 `pass 1`

## 2. 探针头去掉过期 pin（review §6）

`notes/probe-scenarios.mjs:4-6` 原写 `(../fleet-packs @ 1cc4847)`，实际读 `$FP_PACKS_ROOT` 当前 HEAD——pin 早已过期。改为「读 `$FP_PACKS_ROOT` 当前树，manifest sha256 点名判的是哪棵树」。复跑：`pack sha256 = 87cda3344e2f`（pack HEAD `eb22904`），`scenarios=6 pass=6 fail=0` / `RC=0`。

## 3. 本轮复跑（全部真实输出）

| 命令 | 输出 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| `node --test server/tide-topology.test.js` | `tests 29 / pass 28 / fail 1`（唯一红 = `:442`，`merge-steward-lane` 的 pending 判据，残余 R1） |
| 本变更判据用例（`proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned`） | `tests 5 / pass 5 / fail 0` |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 29 / pass 7 / fail 16 / skipped 6`（红数不增） |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=6 pass=6 fail=0` / `RC=0` |

## 4. 未做

- 3.2 端到端真机演练：**BLOCKED(needs-environment)**，五步要活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面），本机没有，不伪造。
- 3.3 归档：归主理人（合并后、先备份 `openspec/specs`）。
- 残余 R1 的 `:442` 红属 `merge-steward-lane`（其解除条件主语是 fleet-packs 为 reviewer/steward 补 cliVerbs），本簇不替它翻判官——报回调度岗。
