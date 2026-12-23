# 实施记录 · 第四十八轮（2026-12-22）

- 基线：`8b64ebdc03`（分支 `drive/blueprint-authoring-skills`）
- 活 pack：`fleet-packs` HEAD `65fae67`，roles manifest sha256 `e57562dab337`
- 未提交：本轮按派单规则不 commit，由 Tide 门结算白名单文件

## 改了什么

**2.25 — 把「需 registry 新注册的搜索 API」从一句契约变成真判据（并修掉上一轮留下的死代码）**

`tide-proposer-recon`「工具面不超范围」的第二句写了「需 registry 新注册的搜索 API（Tavily/Brave 等）」，但本仓此前**零判官**。工作树里已有一版半成品：`bookSearch` 函数体第一行是 `return;`，整段搜索禁令恒空转，新加的套件用例 `registry-search` 因而恒红（改前实测 `tests 1 / pass 0 / fail 1`，`AssertionError` 只看到 `TIDE_ROLE_MCP_TOOLS_REQUIRED`）。

处置：

- `server/tide-topology.js`：`bookSearch` 去掉空转 `return`，改为「无族则跳过」；搜索禁令按 **五个可命中的面** 判——注入的 duty face、pack 声明的 server 名、pack 声明的叶名、`effectiveMcpTools` 物化面的 server 名、物化面的叶名。命中即 `TIDE_ROLE_MCP_TOOLS_FORBIDDEN`，错误文本点名是哪一个面。
  - 族表 `tavily|brave|serper|serpapi|perplexity|exa`；server 与叶名先小写去非字母数字再匹配，所以 `brave-search` / `brave_search` 同族。
  - `exa` 太短，不做前缀（`example` 会中），规矩是「裸 `exa` 或 `exa` 后紧跟族关键词」（归一化后 `^(exa|exa(search|api|mcp).*)$`，故 `examcp` / `exasearchmcp` 命中、`example` 不中）。
  - **内置 `toolFace` allow 面被实测排除**：`TOOL_FACE_RULES` 是闭集（`Edit(...)` / `Bash(git ...)` / 工具级 `Edit` 等），任何搜索族名字都不可能出现；把那一面写进判官只会是一条永远不触发的分支（`criterion-must-fire-on-real-data`）。删除后逐个变异证明其余五面各自可达（见下）。
  - **平台自带的 `websearch` server 及其 `web_search` / `web_read` 叶不在族内**——禁令的对象是「需新注册」，不是「搜索」本身。这条有反例断言：四账都放宽成 `websearch` 时搜索禁令必须保持沉默。
- `server/tide-topology.test.js`：`red: the proposer's face carries no registry-search API, even when the pack, the allowlist and the table agree` 覆盖：探测器正负形状、table-only、四账一致（叶名故意取中性的 `web_search`，只有 server 族能抓）、**四个「单面形状」**（声明 server / 声明叶 / 物化 server / 物化叶；每个形状不仅断言自己的 label，还断言「其它面都沉默」——`assertOnly` 排除一条过宽分支同时满足所有形状）、自带 `websearch` 反例、活 pack 绿半边。
- `openspec/changes/blueprint-authoring-skills/specs/tide-proposer-recon/spec.md`：`工具面不超范围` 的 THEN 补上可执行口径（族名、四个声明/物化面、`websearch` 例外）；并在**同一 Requirement** 下新增 Scenario「搜索族四账一致判红且四面各自可达」——不另立 Requirement，避免与 `tide-proposer-recon` 正文形成第二真源（第一版草稿曾另立 R4，已回退）。
- `openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs`：新增 `RECON1b` 块按 Scenario 口径复证（table-only、四账一致、四个单面形状、自带 websearch 反例、活 pack 绿半边），并登记进 `COVERS`；`RECON1` 本身保持浏览器面原样（去重）。

## 改前 / 改后（真实输出）

| 判据 | 改前 | 改后 |
|---|---|---|
| `--test-name-pattern="registry-search"` | `tests 1 / pass 0 / fail 1`（`bookSearch` 首行 `return`，只看到 REQUIRED） | `tests 1 / pass 1 / fail 0` |
| `node --test server/tide-topology.test.js` | `tests 34 / pass 33 / fail 1`（半成品 `return;` 时实测；用 `/tmp/tide-topology.round6.js` 还原后同红） | `tests 34 / pass 34 / fail 0` |
| 探针 | `scenarios=12 pass=12 fail=0`（无搜索判据） | `scenarios=13 pass=13 fail=0`，`10/10 + 3/3 covered`，`coverage=OK`（新增 RECON1b） |
| 活 pack | `ok=true errors=[]` | `ok=true errors=[]`（不变） |
| strict | valid | valid（`RC=0`） |
| 车道闸 | `8/8` | `8/8` |
| 无 pack 形状 | — | `tests 34 / pass 7 / fail 16 / skipped 11`（新用例带 `PACK_SKIP`，只多一条 skip，红数不增） |

## 红绿对照

- 变异：把 `bookSearch` 的 `if (!family) return;` 改回 `return;`
  - `--test-name-pattern="registry-search"` → `tests 1 / pass 0 / fail 1`（`AssertionError`：table-only 形状只报 REQUIRED）
  - `cp` 还原后 `cmp` identical（`RESTORED_IDENTICAL`），同命令回 `pass 1`
- 第二变异：把 `if (!family) return;` 改 `if (false) return;`（让所有未命中族的名字也进账）
  - 同命令 → `pass 0 / fail 1`，自带 `websearch` 反例立刻抓到 27 条误判（`(null)` 族），证明「反例不是空转」
  - 还原后 `cmp` identical
- 隔离修正：首版「声明叶 / 物化叶」两个形状把 `tavily_search` 也加进了 duty face，被 `assertOnly` 当场抓住（实际多出一条 `duty face tool`）；改为不动 duty face 后，四个形状各自只剩自己的 label。
- 第三组变异（逐面删除，各跑一次聚焦命令 + 探针）：删 duty face / 声明 server / 声明叶 / 物化 server / 物化叶，套件各得 `fail 1`，探针各得 `FAIL RECON1b` / `scenarios=13 pass=12 fail=1` / `RC=1`；每次从 `/tmp/tide-topology.final3.js` 还原后 `cmp` identical。**这一组同时给出「toolFace 面无判据」的证据**：删掉 toolFace 分支后套件仍 34/34 绿，说明那份代码此前从未影响任何判定，故已在生产代码中移除（探针仍逐面扫描作未来守卫）。

## 诚实边界

- **3.2 仍 BLOCKED(needs-environment)**：五步真机链要活舰队运行时（`fleet_draft` / `fleet_turns_read` / `propose_action` + owner 批准面），本机 8GB、无在跑会话；未勾、未伪造证据。3.3 归档归主理人。
- **CI 槽位 unknown**：本分支无公开 CI run；本机绿不作 CI 证据。
- **族表是闭集**：新搜索厂商（如 `tavily` 之外的后来者）要显式加进 `TIDE_PROPOSER_SEARCH_FAMILIES` 才有判据；这是刻意的——宁可报缺口，也不按「像搜索」猜。
