# 客户端支持矩阵

13 家编辑器/CLI 客户端在 FACET（facet）上的能力一览。**每一格都来自单一真源**：
`lib/harness-catalog.json`（CLI 写什么 + 真环境验证到哪一档）；`facet/web/src/cliFacts.ts`
与文档矩阵都从它渲染，`scripts/test-facet-docs-facts.mjs` 钉住 CLI 表与它一致。

| 能力 | claude-code | cursor | zcode | codex | gemini-cli | workbuddy | qwen | opencode | qoder | pi | openclaw | hermes | trae |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 技能安装 · 用户级 | ✅ `~/.claude/skills` | ✅ `~/.cursor/skills` | ✅ `~/.zcode/skills` | ✅ `~/.codex/skills` | ✅ `~/.gemini/skills` | ✅ `~/.workbuddy/skills` | ✅ `~/.qwen/skills` | ✅ `~/.config/opencode/skills` | ✅ `~/.qoder/skills` | ✅ `~/.pi/agent/skills` | ✅ `~/.openclaw/skills` | ✅ `~/.hermes/skills` | ✅ `~/.trae/skills` |
| MCP 配置写 · 用户级 | ✅ `~/.claude.json` | ✅ `~/.cursor/mcp.json` | ✅ `~/.zcode/cli/config.json` | ✅ `~/.codex/config.toml` | ✅ `~/.gemini/settings.json` | ✅ `~/.workbuddy/mcp.json` | ✅ `~/.qwen/settings.json` | ✅ `~/.config/opencode/opencode.json` | ✅ `~/.qoder/mcp.json` | ✅ `~/.pi/agent/mcp.json` | ✅ `~/.openclaw/openclaw.json` | ✅ `~/.hermes/config.yaml` | ✅ `~/.trae/trae_config.yaml` |
| MCP 配置写 · 项目级 | ✅ `<dir>/.mcp.json` | ✅ `<dir>/.cursor/mcp.json` | — | — | — | ✅ `<dir>/.workbuddy/mcp.json` | — | — | — | — | — | — | — |
| 插件市场形态 | ✅ | — | — | — | — | ✅ | — | — | — | — | — | — | — |
| LLM 配置写入（sk-） | ✅ | — | — | ◐ | ◐ | — | ◐ | ◐ | ◐ | ✅ | ✅ | ◐ | — |
| 真环境验证（install） | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 验证 blocker | — | — | — | — | — | WorkBuddy GUI 未安装在本机；CodeBuddy CLI 入口被路由边缘 WAF 拒绝（SafeLine 403，直连 `/v1/messages` 200）；codebuddy.ai 会话已登出。装好 GUI 并登录后复验 | — | — | — | — | — | — | — |

图例：✅ full（真回合调用 MCP 工具且双读数一致）/ ◐ config-only（配置已写、未取到端到端回合）/ — 不适用。
`dsh` 是执行侧 harness（无安装面），不在本表。

**连接道这一行不是散文，是能力表的读数。** 唯一权威是
`facet/cli/mcp-auth-capability.js`（`selectLane` 的返回值才是结论）；本行只是 2026-10-31 的一次快照。
矩阵给"当前走哪条"，能力表给"凭什么这么走"——两者不一致时以能力表为准，并修这一行。

## 公开发现面（不分客户端）

上面那张表是「装进某个客户端之后」的能力；这张表是「还没装、怎么被搜到」。
两行都属于 `add-marketplace-projection-fanout`，是分发漏斗的顶（发现 → 免键试用 → 想常驻则去万星）。

| 面 | 状态 | 地址 / 端点 | 判据与出处 |
|---|---|---|---|
| **MCP Registry 公开发现**（官方 `registry.modelcontextprotocol.io`） | **已上架（2026-10-31：11 active，另 3 测试 cell 已撤为 deleted）** | 投影端点 `GET /api/mcp-registry.json`（`{servers:[…]}`）；单条 `GET /api/mcp-registry/<server>.json` | 只投 `visibleTo(entry, null)`（= `groups` 为空）的公开 server，形状 `2025-12-11`，`name` = `io.github.FindDataTechnology/<server>`，`remotes[]` 指向免键端点且**无 `headers` 块**。实现 `facet/mcp-registry-json.js`；发布 `scripts/publish-mcp-registry.mjs` + `.github/workflows/mcp-registry-publish.yml`（GitHub OIDC，唯一能发组织 namespace 的免费路径）。指南：[mcp-registry-publishing.md](mcp-registry-publishing.md)。`version` 固定 `0.0.1` 占位（registry 侧无 server 版本语义） |
| **技能市场可索引**（skills.sh / SkillHub 等爬公开仓） | 形状核验通过 + **解析已实证**（收录仍由平台决定） | `https://github.com/FindDataTechnology/facet-marketplace`（另有 `fd-mcp-registry`、`fd-vertical-packs`） | 标准形状：`SKILL.md`（frontmatter 带 `name`/`description`）+ `.codebuddy-plugin/marketplace.json`；2026-10-31 三仓 221/221 合规核验。主源码仓是 PRIVATE 不可作源。零 facet 侧适配代码。实证：`npx skills add FindDataTechnology/facet-marketplace` 本机落盘 152 技能、frontmatter 完整（`skill-market-registration.md` §3 实证记录）；`npx skills use …@facet-gateway-ops` 全文解析成功。指南：[skill-market-registration.md](skill-market-registration.md) |

「状态」列刻意保守：**形状与代码完成 ≠ 已上架/已收录**。MCP Registry 行已上架（2026-10-31，
发布动作由我们掌控，验证命令见发布指南 §5.4）；技能市场行仍停在「就绪待发布」——
收录时机由对方平台决定，理由见各自指南的「诚实边界」节。

三道含义：**L1** 客户端自己消费静态 `clientId` 跑授权（零凭据落盘）；**L2** CLI 跑授权，
把短命 access token 写进客户端静态 `Authorization` 头（今天覆盖全部六家）；
**L3** `wgk-` 调用键（headless/CI）。之所以六家当前全落 L2：各家 `headerStatic` 都已实证为真，
而 L1 除了 WorkBuddy 已知为 `false`（asar 里 `toAuth$2` 只传 `provider:{name}`），其余五家是
`oauthClientId: null`（**未验**）——未验不选 L1，这是纪律不是保守。

## 口径说明

- **「技能安装」**=facet CLI 把 `SKILL.md` 写进该客户端的技能目录；**项目级**用
  `--project <dir>`。客户端是否主动读取该目录随其版本而异（Cursor 的技能目录支持
  已知随版本变化，可将内容接入 `.cursor/rules/`）——CLI 写入形状是稳定承诺，客户端
  读取面见各指南实证节。
- **「MCP 配置写」**=持 wgk- 键后 `install --write-mcp` 代写该客户端的原生连接配置；
  条目形状逐字节见矩阵单元格。连通性另需该 server 在注册处健康/启用且键所属组可见
  （停用=405、组不可见=401，诚实边界详见各指南）。
- **「模型键写入 · sk-」**=`facet key provision --target <t>` 铸一把归客户自己的万星词元
  `sk-` 键（`POST /auth/login` → `POST /keys`，计入客户余额）并写进该客户端的 LLM 配置。
  ✅=写入后**真跑通一个模型回合**（`claude -p` 回标记）；◐=配置已写、但回合在测试环境未验成
  （codex 本机二进制缺、gemini 测试组无可用上游账号——部署缺口，非代码）；—=该客户端无 LLM
  写入路径（`writeLlmConfig` 只接 claude-code / codex / gemini-cli）。格子与 CLI 的「支持哪家」
  由单测 `test-facet-docs-facts.mjs` 咬合，声称 ✅ 而 CLI 抛「不支持的目标」会让单测红。
- **「更新路径」**=`facet update`（v0.2.2+）：按本地安装记录重取最新版快照，无订阅
  副作用。
- **「MCP 连接道」**取自能力表 `selectLane`：L1 需要实证该客户端消费静态 `clientId`；
  L2 只需实证它认静态 `Authorization` 头；L3 为无浏览器/headless 兜底。换客户端版本时
  `probe-mcp-auth-lanes.mjs static --app <产物目录>` 重跑，版本不符即 `stale`，自动降 L2。
- **真环境实证**三档：✅ 全链（含 wire initialize）/ ◐ 配置面 / —（未实证）。

出处：[claude-code](claude-code.md) · [cursor](cursor.md) · [zcode](zcode.md) ·
[codex](codex.md) · [gemini-cli](gemini-cli.md) · [workbuddy](workbuddy.md) 各指南的「实证记录」节；
CLI 代码事实由冒烟脚本持续咬合。
