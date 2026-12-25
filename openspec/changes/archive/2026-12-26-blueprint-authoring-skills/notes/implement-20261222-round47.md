# 实施记录 · 第四十七轮（2026-12-22）

- 基线：`12a2c4ae29`（分支 `drive/blueprint-authoring-skills`）
- 活 pack：`fleet-packs` HEAD `65fae67`，roles manifest sha256 `e57562dab337`
- 未提交：本轮按派单规则不 commit，由 Tide 门结算白名单文件

## 改了什么

**2.24 — 把 `TIDE_BLUEPRINT_SERVER` 从「只导出」变成真判据**

`TIDE_BLUEPRINT_SERVER` 自第四十六轮起导出，注释写明不变量：

> The blueprint read face rides ONE server. A leaf moved onto another server
> still materializes (the moved server's allowlist can be widened to match),
> and `fd-memory/blueprint_drafts_list` is a tool that server does not serve —
> a promised, dead channel that the declaration checks read green.

但 `validateTideTopology` 从未读它。实测两个真实 pack 副本（改前）：

| 形状 | validator | 运行时物化 |
|---|---|---|
| 叶移到 `fd-memory`（同宽 allowlist） | `ok=true errors=[]` | `effectiveMcpTools["fd-memory"] = [..., "blueprint_drafts_list"]` |
| 两个 server 各声明一份 | `ok=true errors=[]` | 两个 server 都下发该叶 |

`server/blueprint-author-mcp.js` 的 `ListTools` 只有 `blueprint_drafts_list` / `blueprint_validate` / `blueprint_save`；
`fd-memory` 不提供该叶 ⇒ 这是一条运行期必死的通道，且 R2「蓝图读面只骑 `blueprint-author`」此前无判官。

处置：

- `server/tide-topology.js`：逐叶校验里加 `TIDE_ROLE_MCP_TOOLS_WRONG_SERVER`（`blueprint_*` 叶出现在非 `TIDE_BLUEPRINT_SERVER` 的 server 上），对全部角色生效。
- `server/tide-topology.test.js`：新增 `red: a blueprint leaf on any server but blueprint-author is a dead channel` — 移动 + 重复两半，各自先断言运行时真下发、再断言判红；活 pack 绿半边防空转。
- spec R2 补 Scenario「蓝图叶挂错 server 判红（含重复声明）」。
- 探针加 `R2S5`，并纳入 `COVERS` 覆盖闸。

## 改前 / 改后（真实输出）

| 判据 | 改前 | 改后 |
|---|---|---|
| 新用例（移动 + 重复） | validator 两形状 `ok=true`（用例不存在） | `tests 1 / pass 1 / fail 0` |
| `node --test server/tide-topology.test.js` | `tests 32 / pass 32 / fail 0` | `tests 33 / pass 33 / fail 0` |
| 探针 | `scenarios=11 pass=11 fail=0`（9/9 + 2/2） | `scenarios=12 pass=12 fail=0`（10/10 + 2/2） |
| 活 pack | `ok=true errors=[]` | `ok=true errors=[]`（不变） |
| strict | valid | valid（`RC=0`） |
| 车道闸 | `8/8` | `8/8` |

## 红绿对照

- 变异：`if (tool.startsWith("blueprint_") && server !== TIDE_BLUEPRINT_SERVER)` → `if (false)`
  - 聚焦 `--test-name-pattern="blueprint leaf on any server"` → `tests 1 / pass 0 / fail 1`
  - `AssertionError: a blueprint leaf on fd-memory must not pass`（`server/tide-topology.test.js:354`）
  - `cp` 还原后 `cmp` identical（`RESTORED_IDENTICAL`），同命令回 `pass 1`

## 诚实边界

- **3.2 仍 BLOCKED(needs-environment)**：五步真机链要活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面），本机 8GB、无在跑会话；未勾、未伪造证据。3.3 归档归主理人。
- **CI 槽位 unknown**：本分支无公开 CI run；本机绿不作 CI 证据。
- **新判据的覆盖范围**：只覆盖「声明叶所在 server」。不覆盖「server 自己是否真的实现该叶」（那只能由 MCP 注册处/真端点判，属验证岗）。
