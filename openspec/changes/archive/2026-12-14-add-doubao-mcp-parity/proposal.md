---
story: none
story_exempt_reason: "ACP pack MCP 传输平价的机制修复——doubao lane 的岗位包声明了 fd-memory/blueprint-author 却拿不到工具；产品故事由 tide 岗位包蓝图另行承接"
---
# Proposal: add-doubao-mcp-parity

## Why（数据）

- **最忙的 lane 恰好是丢 MCP 的 lane。** 本机 `~/.facet/harness.json` 的
  `priority` 是 `["doubao","claude"]`；台账 333 张带 role 的卡**全部**没有声明
  `harness`（走 `tierHarnessForCard` 的默认档），而 `tide-run-backlog` 对 role 卡
  默认绑定 `tide-coding-roles` 岗位包（`scripts/tide-run-backlog.mjs:2094-2113`）：
  该包六岗全部声明 `fd-memory`，提案岗另加 `blueprint-author`（fleet-packs main
  manifest，见下）。`task.claimed` 里 `backlog-doubao` 出现 191 次。复跑：

  ```bash
  sqlite3 ~/.facet/tide.db \
    "SELECT COUNT(*) FROM task_ledger WHERE json_extract(card,'\$.source.tide.role') IS NOT NULL; \
     SELECT COUNT(*) FROM task_ledger WHERE json_extract(card,'\$.source.tide.role') IS NOT NULL \
       AND json_extract(card,'\$.source.tide.harness') IS NULL; \
     SELECT COUNT(*) FROM task_events WHERE kind='task.claimed' AND detail LIKE '%backlog-doubao%';"
  ```

  真实输出：`333` / `333` / `191`。

- **岗位包确实声明了 MCP。** `fleet-packs` 远端 main
  （`eb22904bd3cccf87daf15df54c5cbc0a18cb2df1`）的
  `tide/tide-coding-roles/manifest.json` 顶层 `mcpServers` 为
  `fd-memory`（5 个 allowTools）+ `blueprint-author`（1 个），proposer 的
  `agents[].resources.mcpServers` 原样引用两者。本机物化副本
  `.facet/pack/tide-coding-roles/tide-proposer/mcp.json:6,16` 同形。

- **提供方在远端 main 明确把 doubao 排除在 HTTP MCP 之外**（双端核验，
  `github` 远端 main=`a6d5df12ba8ab2aeebe4d7b022c112c86806d505`）：

  ```bash
  gh api repos/FindDataTechnology/platform/contents/facet/cli/facet.js?ref=main \
    -q .content | base64 -d | grep -n "ACP_ACCEPTS_HTTP_MCP\|doubao's ACP is stdio-only"
  ```

  真实输出（与本地树同号）：

  ```
  6597:// 2.1.337). doubao's ACP is stdio-only (rejects type:"http", verified 2026-12-10)
  6599:const ACP_ACCEPTS_HTTP_MCP = new Set(["claude", "acp"]);
  6837:      if (ACP_ACCEPTS_HTTP_MCP.has(acpHarness)) {
  ```

  `facet/cli/facet.js:6838-6846` 的 else 分支对 doubao **直接跳过** pack 的
  MCP，只打一行 `该 harness（doubao）不支持 HTTP MCP，跳过 pack 的 2 个 MCP`。
  同机 doubao 版本 `2.39.2`，与 2026-12-10 实测拒绝 http 时同版本。

- **worker 读到的却是"会接入"（真实谎言，不是猜测）。**
  `facet/cli/facet.js:6243` 把这句话写进 pack system prompt：
  `ACP 会话里这些 MCP 会真接入（session/new mcpServers）`。而 `:6594` 的
  `ACP_HONORS_META_SYSTEM_PROMPT` 不含 doubao，`:6600-6602` 会把整段 system prompt
  **前置进 prompt 文本**——doubao worker 明确读到"这些 MCP 会接入"，工具面却没有。
  本回合就是这个形态：卡 `bl-tide-optimization-carrier--1.8` 的 claim 是
  `backlog-doubao`，而我的工具列表里没有 `memory_query` / `memory_write_page` /
  `blueprint_drafts_list`，`.facet/pack/tide-coding-roles/tide-proposer/system-prompt.md:370`
  仍写着它们会接入。

- **banner 还把 ACP 的缺席说成 dsh 的缺席。** `facet/cli/facet.js:6825` 对
  doubao 传 `mcpConnected=false`，`:6365` 于是打印
  `本次本地会话未接入（内建 dsh profile 无 MCP 行）`——实际 harness 是 ACP
  doubao，不是内建 dsh，原因文案误导排查。

- **负向对照（证明不是"所有 harness 都丢"）：** `claude`/`acp` 仍在
  `ACP_ACCEPTS_HTTP_MCP` 内，`facet/cli/acp-pack-context.test.mjs` 的 e2e 已断言
  `--harness acp` 收到一条完整 `{type:"http",name,url,headers}` 行；无 pack 或无
  MCP 声明的卡不受影响。缺口只在 stdio-only harness（doubao）+ 声明 MCP 的 pack
  这一交集触发——恰好是 333 张 role 卡默认所在的 lane。

- **桥已有先例，不是新造轮子。** `facet/cli/facet.js:1491-1513` 对同样
  stdio-only 的 trae 已经用 `npx -y supergateway --streamableHttp <url>
  --oauth2Bearer <key>` 转接；ACP SDK 的 stdio 行形状见
  `node_modules/@agentclientprotocol/sdk/dist/v2/schema/zod.gen.js:2563-2571`
  （`{type:"stdio", name, command:<absolute>, args?, env?}`）。本 change 只是把
  这条既有能力接到 ACP 的 doubao 分支。

## What Changes

1. **新纯函数模块 `facet/cli/acp-mcp-rows.mjs`**：`mcpRowsForHarness({harness,
   rows, bridge, declared})` 只把 `acpPackMcpServers` **已拼装的 http 行**映射为
   目标 harness 可发的行，返回 `{mode, rows, unresolved, reason}`——`http`
   （claude/acp）原样返回；`stdio`（doubao + 桥）改写为
   `{type:"stdio", name, command:<绝对路径>, args:[...]}`；`none`（0 行，声明了但
   全部不可解析时 `reason:"no-endpoints"`）；`unavailable`（桥缺失/非绝对路径/
   未知 harness）。不接收原始 `servers`/`key`，因此不可能长出第二份端点解析
   （现场规格「复用同一拼装、不写第二份」）；零 IO，桥的可用性/路径由调用方注入。
2. **`facet chat` 接线**：`facet/cli/facet.js` 先用 `acpPackMcpServers` 拼一次行，
   再交 `mcpRowsForHarness` 选传输，替换 `ACP_ACCEPTS_HTTP_MCP` 的 if/else；
   doubao 不再静默跳过——桥可用就接 stdio 行，不可用就在 `session/new` 前以
   `ACP_STDIO_MCP_UNAVAILABLE` 失败并给建议；端点不可解析或 key 缺失**不**升级成
   失败（保持 worker 起得来、401 如实暴露）。计划在 banner 与 `session/new` 之前
   一次性算出，两者读同一份。
3. **接线陈述与真实传输一致**：`buildPackSystemPrompt` 与 `printPackBanner` 按
   `mode` 说话——已接入 http / 已接入 stdio 桥 / 未接入及原因（含 `none`），不再把
   ACP 的缺席写成"内建 dsh profile 无 MCP 行"，也不再对 0 行说"会真接入"。
4. **测试**：纯函数 `node --test` 覆盖四类负向对照；`facet chat` e2e 用 fake
   doubao ACP agent 抓 `session/new` 真字节，断言 stdio 行与 prompt/banner 一致；
   既有 `--harness acp` 的 http 行断言保持不回归。

**Out of scope**：不改 doubao 二进制/协议，不做 MCP schema 归一化（doubao 是否
choke `anyOf` 由实施卡的 e2e 暴露后再单独立账），不在本 change 改 harness tiering
（桥不可用时以显式失败代替静默改派；改派是后续独立提案）。

## Impact

- 代码面：`facet/cli/acp-mcp-rows.mjs`（新）、`facet/cli/acp-mcp-rows.test.mjs`
  （新）、`facet/cli/facet.js`（chat 接线、prompt/banner）、
  `facet/cli/acp-pack-context.test.mjs`（扩 e2e）。
- 行为面：doubao lane 的 pack MCP 从"跳过"变为"stdio 桥接入"；桥不可用时从
  "静默开跑"变为"开跑前失败"；claude/acp lane 零变化。packless / 无 MCP 的 pack
  零变化。
- 发布面：tide 默认 `FACET_BIN=facet`（全局安装的 bundle），源码合入后需要
  facet 发布才影响真实派发；验证必须用 `FACET_BIN=<repo>/facet/cli/facet.js`
  或先 `node scripts/build-facet-cli.mjs` 后走 bundle 对拍（`BUNDLE_ENTRY=facet/cli/facet.js`）。
- 安全面：token 只出现在 stdio 子进程 argv（与既有 trae supergateway 同风险面），
  MUST NOT 进 pack manifest、system prompt 或 banner。
- 基线：卡给定 `b4fe21f5df718c47a1363303954468f62589dc37`；首轮 HEAD
  `23c14b9b0936fa73fc92ce84a1f06a754d6b63e3`（均在 `drive/optimization-c`
  祖先链上）。2026-12-13 骨架复核轮：远端 main 已前移到
  `41fd610e0785adb1d6d299d43acabbedd490d608`，三处锚点行号逐字不变（6597/6599/
  6837、1492/1513、6243），fleet-packs main 仍 `eb22904b`；本轮 HEAD
  `1957e530b`（复跑见 `notes/proposal-evidence-2026-12-13.md` §9）。

## 判据

- 本 skeleton 自身：`node scripts/check-optimization-skeletons.mjs
  add-doubao-mcp-parity` rc=0（四件齐 + `npx openspec validate
  add-doubao-mcp-parity --strict` rc=0）。
- 实施验收（后续卡）：`node --test facet/cli/acp-mcp-rows.test.mjs` 与
  `node --test facet/cli/acp-pack-context.test.mjs` 全绿；e2e 必须断言
  `session/new` 的**真字节**（不是内部对象），且含负向对照——http harness 不出现
  stdio 行、缺端点不猜 URL、桥不可用时不静默开跑、key 缺失/全部不可解析时照常
  起会话且陈述如实（不硬失败）。
