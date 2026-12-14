# 提案证据 — add-doubao-mcp-parity（2026-12-13）

> 三纪律：断言即出处、多源交叉、双端在远端 main。本文件所有命令可复跑；
> 远端 sha 是断言的时间锚。

## 0. 时间锚

```bash
git ls-remote github refs/heads/main
# a6d5df12ba8ab2aeebe4d7b022c112c86806d505  refs/heads/main

git -C /Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles ls-remote origin refs/heads/main
# eb22904bd3cccf87daf15df54c5cbc0a18cb2df1
```

本卡基线 `b4fe21f5df718c47a1363303954468f62589dc37`；回合 HEAD
`23c14b9b0936fa73fc92ce84a1f06a754d6b63e3`（均在 `drive/optimization-c`）。

## 1. 提供方：远端 main 明确不支持 doubao 的 http MCP

```bash
gh api repos/FindDataTechnology/platform/contents/facet/cli/facet.js?ref=main \
  -q .content | base64 -d | grep -n "ACP_ACCEPTS_HTTP_MCP\|doubao's ACP is stdio-only"
```

真实输出：

```
6597:// 2.1.337). doubao's ACP is stdio-only (rejects type:"http", verified 2026-12-10)
6599:const ACP_ACCEPTS_HTTP_MCP = new Set(["claude", "acp"]);
6837:      if (ACP_ACCEPTS_HTTP_MCP.has(acpHarness)) {
```

本机 doubao 版本与实测同版：

```bash
~/.local/share/doubao-native/node_modules/.bin/doubao --version
# doubao 2.39.2
```

跳过分支原文（远端 main 同号）：

```
6837:      if (ACP_ACCEPTS_HTTP_MCP.has(acpHarness)) {
6838:        const stored = await loadCredentials();
6839:        packMcp = acpPackMcpServers(capability.mcpServers, stored?.key ?? null);
6840:      } else {
...
6845:        console.log(tmsgT("  · 该 harness（{0}）不支持 HTTP MCP，跳过 pack 的 {1} 个 MCP（persona/技能仍生效）", [acpHarness, capability.mcpServers.length]));
```

## 2. 调用方：pack 真声明了 MCP（fleet-packs 远端 main）

```bash
gh api repos/FindDataTechnology/fleet-packs/contents/tide/tide-coding-roles/manifest.json?ref=main \
  -q .content | base64 -d | python3 -c "import json,sys;m=json.load(sys.stdin);print(m['mcpServers'])"
```

输出（节选）：

```
[{"registryName":"fd-memory","allowTools":["memory_query","memory_read_page","memory_write_page","memory_handoff_begin","memory_handoff_accept"]},
 {"registryName":"blueprint-author","allowTools":["blueprint_drafts_list"]}]
```

proposer 的 `resources.mcpServers` = `["fd-memory","blueprint-author"]`。
本机物化副本（`.facet/` 不在 git 内，`git ls-files .facet | wc -l` = `0`）：
` .facet/pack/tide-coding-roles/tide-proposer/mcp.json:6,16`。

## 3. 真实触发面（台账）

```bash
sqlite3 ~/.facet/tide.db \
 "SELECT COUNT(*) FROM task_ledger WHERE json_extract(card,'\$.source.tide.role') IS NOT NULL; \
  SELECT COUNT(*) FROM task_ledger WHERE json_extract(card,'\$.source.tide.role') IS NOT NULL \
    AND json_extract(card,'\$.source.tide.harness') IS NULL; \
  SELECT COUNT(*) FROM task_events WHERE kind='task.claimed' AND detail LIKE '%backlog-doubao%';"
```

真实输出：`333` / `333` / `191`。

role 卡默认绑定岗位包（`scripts/tide-run-backlog.mjs:2094-2113`），六岗的
`resources.mcpServers` 都含 `fd-memory`，提案岗另加 `blueprint-author`：

```bash
python3 - <<'PY'
import json
m=json.load(open('/Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles/manifest.json'))
for a in m['agents']: print(a['id'], '->', (a.get('resources') or {}).get('mcpServers'))
PY
```

真实输出：

```
tide-dispatch -> ['fd-memory']
tide-proposer -> ['fd-memory', 'blueprint-author']
tide-implementer -> ['fd-memory']
tide-reviewer -> ['fd-memory']
tide-verifier -> ['fd-memory']
tide-steward -> ['fd-memory']
```

本机 harness 偏好：

```bash
cat ~/.facet/harness.json
# "priority": ["doubao","claude"]
```

本卡自己的 claim（`task.claimed`）：

```bash
sqlite3 ~/.facet/tide.db "SELECT task_id,detail FROM task_events \
 WHERE kind='task.claimed' AND task_id='bl-tide-optimization-carrier--1.8';"
# bl-tide-optimization-carrier--1.8|{"agent":"backlog-doubao","role":"tide-proposer",...}
```

## 4. 本回合第一人称实证（最硬的负向对照）

- 我的工具面：没有 `memory_query` / `memory_read_page` / `memory_write_page` /
  `memory_handoff_begin` / `memory_handoff_accept` / `blueprint_drafts_list`。
- 我的 system prompt 第 370 行（`.facet/pack/tide-coding-roles/tide-proposer/system-prompt.md`）：
  `ACP 会话里这些 MCP 会真接入（session/new mcpServers）；若你的会话实际没有某个工具，不要假装调用，也不要伪造结果。`
- 生成这句话的代码：`facet/cli/facet.js:6243`；doubao 不吃
  `_meta.systemPrompt.append`（`:6594`，set 只有 claude/acp），所以这句话被
  `:6601` 前置进 prompt 文本——worker 一定读到它。

## 5. 既有 http 路径未坏（负向对照）

```bash
node --test facet/cli/acp-pack-context.test.mjs
```

该测试的 e2e（`--harness acp`）断言 `session/new` 收到一条完整
`{type:"http",name:"legal",url,headers:[{name:"Authorization",value:"Bearer wgk-testkey"}]}`。
说明缺口只在 stdio-only harness，不是所有 harness。

## 6. 桥的既有先例

- `facet/cli/facet.js:1491-1513`（trae，stdio-only）：
  `npx -y supergateway --streamableHttp <url> --oauth2Bearer <key>`。
- `facet/cli/mcp-schema-proxy.mjs:76`：同一命令的 schema 归一化包装。
- ACP stdio 行形状：
  `node_modules/@agentclientprotocol/sdk/dist/v2/schema/zod.gen.js:2563-2571`
  `{type:"stdio", name, command:<absolute>, args?, env?}`；`command` 是
  `zAbsolutePath`。

## 7. 判据复跑

```bash
node scripts/check-optimization-skeletons.mjs add-doubao-mcp-parity
# ✓ add-doubao-mcp-parity

npx openspec validate add-doubao-mcp-parity --strict
# Change 'add-doubao-mcp-parity' is valid
```

## 8. 未取证（如实记录）

- 尝试用 `/tmp/doubao-stdio-probe.mjs` 直接起 `doubao acp serve`，发
  `initialize` → `session/new`（带一条指向本地 fake stdio MCP 的
  `{type:"stdio"}` 行），想在提案回合就证明 doubao 接受该行。结果：25s 内未收到
  `initialize` 响应（`timeout:true`），fake MCP 的启动日志不存在——**未取证**，
  不能据此断言"真机能接"，只能断言代码/协议面（`ACP_ACCEPTS_HTTP_MCP` 排除
  doubao + SDK 的 stdio 形状 + trae 先例）。真机 e2e 由实施卡 1.2 的验收补：
  `facet chat --harness doubao` 的 fake agent 抓 `session/new` 字节；若接真
  doubao，必须另留 `DOUBAO_ACP_E2E=1` 的实跑记录。
- 该实验未写仓内文件，未改台账；`/tmp` 脚本与 fake server 仅供复现。

## 9. 骨架复核轮重跑（2026-12-13，re-dispatch of 1.8）

远端 main 已从 `a6d5df12` 前移到 `41fd610e0785adb1d6d299d43acabbedd490d608`，
在**新 sha** 上重取提供方字节，锚点行号逐字不变：

```bash
git ls-remote github refs/heads/main
# 41fd610e0785adb1d6d299d43acabbedd490d608  refs/heads/main
gh api "repos/FindDataTechnology/platform/contents/facet/cli/facet.js?ref=main" \
  -q .content | base64 -d | grep -n "ACP_ACCEPTS_HTTP_MCP\|doubao's ACP is stdio-only\|printPackBanner(capability"
# 6340:function printPackBanner(capability, { command, identity = true, ...
# 6597:// 2.1.337). doubao's ACP is stdio-only (rejects type:"http", verified 2026-12-10)
# 6599:const ACP_ACCEPTS_HTTP_MCP = new Set(["claude", "acp"]);
# 6825:  if (capability) printPackBanner(capability, { command: "chat", ..., mcpConnected: acp && ACP_ACCEPTS_HTTP_MCP.has(acpHarness) });
# 6837:      if (ACP_ACCEPTS_HTTP_MCP.has(acpHarness)) {
gh api .../facet.js?ref=main | base64 -d | grep -n supergateway
# 1492 / 1513（与本地树同号）
git ls-remote https://github.com/FindDataTechnology/fleet-packs refs/heads/main
# eb22904bd3cccf87daf15df54c5cbc0a18cb2df1（未变）
git rev-parse --short HEAD   # 1957e530b（复核轮）
```

本轮审计出的骨架缺陷（strict 抓不到，靠人读 delta 与现场规格对拍）：

1. **自相矛盾**：MODIFIED 的「桥不可用 → 失败」把「端点不可解析」也列为失败，
   而同一 delta 的 ADDED 又要求「缺端点被跳过」；且现场规格
   「MCP 不可达如实暴露」要求 worker 起得来——已改为：硬失败只限
   doubao+桥缺失+确有行；端点不可解析 → `mode:"none"` 照常起会话、陈述如实。
2. **违反「复用同一拼装、不写第二份」**：原签名 `{servers,key}` 会让新模块自己
   解析 `resolvedEndpoint`；已改为只吃 `acpPackMcpServers` 的输出行
   `{harness,rows,bridge,declared}`，并加结构性验收
   `test -f facet/cli/acp-mcp-rows.mjs && ! grep -q resolvedEndpoint ...`。
3. **令牌缺失边界未写**：既有测试 `acp-pack-context.test.mjs:30-34` 钉死
   「无 key 仍建行、401 如实暴露」；delta 已补 Scenario「令牌缺失不硬失败」，
   防实施卡把 key=null 当失败。

复跑判据：

```bash
node scripts/check-optimization-skeletons.mjs add-doubao-mcp-parity
# ✓ add-doubao-mcp-parity   (rc=0)
```
