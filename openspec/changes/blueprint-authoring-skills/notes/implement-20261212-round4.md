# 实施记录 · 第四轮（实施岗，2026-12-12，基线 `92e2ef80d`）

> 本轮没改产品代码。三件事：补 R3 S1 的套件判官（2.7）、改正 design 里被更正过又没同步的说法、把残余 R1 复核到基线。

## 1. 补 R3 S1 的套件判官（tasks 2.7）

- 缺口：`spec.md` 的 R3 有两个 Scenario。S2 在 2.4 有了套件判官；S1（「第二 server 的叶不被记忆义务误判」）只有 `notes/probe-scenarios.mjs` 的探针，套件侧最接近的 `real tide packs validate`（`:37`）是「validator 全绿」的粗判——它横跨 cliVerbs 等别的维度，红起来分不清是谁的账。design 的 Goal 写的是「每条 Scenario 都能指向套件里可判红的用例」，这条不成立。
- 落地：`server/tide-topology.test.js:157` 新增 `pack: the memory duty is pinned to fd-memory — the blueprint server is never booked for memory tools`。
  - 先断言 `blueprint-author` 真在 proposer 的 `mcpTools` 里且恰为 `["blueprint_drafts_list"]`——没有这个 server 时用例会空转，这一句让它不空转；
  - 再按**错误签名**判：真 pack 上不得有 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 且文本命中 `must keep '(memory_query|memory_read_page)'` 或 `/blueprint/`。与探针 R3S1 的 `misfired`/`blueprintRequired` 同一口径；
  - 按签名判的副作用是 cliVerbs 漂移不会误伤这条用例（活 pack 上它绿）。
- 红绿：
  - 绿：`node --test --test-name-pattern="memory duty is pinned" server/tide-topology.test.js` → `tests 1 / pass 1 / fail 0`
  - 红：把 `server/tide-topology.js:302` 的 `if (server === TIDE_MEMORY_SERVER)` 改 `if (true)` → 同命令 `pass 0 / fail 1`，`actual` 恰为 `must keep 'memory_query'` 与 `must keep 'memory_read_page'`；还原后 `git status --short server/tide-topology.js` 为空，同命令回 `pass 1`
- 无 pack 形状：`FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` → `tests 29 / pass 7 / fail 16 / skipped 6`（较上轮 `28/7/16/5` 只多一条 skip，红数不增）。

## 2. 改正 design 风险表的一条旧说法

`design.md` 原写「`FP_PACKS_ROOT=/tmp/definitely-no-packs` 直跑时其余 pack 用例 ✖，不是整文件 skip」，并据此说公开 CI 没判官。后半句的方向对、机制写错：公开 CI 不直跑该文件，`scripts/unit-shard.mjs:180` 会把首行声明 `workspace-only` 的文件整个从分片摘掉并点名（tasks 残余 R3 已实测 `skipped.includes(...)=true`）。已把该行改写为「直跑时的行为」+「公开 CI 零执行」两段，不再混为一谈。

## 3. 残余 R1 复核到基线（事实更新，不越界修）

- 上轮说「本簇白名单内无法补齐：授予 drive 要同改 `scripts/tide.mjs`」。本轮基线 `92e2ef80d` 已含 `e920769a3`（`TIDE_ROLE_CLI_VERBS` 补 dispatch/proposer、`lib/pack-manifest.js` 收 `cliVerbs`），`:56` 的 `TIDE_COMMANDS` 也含 `drive`/`blueprint`——授予面已在树上，那句话作废。
- 实测 `node --test server/tide-topology.test.js` → `tests 29 / pass 28 / fail 1`。上轮 3 红里两条随授予翻绿，剩 1 红：`server/tide-topology.test.js:442` `cli verbs: today's pack declares none`，断言 `packCliVerbsOf(rolesManifest).size === 0`，而活 pack `0d9dfdb` 已声明 dispatch/proposer。同文件 `:455` 的 GREEN 用例证明两侧集合已一致。
- 归属：该用例是 `merge-steward-lane`（13/14 tasks，在途）的判官，解除条件写的是「fleet-packs 为 reviewer/steward 补 cliVerbs」。主语不是本 change，本簇不替别人翻判官（`subproject-task`）——报回调度岗，待其决定在 `merge-steward-lane` 收口还是回退 pack 声明。

## 4. 本轮复跑（全部真实输出）

| 命令 | 输出 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| `node --test server/tide-topology.test.js` | `tests 29 / pass 28 / fail 1`（唯一红 = `:442`，别簇） |
| 本变更判据用例（pattern：`proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned`） | `tests 5 / pass 5 / fail 0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0`（新用例在 `server/` 车道内） |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=6 pass=6 fail=0` / `RC=0` |

未提交（本轮规则：Tide 门结算）。3.2（真机演练）仍 BLOCKED(needs-environment)，3.3（归档）归主理人。
