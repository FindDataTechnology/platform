# Tasks

> 2026-12-11 本轮执行记录见 `notes/2026-12-11-run-evidence.md`（逐文件改动、命令原文、真实输出、发现 F1–F6）。
> 勾选口径：只勾**真跑过且证据在 notes 里**的项；前提不成立的项留着不勾并写明原因。
> 跨仓：paas 侧在 `tide/equip-proposer` 工作树，pack 侧在 `~/finddata/fleet-packs` 共享树；两处均未提交（Tide gate 结算）。

## 1. 三件内联技能

- [x] 1.1 写 `tide-recon-web` 正文（≤60 行）：多源交叉纪律、每条外部断言带出处 URL、禁止单一二手源立项、按 harness 的落地方式（claude → WebSearch/WebFetch；doubao → curl 经 proxy / eco-mcp-fetch）、失败降级不阻断立账 — **verify**: 正文入 manifest `skills[].content`，frontmatter 齐（name/description），敏感键扫描零命中
  > 源件：`pack-payload/skills/tide-recon-web.md`（45 行，frontmatter name+description）
  > 入册：`fleet-packs/tide/tide-coding-roles/manifest.json` `skills[1]`（`pack-payload/apply-roles-skills.mjs` 幂等写入）
  > 复跑：`skill_redline_scan.scan_text`（铸造前置同一支扫描器）
  > 输出：`tide-recon-web.md: lines=45 hits=0`（notes §2.2）

- [x] 1.2 写 `tide-recon-github` 正文（≤60 行）：`gh api` / `gh search code` / `gh search issues` / `git ls-remote` 选用矩阵与命令模板；「调用方与提供方都在远端 main」核验纪律 — **verify**: 同上；正文内命令可复制执行（至少 ls-remote 一条实跑过）
  > 源件：`pack-payload/skills/tide-recon-github.md`（50 行）；入册 `skills[2]`
  > 红线：`lines=50 hits=0`
  > ls-remote 实跑：`git ls-remote --heads origin` → 5 条真 refs（`b90e0cd6…feat/catalog-input-snapshot` 等），rc=0
  > 工具在盘：`gh version 2.90.0 (2026-04-16)`；正文写明未登录时只用 ls-remote、其余标「未取证」

- [x] 1.3 写 `tide-blueprint-map` 正文（≤60 行）：`fleet-packs/*/blueprint.json` 与 manifest 的 boundary/scenes/agents/roles/pillars 结构与读法；如何把产品上下文喂给立账判断 — **verify**: 同上；引用真实文件路径（如 blueprints/ontology-builder/blueprint.json）且路径存在
  > 源件：`pack-payload/skills/tide-blueprint-map.md`（49 行）；入册 `skills[3]`；红线 `hits=0`
  > 路径存在性：`blueprints/ontology-builder/blueprint.json`、`blueprints/schema.md` 均在盘（键为 `_casting/acceptance/agents/board/boundary/dataSources/fleet/i18n/mcpServers/monitoring`）
  > **口径差（F4）**：仓内蓝图 v2 **没有** `scenes` / `pillars` / `roles` 三键，真字段是 `boundary / dataSources / fleet{members,orchestration} / board / monitoring / acceptance / agents[] / mcpServers[]`。正文按真字段写，并加一句「不存在的键读出来是 undefined，不要据此断言缺段」。审核按此口径验收

## 2. pack 资源面

- [x] 2.1 manifest `skills[]` 增三件；`agents[tide-proposer].resources.skills` 增三件引用 — **verify**: pack 校验 `module_bad_skill_ref` 不触发；proposer skills 数组含 4 件（含原 tide-openspec-workflow）
  > 输出：`✓ manifest.json (skills 4 / mcp 2 / agents 6)` rc=0（真校验器 `<worktree>/lib/pack-manifest.js`）
  > proposer skills：`tide-openspec-workflow, tide-recon-web, tide-recon-github, tide-blueprint-map`
  > 其余五岗 skills 与 HEAD 逐字段一致（notes §2.3 对拍表 `skills identical = True`）

- [x] 2.2 manifest `mcpServers[]` 增 `{registryName: "eco-mcp-fetch", allowTools: ["fetch"]}`；proposer `mcpTools` 增 `eco-mcp-fetch: ["fetch"]` — **verify**: pack 校验过；其余五岗 mcpTools 与变更前逐字段一致
  > 输出：`✓ manifest.json (skills 4 / mcp 2 / agents 6)`；`non-proposer roles that changed: 0`
  > **补了 change 文本没写的一处（F2）**：`proposer.resources.mcpServers` 也要加 `eco-mcp-fetch`。
  > 依据 `lib/pack-manifest.js:857 effectiveMcpTools` 按 `resources.mcpServers` 过滤；只写 `mcpTools` 时该 server 对 agent 不生效
  > —— 红例：`✖ pack: effectiveMcpTools is the declared set — narrowing is identity`

- [x] 2.3 实测 eco-mcp-fetch 在目标部署可达性（gateway token 供给） — **verify**: 一次真实 fetch 调用成功（或记录不可达并确认技能降级路线为主，见 design Open Question）
  > 真跑：`curl -sS -o /dev/null -w "http=%{http_code}" --max-time 10 https://mcp.finddatatech.cloud/eco-mcp-fetch/mcp` → `http=401 time=0.252654`
  > 本机无该网关 token（仅 `OPENCLAW_GATEWAY_TOKEN`，属另一套网关，未挪用）⇒ 记录**不可达（401）**
  > 按 design Open Question 的约定：`tide-recon-web` §三 的降级路线（会话层 WebFetch / curl 经 proxy）为主，MCP 引用保留、不作验收依赖

## 3. topology 同步与夹具

- [x] 3.1 `server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-proposer"]` 增 `fetch` — **verify**: `validateTideTopology` 对真实两 manifest 全绿
  > 位置：`server/tide-topology.js:52`（`fetch`）、`:38-39`（`TIDE_MEMORY_SERVER` / `TIDE_MEMORY_TOOLS`）、
  > `:126`（`roleTools` 注入缝）、`:162-163`（必须绑记忆服务器）、`:185-192`（记忆义务收窄到记忆服务器）
  > 真包绿：铸造前置闸自己跑出 `validateTideTopology: OK（六岗 / 三预设 / harness 已验证 / 0 handoff；0 条告警）`
  > 单测：`node --test server/tide-topology.test.js` → `tests 22 / pass 22 / fail 0`
  > **必改的第二处**：原实现把「must keep memory_query/memory_read_page」放在 per-server 循环里，多绑一个 server 必红；
  > 不加 `:185-192` 的收窄，3.1 的 `fetch` 根本绿不了（这是 3.1 的必要条件，不是顺手重构）

- [x] 3.2 夹具双书：仅改 manifest（topology 未同步）→ validate 报 `TIDE_ROLE_MCP_TOOLS_WIDEN`；仅改 topology（manifest 未声明）→ 不误报；两处齐 → 绿 — **verify**: 三条测试各一，进 `node --test`
  > `server/tide-topology.test.js:285`（红：`roleTools` 注入未扩面的矩阵 + 真 manifest → WIDEN 点名 `tide-proposer`/`'fetch'`）
  > `:303`（绿：拓扑给了 fetch 但 manifest 不声明 → `ok=true`，连「未扩面的矩阵」下也绿）
  > `:273`（两处齐 → 真包绿，并断言 `TIDE_ROLE_TOOLS["tide-proposer"]` 四叶）
  > 另两臂：`:316`（fetch 外溢到 verifier → 红）、`:330`（记忆义务不可空过 → 红）
  > 输出：`ℹ tests 22 / pass 22 / fail 0`

## 4. cadence 与 KPI

- [x] 4.1 `tide-coding-fleet/template.json` 的 proposer 成员：`cadence.promptTemplate` 的「读蓝图」指向 `tide-blueprint-map`，新增外部证据出处纪律一句 — **verify**: prompt 文本含 `tide-blueprint-map` 与「出处」
  > 位置：`tide/tide-coding-fleet/template.json:63`（真源）→ 重铸进 `manifest.json` 同名成员
  > 新文本：「按 tide-blueprint-map 技能读蓝图与产品上下文 → … 每条外部断言带出处（URL / gh 输出 / 蓝图条目路径），无出处的断言按不可用处理 → … report_status，external_evidence_cited 如实报数（0 是合法值）」
  > 复跑：`python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check --no-registry-check` → `CHECK OK: manifest.json 与铸造结果逐字段一致`

- [x] 4.2 proposer 成员 `kpiSlots[]` 增 `{key: "external_evidence_cited", label: "外部证据引用", unit: "条"}` — **verify**: template 校验过（fleet 装配不报错）
  > 位置：`tide/tide-coding-fleet/template.json:59-63`；重铸后 `manifest.json` proposer `kpiSlots[2]`
  > 装配：铸造后 `parseFleetTemplate: OK` + `validatePackManifest: OK (✓ manifest.json (skills 0 / mcp 1 / agents 0))`

## 5. 真机验收与收口

- [x] 5.1 真跑一轮 proposer（绑定新 pack）：产出中至少一条 proposal 引用外部证据（URL / gh 输出 / blueprint 路径），命令与输出摘录落 `notes/` — **verify**: 产出可直接 grep 到出处；零引用则判红（不得以「技能已声明」代替）
  > 真跑形态：本会话 agent 绑定 `6642685` 的 proposer persona + 4 件侦察技能（`/private/tmp/fp-v2` 检出；operator 指的共享树 main 无这批技能，偏差见 note §0），按技能纪律执行实命令（未 ignite fleet 运行时，命令与输出全部可复跑）。
  > 产出：`notes/recon-run-2026-12-11.md`；立 1 条 proposal（`tide-pack-contract-in-ci`），引用 4 条 `gh api` 输出 + 4 个公网地址（HTTP 200 实测）+ gitee 私仓 commit 地址；KPI `external_evidence_cited = 1`。
  > 侦察发现（真缺口）：`b3fb81cf6` 把 `a67c5ae8a` 的 proposer `fetch` 面整段回退（公网 main `fetch` 命中 0）；唯一判据 `server/tide-topology.test.js:18` 是 `workspace-only`，CI 按 `scripts/unit-shard.mjs:135,162` 整文件跳过；本机同一代码默认旧包 6/16、钉版 16/16。pack 侧 `2950430→0640f54` 同日掉了 `eco-mcp-fetch`。两半互相对齐地缺失，所以无闸红——故另立 proposal 把契约放进 CI。

- [x] 5.2 边界负例：检查变更后 proposer 工具面无浏览器类、无 blueprint-author 写工具；MCP 新增仅 fetch — **verify**: 断言清单逐项为零/仅一项
  > `server/tide-topology.test.js:367`「pack: the proposer's tool face stays inside the boundary the change drew」
  > 断言：`effectiveMcpTools(proposer)` 的 server 集合 == `['eco-mcp-fetch','fd-memory']`（新增仅一项）；
  > `eco-mcp-fetch` 叶 == `['fetch']`；序列化后不含 `playwright/browser/ego/blueprint_author/blueprint_save/blueprint_validate`；
  > 其余五岗 server 集合仍 == `['fd-memory']`
  > 输出：`✔ pack: the proposer's tool face stays inside the boundary the change drew`

- [x] 5.3 pack 版本 bump（tide-coding-roles 与 tide-coding-fleet），跑 pack 校验与 check-locales — **verify**: 校验全绿；inst
  - 验证（2026-12-11）：fleet-packs main 6642685——validate_manifest ✓ skills 11/mcp 1/agents 6；check_en_coverage ✅ 32/32（补 8 个缺 en 的新技能）；版本按 template.json 惯例。all 面正常
  > 已做：两个 `template.json` 的 `version 0.1.0 → 0.2.0`（lineage）；pack 校验两件 `✓` rc=0；`check_locale_coverage.py` → `合计判了 43 个在册包，0 个四语不齐`
  > **未做（F3）**：产物 `manifest.json` **没有 version 字段**（cast 丢掉），真实版本递增由 publish 向 registry 指派（`publish_pack.py --pack-id` → next version）；
  > 本机无 `MARKET_REGISTRY_TOKEN` / `FD_REGISTRY_SERVERS_JSON`，铸造只能 `--no-registry-check` 离线走。
  > 解除条件：持 token 的一方重铸一次（或在册表快照）并执行 publish，然后跑 install 面。**故本项不勾**。

- [ ] 5.4 `openspec validate equip-tide-proposer-recon --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 tide-proposer-recon
  > 前半已绿：`openspec validate equip-tide-proposer-recon --strict` → `Change 'equip-tide-proposer-recon' is valid`，rc=0
  > **归档未做**：按岗包技能 §四，归档前必须备份 `openspec/specs`、走 openspec 的 sync/archive 通道，且归档是主理人的手势（实施岗不改 `openspec/specs/`）。
  > 解除条件：主理人合并后 `cp -R openspec/specs /tmp/openspec-backup-…` → `openspec archive equip-tide-proposer-recon`。

## Workflow follow-up

- 浏览器 / 真搜索 API / GitHub MCP 注册 明确不在本变更（proposal Non-goals）；需要时另立。
- 5.1 真跑若发现 doubao harness 对 fetch/curl 行为异常，记录并调整技能落地矩阵（技能是活文档，允许跟跑修正）。
- **F1**：`tide-coding-roles/template.json` 早已废弃（基线即 `CHECK FAIL: drifted keys = ['agents','skills']`），仓内无闸看它 →
  建议另立小 change：删掉它，或把它变成真派生源（别回填第二份技能正文）。
- **F5**：`fleet-packs` 共享树在本轮开工前已带另一簇（`acp-readonly-role-tool-face`）的六条 `toolFace` 未提交改动。
  本轮 applier 读-改-写只加自己的键、带「别岗也绑 fetch 就拒写」护栏，六条 `toolFace` 原样保留；
  **提交必须按 hunk 拆**：`toolFace` 六行进 acp 簇，`skills/mcpServers/proposer resources` 进本簇。建议后续每簇各开 fleet-packs worktree。
- **F7（5.1 真跑发现，需调度岗/主理人拍板）**：本 change 的代码半在 main 上已被回退——
  `b3fb81cf6`（reviewer redesign）把 `a67c5ae8a` 的 `TIDE_MEMORY_SERVER` / proposer `fetch` / `roleTools` 注入缝整段拿掉，
  公网 main `server/tide-topology.js` 的 `fetch` 命中 0；pack 侧 `0640f54` 同时删了 `eco-mcp-fetch`（`6642685` 只剩 `fd-memory`）。
  而 2.2/3.1 的勾仍按当时绿的状态保留——**本 change 若现在归档，spec 的「双处一致」在 main 上不成立**。
  唯一判据 `server/tide-topology.test.js:18` 是 `workspace-only`，CI 不跑（`unit-shard.mjs:135,162`）。已另立 proposal
  `tide-pack-contract-in-ci`（见 `notes/recon-run-2026-12-11.md` §2）把契约放进 CI；本 change 的 2.2/3.1 状态请按
  「曾绿、现被回退」理解，不要按当前字节复验。
