# 实施记录 · 第五十四轮（2026-12-22）

- task: `bl-blueprint-authoring-skills`（波次 `backlog-1797934631894-vhokkw`）
- 角色: tide-implementer（只在本簇白名单内改；未提交，由 Tide 门结算）
- 树: `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`
- 基线 / HEAD: `db0c6931f0e1b5979993598bd3076b368bd34110`（`git log --oneline -1` == 基线）
- 分支: `drive/blueprint-authoring-skills`
- 活 pack: `/Users/chengsishi/finddata/fleet-packs` HEAD `f7d0b81`，`tide/tide-coding-roles/manifest.json` sha256 `e57562dab337`

## 0. 开工复跑（不留账，只为确认基线状态）

| 命令 | 结果 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| `node --test server/tide-topology.test.js` | `tests 34 / pass 34 / fail 0 / skipped 0` |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=13 pass=13 fail=0`、`blueprint-authoring-skills=10/10 + tide-proposer-recon=3/3 covered`、`coverage=OK` / `RC=0` |

复跑全绿本身不是工作量。于是去找「契约句子覆盖、判官看不见」的那一半。

## 1. 发现（改前，真实 pack 副本，只读）

R2 正文（`specs/blueprint-authoring-skills/spec.md`）：

> 蓝图读面 MUST 只骑 `blueprint-author`：任何 `blueprint_*` 叶出现在其它 server 上（移动或重复声明）均判 `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER`。

判官（`server/tide-topology.js` 逐角色循环）只读**角色** `resources.mcpTools` 的 `(server, leaf)` 对。清单层没有判官。

`/tmp/hole54.mjs`（读活 pack，深拷贝后只改一处）：

```
A (allowlist-only pollution) ok = true codes = []
   errors = []
B (write leaf on home allowlist) ok = true codes = []
C live ok = true errors = 0
```

A = 只给 `fd-memory.allowTools` 追加 `blueprint_drafts_list`，**不动任何角色** → `ok=true`。按 R2 正文应判 `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER`。这是 `verification-chain-must-reach-the-judge` 的典型形态：句子写的是「叶出现在其它 server 上」，判官读的是「角色把叶窄化到哪个 server」。

B（把 `blueprint_save` 停在 `blueprint-author` 自己的 allowlist）不判红，**记为设计**：RECON2 判的是 pack 的 `mcpTools["blueprint-author"]` 面；写叶一旦被角色收窄就由 `TIDE_ROLE_MCP_TOOLS_WIDEN`（`exceeds its duty-level tool face`）判掉。本轮不改这一面。

## 2. 处置

**`server/tide-topology.js`（`mcpByName` 之后、角色循环之前，pack 层一处）**：

```js
for (const [server, entry] of mcpByName) {
  if (server === TIDE_BLUEPRINT_SERVER) continue;
  const leaves = Array.isArray(entry?.allowTools) ? entry.allowTools : [];
  for (const tool of leaves) {
    if (!String(tool ?? "").startsWith("blueprint_")) continue;
    fail(errors, "TIDE_ROLE_MCP_TOOLS_WRONG_SERVER",
      `server '${server}' allowlist carries blueprint leaf '${tool}' — the blueprint read face must ride '${TIDE_BLUEPRINT_SERVER}'`);
  }
}
```

放 pack 层而不是角色循环里：同一行记七遍（七个角色）是把一处缺陷写成七条噪声。

**`server/tide-topology.test.js`** — `blueprint leaf on any server` 用例加 Part 3（`server/tide-topology.test.js:389` 起）：

- 运行时半：`effectiveMcpTools` 对该形状**不投放**该叶（提案岗仍只有 `fd-memory` 三件 + `blueprint-author` 一条）；非提案岗零命中 → 证明它是清单层半成品，不是活通道；
- 判定半：`validateTideTopology` 判 `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER`，文本点名 `server 'fd-memory' allowlist` 与 `blueprint_drafts_list`；
- 绿半边沿用（活 pack 上该 code 零命中），现在也覆盖新扫描。

**`notes/probe-scenarios.mjs`** — R2S5 加 (c) 同形状；Scenario 标题与 `COVERS` 同步改为「含重复声明与 allowlist 停放」。

**delta** — R2 正文补「或只写进该 server 的 `allowTools` 而尚无角色声明」且「对全部角色与 pack 的 server 清单本身生效」；S5 的 WHEN 加第三种形状，THEN 写明该形状须证明物化面**不投放**（半成品，非活通道）。

## 3. 复跑（改后）

| 命令 | 结果 |
|---|---|
| `node --test --test-name-pattern="blueprint leaf on any server" server/tide-topology.test.js` | `tests 1 / pass 1 / fail 0` |
| `node --test server/tide-topology.test.js` | `tests 34 / pass 34 / fail 0 / skipped 0` |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `13/13`、`10/10 + 3/3`、`coverage=OK` / `RC=0`；`[R2S5c] ok=false` 单行点名 |
| `openspec validate blueprint-authoring-skills --strict` | valid / `RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 34 / pass 7 / fail 16 / skipped 11`（红数不增） |
| `validateTideTopology({rolesManifest: 活 pack, fleetManifest})` | `ok=true errors=[]` |
| `node_modules/.bin/biome check`（js + test） | `Checked 2 files … No fixes applied` / `RC=0` |

## 4. 红对照（均 `cp` 还原、`cmp` identical）

1. **隔离新分支**：`for (const [server, entry] of mcpByName)` → `of []`（server 层扫描空转）→ 聚焦 `tests 1 / pass 0 / fail 1`，`AssertionError: a blueprint leaf parked on another server's allowlist must not pass`；同一变异下 `/tmp/hole54.mjs` 回到 `A ok = true codes = []`（证明这条断言就是承载新判官的那一半）。还原后 `RESTORED_IDENTICAL`、回 `pass 1`。
2. **守卫承重**：`if (server === TIDE_BLUEPRINT_SERVER) continue;` → `if (false) continue;` → 聚焦 `fail 1`，但失败点是绿半边（`the wrong-server judgment fires on the untouched live pack`）：跳过主 server 的那行不是装饰，去掉它 `blueprint-author` 自己的 allowlist 也被判成错 server。还原后 identical。

## 5. 未勾 / 未做

- **3.2 端到端真机演练** — BLOCKED(needs-environment)：五步链（brainstorm 产草稿 → 构造师分段落盘 → 技能作者补 `skills[]` → 装配岗三支柱与提审 → proposer 立账引用）要活的舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` 与 owner 批准面），本机 8GB、无在跑舰队会话。解除条件 = 在有舰队运行时的机器上跑一遍、产物落 `notes/`。不伪造。
- **3.3 归档** — 归主理人（合并后、先备份 `openspec/specs`，走 `openspec archive` 通道）。本岗不手改正式规格目录。
- **未提交**：本轮规则（由 Tide 门结算）。改动文件见下。

## 6. 本轮改动的文件

```
server/tide-topology.js                                   +20 -0
server/tide-topology.test.js                              +39 -0
openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs   +32 -2
openspec/changes/blueprint-authoring-skills/specs/blueprint-authoring-skills/spec.md  +4 -4
openspec/changes/blueprint-authoring-skills/tasks.md      （2.27 + 执行记录）
openspec/changes/blueprint-authoring-skills/notes/implement-20261222-round54.md  （本文件）
```

未碰：`openspec/changes/blueprint-authoring-skills/notes/verify.md`（验证岗在本轮开工前已脏，不属本岗改动）、`.facet-acp-sessions.json`（框架会话状态）、`scripts/unit-shard.mjs`、`scripts/test-unit-shard-coverage.mjs`、`lib/pack-manifest.js`、`scripts/tide.mjs`。

## 7. 残余（沿用，登记事实）

- **R3/R4 读者面**：`server/tide-topology.test.js` 首行 `workspace-only`，`scripts/unit-shard.mjs` 在公开 CI 树（无 `../fleet-packs`）把整个文件从分片摘掉 → 本变更的判官在公开 CI **零执行**；`validateTideTopology` 仍无生产调用方。探针=测试文件、读者=workspace 车道，公开 CI 侧读者为零 ⇒ 按 `closed-loop-must-have-probe-and-reader` 只报**未闭环**。补读者面要么把 gate 接上（改 `scripts/tide-regate.mjs` / `server/tide-gate.js` 的 gate 行为，属别簇与 `pattern-change-needs-blueprint-story`），要么让 CI 树带 packs；两件都不在本轮白名单权限内 → 报回调度岗。
- **R2 `fetch` 历史回退**：`openspec/specs/tide-proposer-recon/spec.md:28` 仍要求 proposer 工具面含 `fetch`，自 `b3fb81cf6` 起代码无此面。属该 change 的后续提案，本簇不越界。
- **R12 清单缺席记账形状**：`resources.mcpServers` 整张缺席只记 WIDEN、不记 REQUIRED；是否升格属契约变更，需提案岗裁决。
