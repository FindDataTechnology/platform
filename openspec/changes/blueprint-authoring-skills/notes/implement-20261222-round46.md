# 实施记录 · 第四十六轮（2026-12-22）

- 基线：`6bc0457819`（分支 `drive/blueprint-authoring-skills`，worktree `paas-tide-drive-blueprint-authoring-skills-wt`）
- 活 pack：`fleet-packs` HEAD `65fae67`，roles manifest sha256 `e57562dab337`
- 未提交：本轮按派单规则不 commit，由 Tide 门结算白名单文件

## 改了什么

1. **2.21 修掉一条恒红判据（残余 R6）** — `server/tide-topology.test.js`
   - 改前：reviewer `resources.skills` 整条 deepEqual 期望 3 条，活 pack 已是 4 条（多 `tide-norm-carrier`）→ full 单文件 `tests 31 / pass 30 / fail 1`。
   - 改后：三件必要技能逐个 `includes`（下限），另断言「携带 `ponytail-review` / `ocr-code-review-delegate` 的岗位集合恰为 `["tide-reviewer"]`」（独占，原断言看不见的新判据）。
   - 依据：`openspec/specs/tide-review-role/spec.md` 只规定 MUST 携带，不规定全集；夹具在本仓且在本簇白名单内。
2. **2.22 补浏览器禁令判官（残余 R11）** — `server/tide-topology.js`
   - 新增 `TIDE_BLUEPRINT_SERVER`、`TIDE_PROPOSER_FORBIDDEN_PREFIXES`、`proposerForbiddenTool()`；`validateTideTopology` 对 `tide-proposer` 扫 duty face / pack 声明 / `effectiveMcpTools` 物化面 / 内置 `toolFace` allow 规则，命中记 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`。
   - 补 `import { effectiveMcpTools } from "../lib/pack-manifest.js"` 与 `import { toolFaceRules } ...`（本模块此前不 import 物化函数）。
   - `server/tide-topology.test.js` 新增 `red: the proposer's face carries no browser-class tool…`：table-only 与四账一致两半各自判红，活 pack 绿半边。
3. **2.23 探针覆盖闸 + 补三个未判 Scenario** — `openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs`
   - 运行时从两份 spec delta 解析 `#### Scenario:` 标题作为期望集合；`COVERS` 只做「块 → 标题」连线；`missing` / `orphan` / `unlinked` / `unclaimed` + 两个防空转守卫，覆盖与结果分开判、分开打印。
   - 装上后依次点名三个洞并补齐：`R2S4`（缺整张清单按整包放行）、`RECON1`（工具面不超范围）、`RECON2`（蓝图只读叶唯一授权）。
   - `R2S4` 第一版多要了一条 `REQUIRED`，而 delta 的 R2 S4 THEN 只要求 `WIDEN`；按契约收敛探针，把分歧登记为残余 R12。

## 改前 / 改后（真实输出）

| 判据 | 改前 | 改后 |
|---|---|---|
| `node --test server/tide-topology.test.js` | `tests 31 / pass 30 / fail 1`（R6） | `tests 32 / pass 32 / fail 0` |
| 聚焦 pattern（7 条） | — | `tests 7 / pass 7 / fail 0` |
| 探针 | `scenarios=8 pass=8 fail=0`，无覆盖判定 | `scenarios=11 pass=11 fail=0`，`9/9 + 2/2 covered`，`coverage=OK` |
| 并串序门 | — | `tests 8 / pass 8 / fail 0` |
| strict | valid | valid（`RC=0`） |

## 红绿对照（变异均 `cp` 还原、`cmp` identical）

- reviewer skills：`/tmp/fp-mut-a`（摘 `ponytail-review`）→ `审核岗必须携带 ponytail-review`；`/tmp/fp-mut-b`（proposer 偷带）→ `审核岗是唯一携带代码质量技能的岗位`。
- 浏览器禁令（goal: 改前绿、改后红）：table-only 改前只有 `TIDE_ROLE_MCP_TOOLS_REQUIRED`；四账一致改前 `ok=true errors=[]` 且 `effectiveMcpTools` 给出 `{"playwright-mcp":["browser_snapshot"]}`；改后两形状都含 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，活 pack 仍 `ok=true`。
- 覆盖闸：删掉 `scenario("R2S4", …)` 块 → `scenarios=10 pass=10 fail=0` 但 `coverage=FAIL … missing=[缺整张清单按整包放行同样判红] unlinked=[R2S4]`，`RC=1`。

## 诚实边界

- **内置 `toolFace` 这一面在本轮数据上触发不了**：`tide-proposer` 的 face 是 `docs`，allow 只有 `Edit(openspec/changes/**)`。保留它只为「完整工具面 = 内置 + mcp」的字面覆盖；真正负重的判据是 duty table / pack 声明 / 物化面三面。删除内置面时套件用例不会红（已实测），这一点不粉饰。
- **R2S4 的 REQUIRED 分歧未自行裁决**：清单缺席是否也要记 `TIDE_ROLE_MCP_TOOLS_REQUIRED` 属契约变更，登记残余 R12 交提案岗；探针按现行 delta 只判 WIDEN。
- **3.2 仍 BLOCKED(needs-environment)**：五步真机链要活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面），本机 8GB、无在跑会话；未勾、未伪造证据。3.3 归档归主理人。
- **CI 槽位 unknown**：本分支无公开 CI run（残余 R8），且公开 CI 的 unit shard 整文件跳过 `server/tide-topology.test.js`（workspace-only）；本机绿不作 CI 证据。
