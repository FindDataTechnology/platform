# 实施记录 · 第六十八轮 · 2026-12-23

- 基线：`20346d13e6`（worktree HEAD == 基线）
- 分支：`drive/blueprint-authoring-skills`
- pack：`../fleet-packs` HEAD `f7d0b81`，其 `tide-coding-roles/manifest.json` sha256 前 12 位
  `90065df2b165`（工作树当时另有并行会话未提交改动，工作树 sha `cad2a9c8b2e6`；见「换树校正」）

## 本轮结论

第六十七轮补的 `R1S4` 判官本身是对的，但**它的读者缺一半**：spec 的 THEN 写「`WIDEN`
之外另判 `FORBIDDEN`」，探针 `R1S4` 的 (b) 形状却只断言 `FORBIDDEN`。这意味着只把
缺省清单分支的 WIDEN 行删掉时，声明缺口那行回归不会被任何判据抓到——`R1S4` 仍绿。

本轮补上这条断言，并在活 pack 上抽样五个形状做判官面复核，未发现新缺口。

## 改动

- `openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs`：`R1S4` 的 (b) 段
  在 `FORBIDDEN` 断言前补 `has(emptyRes, "TIDE_ROLE_MCP_TOOLS_WIDEN", "tide-reviewer",
  TIDE_BLUEPRINT_SERVER)`。
- `openspec/changes/blueprint-authoring-skills/tasks.md`：新增 2.40 记录（含本轮全部证据）。
- `openspec/changes/blueprint-authoring-skills/proposal.md`：两条过期判据数字按实测改正
  （`tests 40` → `tests 48`、聚焦 `tests 16` → `tests 17`，并改指本轮）。

`server/tide-topology.js` / `server/tide-topology.test.js` / `spec.md`：本轮**零改动**
（第六十七轮的实现已在树上）。

## 验证（全部真跑）

```
node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
  → scenarios=17 pass=17 fail=0 / blueprint-authoring-skills=13/13 + tide-proposer-recon=4/4
    coverage=OK / RC=0
node --test server/tide-topology.test.js                   → tests 48 / pass 48 / fail 0 / skipped 0
node --test --test-name-pattern="missing one server key"  → tests 1 / pass 1 / fail 0
openspec validate blueprint-authoring-skills --strict     → valid / RC=0
node --test scripts/test-unit-shard-coverage.mjs          → tests 8 / pass 8 / fail 0
聚焦判据 15 条用例名（proposal.md:38 的原命令）             → tests 17 / pass 17 / fail 0
FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js
  → tests 48 / pass 9 / fail 16 / skipped 23（红数 16 不增）
node --check（两文件）                                     → CHECK_OK
biome check（两文件）                                      → Checked 2 files … No fixes applied
```

## 红对照（新断言承重）

只删缺省清单分支的 `fail(errors, "TIDE_ROLE_MCP_TOOLS_WIDEN", …)` 整块、保留
`bookDeliveredBlueprint(...)`：

```
observations: FAIL R1S4 + FAIL R1S3 + FAIL R2S4
              scenarios=17 pass=14 fail=3
```

`FAIL R1S4` 就是本轮新断言给出的直接读数；`R1S3` / `R2S4` 是同一行 WIDEN 的另外两个
既有读者。`cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，探针回 `17/17 + coverage=OK`。

反向对照（FORBIDDEN 分支仍承重）：删 `bookDeliveredBlueprint(server, \`omits
resources.mcpServers, so it keeps '${server}' by default\`)` → 聚焦套件 `tests 1 / pass 0 /
fail 1`（`the omitted-keep-set sibling must book the delivered leaf FORBIDDEN too`），
探针 `FAIL R1S4` / `scenarios=17 pass=16 fail=1`；还原后 identical。

## 判官面抽样（活 pack 只读副本，五形状）

| 形状 | 生效面 | validator |
|---|---|---|
| A 审核岗把 home server 收窄到 `blueprint_save` | `blueprint-author: []` | `FORBIDDEN` + `WIDEN` |
| B 把读叶塞进 `fd-memory` 收窄 | `fd-memory` 三件 | `WRONG_SERVER` + `WIDEN` |
| C 提案岗把读叶写两遍 | — | `ok=true`（良性重复不误伤） |
| D `mcpTools['blueprint-author']` 写成字符串 | `blueprint-author` 不下发 | `REQUIRED`（`must be a non-empty array`） |
| E 审核岗保留未声明 server `neutral-mcp` | `blueprint_drafts_list` 下发 | `MCP_UNKNOWN` + `WIDEN` + `FORBIDDEN` |

四红一绿：C 是不得误伤良性重复的绿对照；E 同时证明上一轮的 FORBIDDEN 分支在「多带一个
server」形状上也成立。

## 换树校正（判据不靠别人的在途改动）

本轮发现 `../fleet-packs` 工作树带着并行会话的未提交改动（9 个文件，含
`tide/tide-coding-roles/manifest.json`）：工作树 sha `cad2a9c8b2e6`，干净 HEAD `f7d0b81`
的 sha 是 `90065df2b165`。探针与套件默认读工作树，所以第一次复跑判的不是 HEAD。

用 `git -C ../fleet-packs archive HEAD | tar -x -C /tmp/fp-head-r68` 取干净副本复跑：

```
FP_PACKS_ROOT=/tmp/fp-head-r68 node --test server/tide-topology.test.js
  → tests 48 / pass 48 / fail 0 / skipped 0
FP_PACKS_ROOT=/tmp/fp-head-r68 node …/probe-scenarios.mjs
  → pack sha256 = 90065df2b165 / scenarios=17 pass=17 fail=0 / coverage=OK / RC=0
```

两棵树都绿，但记录以 HEAD 的 `90065df2b165` 为准；`cad2a9c8b2e6` 只说明工作树当时被
并行会话改过，不是本变更的证据。

## 边界说明

- 不改错误码、不改 `effectiveMcpTools` 语义、不改 spec；本轮只补读者与记录。
- 3.2 仍 `BLOCKED(needs-environment)`（五步真机链需活舰队运行时），3.3 归档归主理人，均不勾。
- 未提交（本轮规则，由 Tide 门结算）。改动面：`notes/probe-scenarios.mjs`、`tasks.md`、
  `proposal.md`、本文件。
