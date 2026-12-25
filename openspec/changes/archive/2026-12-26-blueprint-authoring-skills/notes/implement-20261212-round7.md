# 实施记录 — blueprint-authoring-skills · 第七轮（2026-12-12）

- task: `bl-blueprint-authoring-skills`
- wave: `backlog-1797084773878-ado1nu`
- branch: `drive/blueprint-auth` @ 基线 `5cec4b1da4f650a5e8cf738261d33a1cb6e4bfb0`
- 本轮规则：不 build、不 commit；只改白名单内文件；单文件测试做红绿对照

## 本轮做了什么（tasks 2.11）

补 R2 第三面判官：角色 `resources.mcpServers` 清单 × `mcpTools` 键集合必须同面。

**为什么这是本 change 的判据而不是别人的**：`effectiveMcpTools`（`lib/pack-manifest.js:873-893`）
物化角色授权时，先按 `agent.resources.mcpServers` 做 keep-set 过滤，再取 `mcpTools[server]`
与 pack `allowTools` 的交集。也就是说 `mcpServers` 清单才是运行时真正下发的面。
R2 正文写「提案岗的蓝图面 MUST 在两处同时声明：pack `agents[tide-proposer].resources.mcpServers`
+ `mcpTools` 里的 `blueprint-author: [...]`，与 topology 的 `TIDE_ROLE_TOOLS`」，
但 `validateTideTopology` 从来不读 per-agent `mcpServers`。

## 发现事实（改前，真实 pack 副本、只读）

活 pack：`../fleet-packs`，六岗 `resources.mcpServers` 均等于各自 `mcpTools` 键集合。

| 单边形状 | `validateTideTopology` | `effectiveMcpTools` |
|---|---|---|
| proposer `resources.mcpServers` 删 `blueprint-author`（`mcpTools` 不动） | `ok=true codes=[]` | 只剩 `fd-memory` — 叶声明了但物化被丢（死通道） |
| reviewer `resources.mcpServers` 加 `blueprint-author`（不加 `mcpTools` 收窄） | `ok=true codes=[]` | `blueprint-author: ["blueprint_drafts_list"]` — 非提案岗凭空获得蓝图叶（R1「其余五岗 MUST NOT」） |

即 `criterion-must-fire-on-real-data`：R1/R2 在这两个真实形状上都没有能红的判官。

复现命令（改前跑过一次，输出如上）：

```bash
node --input-type=module -e '
import fs from "node:fs";
import { validateTideTopology } from "./server/tide-topology.js";
import { effectiveMcpTools } from "./lib/pack-manifest.js";
const root = process.env.FP_PACKS_ROOT || "../fleet-packs";
const roles = JSON.parse(fs.readFileSync(root + "/tide/tide-coding-roles/manifest.json", "utf8"));
const fleet = JSON.parse(fs.readFileSync(root + "/tide/tide-coding-fleet/manifest.json", "utf8"));
const clone = (x) => JSON.parse(JSON.stringify(x));
const a = clone(roles); const p = a.agents.find((x) => x.id === "tide-proposer");
p.resources.mcpServers = p.resources.mcpServers.filter((s) => s !== "blueprint-author");
console.log(validateTideTopology({ rolesManifest: a, fleetManifest: fleet }).ok, effectiveMcpTools(a, p));
const b = clone(roles); const r = b.agents.find((x) => x.id === "tide-reviewer");
r.resources.mcpServers.push("blueprint-author");
console.log(validateTideTopology({ rolesManifest: b, fleetManifest: fleet }).ok, effectiveMcpTools(b, r));
'
```

## 改动

1. `server/tide-topology.js`（逐岗校验，`mcpTools` 循环之后、duty-face floor 之前）：
   - `mcpTools` 声明了某 server，但角色 `resources.mcpServers`（数组存在时）未保留它
     → `TIDE_ROLE_MCP_TOOLS_REQUIRED`，文本点名 role + server（「would never be delivered」）；
   - 角色 `mcpServers` 保留了某 server，但 `mcpTools` 没有该键（没有收窄）
     → `TIDE_ROLE_MCP_TOOLS_WIDEN`（「pack allowlist would apply unfiltered」）；
   - 保留了 pack 未声明的 server → `TIDE_ROLE_MCP_UNKNOWN`。
   - 清单数组缺席（= 沿用整包）不判，保持既有语义。
2. `server/tide-topology.test.js`：新增
   `red: the role's server list and mcpTools must name the same servers — either one-sided edit is booked`
   （两个单边形状 + 两侧 `effectiveMcpTools` 物化结果同断言）。
3. `specs/blueprint-authoring-skills/spec.md`：R2 正文补「清单与 `mcpTools` 键集合 MUST 同面」；
   新增 Scenario「server 清单与 mcpTools 同面，两个单边各自判红」。
4. `notes/probe-scenarios.mjs`：新增 R2S3（两形状 + 两侧物化面），探针 6 → 7 场景。
5. `design.md`：D8（新增）+ Non-Goals 事实更正（原「不改产品代码」已不成立）。
6. `proposal.md`：What Changes / Impact 的「不改运行代码 / 产品代码不动」按事实更正。

## 红绿对照（真跑）

```bash
# 绿
node --test --test-name-pattern="server list and mcpTools" server/tide-topology.test.js
#   tests 1 / pass 1 / fail 0

# 红对照：cp 备份后把新分支 if (keptServers) { 改 if (false) {
#   pass 0 / fail 1，assert.equal(droppedRes.ok, false) → actual true / expected false
#   （server/tide-topology.test.js:232）
# cp 还原 + cmp 一致后回 pass 1
```

活 pack 不变：`validateTideTopology({rolesManifest: 活 pack, fleetManifest})` → `ok = true`，
`errors` 为空。

## 复跑（本轮真实输出）

| command | output |
|---|---|
| `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid`，`RC=0` |
| `node --test --test-name-pattern="proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned\|server list and mcpTools" server/tide-topology.test.js` | `tests 6 / pass 6 / fail 0` |
| `node --test server/tide-topology.test.js` | `tests 30 / pass 29 / fail 1`（唯一红 = `cli verbs: today's pack declares none`，`merge-steward-lane` 的 pending 判据，非本簇） |
| `FP_PACKS_ROOT=/tmp/definitely-no-packs node --test server/tide-topology.test.js` | `tests 30 / pass 7 / fail 16 / skipped 7`（上轮 29/7/16/6 → 只多一条 skip，红数不增） |
| `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |
| `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=7 pass=7 fail=0`，`RC=0` |

## 边界与未做

- 未提交（本轮规则，由 Tide 门结算白名单文件）；未合并 main；未跑全量。
- `server/tide-topology.js` 的改动是**补判官**，不是新增能力：活 pack 输出不变。
- 3.2 端到端真机演练仍 **BLOCKED(needs-environment)**（需活舰队运行时），未勾、未伪造。
- 3.3 归档归主理人。
- 残余 R1（`cli verbs: today's pack declares none`）仍属 `merge-steward-lane` 的过期 pending 判据，
  本簇不翻；见 tasks.md 残余 R1。
