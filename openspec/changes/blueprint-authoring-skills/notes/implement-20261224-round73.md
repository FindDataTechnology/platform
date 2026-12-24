# 实施记录 · 第七十三轮（2026-12-24）

- 波次：`backlog-1798050786472-r06np3`
- 基线：`b4e9c5f88bc208fd8bfd59976508eaede837ae99`（worktree HEAD == 基线，分支 `drive/blueprint-authoring-skills`）
- 判据树：`fleet-packs` HEAD `f7d0b81` 的 `git archive` 干净副本 `/tmp/fp-clean-r72`，`tide/tide-coding-roles/manifest.json` sha256 前 12 位 `90065df2b165`；共享工作树有并行会话未提交改动，不用它判
- 未提交（本轮规则：由 Tide 门结算白名单文件）；3.2 仍 `BLOCKED(needs-environment)`，3.3 归主理人，均不勾
- 改动面：`server/tide-topology.test.js`、`openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs`、`tasks.md`、本文件。**`server/tide-topology.js` 零改动**

## 开工复核（先证上一轮是绿的）

| 命令 | 结果 |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| `FP_PACKS_ROOT=/tmp/fp-clean-r72 node --test server/tide-topology.test.js` | `tests 54 / pass 54 / fail 0 / skipped 0` |
| 探针 | `scenarios=21 pass=21 fail=0`、`14/14 + 6/6 covered`、`coverage=OK` / `RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |

## 缺口（measured，改前）

`specs/tide-proposer-recon/spec.md:23` 的 THEN 有三半：①不得抛异常 ②声明成非字符串 ≠ 未声明 ③**同一次判词里的其余行（MCP 面）不得被异常或该行吞掉**。前两半分别在第七十轮（`RECON1e`/2.42）与第七十二轮（2.44）落了判官；第三半只有「绿对照」——每个不可解析面用例都断言「MCP 面**没有**被拖红」，而每个浏览器族用例都带**可解析**的面。于是两半只在**不同判词**里被看到过。

变异（改前）：

```js
else {                     // 原为 else rows.push({...});
  rows.push({ kind: "toolFace", code: "TIDE_ROLE_TOOL_FACE_UNKNOWN", ... });
  return rows;             // 记完不可解析面就丢掉后面的浏览器 / 搜索扫描
}
```

| 判据 | 改前（变异下） | 结论 |
|---|---|---|
| `node --test server/tide-topology.test.js` | `tests 54 / pass 54 / fail 0` | 无读者 |
| 探针 `probe-scenarios.mjs` | `scenarios=21 pass=21 fail=0` / `RC=0` | 无读者 |

`criterion-must-fire-on-real-data`：这条 THIRD 半句在该变异下举不出任何会红的真实形状 ⇒ 判据失明，补读者。

## 处置（tasks 2.45）

1. `server/tide-topology.test.js` 新增 `red: an unreadable built-in face must not swallow the rest of the same verdict`：**同一份 pack** 同时带 `tide-proposer.resources.toolFace = 42` 与声明面唯一可见的浏览器 server（`mcpServers` 推 `playwright-mcp`、`mcpTools["playwright-mcp"] = ["snapshot"]`，不保留在 `resources.mcpServers` —— 运行时零投放，只有 post-level 禁令的声明面能看到它），断言：
   - `res.ok === false`；
   - 有 `TIDE_ROLE_TOOL_FACE_UNKNOWN` 且点名 `tide-proposer` 与 `42`；
   - **同一份 `res.errors` 里还有** `TIDE_ROLE_MCP_TOOLS_FORBIDDEN` + `pack declaration server` + `playwright-mcp`。
   - 绿对照：删掉 `resources.toolFace` 后 `TIDE_ROLE_TOOL_FACE_UNKNOWN` 消失、浏览器行仍独立成立（证明该用例判的是「吞」，不是浏览器半句）。
2. `notes/probe-scenarios.mjs`：`RECON1e` 加同一组合形状（块名与 `COVERS` 不变，`tide-proposer-recon` 仍 6/6）。
3. delta **零改动**：契约原文已经这么要求，本轮补的是读者，不是改规则。生产代码也零改动。

## 判据（改后）

| 命令 | 结果 |
|---|---|
| `FP_PACKS_ROOT=/tmp/fp-clean-r72 node --test --test-name-pattern="must not swallow the rest of the same verdict" server/tide-topology.test.js` | `tests 1 / pass 1 / fail 0` |
| `FP_PACKS_ROOT=/tmp/fp-clean-r72 node --test server/tide-topology.test.js` | `tests 55 / pass 55 / fail 0 / skipped 0` |
| 探针 | `scenarios=21 pass=21 fail=0`、`14/14 + 6/6 covered`、`coverage=OK` / `RC=0` |
| 探针 `[RECON1e]` 组合行 | `ok=false codes=["TIDE_ROLE_MCP_TOOLS_WIDEN","TIDE_ROLE_MCP_TOOLS_REQUIRED","TIDE_ROLE_TOOL_FACE_UNKNOWN","TIDE_ROLE_MCP_TOOLS_FORBIDDEN"]` |
| `openspec validate blueprint-authoring-skills --strict` | valid / `RC=0` |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 55 / pass 10 / fail 16 / skipped 29`（红数 16 不增，新用例按 `PACK_SKIP` 跳过） |
| `node --check` 两文件 / `biome check server/tide-topology.test.js` | 通过 / `Checked 1 file … No fixes applied` |

**红对照（新用例 / 探针块承重）**：同一变异（`else { rows.push(UNKNOWN); return rows; }`）下 —— 套件 `tests 55 / pass 54 / fail 1`（唯一红即新用例）；探针 `FAIL RECON1e`、`scenarios=21 pass=20 fail=1`、`coverage=OK`（场景红而非覆盖红，说明该块真在校验器上判）、`RC=1`。两处 `cp` 还原后 `cmp` → `RESTORED_IDENTICAL`，回 `55/55` 与 `21/21 + coverage=OK`。

## 同轮登记（不越界改）

- **生产代码本轮零改动**：修的是「判据有没有读者」，不是判词口径。校验器当前行为（记了 UNKNOWN 行后继续扫浏览器/搜索面）本来就是对的，只是没人盯。
- **`pack mcpServers` 条目为 `null` / 裸字符串仍静默跳过**：沿用第七十一、七十二轮观察项，shape 属 pack schema 所有者，不扩面。
- **`TIDE_ROLE_TOOL_FACE_UNKNOWN` 的读者面**：`server/tide-topology.js`（生产者）、`server/tide-topology.test.js`、`notes/probe-scenarios.mjs`。仓库内无其它 importer（`grep -rn "tide-topology"` 排除测试为空），公开 CI 侧读者依旧为零（unit-shard 在 workspace 树还有 `server/tide-topology.test.js` 的 `workspace-only` 声明时把它整文件摘除）——按 `closed-loop-must-have-probe-and-reader`，本轮**不宣称闭环**，只报「读者仍只有 workspace 车道」。
