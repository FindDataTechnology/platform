#!/usr/bin/env node
// ── @finddatatechnology/facet — 谦面 CLI (add-facet-platform S3; add-ecosystem-bridge) ──
//
// Installs a published pack's skills from the facet marketplace into editor
// targets (Claude Code, Cursor, ZCode, Codex, Gemini CLI, WorkBuddy). Marketplace fetches
// are the same anonymous public routes the registry uses; a pack reference is
// its id (or any URL/string containing it). The install is a version snapshot
// — no subscription is created, no update push follows (spec: facet-editor-cli).
//
// MCP references are printed with their real connection endpoint and the
// credential requirement. Without a verified caller key on file the CLI writes
// NO MCP configuration into any editor; with one (facet connect), install
// offers to write each target's native MCP config carrying that key.
//
//   npx @finddatatechnology/facet install <packRef> [--target …] [--project <dir>]
//   npx @finddatatechnology/facet connect [--key wgk-…] [--clear] [--show]

import { existsSync, realpathSync, readFileSync, readdirSync } from "node:fs";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import crypto from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
// facet-cli-local-host 3.1: `facet chat` runs the kernel session runtime
// (createSession + turn) in THIS process — the CLI is the host, no platform
// service in the path. Imported from the vendored tree; the published
// dependency is declared in package.json (3.4).
import { createSession } from "../../packages/facet-kernel/src/session.js";
import { createHarnessRegistry } from "../../packages/facet-kernel/src/harness.js";
import { createDshAdapterFactory, materializeDshProfile } from "../../packages/facet-kernel/src/dsh.js";
// facet-kernel-session-runtime 2.2 / 5.1: ACP is a HOST-owned harness adapter.
// The kernel must not import it (no host dependency in the kernel), so the CLI —
// which IS the host in this process — injects the factory. Pure module (node
// builtins only, no side effects): importing it costs nothing until a turn runs,
// and dsh-only machines never spawn it.
import { AcpHarnessAdapter } from "../../agent-runner/harness/acp.js";
// facet chat session continuity lives in a global, workdir-keyed store
// (tide-chat-session-continuity); see the comment above openAcpSession.
import { resolveChatSessionId, persistChatSessionId, chatSessionsStorePath } from "../chat-sessions.js";
import { LANE, LANE_LABEL, findCapability, selectLane } from "./mcp-auth-capability.js";
import { loadBindings, upsertBinding, removeBinding, resolveBinding } from "./key-bindings.mjs";
import { resolveHarness, loadHarnessConfig, saveHarnessConfig, knownHarnessNames, harnessConfigPath, BUILTIN_HARNESS } from "./harness-config.mjs";
// tide-facet-harness-compat-matrix D1: the 13-target matrix is ONE source
// (lib/harness-compat.mjs). `harness matrix`, `doctor --target`, install's
// per-target mitigations and the generated docs all read it — never a second
// copy of "what does qwen read".
import {
  HARNESS_COMPAT,
  HARNESS_COMPAT_TARGETS,
  MODEL_KEY_TARGETS,
  matrixRows,
  renderMatrixText,
  applyJsonMitigations,
  applyInstallMitigations,
  ensureCodexTopLevel,
  evaluateHarnessConfig,
  configuredMcpServers,
  mitigationNotes,
  checkPackCompat,
} from "../../lib/harness-compat.mjs";
import { t, tmsg, tmsgT, setLocale, getLocale } from "./i18n.mjs";
export { setLocale, getLocale };
import { startWireBridge } from "./wire-bridge.mjs";
import { validateListing } from "@finddatatechnology/run-card";
import {
  FACET_MODULE_KINDS,
  moduleEntries,
  moduleFilePath,
  renderModuleEntry,
  upsertModuleBlock,
} from "../../lib/harness-modules.js";
import { moduleTarget, skillRouterCapability } from "../../lib/harness-catalog.js";
// Local execution hygiene (openspec: tide-local-execution-hygiene 3.1/3.2/5.2):
// temp dirs come from withTempDir (finally, not happy-path), probe/serve child
// processes are registered so an interrupted `facet key provision` kills them,
// and every entry sweeps stale residue from earlier crashed runs.
import {
  registerChildProcess,
  registerTempDir,
  sweepStaleQuietly,
  unregisterChildProcess,
  unregisterTempDir,
  withTempDir,
} from "../../lib/temp-registry.mjs";
import * as appliedLedger from "../../lib/applied-ledger.js";
import * as skillRouter from "../../skill-materialize.js";
// Pack capability without the dashboard (pack-headless D8): a role's declared
// skills resolve through the SAME function the serving plane uses
// (roleSkillReport), and the role's MCP narrowing through the SAME
// effectiveMcpTools the deploy gate uses — two surfaces, one definition.
import { roleSkillReport } from "../../lib/agent-serving.js";
import { effectiveMcpTools } from "../../lib/pack-manifest.js";

// Version lives in package.json only — a hardcoded copy shipped 0.1.0 for
// three releases (caught by `npx @finddatatechnology/facet@0.1.2 --version`).
const VERSION = JSON.parse(
  await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "package.json"), "utf8"),
).version;
const DEFAULT_BASE = process.env.FACET_BASE || "https://facet.finddatatech.cloud";
const DEFAULT_REGISTRY = process.env.FACET_REGISTRY || "https://mcp.finddatatech.cloud";
// Keyless MCP lane (add-workbuddy-mcp-lane, 2026-10-30): a pre-registered
// PUBLIC client on our Logto tenant. Server side is fully live and was
// verified end-to-end with a headless PKCE round-trip in the SDK's exact
// semantics: static client_id (no DCR) → authorize → token (aud = the
// gateway origin) → gateway 200 → 160+ tools, zero pasted keys. The tenant's
// custom-JWT script injects roles/email for gateway-audience tokens, and the
// auth-server accepts the gateway's own advertised resource URL as audience
// (fork patch c216f479).
// CLIENT-side caveat, established by reading the shipped app.asar (5.9.3):
// the static oauth.clientId is honored on the connector/marketplace-template
// paths (toConnectorMcpItem/toDependencyItem read descriptor.oauth.clientId),
// but the USER-level mcp.json loader is not there yet — parseMcpServerEntry
// keeps only transport/trust fields and UserMcpProvider's auth mapper passes
// provider:{name} only, so a file entry falls back to DCR (which our Logto
// does not offer). The entry written here matches the client's own connector
// shape, so it is the forward-compatible form; key-based connect remains
// the working path on 5.9.3. App id overridable for non-prod registries.
const DEFAULT_OAUTH_CLIENT_ID = process.env.FACET_OAUTH_CLIENT_ID || "tvmzkpz3ld5kqlmse5se9";
const DEFAULT_OAUTH_SCOPE = "openid gateway:access offline_access";

// ── Command catalog (facet-cli-catalog-contract D3) ────────────────────────
// The single source of truth for help. `facet help` renders the human usage
// from this table, `facet help --json` serializes it as-is, and
// `facet <cmd> --help` selects one entry. The dispatcher at the bottom of this
// file stays the hand-written if-else chain (D3: help refactor only) —
// scripts/test-facet-cli-help.mjs asserts the table's command set equals the
// set the dispatcher accepts, by reading the chain.
const USAGE_PREAMBLE = `facet v${VERSION} — 谦面智能体安装器 / 萬星调用者偏好

用法：`;

// The hand-written long notes that follow the command block (content unchanged
// from the pre-catalog USAGE string; the catalog supplies the command lines).
const GLOBAL_NOTES = `
  <packRef>  智能体 id（市场详情页可见）或含 id 的 URL；--pack 另接受本地
             manifest.json 路径或含 manifest.json 的目录（离线可用）
  --target   安装目标（CC 是别名）：写技能到目标编辑器的技能目录。不给时自动
             发现本机已装的 harness（唯一命中即用，多个列出让你选，零命中回落 claude-code）
  --project  项目级安装：写进 <dir>/<dotdir>/skills/ 而非用户级目录
  --base     谦面地址（默认 ${DEFAULT_BASE}）
  --registry 注册处地址——打印 MCP 端点；connect 用它验活与铸造
  --oauth    workbuddy 免键(OAuth)条目：mcp.json 写 oauth.clientId（静态客户端，与
             客户端连接器模板同形）。服务端侧已端到端实证；5.9.3 客户端的用户文件加载
             器暂不消费该块——今日真连接用贴键（connect + --write-mcp）。暂仅 workbuddy
  --oauth-client 覆盖免键条目的 OAuth client_id（默认 facet-mcp-keyless 应用）

  auth 子命令（免键连接，add-universal-keyless-mcp-auth）：按能力表选道—
  L1 原生 OAuth（写静态 client_id，客户端自己授权，零凭据落盘）/
  L2 代持令牌（CLI 授权后写短 Bearer，兼容所有客户端）/
  L3 调用键。--status 看令牌余期与可续期性；--refresh 静默续期。

  connect 子命令（ecosystem-bridge）：铸取并验活 wgk- 调用键，存本地后
  install 可写各编辑器的 MCP 连接配置。--key 免交互粘贴；缺省打开铸造页
  后从 stdin 读入。--show 看已存状态；--clear 清除。

  provider 子命令（facet-cli-local-host，BYOK 一等）：配你自己的模型凭证
  {baseUrl, apiKey, model}，写 ~/.facet/provider.json（0600，明文不回显）。
  --show 掩码回显；--clear 清除。解析序：命令/env 显式 > provider.json >
  平台词元键（facet key provision 铸的 sk-）> 无——无时明说「未配置 provider」
  并列三条路径，绝不静默落到平台账。env：FACET_PROVIDER_BASE_URL /
  FACET_PROVIDER_API_KEY / FACET_PROVIDER_MODEL。

  chat 子命令（facet-cli-local-host，本地会话宿主）：调内核会话运行层
  （createSession + turn）在本机起一轮——会话状态落 ~/.facet/chat（dsh 家目录
  与工作区；与 provider.json 同级），provider 按上面的解析序注入会话。
  --prompt 单轮；缺省在 TTY 上进 REPL（/exit 结束）。--harness 默认 dsh（内建，
  随包就绪，零外部二进制）；--harness acp 驱动本机的外部 ACP stdio agent
  （claude-code-acp / claude-agent-acp；FACET_ACP_BIN 可指定，凭证用它自己的
  Claude env）。其余外部 harness（claude-code / cursor …）本版不驱动，给出安装
  指引而不是静默失败。注意 --harness 取值域差异：chat 只收 dsh|acp，tide
  dispatch --harness 收具体名（doubao/claude/…）——给 chat 定具体名用
  facet harness set-default <名> 后省略 --harness；解析链 facet harness explain。
  dsh 内建路由走 DeepSeek 的 Anthropic-Messages
  兼容线：base url 需提供 /v1/messages，key 以 x-api-key 发送。
  前置：node 版本需满足随包 dsh 的 engines（当前 >=24.9）。

  prefs 子命令（萬星调用者偏好，调用键即凭证）：
  <agent-slug>   目录页的 agent 标识（如 packs-xxxx-agent）
  --key          sub2api 调用键（sk-…）；缺省读环境变量 FACET_CALLER_KEY
  --wanxing      萬星门面地址（默认 https://wanxing.finddatatech.cloud）
  --set-callback 回合完成回调：URL 与 HMAC 签名密钥（两者同设同清）
  --set-reap     上下文收割窗（分钟）；--clear 显式清除即回落平台默认

  key 子命令（两把键分域，tide-facet-harness-byok）：
  tool|model 两域互斥：tool 域管 wgk-（工具面/MCP，facet connect 铸），
                 model 域管 sk-（模型计费，facet key provision 铸）。每域
                 子命令：set|get|show|list|clear（tool set 收 wgk-…，model
                 set 收 sk-…，跨域报错并给正确组命令）。
  provision    登一次萬星词元账号 → 铸一把属于你自己的 sk- 键，存本地 0600；
               --target 顺带写入该编辑器的 LLM 配置；--key 供无浏览器/CI 粘贴已有键
  status       看本地模型键是否在、归属哪组、是否有效（打一次 /v1/models）
  bare / --show 一次看全两域（credentials.json 分域：tool_keys / model_keys）
  注：系统里只有两把键两个域——wgk- 与 sk- 不能互换（connect 铸 wgk-，
  provider / key model 管 sk-）。

  harness 子命令（分层选 harness）：set-default 设全局默认，set --pack <id>
  [--agent <id>] <名> 设 pack/agent 级，unset 清某层，list 看有效值与来源，
  explain 打印 5 层解析链（即时生效：写入后下一次 facet chat --pack /
  tide dispatch --pack 即用新值，无需重装 pack）。序：--harness > agent >
  pack > 全局默认 > 内建 dsh。

  init 子命令（facet-init-pack-factory 1.x）：扫目标仓的「远端 main」——先
  fetch 再 rev-parse origin/main，缺口判定基于远端，不信本地工作树（本地
  落后会造出假缺口）。打印基线 commit / 该基线的跟踪文件数 / 发现的 openspec
  根（每个根的 changes·archive·specs 计数），然后 exit 0。
  2.x 起草：加 --factory tide|default --goal "…" --out <dir>，起构造师/提案岗
  会话产蓝图草稿（v2 方言）+ 一批 change 草案（proposal/specs/tasks）。产物先过
  openspec validate --strict 与既有蓝图校验链（parseFleetTemplate →
  validatePackManifest → 工具面），未过一律不落盘（未过不交付）。
  只写草稿：不批准/铸造/上架/实例化——落地走 fleet-blueprint-studio 六段。
  --repo 目标仓（缺省当前目录）、--goal 缺口方向、--out 草稿目录、
  --factory 起草工厂档、--force 覆盖 --out 里同名的旧草稿。
  给了 --factory 而构造师 pack 未装 → 明确报错，不静默降级成「只扫不草」。

目标布局（技能同为 <dotdir>/skills/<skill>/SKILL.md）：
  claude-code ~/.claude/skills/…   cursor  ~/.cursor/skills/…
  zcode       ~/.zcode/skills/…    codex   ~/.codex/skills/…
  gemini-cli  ~/.gemini/skills/…   workbuddy  ~/.workbuddy/skills/…
  （项目级均为 <dir>/<dotdir>/skills/…；workbuddy 的 MCP 配置同为 .workbuddy 下：
    用户级 ~/.workbuddy/mcp.json、项目级 <dir>/.workbuddy/mcp.json）

  update 子命令（F2.3）：按 ~/.facet/installed.json 的记录重取各包最新版——已最新
  即 no-op，升级打印 v旧 → v新；零订阅副作用（快照模型）。来源市场随记录走：
  装自哪个谦面就从哪个谦面更新（--base 可覆盖；老记录无 base 才回落官方并明说）。

  list / search 子命令（fix-supply-machine-faces 5.x）：不知道 id 时先看目录。
  读的是 install 用的同一个 /api/packs，打印的 id 可直接喂给 install。
  --line 按产品线过滤（lex / wire …），--limit 最多 100，--json 出原始行。

  publish 子命令（F3.2 回流桥）：把智能体 manifest 发到官方市场——本地清单文件，
  或从自部署实例的公开详情拉取（--from <base>，或直接给智能体页 URL）。首次运行
  走配对：打开 ${DEFAULT_BASE}/api/mp/bindcode（登录创作者账号）取 6 位绑定码，
  输回终端；之后每次静默续登。token 不落盘；首发记 源id→官方id 映射，同源续推
  自动出新版本（--new 强制新包；--pack-id 手工指定官方 id）。
  creators 门/清单校验/工具声明门/限流 全在官方侧判定，本 CLI 只搬运。

说明：安装即版本快照（不产生订阅）；MCP 需 registry 账号凭据，端点仅打印。

  tide 子命令：facet tide <status|list|show|events|dispatch|ask> …
  ——把 facet 当执行底座的编码方案（同一份 fleets.db 台账、facet chat 跑回合）。
  独立的 tide 命令等价于 facet tide；两者都指向同一入口。`;

export const COMMANDS = [
  {
    name: "install",
    summary: "安装一个 pack 的版本快照：技能 + 声明式模块（commands/rules/subagents/instructions）+ MCP 引用",
    usage: "  facet install <packRef> [--target claude-code|cursor|zcode|codex|gemini-cli|qwen|opencode|qoder|pi|openclaw|hermes|trae|workbuddy]\n                          [--project <dir>] [--base <url>] [--registry <url>]\n                          [--write-mcp|--no-write-mcp] [--oauth [--oauth-client <id>]]",
    usageLines: [
      "  facet install <packRef> [--target claude-code|cursor|zcode|codex|gemini-cli|qwen|opencode|qoder|pi|openclaw|hermes|trae|workbuddy]",
      "                          [--project <dir>] [--base <url>] [--registry <url>]",
      "                          [--write-mcp|--no-write-mcp] [--oauth [--oauth-client <id>]]",
    ],
    flags: [
      { flag: "<packRef>", desc: "智能体 id，或含 id 的 URL" },
      { flag: "--target <t>", desc: "安装目标；不给时自动发现本机已装的 harness" },
      { flag: "--project <dir>", desc: "项目级安装（写进 <dir>/<dotdir>/skills/）" },
      { flag: "--base <url>", desc: "谦面地址" },
      { flag: "--registry <url>", desc: "注册处地址（MCP 端点与验活）" },
      { flag: "--write-mcp / --no-write-mcp", desc: "写入（或不写）目标编辑器的 MCP 连接配置" },
      { flag: "--oauth [--oauth-client <id>]", desc: "workbuddy 免键条目（写静态 oauth.clientId）" },
      { flag: "--json", desc: "机器可读的安装结果（抑制人读 prose）" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"安装完成（部分降级时 skippedKinds[] 如实列出）","1":"pack 未找到 / 网络失败 / 参数缺失","2":"未知参数"},
    examples: [
      "facet install <id> --target claude-code --json",
      "facet install <id> --target workbuddy --oauth --write-mcp --json",
    ],
    details: [
      "安装是版本快照：不产生订阅、不推更新。装完在 ~/.facet/installed.json 落一行，行上带该 pack 的精简 manifest，所以离线也能用 facet packs 读、facet cmd 跑。",
      "--json 输出一行结构化结果 {ok, packId, name, version, target, scope, written[], skippedKinds[], mcp[]}；失败是 {ok:false, error} 且退出码 1。--json 存在时不输出人读 prose。",
    ],
  },
  {
    name: "update",
    summary: "按安装台账重取各 pack 的最新版快照（已最新即 no-op）",
    usage: "  facet update [packRef] [--target <t>] [--base <url>]   # 重取最新版快照（无订阅副作用）",
    usageLines: [
      "  facet update [packRef] [--target <t>] [--base <url>]   # 重取最新版快照（无订阅副作用）",
    ],
    flags: [
      { flag: "[packRef]", desc: "只更新这个 pack；省略则更新全部" },
      { flag: "--target <t>", desc: "只更新这个 target 的安装行" },
      { flag: "--base <url>", desc: "覆盖来源市场（缺省随安装记录）" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"全部成功（或没有可更新的）","1":"有安装行失败（见 ✗ 行）","2":"未知参数"},
    examples: [
      "facet update",
      "facet update <id> --target claude-code",
    ],
    details: [
      "来源随安装记录走：装自哪个谦面就从哪个谦面更新；老记录没有 base 才回落官方并明说。",
    ],
  },
  {
    name: "uninstall",
    summary: "只撤台账登记过的字节（MCP 配置不动）",
    usage: "  facet uninstall <packRef> [--target <t>] [--force]   # 只撤台账登记过的字节（MCP 配置不动）",
    usageLines: [
      "  facet uninstall <packRef> [--target <t>] [--force]   # 只撤台账登记过的字节（MCP 配置不动）",
    ],
    flags: [
      { flag: "<packRef>", desc: "要撤的 pack" },
      { flag: "--target <t>", desc: "只撤这个 target" },
      { flag: "--force", desc: "手工改过的块也删（默认只警告不删）" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet uninstall <id> --target cursor",
    ],
    details: [
      "applied.json 是「写了哪些字节」的唯一证据：撤不回不在台账里的文件，也撤不回已被手改的块（除 --force）。",
    ],
  },
  {
    name: "disable",
    summary: "停用一个已装 pack：撤字节但保留安装记录（enable 可恢复）",
    usage: "  facet disable <packRef> --target <t> [--force]",
    usageLines: [
      "  facet disable <packRef> --target <t> [--force]   # 撤字节、留记录（disabled）",
    ],
    flags: [
      { flag: "<packRef>", desc: "要停用的 pack" },
      { flag: "--target <t>", desc: "这个 target 下的安装" },
      { flag: "--force", desc: "手工改过的块也撤（默认只警告不撤）" },
    ],
    subcommands: [],
    exitCodes: {"0":"成功","1":"无安装记录 / 参数","2":"用法错误"},
    examples: ["facet disable <id> --target claude-code"],
    details: [
      "disable = 与 uninstall 同样撤字节，但保留 installed.json 那一行（标 disabled），facet packs 显示 [已禁用]。恢复用 facet enable。",
    ],
  },
  {
    name: "enable",
    summary: "恢复一个被 disable 的 pack（从记录来源重取快照）——需联网",
    usage: "  facet enable <packRef> --target <t> [--base <url>]",
    usageLines: [
      "  facet enable <packRef> --target <t> [--base <url>]   # 重取快照、清 disabled",
    ],
    flags: [
      { flag: "<packRef>", desc: "要恢复的 pack" },
      { flag: "--target <t>", desc: "这个 target 下的安装" },
      { flag: "--base <url>", desc: "覆盖来源市场（缺省随安装记录）" },
    ],
    subcommands: [],
    exitCodes: {"0":"成功","1":"无法解析（下架/离线）/ 无记录","2":"用法错误"},
    examples: ["facet enable <id> --target claude-code"],
    details: [
      "enable 从安装记录的市场重取该 pack 的快照并重新物化（技能正文不在记录里，故需联网）；解析不到源时如实报错，不假装恢复。",
    ],
  },
  {
    name: "list",
    summary: "列市场目录（不知道 id 时用）",
    usage: "  facet list [--base <url>] [--line <l>] [--limit <n>] [--json]     # 列目录（不知 id 时用）",
    usageLines: [
      "  facet list [--base <url>] [--line <l>] [--limit <n>] [--json]     # 列目录（不知 id 时用）",
    ],
    flags: [
      { flag: "--base <url>", desc: "谦面地址" },
      { flag: "--line <l>", desc: "按产品线过滤" },
      { flag: "--limit <n>", desc: "最多返回条数（上限 100）" },
      { flag: "--json", desc: "输出原始行" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet list --line lex --json",
    ],
    details: [
      "读的是 install 用的同一个 /api/packs；打印出的 id 可直接喂给 install。",
    ],
  },
  {
    name: "search",
    summary: "按关键词搜市场目录",
    usage: "  facet search <关键词> [--base <url>] [--line <l>] [--limit <n>] [--json]",
    usageLines: [
      "  facet search <关键词> [--base <url>] [--line <l>] [--limit <n>] [--json]",
    ],
    flags: [
      { flag: "<关键词>", desc: "搜索词" },
      { flag: "--base <url>", desc: "谦面地址" },
      { flag: "--line <l>", desc: "按产品线过滤" },
      { flag: "--limit <n>", desc: "最多返回条数" },
      { flag: "--json", desc: "输出原始行" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet search 投研 --json",
    ],
    details: [
    ],
  },
  {
    name: "auth",
    summary: "为 MCP server 选免键连接车道并写入该 target 的配置",
    usage: "  facet auth [packRef] [--target <t>] [--project <dir>] [--write-mcp]\n                          [--server <name>] [--status] [--refresh] [--no-open]",
    usageLines: [
      "  facet auth [packRef] [--target <t>] [--project <dir>] [--write-mcp]",
      "                          [--server <name>] [--status] [--refresh] [--no-open]",
    ],
    flags: [
      { flag: "[packRef]", desc: "pack 引用（可省）" },
      { flag: "--target <t>", desc: "写入哪个 target" },
      { flag: "--project <dir>", desc: "项目级配置落点" },
      { flag: "--server <name>", desc: "只处理这个 server" },
      { flag: "--status", desc: "看令牌余期与可续期性" },
      { flag: "--refresh", desc: "静默续期" },
      { flag: "--write-mcp", desc: "直接写入配置" },
      { flag: "--no-open", desc: "不自动打开浏览器" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet auth --target cursor --status",
    ],
    details: [
      "按能力表选道：L1 原生 OAuth / L2 代持令牌 / L3 调用键。--status 看余期，--refresh 静默续期。",
    ],
  },
  {
    name: "connect",
    summary: "铸取并验活 wgk- 调用键，存本地 0600",
    usage: "  facet connect [--key wgk-…] [--registry <url>] [--clear] [--show] [--no-open]",
    usageLines: [
      "  facet connect [--key wgk-…] [--registry <url>] [--clear] [--show] [--no-open]",
    ],
    flags: [
      { flag: "--key wgk-…", desc: "免交互粘贴" },
      { flag: "--registry <url>", desc: "注册处地址（验活）" },
      { flag: "--show", desc: "看已存状态" },
      { flag: "--clear", desc: "清除本地键" },
      { flag: "--no-open", desc: "不自动打开铸造页" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet connect --key wgk-…",
      "facet connect --show",
    ],
    details: [
      "wgk- 是工具面调用键；install 之后可代写各编辑器的 MCP 连接配置。connect 只写 tool 域（credentials.json 的 tool_keys）；model 域（sk-）用 facet key model。",
    ],
  },
  {
    name: "provider",
    summary: "配置你自己的模型凭证（BYOK），落 ~/.facet/provider.json（0600）",
    usage: "  facet provider [--base-url <url> --api-key <key> [--model <name>]] [--show] [--clear]\n                          # 你自己的模型凭证（BYOK）：落 ~/.facet/provider.json（0600）",
    usageLines: [
      "  facet provider [--base-url <url> --api-key <key> [--model <name>]] [--show] [--clear]",
      "                          # 你自己的模型凭证（BYOK）：落 ~/.facet/provider.json（0600）",
    ],
    flags: [
      { flag: "--base-url <url>", desc: "Anthropic-Messages 兼容端点（需 /v1/messages）" },
      { flag: "--api-key <key>", desc: "你的模型 key（明文不回显）" },
      { flag: "--model <name>", desc: "默认模型" },
      { flag: "--show", desc: "掩码回显" },
      { flag: "--clear", desc: "清除" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet provider --base-url https://… --api-key … --model …",
      "facet provider --show",
    ],
    details: [
      "解析序：命令/env 显式 > provider.json > 平台词元键（facet key provision 铸的 sk-）> 无。无时明说「未配置 provider」并列三条路径，绝不静默落到平台账。",
    ],
  },
  {
    name: "chat",
    summary: "在本机起一轮会话（内建 dsh 或外部 ACP agent），可带 pack 的 persona+技能",
    usage: "  facet chat [--prompt \"...\" ] [--harness dsh|acp] [--pack <packRef> [--agent <id>]]\n                          [--base-url <url> --api-key <key> --model <name>]\n                          # 在本机跑一轮会话（状态在 ~/.facet/chat）；默认内建 dsh，\n                          # 用 provider 解析出的凭证直连，不触达平台\n                          # --pack：把包的 persona+技能装进会话工作区再跑（不开控制台/IDE）",
    usageLines: [
      "  facet chat [--prompt \"...\" ] [--harness dsh|acp] [--pack <packRef> [--agent <id>]]",
      "                          [--base-url <url> --api-key <key> --model <name>]",
      "                          # 在本机跑一轮会话（状态在 ~/.facet/chat）；默认内建 dsh，",
      "                          # 用 provider 解析出的凭证直连，不触达平台",
      "                          # --pack：把包的 persona+技能装进会话工作区再跑（不开控制台/IDE）",
    ],
    flags: [
      { flag: "--prompt \"…\"", desc: "单轮输入；缺省在 TTY 上进 REPL" },
      { flag: "--harness dsh|acp", desc: "chat 只收 dsh（内建）/ acp（外部 ACP）；具体名（doubao/claude…）用 facet harness set-default 定，或 tide dispatch --harness" },
      { flag: "--pack <packRef>", desc: "把包的 persona+技能装进会话工作区再跑" },
      { flag: "--agent <id>", desc: "多岗包里选哪个岗" },
      { flag: "--work <dir>", desc: "会话在哪个目录跑（缺省 ~/.facet/chat/workspace）" },
      { flag: "--resume <sid|last>", desc: "续接会话：<sid> 原样用；last = 该 --work 目录上次的会话（索引在 ~/.facet，任何 cwd 可查）" },
      { flag: "--base-url / --api-key / --model", desc: "显式覆盖 provider" },
      { flag: "--json", desc: "输出一行结构化回合结果" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"回合结束（stopReason 见输出）","1":"未配置 provider / 前置不满足 / harness 不支持","2":"未知参数"},
    examples: [
      "facet chat --prompt \"你好\" --json",
      "facet chat --pack <id> --agent <role> --prompt \"…\" --work ./repo",
    ],
    details: [
      "会话状态落 ~/.facet/chat（dsh 家目录与工作区，与 provider.json 同级），不触达平台。",
      "会话索引落 ~/.facet/chat-sessions.json（按规范化 workdir 记 sessionId；--resume last 不再要求同 cwd，worktree 内不留状态文件）。",
      "--json 输出 {ok, text, stopReason, harness, model, sessionId, pack, elapsedMs}，分发器读这一行。",
      "--harness 取值域差异（新手最大坑）：facet chat --harness 只收 dsh|acp（能真跑的只有这两个）；tide dispatch --harness 接收具体名（doubao/claude/…）。想给 chat 定具体名：facet harness set-default <名> 后省略 --harness，解析链见 facet harness explain。",
    ],
  },
  {
    name: "run",
    summary: "把一个任务派给 pack 里的岗位（声明 a2a 且给端点 → A2A，否则本地会话）",
    usage: "  facet run --pack <packRef> --role <roleId> --task \"...\" [--endpoint <url>] [--a2a-token <t>]\n                          # 把一个任务派给包里的岗位：声明 a2a 且给了端点 → 调 A2A；\n                          # 否则本地 createSession 跑（同一套 persona+技能物化），并如实报路径",
    usageLines: [
      "  facet run --pack <packRef> --role <roleId> --task \"...\" [--endpoint <url>] [--a2a-token <t>]",
      "                          # 把一个任务派给包里的岗位：声明 a2a 且给了端点 → 调 A2A；",
      "                          # 否则本地 createSession 跑（同一套 persona+技能物化），并如实报路径",
    ],
    flags: [
      { flag: "--pack <packRef>", desc: "必填" },
      { flag: "--role <roleId>", desc: "必填，包里岗位 id" },
      { flag: "--task \"…\"", desc: "必填，要派的任务文本" },
      { flag: "--endpoint <url>", desc: "A2A 端点（或用 FACET_A2A_ENDPOINT）" },
      { flag: "--a2a-token <t>", desc: "A2A 调用 token" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet run --pack <id> --role <role> --task \"…\"",
    ],
    details: [
      "路径选择是声明优先：声明 a2a 且给了端点才走 A2A；A2A 失败如实报 A2A 失败，不静默改跑本地。",
    ],
  },
  {
    name: "prefs",
    summary: "萬星调用者偏好（回调 / 收割窗）",
    usage: "  facet prefs <agent-slug> [--key sk-…] [--wanxing <url>]\n                          [--set-callback <url> <secret>] [--set-reap <minutes>]\n                          [--clear callback|reap|all] [--show]",
    usageLines: [
      "  facet prefs <agent-slug> [--key sk-…] [--wanxing <url>]",
      "                          [--set-callback <url> <secret>] [--set-reap <minutes>]",
      "                          [--clear callback|reap|all] [--show]",
    ],
    flags: [
      { flag: "<agent-slug>", desc: "目录页的 agent 标识" },
      { flag: "--key sk-…", desc: "sub2api 调用键；缺省读 FACET_CALLER_KEY" },
      { flag: "--wanxing <url>", desc: "萬星门面地址" },
      { flag: "--set-callback <url> <secret>", desc: "回合完成回调（同设同清）" },
      { flag: "--set-reap <minutes>", desc: "上下文收割窗" },
      { flag: "--clear callback|reap|all", desc: "显式清除" },
      { flag: "--show", desc: "显示当前偏好" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet prefs <slug> --show",
    ],
    details: [
    ],
  },
  {
    name: "router",
    summary: "本地技能路由开关（harness-skill-router）",
    usage: "  facet router on|off [--direct <skill>[,<skill>…]] [--status]\n                          # 本地技能路由开关（harness-skill-router）；--direct 列保持直连的技能",
    usageLines: [
      "  facet router on|off [--direct <skill>[,<skill>…]] [--status]",
      "                          # 本地技能路由开关（harness-skill-router）；--direct 列保持直连的技能",
    ],
    flags: [
      { flag: "on|off", desc: "开 / 关" },
      { flag: "--direct <skill>[,<skill>…]", desc: "保持直连的技能" },
      { flag: "--status", desc: "看当前状态" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet router on --direct memory",
      "facet router --status",
    ],
    details: [
    ],
  },
  {
    name: "harness",
    summary: "分层选 harness（全局默认 / 按 pack / 按 agent）；matrix 看 13 目标兼容矩阵",
    usage: "  facet harness set-default <name> | set --pack <id> [--agent <id>] <name> | unset [--pack <id> [--agent <id>]|--default] | list\n  facet harness matrix [--target <t>]   # 13 目标兼容矩阵（配置文件/键写入/MCP/坑/自检）\n                          # 序：--harness > agent > pack > default > dsh",
    usageLines: [
      "  facet harness set-default <name>",
      "  facet harness set --pack <id> [--agent <id>] <name>",
      "  facet harness unset [--pack <id> [--agent <id>] | --default]",
      "  facet harness list",
      "  facet harness explain [--pack <id> [--agent <id>]]",
      "  facet harness matrix [--target <t>]   # 13 目标兼容矩阵（离线，读 lib/harness-compat.mjs）",
    ],
    flags: [
      { flag: "--pack <id>", desc: "pack 级选择（explain 看该 pack 的解析链）" },
      { flag: "--agent <id>", desc: "agent 级选择（需同时 --pack）" },
      { flag: "--default", desc: "unset 时清全局默认" },
      { flag: "--target <t>", desc: "matrix：只看一个 target 的全字段" },
      { flag: "--json", desc: "matrix：结构化输出" },
    ],
    subcommands: [
      { name: "set-default", desc: "设全局默认 harness", summary: "设全局默认 harness" },
      { name: "set", desc: "设 pack 级或 agent 级", summary: "设 pack 级或 agent 级" },
      { name: "unset", desc: "清除某层", summary: "清除某层" },
      { name: "list", desc: "看三层有效值 + 来源", summary: "看三层有效值 + 来源" },
      { name: "explain", desc: "打印 5 层解析链（显式/agent/pack/global/builtin）与生效值", summary: "打印 5 层解析链（显式/agent/pack/global/builtin）与生效值" },
      { name: "matrix", desc: "打印 13 目标兼容矩阵（配置文件、键写入、MCP、坑、自检）", summary: "打印 13 目标兼容矩阵（配置文件、键写入、MCP、坑、自检）" },
    ],
    exitCodes: {"0":"成功","1":"失败（未知 harness 名 / 缺参数）","2":"用法错误（未知参数）"},
    examples: [
      "facet harness set-default doubao",
      "facet harness set --pack my-pack --agent reviewer qwen",
      "facet harness explain --pack my-pack",
      "facet harness matrix",
      "facet harness matrix --target qwen",
      "facet harness list",
    ],
    details: [
      "解析序：--harness 显式 > agent(pack,agent) > pack > 全局默认 > 内建 dsh。set --pack / set-default 写入后即时生效——下一次 facet chat --pack / tide dispatch --pack 读取时实时解析，无需重装 pack。",
      "explain 打印 5 层链每层的值与来源（机器可解析：每行 `层级: 值 (source: …)`），对照 chat --help 与 tide dispatch --help 的 --harness 取值域差异（chat 只收 dsh|acp，dispatch 收具体名）。",
      "matrix 是兼容矩阵的唯一查看面：数据来自 lib/harness-compat.mjs，与 facet doctor --target <t>、facet install 的自动规避、docs/ecosystem/harness-compat-matrix.md 同一来源。离线可跑，不需要网络也不需要装过任何 harness。",
    ],
  },
  {
    name: "key",
    sourceLiteral: true, // flags/subcommands reordered vs the index-keyed en catalog → render literals
    summary: "两把键分域管理：tool（wgk- 工具面）｜ model（sk- 模型计费）；provision 铸 sk-",
    usage: "  facet key tool|model <set|get|show|list|clear> [键]\n                          facet key provision [--target <t>] [--key sk-…] [--router <url>]\n                          [--email <e> --password <p>] [--group <id>] [--name <n>]\n                          facet key status [--key sk-…] [--router <url>]\n                          facet key --show        # 两域一次看全",
    usageLines: [
      "  facet key tool|model <set|get|show|list|clear> [键]",
      "                          facet key provision [--target <t>] [--key sk-…] [--router <url>]",
      "                          [--email <e> --password <p>] [--group <id>] [--name <n>]",
      "                          facet key status [--key sk-…] [--router <url>]",
      "                          facet key --show        # 两域一次看全",
    ],
    flags: [
      { flag: "--set <键>", desc: "tool 域收 wgk-…，model 域收 sk-…；跨域报错并给正确组命令" },
      { flag: "--get <名>", desc: "回显明文键（默认名 default）" },
      { flag: "--show", desc: "看该域已存键（掩码）；无域时两域都看" },
      { flag: "--list", desc: "列该域键名" },
      { flag: "--clear", desc: "清该域（另一域不动）" },
      { flag: "--target <t>", desc: "provision：顺带写入该编辑器的 LLM 配置" },
      { flag: "--key sk-…", desc: "provision 无浏览器/CI 粘贴已有键" },
      { flag: "--router <url>", desc: "词元网关地址" },
      { flag: "--email / --password", desc: "登一次萬星词元账号" },
      { flag: "--group <id>", desc: "provision：键所属组" },
      { flag: "--name <n>", desc: "键名" },
    ],
    subcommands: [
      { name: "tool", summary: "工具面调用键（wgk-）组：set|get|show|list|clear" },
      { name: "model", summary: "模型调用键（sk-）组：set|get|show|list|clear" },
      { name: "provision", summary: "登一次萬星词元账号 → 铸一把属于你自己的 sk- 键，存本地 0600" },
      { name: "status", summary: "看本地模型键是否在、归属哪组、是否有效" },
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet key tool set wgk-…",
      "facet key model --show",
      "facet key provision --target claude-code",
    ],
    details: [
      "两把键、两个域，CLI 强制互斥：tool 域只收 wgk-（工具面/MCP，facet connect 铸），model 域只收 sk-（模型计费，facet key provision 铸）。",
      "跨域调用（如 facet provider --api-key wgk-… / facet connect --key sk-…）报错并指出正确的组命令，绝不静默存错域。",
      "facet key --show 一屏看全两域；connect --show 只看 tool 域，provider / key model --show 只看 model 域。",
    ],
  },
  {
    name: "publish",
    summary: "把智能体 manifest 发到官方市场（回流桥）",
    usage: "  facet publish <manifest.json | packRef> [--from <自部署实例>] [--listing <挂牌.json>] [--dry-run]\n                          [--market <url>] [--pack-id <官方id>] [--new] [--no-open]",
    usageLines: [
      "  facet publish <manifest.json | packRef> [--from <自部署实例>] [--listing <挂牌.json>] [--dry-run]",
      "                          [--market <url>] [--pack-id <官方id>] [--new] [--no-open]",
    ],
    flags: [
      { flag: "<manifest.json | packRef>", desc: "本地清单，或自部署实例的公开详情" },
      { flag: "--from <base>", desc: "从自部署实例拉取" },
      { flag: "--listing <挂牌.json>", desc: "挂牌信息" },
      { flag: "--dry-run", desc: "只组装不发送" },
      { flag: "--market <url>", desc: "官方市场地址" },
      { flag: "--pack-id <官方id>", desc: "手工指定官方 id" },
      { flag: "--new", desc: "强制新包" },
      { flag: "--no-open", desc: "不自动打开配对页" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet publish ./manifest.json --dry-run",
    ],
    details: [
      "首发走配对：打开 /api/mp/bindcode 取 6 位绑定码；token 不落盘。同源续推自动出新版本。",
    ],
  },
  {
    name: "init",
    summary: "扫远端 main 出基线报告；--factory + --goal + --out 起会话产蓝图/change 草稿（只草稿）",
    usage: "  facet init [--repo <dir>] [--goal \"...\"] [--out <dir>] [--factory tide|default]\n                          # 扫目标仓的远端 main 出基线报告（零写盘、零草稿）",
    usageLines: [
      "  facet init [--repo <dir>] [--goal \"...\"] [--out <dir>] [--factory tide|default]",
      "                          # 扫目标仓的远端 main 出基线报告（零写盘、零草稿）",
      "                          # 加 --goal + --out 才起草：蓝图草稿 + change 草案，只写 --out",
    ],
    flags: [
      { flag: "--repo <dir>", desc: "目标仓（缺省当前目录）" },
      { flag: "--goal \"…\"", desc: "这次要立的缺口方向（起草必填）" },
      { flag: "--out <dir>", desc: "草稿目录（起草必填；已存在同名草稿默认不覆盖）" },
      { flag: "--factory tide|default", desc: "起草工厂档（需要构造师 pack 已装）" },
      { flag: "--force", desc: "覆盖 --out 里同名的旧草稿" },
      { flag: "--json", desc: "结构化报告" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"扫描完成 / 草稿已写","1":"目标仓不可读 / 工厂 pack 未装 / 草稿未过校验链","2":"未知参数"},
    examples: [
      "facet init --repo . --json",
      "facet init --repo . --factory tide --goal \"补齐缺口\" --out ./drafts",
    ],
    details: [
      "缺口判定基于 fetch 后的 origin/main，不信本地工作树（本地落后会造出假缺口）。",
      "起草只写草稿（--out）：不批准、不铸造、不上架、不实例化；落地走 fleet-blueprint-studio 六段。",
      "每个 change 草案过 openspec validate --strict，蓝图过既有蓝图校验链；未过一律不落盘。",
    ],
  },
  {
    name: "self-test",
    summary: "凭据自检：三种状态各断言一次（离线，不碰真 ~/.facet）",
    usage: "  facet self-test [--target <t>]    # 凭据自检：三种状态各断言一次（离线，不碰真 ~/.facet）",
    usageLines: [
      "  facet self-test [--target <t>]    # 凭据自检：三种状态各断言一次（离线，不碰真 ~/.facet）",
    ],
    flags: [
      { flag: "--target <t>", desc: "按该 target 的键面自检" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"全部断言通过","1":"有断言失败"},
    examples: [
      "facet self-test",
    ],
    details: [
    ],
  },
  {
    name: "doctor",
    summary: "环境体检：检查 node/harness/provider/两把键/已装包/tide 台账，并给出下一步命令（只读，不改任何东西）",
    usage: "  facet doctor [--target <t>]    # 环境体检 + 下一步（只读）",
    usageLines: [
      "  facet doctor [--target <t>]    # 环境体检 + 下一步（只读）",
    ],
    flags: [
      { flag: "--target <t>", desc: "按该 target 检查键面（缺省用发现的第一个 harness）" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"一切就绪","1":"有缺失项（看 → 下一步）"},
    examples: [
      "facet doctor",
    ],
    details: [
      "doctor 是「从哪开始」的命令：只读检查真实环境（node 版本、已装 harness、provider、wgk-/sk- 两把键、已装 pack、tide 台账），每项给出 ✓ 或带下一步命令的 ✗，末尾点名最该做的一件事。不写任何文件；与 self-test（用假 HOME 断言凭据检测逻辑）互补。",
    ],
  },
  {
    name: "packs",
    summary: "列已装 pack（岗位 / 命令 / MCP）与单包详情——读安装台账，离线可用；可查可更新 / 按 harness 反查",
    usage: "  facet packs [--json] [--target <t>] [--outdated]\n  facet packs <packId> [--json]",
    usageLines: [
      "  facet packs [--json] [--target <t>] [--outdated]   # 列已装（读台账，离线）",
      "  facet packs <packId> [--json]   # 单包详情 + 磁盘落点（applied.json）",
    ],
    flags: [
      { flag: "[packId]", desc: "单包详情；省略则列全部" },
      { flag: "--target <t>", desc: "只看装进这个 harness 的包（按 target 反查）" },
      { flag: "--outdated", desc: "查哪些已装包在市场上已有更新（只报告，不装；装用 facet update）" },
      { flag: "--json", desc: "结构化输出" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"读到了（含旧行回落失败的如实标注）","1":"台账不可读 / 没有这个 pack","2":"未知参数"},
    examples: [
      "facet packs --json",
      "facet packs --target claude-code",
      "facet packs --outdated",
      "facet packs <packId> --json",
    ],
    details: [
      "manifestSource 标明这份 manifest 从哪来：installed（安装行自带）/ registry（旧行按 base 在线回取）/ null（离线不可得，如实标缺，不伪造）。",
      "--outdated 对每行按其记录来源市场比对版本，报告 v旧→v新，不下装；比不上的行（下架/网络）按原版本保留并如实注明。--target 与 --outdated 可组合。",
    ],
  },
  {
    name: "cmd",
    summary: "用 facet 的本地会话跑 pack 声明的一条命令（声明式文本，不是可执行模块）",
    usage: "  facet cmd <packRef> <command> [--prompt \"…\"] [--agent <id>] [--harness dsh|acp] [--json]\n                          # 取 pack commands[] 的 prompt 作会话首轮输入；台账 manifest 优先（离线）",
    usageLines: [
      "  facet cmd <packRef> <command> [--prompt \"…\"] [--agent <id>] [--harness dsh|acp] [--json]",
      "                          # 取 pack commands[] 的 prompt 作会话首轮输入；台账 manifest 优先（离线）",
    ],
    flags: [
      { flag: "<packRef>", desc: "已装 pack id / 本地 manifest.json / 目录 / 市场 id" },
      { flag: "<command>", desc: "pack 声明的命令名" },
      { flag: "--prompt \"…\"", desc: "追加到命令 prompt 之后的文本" },
      { flag: "--agent <id>", desc: "多岗包必须指名" },
      { flag: "--harness dsh|acp", desc: "同 chat" },
      { flag: "--work <dir>", desc: "会话在哪个目录跑" },
      { flag: "--json", desc: "结构化结果（含 packId/command/mcp）" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"命令跑完（stopReason 见输出）","1":"找不到 pack/命令 / 未配置 provider / MCP 所需能力缺失","2":"未知参数"},
    examples: [
      "facet cmd <packId> <command> --json",
      "facet cmd ./packs/demo review --agent reviewer",
    ],
    details: [
      "命令是声明式文本 {name, description, prompt}：作为会话首轮输入跑，不是 shell/node/python 执行，不加载可执行脚本。",
      "命令所需 MCP 工具在本地会话里未接入时如实报告（命令已执行、MCP X 未连接），不把缺工具的回合当正常完成。",
    ],
  },
  {
    name: "help",
    summary: "打印用法（--json 出结构化命令目录）",
    usage: "  facet help | --version",
    usageLines: [
      "  facet help | --version",
    ],
    flags: [
      { flag: "--json", desc: "输出命令目录 JSON" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功"},
    examples: [
      "facet help",
      "facet help --json",
      "facet install --help",
    ],
    details: [
      "人读用法与 --json 目录由同一张命令表派生；表内命令集合与分发器接受的集合相等（有测试钉着）。",
    ],
  },
  {
    name: "version",
    summary: "打印 CLI 版本（取自 package.json）",
    usage: "  facet version | --version",
    usageLines: [
      "  facet version | --version",
    ],
    usageInTopLevel: false,
    flags: [
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功"},
    examples: [
      "facet --version",
    ],
    details: [
    ],
  },
  {
    name: "bind",
    summary: "把 sk- 模型键绑定到某个 harness（可选任务级）",
    usage: "  facet bind --target <t> [--key sk-…] [--task <task>] [--model <name>] [--router <url>]\n  facet bind --target <t> --unbind [--task <task>] | --bind-list",
    usageLines: [
      "  facet bind --target <t> [--key sk-…] [--task <task>] [--model <name>] [--router <url>]",
      "  facet bind --target <t> --unbind [--task <task>] | --bind-list",
    ],
    usageInTopLevel: false,
    flags: [
      { flag: "--target <t>", desc: "必填，harness id" },
      { flag: "--key sk-…", desc: "模型键（缺省读 FACET_MODEL_KEY）" },
      { flag: "--task <task>", desc: "任务级绑定（不写默认配置）" },
      { flag: "--model <name>", desc: "绑定里记的模型" },
      { flag: "--router <url>", desc: "词元网关地址" },
      { flag: "--unbind", desc: "解除绑定" },
      { flag: "--bind-list", desc: "列出全部绑定" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet bind --target codex --key sk-…",
      "facet bind --bind-list",
    ],
    details: [
    ],
  },
  {
    name: "bridge",
    summary: "把某 harness 的绑定起成本地 wire 桥（Anthropic 兼容端口）",
    usage: "  facet bridge --target <t> [--task <task>] [--port <n>]",
    usageLines: [
      "  facet bridge --target <t> [--task <task>] [--port <n>]",
    ],
    usageInTopLevel: false,
    flags: [
      { flag: "--target <t>", desc: "必填，harness id" },
      { flag: "--task <task>", desc: "任务级绑定" },
      { flag: "--port <n>", desc: "监听端口（缺省随机）" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet bridge --target codex",
    ],
    details: [
    ],
  },
  {
    name: "dashboard",
    aliases: ["board"],
    summary: "本地起看板：免登录单用户（owner@local）进 #/fleets，派发与任务面板一体",
    usage: "  facet dashboard [--port <n>] [--no-open] [--data <dir>]   # 本地看板（别名 board）",
    usageLines: [
      "  facet dashboard [--port <n>] [--no-open] [--data <dir>]   # 本地看板（loopback 免登录，owner@local；别名 board）",
    ],
    flags: [
      { flag: "--port <n>", desc: "本地端口（缺省 3210；只绑 127.0.0.1）" },
      { flag: "--no-open", desc: "只打印地址，不打开浏览器" },
      { flag: "--data <dir>", desc: "数据根（缺省 ~/.facet/board-data；fleets.db / 波次台账都在这里）" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"服务正常退出（Ctrl-C 连带停子进程）","1":"服务起不来 / 前置缺失（见打印原因）","2":"用法错误（未知参数）"},
    examples: [
      "facet dashboard",
      "facet dashboard --port 3210 --no-open",
      "facet board   # 同一实现的别名",
    ],
    details: [
      "dashboard（别名 board）是本机看板：服务只绑 127.0.0.1，且不配置登录——此时匿名请求即机主（owner@local），#/fleets 免登录可达。绑到非 loopback 地址时这条回落关闭，仍按未认证处理（防「免登录管理员」暴露公网）。",
      "派发走既有底座：波次派发 = 进程内 tide 引擎（同一个 fleets.db 台账）；单岗派活 = ACP 子进程（facet chat --harness acp），与 tide runner 同一条。本机没有 ACP agent / provider 时如实报缺，不记「已派发」。",
      "发布形态从 dist/board/index.js 起；仓内从 facet/index.js 起。两者都没有时明确报前置，不假装可用。",
    ],
  },
];

/** One catalog entry by command name (exact match). */
export function commandByName(name) {
  return COMMANDS.find((c) => c.name === name || (Array.isArray(c.aliases) && c.aliases.includes(name))) ?? null;
}

/** Commands printed in the top-level usage block. */
export function commandsInUsage() {
  return COMMANDS.filter((c) => c.usageInTopLevel !== false);
}

/** Human-readable usage: preamble + command block from the table + notes. */
export function renderUsage() {
  const block = commandsInUsage().map((c) => localizedEntry(c).usageLines.join("\n")).join("\n");
  return `${t("usage.preamble", { version: VERSION }, USAGE_PREAMBLE)}\n${block}\n${t("usage.notes", { base: DEFAULT_BASE }, GLOBAL_NOTES)}`;
}

// Localize one COMMANDS entry's human text through t(). Keys are stable by
// command name; the Chinese literal in the table is the fallback, so a key
// without a translation renders the source text (never a raw key). Command
// names, flags, examples and exit-code NUMBERS are contracts and stay as-is.
export function localizedEntry(entry) {
  // sourceLiteral entries render their literals as-is: the en catalog is
  // INDEX-keyed (cmd.<name>.flag.N.desc), so any reordering of an entry's
  // flags/subcommands desyncs English help until locales are regenerated.
  // Wrong translations are worse than untranslated literals (tide-facet-harness-byok).
  if (entry.sourceLiteral) return entry;
  const n = entry.name;
  return {
    ...entry,
    summary: t(`cmd.${n}.summary`, null, entry.summary),
    usage: t(`cmd.${n}.usage`, null, entry.usage),
    usageLines: entry.usageLines.map((line, i) => t(`cmd.${n}.usageLine.${i}`, null, line)),
    flags: entry.flags.map((f, i) => ({ ...f, desc: t(`cmd.${n}.flag.${i}.desc`, null, f.desc) })),
    subcommands: entry.subcommands.map((s, i) => ({ ...s, summary: t(`cmd.${n}.sub.${i}.summary`, null, s.summary) })),
    details: entry.details.map((line, i) => t(`cmd.${n}.detail.${i}`, null, line)),
    exitCodes: Object.fromEntries(Object.entries(entry.exitCodes).map(([code, label]) => [code, t(`cmd.${n}.exit.${code}`, null, label)])),
  };
}

/** Human-readable detail for `facet <cmd> --help` (one command, never the catalog). */
export function commandHelpText(entry) {
  entry = localizedEntry(entry);
  const out = [];
  out.push(`facet ${entry.name} — ${entry.summary}`);
  out.push("");
  out.push(t("help.usage", null, "用法："));
  out.push(...entry.usageLines);
  if (entry.subcommands.length) {
    out.push("");
    out.push(t("help.subcommands", null, "子命令："));
    for (const s of entry.subcommands) out.push(`  ${s.name.padEnd(12)}${s.summary}`);
  }
  if (entry.flags.length) {
    out.push("");
    out.push(t("help.flags", null, "参数："));
    for (const f of entry.flags) {
      const head = `  ${f.flag}`;
      // Long flags (e.g. "--write-mcp / --no-write-mcp") get their own line so
      // the description never runs into the flag text.
      out.push(head.length <= 26 ? `${head}${" ".repeat(26 - head.length)}${f.desc}` : `${head}\n${" ".repeat(26)}${f.desc}`);
    }
  }
  if (entry.details.length) {
    out.push("");
    for (const line of entry.details) out.push(line);
  }
  if (entry.examples.length) {
    out.push("");
    out.push(t("help.examples", null, "示例："));
    for (const e of entry.examples) out.push(`  ${e}`);
  }
  out.push("");
  out.push(t("help.exitCodes", null, "退出码："));
  for (const [code, label] of Object.entries(entry.exitCodes)) out.push(`  ${code}  ${label}`);
  return out.join("\n");
}

/** Machine-readable detail for `facet <cmd> --help --json`. */
export function commandHelpJson(entry) {
  const e = localizedEntry(entry);
  return {
    name: e.name,
    summary: e.summary,
    usage: e.usage,
    flags: e.flags,
    subcommands: e.subcommands,
    exitCodes: e.exitCodes,
    examples: e.examples,
    details: e.details,
  };
}

const USAGE = renderUsage();

function parseArgs(argv) {
  const out = { command: null, packRef: null, target: "claude-code", harness: null, prompt: null, project: null, base: DEFAULT_BASE, baseExplicit: false, registry: DEFAULT_REGISTRY, market: DEFAULT_BASE, from: null, packId: null, key: null, wanxing: process.env.FACET_WANXING || "https://wanxing.finddatatech.cloud", setCallback: null, setReap: undefined, clear: null };
  const rest = [...argv];
  out.command = rest.shift() ?? null;
  // A bare flag in command position (`facet --version`, `facet -h`) is the
  // flag, not an unknown command.
  if (out.command === "--version" || out.command === "-v") out.command = "version";
  else if (out.command === "--self-test") out.command = "self-test";
  else if (out.command === "--help" || out.command === "-h") out.command = "help";
  while (rest.length > 0) {
    const a = rest.shift();
    if (a === "--target") {
      out.target = rest.shift();
      out.targetExplicit = true; // update filters only on an explicit target
    }
    else if (a === "--project") out.project = rest.shift();
    else if (a === "--base") { out.base = rest.shift(); out.baseExplicit = true; }
    else if (a === "--base-url") out.baseUrl = rest.shift();
    else if (a === "--registry") out.registry = rest.shift();
    else if (a === "--key") out.key = rest.shift();
    else if (a === "--api-key") out.apiKey = rest.shift();
    else if (a === "--wanxing") out.wanxing = rest.shift();
    else if (a === "--from") out.from = rest.shift();
    else if (a === "--market") out.market = rest.shift();
    else if (a === "--pack-id") out.packId = rest.shift();
    else if (a === "--listing") out.listingFile = rest.shift();
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--limit") out.limit = rest.shift();
    else if (a === "--line") out.line = rest.shift();
    else if (a === "--species") out.species = rest.shift();
    else if (a === "--direct") out.direct = String(rest.shift() ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--status") {
      out.showStatus = true;
      out.status = true;
    }
    else if (a === "--json") out.json = true;
    else if (a === "--expect-json") {
      // tide-acp-driver-reliability D4: explicit deprecation warning
      console.warn("⚠️  --expect-json 已废弃，请用 --json");
      out.json = true; // treat as --json
    }
    else if (a === "--outdated") out.outdated = true;
    else if (a === "--new") out.fresh = true;
    else if (a === "--set-callback") {
      const url = rest.shift();
      const secret = rest.shift();
      if (!url || !secret) throw new Error(tmsg("--set-callback 需要两个值：<url> <secret>"));
      out.setCallback = [url, secret];
    }
    else if (a === "--set-reap") out.setReap = rest.shift();
    else if (a === "--clear") out.clear = (out.command === "connect" || out.command === "provider") ? true : rest.shift();
    else if (a === "--no-open") out.noOpen = true;
    else if (a === "--no-guides") out.noGuides = true;
    else if (a === "--write-mcp") out.writeMcp = true;
    else if (a === "--no-write-mcp") out.noWriteMcp = true;
    else if (a === "--oauth") out.oauth = true;
    else if (a === "--force") out.force = true;
    else if (a === "--oauth-client") out.oauthClient = rest.shift();
    else if (a === "--refresh") out.refresh = true;
    else if (a === "--self-test") out.selfTest = true;
    else if (a === "--server") out.server = rest.shift();
    else if (a === "--auth-url") out.authUrl = rest.shift();
    else if (a === "--router") out.router = rest.shift();
    else if (a === "--task") out.task = rest.shift();
    else if (a === "--model") out.model = rest.shift();
    // Pack capability without the dashboard (pack-headless D8). Values are
    // required for the same reason --prompt's is: a bare `--pack` that became
    // "no pack" would run a persona-less session the caller thought carried a
    // role, and the wrong answer would look exactly like the right one.
    else if (a === "--pack") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--pack 需要一个值（本地 manifest.json / 含 manifest.json 的目录，或市场智能体 id）"));
      out.pack = v;
    }
    else if (a === "--agent") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--agent 需要一个值（多岗包里的角色 id）"));
      out.agent = v;
    }
    else if (a === "--role") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--role 需要一个值（包里的角色 id）"));
      out.role = v;
    }
    else if (a === "--endpoint") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--endpoint 需要一个值（A2A 端点 URL）"));
      out.endpoint = v;
    }
    else if (a === "--a2a-token") out.a2aToken = rest.shift();
    // chat (facet-cli-local-host 3.1). A missing value must throw for the same
    // reason --repo does: an empty --prompt silently becoming "no prompt" would
    // start a REPL when the caller asked for one turn.
    else if (a === "--prompt") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--prompt 需要一个值（单轮输入文本）"));
      out.prompt = v;
    }
    else if (a === "--harness") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--harness 需要一个值（默认 dsh）"));
      out.harness = v;
    }
    else if (a === "--resume") {
      // Reattach a prior ACP chat session (same cwd + sessionId → session/resume);
      // the sessionId is persisted per workspace so a later `facet chat` can call
      // the worker back instead of starting fresh.
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--resume 需要一个值（之前的 sessionId，或 `last`）"));
      out.resume = v;
    }
    // init flags (facet-init-pack-factory 1.1). A missing value must throw: a
    // `--repo` that silently becomes `undefined` resolves to cwd and scans a
    // different repository than the caller named — a wrong answer that looks
    // exactly like a right one.
    else if (a === "--repo" || a === "--goal" || a === "--out" || a === "--factory" || a === "--work") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) {
        throw new Error(`${a} 需要一个值${v ? `（下一项是参数「${v}」）` : ""}`);
      }
      out[a.slice(2)] = v;
    }
    else if (a === "--port") {
      // Strict like --repo: a `--port` that silently becomes NaN leaves the
      // caller listening on the wrong socket with no error at all.
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--port 需要一个值（端口号，1-65535）"));
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(tmsgT("--port 不是合法端口：{0}（1-65535）", [v]));
      out.port = n;
    }
    // board 的数据根（facet-local-board 2.1）：缺省在 ~/.facet/board-data，绝不
    // 污染仓内 data/。无值必须抛，否则会静默落到缺省根，而不是调用方给的那个。
    else if (a === "--data") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--data 需要一个值（数据根目录）"));
      out.data = v;
    }
    else if (a === "--unbind") out.unbind = true;
    else if (a === "--bind-list") out.bindList = true;
    else if (a === "--email") out.email = rest.shift();
    else if (a === "--password") out.password = rest.shift();
    else if (a === "--group") out.group = rest.shift();
    else if (a === "--name") out.keyName = rest.shift();
    else if (a === "--set") out.keySet = rest.shift();
    else if (a === "--list") out.keyList = true;
    else if (a === "--show") out.show = true;
    else if (a === "--default") out.default = true;
    else if (a === "--help" || a === "-h") {
      // `facet <cmd> --help` is per-command help; a bare `facet --help` is the
      // catalog. Remember which command was named before switching to help, so
      // the dispatcher can render that one entry instead of the whole catalog.
      if (out.command && out.command !== "help" && out.command !== "version") out.helpFor = out.command;
      out.command = "help";
    }
    else if (a === "--version" || a === "-v") out.command = "version";
    else if (!a.startsWith("-") && out.command === "key" && (out.keyArgs ?? []).length < 3) {
      // `facet key tool set wgk-…` / `facet key provision` — the key command
      // takes its subcommand/group/action/value as positionals (before the
      // packRef catch-all).
      out.keyArgs = [...(out.keyArgs ?? []), a];
    }
    else if (!a.startsWith("-") && out.command === "harness" && (out.harnessArgs ?? []).length < 2) {
      out.harnessArgs = [...(out.harnessArgs ?? []), a];
    }
    else if (!a.startsWith("-") && !out.packRef) out.packRef = a;
    // `facet cmd <packRef> <command>` takes a SECOND positional. Every other
    // command keeps rejecting extras — a stray word there is a mistake, not data.
    else if (!a.startsWith("-") && out.command === "cmd") out.args = [...(out.args ?? []), a];
    else throw new Error(tmsgT("未知参数：{0}", [a]));
  }
  // `facet harness <sub> [name]` — first positional is the subcommand, the
  // second (for set/set-default) is the harness name.
  if (out.command === "harness") {
    const args = out.harnessArgs ?? [];
    out.subcommand = args[0] ?? "list";
    if (args[1] != null) out.packRef = args[1]; // reuse packRef as the "name" positional
    out.harnessArgs = undefined;
  }
  // `facet help <cmd>` means the same thing as `facet <cmd> --help`.
  if (out.command === "help" && out.packRef) {
    out.helpFor = out.packRef;
    out.packRef = null;
  }
  // `facet key <provision|status>` — the first positional is the subcommand,
  // not a packRef. `facet key tool|model <action> [value]` — the first
  // positional is the key domain, the second the action, the third the value.
  if (out.command === "key") {
    const args = out.keyArgs ?? [];
    if (args.length > 0) {
      out.subcommand = args[0];
      if ((out.subcommand === "tool" || out.subcommand === "model") && args[1]) out.keyAction = args[1];
      if (args[2] != null) out.keyArgValue = args[2];
    } else if (out.packRef) {
      out.subcommand = out.packRef;
      out.packRef = null;
    }
    out.keyArgs = undefined;
  }
  out.target = normalizeTarget(out.target);
  return out;
}

// Accepts a bare id, a URL, or any string containing the id as a path segment.
function extractPackId(ref) {
  if (!ref) return null;
  try {
    const url = new URL(ref);
    const segs = url.pathname.split("/").filter(Boolean);
    const i = segs.indexOf("packs");
    if (i >= 0 && segs[i + 1]) return segs[i + 1];
  } catch {
    /* not a URL */
  }
  return String(ref).trim();
}

// SKILLS_SUBDIR and MCP_TARGETS are exported for the docs-facts single-source
// test (add-facet-docs-view): the shell's documentation view renders target
// directories and native MCP config paths from its own facts table, and
// scripts/test-facet-docs-facts.mjs asserts the two tables are equal — the
// docs cannot drift from the shipped CLI.
// Accepted spellings for --target. The shipped table keys are the canonical
// ids; anything else is matched case-insensitively so `--target CC` (the form
// the help used to advertise) lands on claude-code instead of erroring.
const TARGET_ALIASES = { cc: "claude-code" };
function normalizeTarget(target) {
  const key = String(target ?? "").trim().toLowerCase();
  return TARGET_ALIASES[key] ?? key;
}

const SKILLS_SUBDIR = {
  "claude-code": ".claude",
  cursor: ".cursor",
  zcode: ".zcode",
  codex: ".codex",
  "gemini-cli": ".gemini",
  // WorkBuddy's user-level skills directory is `.workbuddy/skills` — verified on
  // a real install (2026-10-30): a probe SKILL.md placed there appeared in the
  // client's own `.skill-list-cache.json` with `source: "userSettings"`, while
  // the same probe under `~/.codebuddy/skills` was NOT picked up. The client's
  // code agrees (`createSkillsService`: join(resolveWorkbuddyConfigDir(), "skills")).
  // The docs' Project page mentions `.codebuddy/skills/` for repository-scoped
  // code-development config; that is a DIFFERENT surface from the user-level
  // skill list this target writes, and it is not what the client scans for
  // user skills. MCP config lives apart too — see MCP_TARGETS below.
  workbuddy: ".workbuddy",
  // qwen-code reads user skills from ~/.qwen/skills (verified on a real install
  // 2026-11-27: the dir exists and already holds user skills on this machine)
  // and MCP from ~/.qwen/settings.json mcpServers — the same {httpUrl, headers}
  // entry shape as gemini-cli. Yongyi's adapter already targeted .qwen; the CLI
  // simply never listed the target, which is why the matrix called it "half
  // support" (memory worked, skills/MCP did not).
  qwen: ".qwen",
  // opencode: verified against 1.17.3/1.19.6 docs + a real install. It also
  // auto-discovers ~/.claude/skills and ~/.agents/skills (compatibility
  // sources), so a claude-target install is visible to opencode too; this
  // target writes the native location.
  opencode: ".config/opencode",
  // qoder's own `skills install --scope user` lands here. We still record the
  // dotdir so targetDir() can report it, but the install path for qoder goes
  // through its CLI rather than a file write (see install()).
  qoder: ".qoder",
  // trae-agent (bytedance/trae-agent, the official CLI) has no skill-discovery
  // directory convention of its own; skills are plain markdown we can point a
  // config at. Record the checkout's expected sibling so targetDir() reports it.
  trae: ".trae",
  // pi: user skills live in the agent dir (PI_CODING_AGENT_DIR, default ~/.pi/agent);
  // it also discovers ~/.agents/skills. MCP is <agent-dir>/mcp.json.
  pi: ".pi/agent",
  // openclaw: node-hosted skills under the active state dir.
  openclaw: ".openclaw",
  // hermes: user skills dir (its CLI also takes --skills <dir>).
  hermes: ".hermes",
};

// FACET_HOME redirects every user-level path (skills targets, MCP configs,
// credentials) — the test seam; unset means the real home.
const HOME = () => process.env.FACET_HOME || homedir();

// ── harness auto-discovery (facet-cli-local-host 2.1) ──────────────────────
// D2: discovery is a directory scan, not a process probe. The map already
// exists — SKILLS_SUBDIR is every target's user-level dotdir — so a harness is
// "installed" iff its dotdir exists. No spawn, no version check, no side effect.
// Detection is opt-in for install/chat; `--target`/`--harness` override it.
export function detectInstalledHarnesses({ home = HOME(), exists = existsSync } = {}) {
  return Object.entries(SKILLS_SUBDIR)
    .map(([target, subdir]) => ({ target, subdir, dir: path.join(home, subdir) }))
    .filter((hit) => exists(hit.dir));
}

// Each target's native MCP configuration: where the file lives and what one
// server entry looks like carrying the wgk- key as an Authorization header.
// Shapes verified against live 2026 conventions:
//   claude-code ~/.claude.json {type,url,headers} · cursor ~/.cursor/mcp.json {url,headers}
//   zcode ~/.zcode/cli/config.json mcp.servers {type,url,headers} ·
//   gemini-cli ~/.gemini/settings.json {httpUrl,headers} · codex ~/.codex/config.toml
//   [mcp_servers.<name>] url= http_headers=
const MCP_TARGETS = {
  "claude-code": {
    userFile: () => path.join(HOME(), ".claude.json"),
    projectFile: (dir) => path.join(dir, ".mcp.json"),
    json: { container: (doc) => doc, key: "mcpServers" },
    entry: (url, headers) => ({ type: "http", url, headers }),
  },
  cursor: {
    userFile: () => path.join(HOME(), ".cursor", "mcp.json"),
    projectFile: (dir) => path.join(dir, ".cursor", "mcp.json"),
    json: { container: (doc) => doc, key: "mcpServers" },
    entry: (url, headers) => ({ url, headers }),
  },
  zcode: {
    userFile: () => path.join(HOME(), ".zcode", "cli", "config.json"),
    json: { container: (doc) => (doc.mcp ??= {}), key: "servers" },
    entry: (url, headers) => ({ type: "http", url, headers }),
  },
  "gemini-cli": {
    userFile: () => path.join(HOME(), ".gemini", "settings.json"),
    json: { container: (doc) => doc, key: "mcpServers" },
    entry: (url, headers) => ({ httpUrl: url, headers }),
  },
  qwen: {
    userFile: () => path.join(HOME(), ".qwen", "settings.json"),
    json: { container: (doc) => doc, key: "mcpServers" },
    entry: (url, headers) => ({ httpUrl: url, headers }),
  },
  // opencode keeps MCP under the "mcp" key. The entry shape moved between
  // versions: 1.x docs show {mcp:{servers:{<name>:{type:"remote",url,headers}}}},
  // while a real 1.17.3 install uses {mcp:{<name>:{type:"remote",url,headers}}}.
  // Write the flat form (the one observed working on a real install); if a
  // future version nests it, the entry is still valid JSON and easy to migrate.
  opencode: {
    userFile: () => path.join(HOME(), ".config", "opencode", "opencode.json"),
    json: { container: (doc) => doc, key: "mcp" },
    entry: (url, headers) => ({ type: "remote", url, headers, enabled: true }),
  },
  // qoder manages MCP itself (`qodercli mcp add-json`), which writes into its
  // own store rather than a file we can safely hand-edit. The CLI path is
  // recorded so writeMcpConfig can delegate instead of writing JSON here.
  qoder: {
    // The executable is `qodercli`, not the target id — spawn uses this.
    command: "qodercli",
    cli: (url, headers, name) => ["mcp", "add-json", name, JSON.stringify({ type: "http", url, headers }), "--scope", process.env.FACET_QODER_SCOPE || "user"],
  },
  // pi: mcp.json maps name -> {url, headers}; no wrapper object.
  pi: {
    userFile: () => path.join(HOME(), ".pi", "agent", "mcp.json"),
    json: { container: (doc) => doc, key: null },
    entry: (url, headers) => ({ url, headers }),
  },
  // openclaw embedded/exec turns read mcp.servers (nodeHost.mcp.servers only
  // feeds the Gateway, so exec never sees it). streamable-http + headers.
  openclaw: {
    userFile: () => path.join(HOME(), ".openclaw", "openclaw.json"),
    json: {
      container: (doc) => {
        doc.mcp ??= { servers: {} };
        doc.mcp.servers ??= {};
        return doc.mcp.servers;
      },
      key: null,
    },
    entry: (url, headers) => ({ url, transport: "streamable-http", headers }),
  },
  // hermes keeps MCP in ~/.hermes/config.yaml (YAML, not JSON). Shaped like the
  // vendor docs (`mcp_servers.<name>.{url,headers}`); written by a real YAML
  // parser, not string splicing. (`hermes mcp add --url --auth header` also
  // exists as the vendor-owned writer; that needs a token prompt we cannot
  // answer headlessly, so we write the file directly.)
  hermes: {
    userFile: () => path.join(HOME(), ".hermes", "config.yaml"),
    yaml: { container: (doc) => (doc.mcp_servers ??= {}) },
    entry: (url, headers) => ({ url, headers }),
  },
  // trae-agent's CLI only speaks stdio MCP (its http_url path raises
  // NotImplementedError), so a remote server is reached through supergateway,
  // which terminates HTTP and pipes JSON-RPC over stdio. Its config is YAML at
  // trae_config.yaml with a top-level mcp_servers map plus an allow list.
  trae: {
    userFile: () => path.join(HOME(), ".trae", "trae_config.yaml"),
    yaml: {
      container: (doc) => {
        // trae-agent only enables servers named in allow_mcp_servers; a server
        // written without it is discovered-but-unusable.
        doc.allow_mcp_servers ??= [];
        doc.mcp_servers ??= {};
        return doc.mcp_servers;
      },
      allow: (doc, name) => {
        doc.allow_mcp_servers ??= [];
        const list = doc.allow_mcp_servers;
        if (!list.includes(name)) list.push(name);
      },
    },
    entry: (url, headers) => ({
      command: "npx",
      args: ["-y", "supergateway", "--streamableHttp", url, "--oauth2Bearer", String(headers.Authorization || "").replace(/^Bearer\s+/, "")],
    }),
  },
  codex: {
    userFile: () => path.join(HOME(), ".codex", "config.toml"),
    toml: true,
  },
  // WorkBuddy keeps both skills and MCP under its own dotdir: skills at
  // ~/.workbuddy/skills (see SKILLS_SUBDIR) and MCP at
  // ~/.workbuddy/mcp.json (its MCP guide; client code getMcpConfigPath() =
  // <configDir>/mcp.json). Same root, not two — verified on a real install
  // 2026-10-30, which also disproved the earlier ".codebuddy" reading.
  // Remote transport is declared explicitly (type "http"). TWO connection
  // forms:
  //  - entry(): header-keyed (wgk- caller key) — the working path on 5.9.3,
  //    also what headless/CI callers use.
  //  - entryOauth(): keyless — the client's own connector-template shape
  //    (`oauth.clientId` short-circuits DCR on the connector/plugin paths,
  //    per the shipped app.asar). The USER-level mcp.json loader does not yet
  //    consume this block on 5.9.3 (parseMcpServerEntry drops it), so the
  //    written entry is the forward-compatible form; see the keyless-lane
  //    note above DEFAULT_OAUTH_CLIENT_ID. Tokens would live in the CLIENT's
  //    encrypted store, never in this file.
  workbuddy: {
    userFile: () => path.join(HOME(), ".workbuddy", "mcp.json"),
    projectFile: (dir) => path.join(dir, ".workbuddy", "mcp.json"),
    json: { container: (doc) => doc, key: "mcpServers" },
    entry: (url, headers) => ({ type: "http", url, headers }),
    entryOauth: (url, clientId, scope) => ({
      type: "http",
      url,
      oauth: { name: "facet", clientId, scope },
    }),
  },
};

function readJsonFile(file) {
  return readFile(file, "utf8").then((t) => JSON.parse(t)).catch(() => ({}));
}

// Upsert one JSON MCP entry; returns the file path written.
async function upsertJsonMcp(file, container, key, name, entry) {
  const doc = await readJsonFile(file);
  const box = container(doc);
  // key === null means the container itself is the name->entry map (pi's
  // mcp.json, openclaw's mcp.servers) rather than a wrapper that holds it.
  if (key !== null) box[key] ??= {};
  const target = key === null ? box : box[key];
  target[name] = entry;
  const existed = await stat(file).then(() => true).catch(() => false);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  if (!existed) await chmod(file, 0o600); // the file now carries the caller key
  return file;
}

// Upsert one entry into a YAML config (hermes). Parsed, not string-spliced: text
// markers in YAML silently match the wrong block (a text-split once deleted a
// whole ConfigMap), and js-yaml round-trips the rest of the file untouched.
async function upsertYamlMcp(file, spec, name, entry) {
  const YAML = (await import("js-yaml")).default;
  const existed = await stat(file).then(() => true).catch(() => false);
  const doc = existed ? (YAML.load(await readFile(file, "utf8")) ?? {}) : {};
  spec.container(doc)[name] = entry;
  spec.allow?.(doc, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, YAML.dump(doc, { lineWidth: -1 }), "utf8");
  if (!existed) await chmod(file, 0o600);
  return file;
}

// Upsert one [mcp_servers.<name>] TOML block; returns the file path written.
async function upsertTomlMcp(file, name, url, headers) {
  const block = [
    `[mcp_servers.${name}]`,
    `url = "${url}"`,
    `http_headers = { ${Object.entries(headers).map(([k, v]) => `"${k}" = "${v}"`).join(", ")} }`,
    "",
  ].join("\n");
  const existed = await stat(file).then(() => true).catch(() => false);
  let text = existed ? await readFile(file, "utf8") : "";
  const re = new RegExp(`\\[mcp_servers\\.${name}\\][^\\[]*`, "s");
  if (re.test(text)) text = text.replace(re, block);
  else text = text.replace(/\s*$/, "\n") + (text.trim() ? "\n" : "") + block;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, "utf8");
  if (!existed) await chmod(file, 0o600);
  return file;
}

// One resolution per reference, taken from the pack detail the server resolved
// (openspec: pack-face-references). The CLI never builds `${registry}/<name>/mcp`
// itself — for a face that would land on the backend's full tool surface.
function referenceEndpoint(ref) {
  const url = ref?.resolvedEndpoint;
  return typeof url === "string" && url ? url : null;
}

function isBuiltinLocal(ref) {
  return ref?.resolvedKind === "builtin-local";
}

// Write the pack's MCP references into the target's native config. Returns the
// files written plus the references the server gave no resolution for (those
// are reported honestly, never guessed). Project-level writes go to whichever
// targets declare a projectFile (CC: <dir>/.mcp.json, WorkBuddy:
// <dir>/.workbuddy/mcp.json); the rest are user-level only.
async function writeMcpConfig(target, { servers, key, project, oauth }) {
  const t = MCP_TARGETS[target];
  if (!t) throw new Error(tmsgT("目标「{0}」没有 MCP 配置约定", [target]));
  if (oauth && !t.entryOauth) {
    throw new Error(tmsgT("目标「{0}」未证实免键(OAuth)连接面——免键车道目前仅 workbuddy；其余目标用 wgk- 调用键（facet connect 铸键）。", [target]));
  }
  const files = [];
  const unresolved = [];
  for (const s of servers) {
    if (isBuiltinLocal(s)) {
      // 内置能力：只在该平台宿主内可用，不写入第三方 harness 配置。
      unresolved.push(`「${s.registryName}」内置能力仅在该平台宿主内可用`);
      continue;
    }
    const url = referenceEndpoint(s);
    if (!url) {
      // 服务端未给出解析端点：如实报告，不本地拼 `${registry}/${name}/mcp`
      // （那对 face 会静默接到后端全集，正是本能力要拦的形态）。
      unresolved.push(`「${s.registryName}」服务端未给出解析端点——不本地猜测，未写入`);
      continue;
    }
    if (oauth) {
      if (!t.json) throw new Error(tmsgT("目标「{0}」的免键(OAuth)写入面只有 JSON 形态；YAML 目标请用 wgk- 调用键", [target]));
      const clientId = typeof oauth === "string" ? oauth : DEFAULT_OAUTH_CLIENT_ID;
      const entry = t.entryOauth(url, clientId, DEFAULT_OAUTH_SCOPE);
      const file = project && t.projectFile ? t.projectFile(project) : t.userFile();
      files.push(await upsertJsonMcp(file, t.json.container, t.json.key, s.registryName, entry));
      continue;
    }
    const headers = { Authorization: `Bearer ${key}` };
    // Targets that own their own config store (qoder) are driven through their
    // CLI instead of a hand-written file: their docs state the provider/MCP
    // registry is account-scoped, so a file we write may never be read.
    if (t.cli) {
      const { spawnSync } = await import("node:child_process");
      const cmd = t.command ?? target;
      const r = spawnSync(cmd, t.cli(url, headers, s.registryName), { encoding: "utf8", shell: process.platform === "win32" });
      const cliOut = String(r.stderr || r.stdout || "");
      // qodercli upserts the entry and then exits non-zero with "already
      // exists" when the key pre-existed (idempotency bug, verified 2026-12-02).
      // The entry IS written, so this is success, not a refusal.
      if (r.status !== 0 && !/already exists/i.test(cliOut)) {
        throw new Error(tmsgT("{0} 拒绝写入 MCP 配置：{1}", [cmd, cliOut.trim().slice(0, 200)]));
      }
      files.push(`${cmd} mcp add-json ${s.registryName}`);
      continue;
    }
    if (t.yaml) files.push(await upsertYamlMcp(t.userFile(), t.yaml, s.registryName, t.entry(url, headers)));
    else if (t.toml) files.push(await upsertTomlMcp(t.userFile(), s.registryName, url, headers));
    else {
      const file = project && t.projectFile ? t.projectFile(project) : t.userFile();
      files.push(await upsertJsonMcp(file, t.json.container, t.json.key, s.registryName, t.entry(url, headers)));
    }
  }
  return { files, unresolved };
}

function targetDir({ target, project }) {
  const dotdir = SKILLS_SUBDIR[target];
  if (!dotdir) {
    throw new Error(tmsgT("不支持的目标「{0}」——支持：{1}", [target, Object.keys(SKILLS_SUBDIR).join("、")]));
  }
  const root = project ? path.resolve(project) : HOME();
  return { dir: path.join(root, dotdir, "skills"), scope: project ? "项目级" : "用户级" };
}

async function fetchJson(url) {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  return r.json();
}

// ── connect: 生态调用键（add-ecosystem-bridge） ─────────────────────────────
// The external developer's surface: mint a wgk- caller key in the registry
// console (browser), paste it, have the CLI verify it live against the
// registry and store it locally (0600). Installs then offer to write editor
// MCP configuration carrying this key. The key never travels anywhere but
// the registry it belongs to.

export function credentialsPath() {
  return process.env.FACET_CREDENTIALS_PATH || path.join(HOME(), ".facet", "credentials.json");
}

// ── Install records (add-facet-cli-update, F2.3) ───────────────────────────────
// The update path's single source of truth: which packs are installed where,
// at which snapshot version. Skill frontmatter carries no version, so a
// local record is the only reliable map; re-running install re-enrolls.
export function installedPath() {
  return process.env.FACET_INSTALLED_PATH || path.join(HOME(), ".facet", "installed.json");
}

async function loadInstalled() {
  try {
    const doc = JSON.parse(await readFile(installedPath(), "utf8"));
    return Array.isArray(doc?.installs) ? doc.installs : [];
  } catch {
    return [];
  }
}

async function saveInstalled(installs) {
  await mkdir(path.dirname(installedPath()), { recursive: true });
  await writeFile(installedPath(), JSON.stringify({ installs }, null, 2) + "\n", "utf8");
}

const installKey = (r) => `${r.packId}\u0000${r.target}\u0000${r.scope}\u0000${r.project ?? ""}`;

// Skill-routing state is subscriber-local, like the cell preference: a pack
// cannot force routing. The server may hand down the same state in a future
// payload; until then this file is the CLI's own source of truth.
export function skillRouterStatePath() {
  return process.env.FACET_SKILL_ROUTER_STATE || path.join(HOME(), ".facet", "skill-router.json");
}

export async function readSkillRouterState() {
  try {
    const doc = JSON.parse(await readFile(skillRouterStatePath(), "utf8"));
    return {
      enabled: doc?.enabled === true,
      direct: Array.isArray(doc?.direct) ? doc.direct.filter((n) => typeof n === "string" && n) : [],
    };
  } catch {
    return { enabled: false, direct: [] };
  }
}

export async function writeSkillRouterState(state) {
  const next = { enabled: state.enabled === true, direct: Array.isArray(state.direct) ? state.direct.filter((n) => typeof n === "string" && n) : [] };
  await mkdir(path.dirname(skillRouterStatePath()), { recursive: true });
  await writeFile(skillRouterStatePath(), JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

// ── Slim manifest for the install ledger (facet-pack-command-surface D1) ────
// The ledger row answers "what did I install" without a network call: roles,
// commands and MCP references — enough for `facet packs` to list and for
// `facet cmd` to run a declared command offline. It is a PROJECTION, not the
// pack: history/i18n/long copy never ride along, and prompt/persona text is
// stored verbatim (a truncated prompt would run a different command).
function slimString(value) {
  return typeof value === "string" && value.trim() ? value : null;
}

export function slimManifest(manifest, { name = null, version = null } = {}) {
  const m = manifest && typeof manifest === "object" ? manifest : {};
  const list = (v) => (Array.isArray(v) ? v : []);
  const agents = list(m.agents)
    .filter((a) => a && typeof a.id === "string" && a.id)
    .map((a) => ({
      id: a.id,
      name: slimString(a.name),
      persona: slimString(a.persona),
      // The role's resource narrowing (skills / mcpServers / mcpTools / lineage)
      // decides what an offline run materializes. Dropping it would silently
      // widen a narrowed role to the whole pack — a wrong answer that looks right.
      ...(a.resources && typeof a.resources === "object" ? { resources: a.resources } : {}),
    }));
  // Single-persona packs declare `instructions` as a STRING; packAgents turns
  // that into one synthetic "default" role. Keep that role in the ledger or an
  // offline `facet cmd` would answer "no role to run" for a pack that has one.
  const personaText = typeof m.instructions === "string" ? m.instructions.trim() : "";
  if (agents.length === 0 && personaText) {
    agents.push({ id: "default", name: name ?? slimString(m.name), persona: personaText });
  }
  return {
    name: name ?? slimString(m.name),
    version: version != null ? String(version) : m.version != null ? String(m.version) : null,
    skills: list(m.skills)
      .filter((s) => s && typeof s.name === "string" && s.name)
      .map((s) => ({ name: s.name, description: slimString(s.description) })),
    agents,
    commands: list(m.commands)
      .filter((c) => c && typeof c.name === "string" && c.name)
      .map((c) => ({ name: c.name, description: slimString(c.description), prompt: slimString(c.prompt) })),
    mcpServers: list(m.mcpServers)
      .filter((s) => s && typeof s.registryName === "string" && s.registryName)
      .map((s) => ({
        registryName: s.registryName,
        allowTools: Array.isArray(s.allowTools) ? s.allowTools.filter((t) => typeof t === "string") : null,
      })),
  };
}

async function recordInstall(rec) {
  const installs = await loadInstalled();
  const key = installKey(rec);
  const next = installs.filter((r) => installKey(r) !== key);
  next.push(rec);
  await saveInstalled(next);
}

// The snapshot write path shared by install and update — an update's bytes
// are a fresh install's bytes by construction.
async function writeSkillSnapshot(base, detail, dir, { quiet = false, harness = null, collect = null } = {}) {
  const version = detail.version;
  const skills = detail.manifest?.skills ?? [];
  let ok = 0;
  for (const skill of skills) {
    const mdUrl = `${base}/api/packs/${encodeURIComponent(detail.id)}/versions/${version}/skills/${encodeURIComponent(skill.name)}.md`;
    const r = await fetch(mdUrl, { headers: { Accept: "text/markdown" } });
    if (!r.ok) {
      console.log(tmsgT("  ✗ {0} — 下载失败 HTTP {1}", [skill.name, r.status]));
      continue;
    }
    const body = await r.text();
    const skillDir = path.join(dir, skill.name);
    await mkdir(skillDir, { recursive: true });
    const skillFile = path.join(skillDir, "SKILL.md");
    await writeFile(skillFile, body, "utf8");
    if (collect) collect.push(skillFile);
    // Ledger entry: skills are a directory, so the hash is the tree digest.
    // Without this an uninstall has no way to tell the pack's skill dirs from
    // directories the user made themselves.
    if (harness) {
      appliedLedger.record({
        harness, kind: "skills", path: skillDir, hash: appliedLedger.hashTree(skillDir),
        packId: detail.id, version: String(version),
      });
    }
    if (!quiet) console.log(`  ✓ ${path.join(skillDir, "SKILL.md")}`);
    ok += 1;
  }
  return ok;
}

// ── First-party capability packs (facet-capability-skills) ──────────────────
// Facet/tide ship their "how to use me from any harness" skills as packs WITH
// the CLI (local, no market round-trip): load via loadLocalPack + loadPackSkill,
// write into the target's catalog skillsDir with an applied-ledger entry — the
// same landing discipline writeSkillSnapshot uses, so uninstall retracts them.
function firstPartyPacksRoot() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const cand of [path.join(here, "dist", "guides"), path.join(here, "..", "..", "packs")]) {
    if (existsSync(path.join(cand, "facet-guide", "manifest.json"))) return cand;
  }
  return null;
}

// New capability = add a name here + a packs/<name>/ dir; landing is generic.
export const FIRST_PARTY_GUIDES = Object.freeze(["facet-guide", "tide-guide"]);

async function installFirstPartyPack(packId, root, { harness, project = null } = {}) {
  const packFile = path.join(root, packId, "manifest.json");
  const pack = loadLocalPack(packFile);
  const { dir, scope } = targetDir({ target: harness, project });
  const skills = Array.isArray(pack.manifest?.skills) ? pack.manifest.skills : [];
  const written = [];
  for (const s of skills) {
    const resolved = await loadPackSkill(pack, s);
    if (!resolved.body) { written.push({ name: s.name, status: "skipped", reason: `正文不可得（${resolved.bodySource}）` }); continue; }
    const skillDir = path.join(dir, s.name);
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, "SKILL.md"), resolved.body, "utf8");
    appliedLedger.record({ harness, kind: "skills", path: skillDir, hash: appliedLedger.hashTree(skillDir), packId: pack.id, version: String(pack.version) });
    written.push({ name: s.name, status: "written", path: path.join(skillDir, "SKILL.md") });
  }
  return { packId: pack.id, scope, written };
}

// Install the first-party guides into one harness. Returns per-pack results;
// never throws on a missing pack (reports absent), so connect stays honest.
export async function installFirstPartyGuides({ harness, project = null, withPacks = null } = {}) {
  const root = firstPartyPacksRoot();
  if (!root) return { root: null, results: [], reason: "第一方能力包未随 CLI 提供（repo 与 dist 都没找到）" };
  const ids = Array.isArray(withPacks) && withPacks.length ? withPacks : FIRST_PARTY_GUIDES;
  const results = [];
  for (const id of ids) {
    if (!existsSync(path.join(root, id, "manifest.json"))) { results.push({ packId: id, status: "absent" }); continue; }
    results.push(await installFirstPartyPack(id, root, { harness, project }));
  }
  return { root, results };
}

/**
 * Skill-routing stubs for one editor target. The target's catalog capability
 * decides whether to write at all: an undeclared target keeps every skill
 * direct and is told so, rather than having a guessed path written for it.
 */
export async function installRouterStubs(target, { dir, skills, directOverrides = [], routerState = null, quiet = false } = {}) {
  const say = quiet ? { log() {} } : console;
  const capability = skillRouterCapability(target);
  if (!capability) {
    say.log("  · 技能路由：该目标不支持技能路由（catalog 未声明 skillRouter），保留全直连，未写入猜测路径");
    return { written: 0, reason: "unsupported" };
  }
  const state = routerState ?? await readSkillRouterState();
  if (!state.enabled) return { written: 0, reason: "routing off" };
  const installedNames = new Set((skills ?? []).map((s) => s.name));
  let existing = [];
  try {
    existing = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== ".skill-router-stubs" && !installedNames.has(e.name))
      .map((e) => e.name);
  } catch { /* fresh target */ }
  const rows = (skills ?? []).map((s) => ({
    name: s.name,
    description: s.description || "",
    dir: path.join(dir, s.name),
  }));
  const routed = skillRouter.routedSkills({ skills: rows, directOverrides, targetExistingNames: existing });
  if (routed.length === 0) return { written: 0, reason: "no routed skills" };
  const routerRoot = path.join(dir, "skill-router");
  skillRouter.buildRouterRoot({ name: "skill-router", skills: routed, root: routerRoot, harness: target });
  if (capability.stub === "commands-dir") {
    const commandsDir = resolveHomePath(capability.dir, null);
    const out = skillRouter.writeRouterCommandStubs({ dir: commandsDir, skills: routed, harness: target });
    if (out.written) say.log(`  ✓ 技能路由：${out.written} 个命令 stub 写入 ${commandsDir}`);
    return out;
  }
  const stubRoot = path.join(dir, ".skill-router-stubs");
  const out = skillRouter.writeRoutingStubs({
    root: stubRoot,
    skills: routed,
    readers: [target],
    understands: () => capability.stub === "skill-frontmatter",
  });
  if (out.written) say.log(`  ✓ 技能路由：${out.written} 个用户可调用 stub 写入 ${stubRoot}`);
  else say.log(`  · 技能路由：未写 stub — ${out.reason || "unknown reason"}`);
  return out;
}

// ── Declarative modules (§4.1/§4.2/§4.3) ────────────────────────────────────
// Write the four module kinds into the landing spots the harness catalog
// declares, one managed block per (kind, pack) so two packs in one file do not
// overwrite each other. Returns {written, skipped}.
async function writeModuleSnapshot(detail, { harness, project, quiet = false }) {
  const manifest = detail.manifest ?? {};
  const version = String(detail.version);
  const written = [];
  const skipped = [];
  for (const kind of FACET_MODULE_KINDS) {
    const entries = moduleEntries(manifest, kind);
    if (entries.length === 0) continue;
    const declared = moduleTarget(harness, kind);
    if (!declared) {
      // Honesty-degrade: the harness's catalog record names no location, so
      // there is nowhere to put it. Guessing a path is how a pack lands in a
      // directory nobody reads and looks installed.
      skipped.push(kind);
      if (!quiet) console.log(tmsgT("  · {0}：该 harness 不支持（catalog 未声明落点），已跳过", [kind]));
      continue;
    }
    const target = resolveHomePath(declared, project);
    if (kind === "instructions") {
      await mkdir(path.dirname(target), { recursive: true });
    } else {
      await mkdir(target, { recursive: true });
    }
    for (const entry of entries) {
      const file = moduleFilePath(kind, entry, target, harness);
      const { marker, text, ledgerText } = renderModuleEntry(kind, entry, { packId: detail.id, harness });
      let current = "";
      try { current = await readFile(file, "utf8"); } catch (err) { if (err?.code !== "ENOENT") throw err; }
      await writeFile(file, upsertModuleBlock(current, marker, text), "utf8");
      const block = (ledgerText ?? text).trimEnd();
      appliedLedger.record({
        harness, kind, path: file, hash: appliedLedger.hashOf(block), marker,
        packId: detail.id, version,
      });
      written.push(file);
      if (!quiet) console.log(`  ✓ ${kind}: ${file}`);
    }
  }
  return { written, skipped };
}

// `~` in a catalog landing spot is the user's home; a project-level install
// re-roots it under the project. Both forms are declared paths, never guesses.
function resolveHomePath(declared, project) {
  const p = String(declared);
  const rel = p.startsWith("~/") ? p.slice(2) : p;
  if (!p.startsWith("~/")) return p;
  return project ? path.join(path.resolve(project), rel) : path.join(HOME(), rel);
}

// ── credentials: 域分存（tide-facet-harness-byok D3） ────────────────────────
// The old file was one flat {key} slot shared by both key domains; a sk- model
// key written next to a wgk- tool key made "what do I have" ambiguous and the
// two domains could overwrite each other. The new shape keeps the domains in
// separate namespaces: {tool_keys: {...}, model_keys: {...}} plus per-domain
// metadata. Reads migrate the legacy flat shape by prefix (idempotent, no key
// lost); writes always go back domain-grouped.
export async function loadCredentials() {
  let doc = null;
  try {
    doc = JSON.parse(await readFile(credentialsPath(), "utf8"));
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  const { doc: domains, changed } = migrateCredentialsDoc(doc);
  if (changed) {
    // Idempotent write-back: the migrated shape has tool_keys/model_keys, so a
    // second read sees the new shape and does not re-migrate. Best-effort — a
    // read-only home still returns the migrated view.
    await saveCredentials(domains).catch(() => {});
  }
  return domains;
}

async function saveCredentials(doc) {
  const file = credentialsPath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(file, 0o600); // mode only applies at creation; enforce on rewrite too
}

export async function clearCredentials() {
  await rm(credentialsPath(), { force: true });
}

// Flat legacy → domain split. wgk- → tool_keys, sk- → model_keys, anything
// else keeps its key in model_meta.legacy rather than being dropped or
// misfiled. Metadata fields (registry/verifiedAt/servers) ride along in
// tool_meta so connect --show still prints what it always printed.
export function migrateCredentialsDoc(doc) {
  const obj = doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  if (obj.tool_keys || obj.model_keys) {
    return {
      doc: {
        tool_keys: obj.tool_keys && typeof obj.tool_keys === "object" ? obj.tool_keys : {},
        model_keys: obj.model_keys && typeof obj.model_keys === "object" ? obj.model_keys : {},
        tool_meta: obj.tool_meta && typeof obj.tool_meta === "object" ? obj.tool_meta : {},
        model_meta: obj.model_meta && typeof obj.model_meta === "object" ? obj.model_meta : {},
      },
      changed: false,
    };
  }
  const out = { tool_keys: {}, model_keys: {}, tool_meta: {}, model_meta: {} };
  const k = typeof obj.key === "string" ? obj.key : null;
  if (k) {
    if (k.startsWith("wgk-")) out.tool_keys.default = k;
    else if (k.startsWith("sk-")) out.model_keys.default = k;
    else out.model_meta.legacy = k; // unknown prefix: keep, never guess a domain
  }
  out.tool_meta = {
    registry: typeof obj.registry === "string" ? obj.registry : null,
    verifiedAt: typeof obj.verifiedAt === "string" ? obj.verifiedAt : null,
    servers: Array.isArray(obj.servers) ? obj.servers.filter((s) => typeof s === "string") : [],
  };
  return { doc: out, changed: true };
}

/** The tool-face key from a domain doc (null when none). */
export function toolKeyOf(doc) {
  const keys = doc?.tool_keys;
  if (!keys || typeof keys !== "object") return null;
  for (const v of Object.values(keys)) if (typeof v === "string" && v) return v;
  return null;
}

/** The model-face key from a domain doc (null when none). */
export function modelKeyOf(doc) {
  const keys = doc?.model_keys;
  if (!keys || typeof keys !== "object") return null;
  for (const v of Object.values(keys)) if (typeof v === "string" && v) return v;
  return null;
}

/** Clear only the tool domain (facet connect --clear owns tool keys, never model). */
export async function clearToolCredentials() {
  const doc = (await loadCredentials()) ?? { tool_keys: {}, model_keys: {}, tool_meta: {}, model_meta: {} };
  doc.tool_keys = {};
  doc.tool_meta = {};
  if (!Object.keys(doc.model_keys).length && !Object.keys(doc.model_meta).length) {
    await clearCredentials();
    return;
  }
  await saveCredentials(doc);
}

/** Mirror the model key into credentials.json (single model store: llm-key.json). */
async function mirrorModelKey(doc) {
  const domains = (await loadCredentials()) ?? { tool_keys: {}, model_keys: {}, tool_meta: {}, model_meta: {} };
  if (typeof doc?.key === "string" && doc.key) {
    domains.model_keys = { default: doc.key };
    domains.model_meta = { router: doc.router ?? null, name: doc.name ?? null, groupId: doc.groupId ?? null, verifiedAt: doc.verifiedAt ?? null };
  } else {
    delete domains.model_keys.default;
  }
  await saveCredentials(domains);
}

export function maskKey(key) {
  if (!key) return "（未存）";
  return key.length <= 8 ? key.slice(0, 4) + "…" : `${key.slice(0, 4)}…${key.slice(-4)}`;
}

// ── model key store (facet-key-provisioning 3.x) ────────────────────────────
// The sk- token-gateway key is a DIFFERENT domain from the wgk- tool key and
// gets its OWN file: storing it in credentials.json would make
// detectCredentials() see a tool key that is not one (the exact "two domains
// must not impersonate each other" the spec forbids). 0600, never in logs.
export function llmKeyPath() {
  return process.env.FACET_LLM_KEY_PATH || path.join(HOME(), ".facet", "llm-key.json");
}

async function loadLlmKey() {
  try {
    const doc = JSON.parse(await readFile(llmKeyPath(), "utf8"));
    if (typeof doc?.key === "string" && doc.key) return doc;
    return null;
  } catch {
    return null;
  }
}

async function saveLlmKey(doc) {
  const file = llmKeyPath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(file, 0o600);
  // Domain view (tide-facet-harness-byok D3): credentials.json mirrors the
  // model key into model_keys so `facet key --show` shows both domains from
  // one file. llm-key.json stays authoritative for the provider tier.
  await mirrorModelKey(doc);
}

// ── provider store (facet-cli-local-host 1.x): 用户自己的模型凭证 ────────────
// BYOK is first-class: {baseUrl, apiKey, model} live in ~/.facet/provider.json
// (0600) and a local session can run fully offline on them — no platform
// account, no network beyond the user's own endpoint. Resolution order (D3):
//   command/env explicit > provider.json > platform token key > none
// The platform tier is a convenience fallback (the sk- minted by
// `facet key provision`), and it is LABELLED as platform — never disguised as
// BYOK. `facet connect`'s wgk- is a tool-surface key in a different domain and
// is deliberately not read here (a wgk- cannot pay for model calls).
export const DEFAULT_PROVIDER_MODEL = "deepseek-v4-pro";
export const PROVIDER_ENV = {
  baseUrl: ["FACET_PROVIDER_BASE_URL"],
  apiKey: ["FACET_PROVIDER_API_KEY", "FACET_API_KEY"],
  model: ["FACET_PROVIDER_MODEL", "FACET_MODEL"],
};

export function providerPath(home = HOME()) {
  if (home === HOME() && process.env.FACET_PROVIDER_PATH) return process.env.FACET_PROVIDER_PATH;
  return path.join(home, ".facet", "provider.json");
}

export async function loadProviderFile(home = HOME()) {
  try {
    const doc = JSON.parse(await readFile(providerPath(home), "utf8"));
    const baseUrl = nonEmpty(doc?.baseUrl);
    const apiKey = nonEmpty(doc?.apiKey);
    if (!baseUrl || !apiKey) return null; // a half-written file is not a provider
    return { baseUrl: stripSlash(baseUrl), apiKey, model: nonEmpty(doc?.model), path: providerPath(home) };
  } catch {
    return null;
  }
}

async function saveProviderFile(doc, home = HOME()) {
  const file = providerPath(home);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(file, 0o600); // mode applies at creation only; enforce on rewrite
  return file;
}

export async function clearProviderFile(home = HOME()) {
  await rm(providerPath(home), { force: true });
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const stripSlash = (url) => String(url).replace(/\/+$/, "");

function envValue(names, env) {
  for (const name of names) {
    const v = nonEmpty(env?.[name]);
    if (v) return v;
  }
  return null;
}

function validateProviderBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(tmsgT("--base-url 不是合法 URL：{0}", [baseUrl]));
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(tmsgT("--base-url 只支持 http(s)：{0}", [baseUrl]));
  }
  return stripSlash(baseUrl);
}

// The only platform credential that can pay for model calls: the token-gateway
// sk- from `facet key provision` (llm-key.json). Read directly so a sandboxed
// `home` in tests resolves the file it actually wrote. The model_keys domain in
// credentials.json is a mirror of the same key (tide-facet-harness-byok D3), so
// a mirror-only state still resolves — never a wgk- tool key (different domain).
async function platformProvider(home = HOME()) {
  const file = home === HOME() ? llmKeyPath() : path.join(home, ".facet", "llm-key.json");
  let apiKey = null;
  let router = null;
  let model = null;
  try {
    const doc = JSON.parse(await readFile(file, "utf8"));
    apiKey = nonEmpty(doc?.key);
    router = nonEmpty(doc?.router) ? doc.router : null;
    model = nonEmpty(doc?.model);
  } catch {
    /* fall through to the domain mirror */
  }
  if (!apiKey && home === HOME()) {
    const domains = await loadCredentials();
    apiKey = modelKeyOf(domains);
    if (apiKey) router = domains?.model_meta?.router ?? null;
  }
  if (!apiKey) return null;
  return {
    baseUrl: stripSlash(router || DEFAULT_ROUTER),
    apiKey,
    model: model || null,
    origin: file,
  };
}

/**
 * Resolve the provider for a local session. Cascade is tier-level, never
 * field-mixing across credentials: flags > env > provider.json > platform.
 * A tier that supplies one of {baseUrl, apiKey} but not the other is an ERROR,
 * not a silent fall-through — otherwise a half-given --api-key would quietly
 * run on some other account's credential.
 *
 * Returns null when nothing is configured; callers must then print
 * providerMissingMessage() rather than reaching for a platform account.
 */
export async function resolveProvider({ flags = {}, env = process.env, home = HOME() } = {}) {
  const tiers = [];
  for (const [name, origin, src] of [
    ["explicit", "命令行参数", { baseUrl: nonEmpty(flags.baseUrl), apiKey: nonEmpty(flags.apiKey), model: nonEmpty(flags.model) }],
    ["env", "环境变量", { baseUrl: envValue(PROVIDER_ENV.baseUrl, env), apiKey: envValue(PROVIDER_ENV.apiKey, env), model: envValue(PROVIDER_ENV.model, env) }],
  ]) {
    // Cross-domain guard (tide-facet-harness-byok 1.2): a wgk- tool key can
    // never pay for model calls, whatever tier it arrives on.
    if (src.apiKey?.startsWith("wgk-")) {
      throw new Error(tmsg("wgk- 是工具面调用键，请用 `facet key tool` 管理；模型调用键请用 `facet key model` 或 `facet key provision`"));
    }
    const hasCred = Boolean(src.apiKey);
    const hasBase = Boolean(src.baseUrl);
    if (hasCred !== hasBase) {
      const missing = hasCred ? "baseUrl（--base-url / FACET_PROVIDER_BASE_URL）" : "apiKey（--api-key / FACET_PROVIDER_API_KEY）";
      throw new Error(tmsgT("{0}只给了一半凭证——补上 {1}（不猜、不落到别的账）", [origin, missing]));
    }
    if (hasCred && hasBase) tiers.push({ name, origin, ...src });
  }
  const file = await loadProviderFile(home);
  if (file) tiers.push({ name: "provider-file", origin: file.path, baseUrl: file.baseUrl, apiKey: file.apiKey, model: file.model });
  const platform = await platformProvider(home);
  if (platform) tiers.push({ name: "platform", origin: platform.origin, ...platform });

  if (tiers.length === 0) return null;
  const [winner] = tiers;
  const model = winner.model ?? tiers.find((t) => t.model)?.model ?? DEFAULT_PROVIDER_MODEL;
  const modelSource = winner.model ? winner.name : tiers.find((t) => t.model)?.name ?? "default";
  return {
    baseUrl: winner.baseUrl,
    apiKey: winner.apiKey,
    model,
    source: winner.name,
    origin: winner.origin,
    modelSource,
    platform: winner.name === "platform",
  };
}

export function providerMissingMessage(home = HOME()) {
  return [
    "未配置 provider——本地会话需要模型凭证（BYOK 优先；平台词元键只是可选便捷项）。",
    `  1) 你自己的（完全离线）：facet provider --base-url <url> --api-key <key> --model <name>`,
    `     → ${providerPath(home)}（0600）`,
    `  2) 环境变量：FACET_PROVIDER_BASE_URL + FACET_PROVIDER_API_KEY（可选 FACET_PROVIDER_MODEL）`,
    `  3) 平台词元键（会明说是平台账）：facet key provision → ${path.join(home, ".facet", "llm-key.json")}`,
    "  注：facet connect 铸的 wgk- 是工具面调用键，不能当模型凭证。",
  ].join("\n");
}

// Liveness check for an sk- key: the gateway answers /v1/models 200 with a key
// it recognises and 401 INVALID_API_KEY with one it does not. That is the same
// auth path chat uses (API key auth middleware), so a 200 is real evidence the
// key works for model calls, not just that the file exists.
export async function verifyLlmKey(router, key) {
  const r = await fetch(`${router}/v1/models`, { headers: { "x-api-key": key } }).catch((e) => {
    throw new Error(tmsgT("词元网关不可达：{0}", [e.cause?.code || e.message]));
  });
  if (r.status === 401 || r.status === 403) return { ok: false, status: r.status };
  if (!r.ok) return { ok: false, status: r.status };
  return { ok: true, status: r.status };
}

// Liveness = the key authenticates on the registry's own /api surface (patch
// keys ride Bearer on both MCP proxy and /api paths). Visible servers are
// best-effort: the read face is per-caller filtered, but an older registry
// without it must not fail the connect.
export async function verifyCallerKey(registry, key) {
  const headers = { Authorization: `Bearer ${key}` };
  const listed = await fetch(`${registry}/api/patch-keys`, { headers }).catch((e) => {
    throw new Error(tmsgT("注册处不可达：{0}", [e.cause?.code || e.message]));
  });
  if (listed.status === 401 || listed.status === 403) {
    throw new Error(tmsgT("键验活失败（HTTP {0}）——键无效、已吊销或无权访问，未存任何内容", [listed.status]));
  }
  if (!listed.ok) {
    throw new Error(tmsgT("键验活失败（HTTP {0}）——未存任何内容", [listed.status]));
  }
  let servers = null;
  try {
    // Paginated read (registry-list-completeness): one page is not the full
    // set. Best-effort stays best-effort — any failure here must not fail
    // the connect, and a walk that cannot complete still shows what it got.
    const PAGE = 500;
    const names = [];
    let offset = 0;
    for (let page = 0; page < 100; page += 1) {
      const r = await fetch(`${registry}/api/servers?limit=${PAGE}&offset=${offset}`, { headers });
      if (!r.ok) break;
      const doc = await r.json();
      const rows = Array.isArray(doc) ? doc : doc?.servers ?? [];
      names.push(...rows.map((s) => s?.name ?? s?.server?.name ?? s?.id).filter(Boolean));
      const total = Number.isFinite(Number(doc?.total_count)) ? Number(doc.total_count) : null;
      const hasNext =
        typeof doc?.has_next === "boolean"
          ? doc.has_next
          : total !== null
            ? names.length < total
            : rows.length >= PAGE;
      if (!hasNext || rows.length === 0) break;
      offset += rows.length;
    }
    if (names.length) servers = names;
  } catch { /* best-effort */ }
  return { servers };
}

async function readKeyFromStdin(prompt = "粘贴 wgk- 调用键（回车确认）：") {
  const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin });
  try {
    const k = (await rl.question(prompt)).trim();
    if (!k) throw new Error(tmsg("未读入输入"));
    return k;
  } finally {
    rl.close();
  }
}

// ── Device authorization (RFC 8628) — optional registry capability ─────────
// When the registry advertises device authorization, connect completes with
// no paste at all; otherwise the paste flow runs. The advertised access token
// is treated as the caller key and goes through the same live verification.
export async function discoverDeviceAuth(registry) {
  const r = await fetch(`${registry}/.well-known/oauth-authorization-server`, {
    headers: { Accept: "application/json" },
  }).catch(() => null);
  if (!r?.ok) return null;
  const doc = await r.json().catch(() => null);
  return doc?.device_authorization_endpoint && doc?.token_endpoint ? doc : null;
}

export async function deviceFlow(_registry, meta, { noOpen = false, onCode = () => {} } = {}) {
  // The registry's device endpoint only accepts clients it has registered; ops
  // can point this at one without a code change.
  const clientId = process.env.FACET_DEVICE_CLIENT_ID || "facet-cli";
  const da = await fetch(meta.device_authorization_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId }),
  }).catch(() => null);
  // A device endpoint we cannot use (unregistered client, 5xx, unreachable) is
  // not fatal: return null and let connectRun fall back to the paste lane.
  if (!da?.ok) {
    const detail = da ? await da.json().catch(() => ({})) : {};
    const why = da ? `HTTP ${da.status}${detail?.error ? `，${detail.error}` : ""}` : "不可达";
    console.log(tmsgT("设备授权起点失败（{0}）——回落到粘贴调用键。", [why]));
    return null;
  }
  const d = await da.json();
  onCode(d);
  console.log(tmsgT("打开并输入代码完成授权：{0}", [d.verification_uri]));
  if (d.user_code) console.log(tmsgT("用户代码：{0}", [d.user_code]));
  if (!noOpen && process.platform !== "win32") {
    const { execFile } = await import("node:child_process");
    const open = process.platform === "darwin" ? "open" : "xdg-open";
    execFile(open, [d.verification_uri_complete || d.verification_uri], () => {});
  }
  const intervalMs = Math.max(1, Number(d.interval) || 5) * 1000;
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const tr = await fetch(meta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: d.device_code,
        client_id: clientId,
      }),
    });
    const t = await tr.json().catch(() => ({}));
    if (tr.ok && t.access_token) return t.access_token;
    if (t.error === "authorization_pending" || t.error === "slow_down") continue;
    throw new Error(`设备授权未完成：${t.error || `HTTP ${tr.status}`}`);
  }
  throw new Error(tmsg("设备授权超时（5 分钟）"));
}

// ── auth: 免键连接（add-universal-keyless-mcp-auth D1/D2） ───────────────────
// Three lanes, chosen by the capability table rather than by hope:
//   L1 原生 OAuth   — write the static client id; the client authorizes.
//   L2 代持令牌     — we authorize, then write a SHORT access token into the
//                     target's static Authorization header. Needs no client
//                     OAuth support, so it covers every client that honours
//                     static headers (today: all six targets).
//   L3 调用键       — device-flow wgk-, unchanged.
// The L2 refresh token is kept in ~/.facet/oauth.json (0600) and is NEVER
// written into a client config — a client config gets an access token only.
const DEFAULT_AUTH_URL = process.env.FACET_AUTH_URL || "https://auth.finddatatech.cloud/oidc";

function oauthTokenPath() {
  return path.join(path.dirname(credentialsPath()), "oauth.json");
}

export async function loadOAuthToken() {
  try {
    const doc = JSON.parse(await readFile(oauthTokenPath(), "utf8"));
    if (typeof doc?.access_token === "string" && doc.access_token) return doc;
    return null;
  } catch {
    return null;
  }
}

export async function saveOAuthToken(doc) {
  const file = oauthTokenPath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(file, 0o600); // mode applies at creation only; enforce on rewrite
}

export async function clearOAuthToken() {
  await rm(oauthTokenPath(), { force: true });
}

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function decodeJwtClaims(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return null;
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  } catch {
    return null;
  }
}

/** Expiry/claims view of a stored token — what --status prints. */
export function describeToken(doc) {
  const claims = doc?.access_token ? decodeJwtClaims(doc.access_token) : null;
  let expiresAt = null;
  if (claims?.exp) expiresAt = new Date(claims.exp * 1000);
  else if (doc?.obtained_at && doc?.expires_in) expiresAt = new Date(doc.obtained_at + doc.expires_in * 1000);
  const expired = expiresAt ? expiresAt.getTime() <= Date.now() : false;
  return {
    claims,
    expiresAt,
    expired,
    minutesLeft: expiresAt ? Math.round((expiresAt.getTime() - Date.now()) / 60000) : null,
    renewable: typeof doc?.refresh_token === "string" && doc.refresh_token.length > 0,
    audience: claims?.aud ?? null,
    username: claims?.username ?? null,
    roles: Array.isArray(claims?.roles) ? claims.roles : [],
  };
}

// Standard authorization-code + PKCE, against a pre-registered static client.
// The callback is a random-port loopback (RFC 8252 port-agnostic matching), so
// the same registered URI works every run. `prompt=consent` is deliberate: our
// Logto only issues a refresh token when consent is forced (D4).
export async function pkceAuthorize({ authBase, clientId, scope, resource, noOpen = false, onAuthorizeUrl = null }) {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = crypto.randomBytes(8).toString("hex");

  const { codeP, redirectUri } = await new Promise((resolve) => {
    let settle;
    const codeP = new Promise((res, rej) => { settle = { res, rej }; });
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname !== "/oauth/callback") { res.writeHead(404).end(); return; }
      const err = u.searchParams.get("error");
      const code = u.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<p>${err ? `授权失败：${err}` : "授权完成，可以关闭此页面。"}</p>`);
      if (err) settle.rej(new Error(`授权被拒：${err}`));
      else if (code) settle.res(code);
      server.close();
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ codeP, redirectUri: `http://127.0.0.1:${server.address().port}/oauth/callback` });
    });
  });

  const url = new URL(`${authBase}/auth`);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", scope);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "consent");
  if (resource) url.searchParams.set("resource", resource);

  console.log(tmsgT("\n授权端点：{0}{1}　回调：{2}", [url.origin, url.pathname, redirectUri]));
  if (onAuthorizeUrl) {
    // Test seam: the caller drives the authorization URL itself (no browser).
    Promise.resolve(onAuthorizeUrl(url.toString())).catch(() => {});
  } else if (noOpen) {
    console.log(tmsgT("请手动打开下面的地址完成授权：\n{0}\n", [url.toString()]));
  } else {
    const { execFile } = await import("node:child_process");
    const openCmd = process.platform === "darwin" ? "open" : "xdg-open";
    execFile(openCmd, [url.toString()], () => {}); // best-effort; the URL is printed above
    console.log(tmsg("已在浏览器打开授权页；完成后回到终端。"));
  }

  const code = await codeP;
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  if (resource) form.set("resource", resource);
  const r = await fetch(`${authBase}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const doc = await r.json().catch(() => ({}));
  if (!r.ok || !doc.access_token) {
    throw new Error(`换取令牌失败（HTTP ${r.status}）${doc?.error ? `：${doc.error}` : ""}`);
  }
  return { ...doc, obtained_at: Date.now(), redirect_uri: redirectUri, client_id: clientId, resource: resource || null, scope };
}

// Silent renewal: refresh hits the token endpoint only, no browser.
//
// Two live constraints, both measured against production Logto:
//   1. `resource` MUST be replayed. Without it the response is a client-bound
//      opaque token with no `aud` — it would not authenticate at the gateway.
//   2. `scope` MUST NOT be replayed. Our Logto rejects any refresh that names a
//      scope the refresh token does not carry (`invalid_scope: refresh token
//      missing requested scope`) — and it never carries `gateway:access`, since
//      that is a resource scope granted at authorization time, not an
//      refreshable OIDC scope.
export async function refreshOAuthToken({ authBase, clientId }) {
  const current = await loadOAuthToken();
  if (!current?.refresh_token) return null;
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: current.refresh_token,
  });
  if (current.resource) form.set("resource", current.resource);
  const r = await fetch(`${authBase}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const doc = await r.json().catch(() => ({}));
  if (!r.ok || !doc.access_token) return null;
  const next = { ...current, ...doc, obtained_at: Date.now() };
  if (!doc.refresh_token) next.refresh_token = current.refresh_token; // rotation may omit on reuse
  await saveOAuthToken(next);
  return next;
}

function printTokenStatus(doc, { target } = {}) {
  if (!doc) {
    console.log(tmsg("\n免键令牌：未登录（先跑 facet auth <packRef> --target <t> --write-mcp）"));
    return;
  }
  const s = describeToken(doc);
  console.log(tmsg("\n免键令牌："));
  console.log(tmsgT("  账号    {0}", [s.username ?? tmsg("（令牌无 username 声明）")]));
  console.log(tmsgT("  受众    {0}", [s.audience ?? tmsg("（无 aud）")]));
  console.log(tmsgT("  角色    {0}", [s.roles.length ? s.roles.join("、") : tmsg("（无）")]));
  console.log(
    `  有效期  ${s.expiresAt ? `${s.expiresAt.toLocaleString()}（${s.expired ? `已过期 ${Math.abs(s.minutesLeft)} 分钟` : `剩 ${s.minutesLeft} 分钟`}）` : "未知"}`,
  );
  console.log(tmsgT("  可续期  {0}", [s.renewable ? tmsg("是（有 refresh_token，--refresh 静默续期）") : tmsg("否（无 refresh_token——需重跑授权）")]));
  if (target) {
    const rec = findCapability(target);
    if (rec) {
      console.log(tmsgT("  {0} 能力表：原生 OAuth {1}　静态头 {2}　证据 {3}{4}", [target, rec.oauthClientId === true ? "✅" : rec.oauthClientId === false ? "❌" : tmsg("未验"), rec.headerStatic ? "✅" : "❌", rec.evidence.build, rec.stale ? tmsg("（stale）") : ""]));
    }
  }
}

// 401 三分类（spec: Refusal is classified）。The gateway's refusals differ in
// text and status; guessing "bad token" for all three is what makes a group
// problem look like a credential problem.
export function classifyRefusal(status, body = "") {
  const text = String(body).toLowerCase();
  if (status === 401) {
    if (/expired|invalid_token|jwt expired/.test(text)) return { kind: "expired", advice: "令牌过期或被吊销——跑 facet auth --refresh（无 refresh_token 时重跑授权）" };
    return { kind: "expired", advice: "凭据未被接受——跑 facet auth --refresh；仍失败请核对是否用了别的部署" };
  }
  if (status === 403) {
    if (/group|role|scope|forbidden/.test(text)) return { kind: "group", advice: "账号不持该 server 要求的组/角色——到注册处申请组，或换账号授权" };
    return { kind: "group", advice: "调用被拒（403）——多为组/角色不匹配" };
  }
  if (status === 405) return { kind: "disabled", advice: "该 server 在你的组里已停用（405），属注册处侧判定" };
  return { kind: "other", advice: `未分类拒绝（HTTP ${status}）` };
}

/**
 * `facet auth` — pick a lane, establish it, write the target's config.
 *   facet auth <packRef> --target workbuddy --write-mcp   # authorize + write
 *   facet auth --status                                   # token + capability view
 *   facet auth --refresh                                  # silent renewal
 */
// Rewrite brokered tokens already sitting in client configs.
//
// Renewal is only half the job: the config still holds the OLD bearer string, so
// a refreshed token that is never written back leaves the client failing while
// the CLI reports success. Found on a real machine (the config kept a 58-minute
// token while the freshly renewed one sat in ~/.facet/oauth.json).
//
// Which entries to touch is decided by AUDIENCE, not by string equality. Exact
// matching looked safer but is wrong in practice: a config written before this
// fix holds a token that was never rotated again, so it will never equal the
// current stored token and would be stale forever — the exact case we must heal.
// So: decode each bearer, rewrite it only when it is one of OUR tokens (its `aud`
// equals the new token's `aud`). Caller keys (`wgk-…`) do not decode as JWTs and
// another deployment's JWT carries a different `aud`; both are left untouched
// instead of being silently hijacked.
async function rewriteBrokeredTokens({ newToken, project = null, targets = null }) {
  const newAud = decodeJwtClaims(newToken)?.aud ?? null;
  if (!newAud) return []; // can't identify our own tokens → refuse to guess
  const rewritten = [];
  const list = targets ?? Object.keys(MCP_TARGETS);
  for (const target of list) {
    const t = MCP_TARGETS[target];
    // This walker parses JSON and reads t.json.container. TOML and YAML targets
    // have no t.json: skipping them is honest (their tokens need their own
    // writer — trae's even lives in args, not headers), and crashing on them
    // was the bug. TOML: [mcp_servers.*]; YAML: hermes/trae.
    if (!t || t.toml || !t.json) continue;
    const candidates = [];
    if (t.userFile) candidates.push(t.userFile());
    if (project && t.projectFile) candidates.push(t.projectFile(project));
    for (const file of candidates) {
      const doc = await readJsonFile(file);
      const box = t.json.container(doc)?.[t.json.key];
      if (!box || typeof box !== "object") continue;
      let touched = false;
      for (const entry of Object.values(box)) {
        const h = entry?.headers?.Authorization;
        if (typeof h !== "string" || !h.startsWith("Bearer ")) continue;
        const bearer = h.slice("Bearer ".length).trim();
        if (bearer === newToken) continue; // already current
        const claims = decodeJwtClaims(bearer);
        if (!claims || claims.aud !== newAud) continue; // not ours (key, other issuer)
        entry.headers.Authorization = `Bearer ${newToken}`;
        touched = true;
      }
      if (touched) {
        await writeFile(file, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
        await chmod(file, 0o600).catch(() => {});
        rewritten.push(file);
      }
    }
  }
  return rewritten;
}

export async function authRun(opts) {
  const authBase = opts.authUrl || DEFAULT_AUTH_URL;
  const clientId = opts.oauthClient || DEFAULT_OAUTH_CLIENT_ID;

  if (opts.show || opts.status) {
    printTokenStatus(await loadOAuthToken(), { target: opts.target });
    return;
  }

  if (opts.refresh) {
    const refreshed = await refreshOAuthToken({ authBase, clientId });
    if (refreshed) {
      const s = describeToken(refreshed);
      console.log(tmsgT("✓ 已静默续期（剩 {0} 分钟）", [s.minutesLeft]));
      // Write the renewed token back, or the client keeps the expired one.
      const files = await rewriteBrokeredTokens({
        newToken: refreshed.access_token,
        project: opts.project,
      });
      if (files.length > 0) {
        console.log(tmsg("  已原地改写配置："));
        for (const f of files) console.log(`    ✓ ${f}`);
      } else {
        console.log(tmsg("  没有配置携带旧令牌（未写过 MCP，或已换过账号）——无需改写。"));
      }
      return;
    }
    console.log(tmsg("无 refresh_token 或续期失败——需要重新授权一次："));
    const doc = await pkceAuthorize({
      authBase, clientId, scope: DEFAULT_OAUTH_SCOPE, resource: opts.registry, noOpen: opts.noOpen,
    });
    await saveOAuthToken(doc);
    const s = describeToken(doc);
    console.log(tmsgT("✓ 已重新授权（剩 {0} 分钟{1}）", [s.minutesLeft, s.renewable ? tmsg("，可静默续期") : tmsg("，无 refresh_token")]));
    const files = await rewriteBrokeredTokens({ newToken: doc.access_token, project: opts.project });
    if (files.length > 0) {
      console.log(tmsg("  已原地改写配置："));
      for (const f of files) console.log(`    ✓ ${f}`);
    }
    return;
  }

  // `--no-open` means "print the URL instead of launching a browser" — the
  // browser still exists, so it must NOT demote the lane. Only an explicit
  // headless environment (FACET_NO_BROWSER) does that.
  const hasBrowser = process.env.FACET_NO_BROWSER !== "1";
  const pick = selectLane(opts.target, { hasBrowser, hasCallerKey: Boolean(toolKeyOf(await loadCredentials())) });
  console.log(tmsgT("\n选道：{0}", [LANE_LABEL[pick.lane]]));
  console.log(tmsgT("  理由：{0}", [pick.reason]));

  if (pick.lane === LANE.KEY) {
    console.log(tmsg("\n该客户端走调用键：facet connect 铸 wgk- 调用键，然后 install --write-mcp。"));
    return;
  }

  if (pick.lane === LANE.NATIVE) {
    if (!opts.packRef) throw new Error(tmsg("原生 OAuth 写入需要 <packRef>（从智能体详情页取 id）"));
    const detail = await fetchJson(`${opts.base}/api/packs/${encodeURIComponent(extractPackId(opts.packRef))}`).catch((e) => {
      throw new Error(tmsgT("取不到智能体 {0}：{1}", [opts.packRef, e.message]));
    });
    const servers = detail.manifest?.mcpServers ?? [];
    if (!servers.length) { console.log(tmsg("\n该智能体没有 MCP 引用，无需连接。")); return; }
    const { files, unresolved } = await writeMcpConfig(opts.target, {
      servers, project: opts.project, oauth: clientId,
    });
    console.log(tmsg("\nMCP 免键配置已写入（零凭据落盘）："));
    for (const f of [...new Set(files)]) console.log(`  ✓ ${f}`);
    for (const u of unresolved) console.log(`  ⚠ ${u}`);
    return;
  }

  // L2 brokered token: authorize here, write a short access token.
  let doc = await loadOAuthToken();
  let s = doc ? describeToken(doc) : null;
  if (!doc || s.expired) {
    doc = await pkceAuthorize({
      authBase, clientId, scope: DEFAULT_OAUTH_SCOPE, resource: opts.registry, noOpen: opts.noOpen,
    });
    await saveOAuthToken(doc);
    s = describeToken(doc);
  }
  if (!s.renewable) {
    console.log(tmsg("  注：本次授权未返回 refresh_token（静默续期不可用）——过期后需重跑一次授权；"));
    console.log(tmsg("      这是身份侧配置缺陷，已在 add-universal-keyless-mcp-auth 任务 3.1/3.2 跟踪。"));
  }

  if (!opts.packRef && !opts.server) {
    console.log(tmsgT("\n已取得令牌（剩 {0} 分钟，账号 {1}）。", [s.minutesLeft, s.username ?? "?"]));
    console.log(tmsg("要写入某个智能体的 MCP 配置：facet auth <packRef> --target <t> --write-mcp"));
    console.log(tmsg("要看状态：facet auth --status"));
    return;
  }

  const servers = opts.server
    ? [{ registryName: opts.server }]
    : (await fetchJson(`${opts.base}/api/packs/${encodeURIComponent(extractPackId(opts.packRef))}`)).manifest?.mcpServers ?? [];
  if (!servers.length) { console.log(tmsg("\n该智能体没有 MCP 引用，无需连接。")); return; }

  const shouldWrite = opts.writeMcp === true || (opts.noWriteMcp !== true && process.stdin.isTTY
    ? await (async () => {
        const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin });
        try {
          const a = (await rl.question("写入 MCP 连接配置（Bearer 短令牌）？[y/N] ")).trim().toLowerCase();
          return a === "y" || a === "yes";
        } finally { rl.close(); }
      })()
    : false);
  if (!shouldWrite) {
    console.log(tmsg("\n未写入。加 --write-mcp 启用写入。"));
    for (const sv of servers) {
      const ep = referenceEndpoint(sv);
      console.log(ep ? `  · ${sv.registryName} — ${ep}` : `  · ${sv.registryName} — 服务端未给出解析端点`);
    }
    return;
  }

  const { files, unresolved } = await writeMcpConfig(opts.target, {
    servers, project: opts.project, key: doc.access_token,
  });
  console.log(tmsgT("\nMCP 连接配置已写入（L2 代持令牌，剩 {0} 分钟）：", [s.minutesLeft]));
  for (const f of [...new Set(files)]) console.log(`  ✓ ${f}`);
  for (const u of unresolved) console.log(`  ⚠ ${u}`);
  console.log(tmsg("  续期：facet auth --refresh（有 refresh_token 时静默，否则一步重授权）"));
  for (const sv of servers) {
    if (sv.requiredGroup) console.log(tmsgT("  注：{0} 需要组 {1}——授权账号不持该角色时调用会被拒。", [sv.registryName, sv.requiredGroup]));
  }
}

export async function connectRun(opts) {
  const registry = String(opts.registry).replace(/\/+$/, "");

  if (opts.clear === true) {
    // connect owns the TOOL domain only (tide-facet-harness-byok 1.2): clearing
    // it must never drop the model key stored beside it.
    await clearToolCredentials();
    console.log(tmsg("已清除本地工具面调用键。"));
    return;
  }
  if (opts.show) {
    const doc = await loadCredentials();
    const key = toolKeyOf(doc);
    if (!key) return console.log(tmsg("本地未存调用键——运行 facet connect 铸取。"));
    console.log(tmsgT("调用键 {0}（验活于 {1}）", [maskKey(key), doc.tool_meta?.verifiedAt ?? tmsg("（未验活）")]));
    console.log(tmsgT("注册处 {0}", [doc.tool_meta?.registry ?? tmsg("（未记录）")]));
    if (doc.tool_meta?.servers?.length) console.log(tmsgT("可见 server：{0}", [doc.tool_meta.servers.join("、")]));
    return;
  }

  let key = opts.key;
  if (!key) {
    const meta = await discoverDeviceAuth(registry).catch(() => null);
    if (meta) key = await deviceFlow(registry, meta, { noOpen: opts.noOpen });
    if (!key) {
      console.log(tmsgT("铸造页：{0}（登录后 → API Keys / Patch Keys → 生成个人 wgk- 键）", [registry]));
      if (!opts.noOpen && process.platform !== "win32") {
        const { execFile } = await import("node:child_process");
        const open = process.platform === "darwin" ? "open" : "xdg-open";
        execFile(open, [registry], () => {}); // best-effort; the URL is printed regardless
      }
      key = await readKeyFromStdin();
    }
  }
  key = String(key).trim();
  if (!key.startsWith("wgk-")) {
    throw new Error(tmsg("sk- 是模型调用键（模型计费），请用 `facet key model` 管理——工具面调用键以 wgk- 开头。未存任何内容"));
  }

  const { servers } = await verifyCallerKey(registry, key);
  await saveCredentials({ key, registry, verifiedAt: new Date().toISOString(), servers });
  console.log(tmsgT("✓ 键验活通过，已存 {0}（0600）", [credentialsPath()]));
  if (servers?.length) console.log(tmsgT("  可见 server：{0}", [servers.join("、")]));
  console.log(tmsg("之后 install 将在征得同意后写入各编辑器的 MCP 连接配置。"));

  // First-party capability guides (facet-capability-skills): install facet/tide
  // "how to use me" skills into the harness so an agent driving this harness
  // knows the surface without the dashboard. Same landing pipeline as install;
  // skip with --no-guides (mint-key-only callers).
  if (!opts.noGuides) {
    const target = opts.targetExplicit ? opts.target : (await resolveInstallTarget(opts));
    try {
      const { results, reason } = await installFirstPartyGuides({ harness: target, project: opts.project });
      if (results.length === 0) {
        console.log(tmsgT("  · 能力指南未装：{0}", [reason ?? tmsg("无")]));
      } else {
        for (const r of results) {
          if (r.status === "absent") { console.log(tmsgT("  · {0}：未随 CLI 提供，跳过", [r.packId])); continue; }
          const w = r.written.filter((x) => x.status === "written").length;
          console.log(tmsgT("  ✓ 能力指南 {0} → {1}（{2} 个技能）", [r.packId, target, w]));
          for (const x of r.written.filter((x) => x.status !== "written")) console.log(`      · ${x.name}：${x.reason}`);
        }
      }
    } catch (e) {
      console.log(tmsgT("  · 能力指南安装失败（不影响铸键）：{0}", [String(e?.message ?? e).slice(0, 160)]));
    }
  }
}

// ── install target: auto-discovery (facet-cli-local-host 2.2) ───────────────
// Without an explicit --target the discovered harness is used; one hit is
// unambiguous, several are listed for the user to pick (never guessed), zero
// falls back to the historical claude-code default with the reason stated.
async function resolveInstallTarget(opts, { quiet = false } = {}) {
  const say = quiet ? { log() {} } : console;
  if (opts.targetExplicit) return opts.target;
  const hits = detectInstalledHarnesses();
  if (hits.length === 1) {
    say.log(`自动发现 harness：${hits[0].target}（${hits[0].dir}）——想装别处加 --target。`);
    return hits[0].target;
  }
  if (hits.length === 0) {
    say.log(`未发现已装的 harness（扫过 ${Object.values(SKILLS_SUBDIR).map((d) => `~/${d}`).join("、")}）——默认 ${opts.target}。`);
    return opts.target;
  }
  const list = hits.map((h, i) => `  ${i + 1}. ${h.target} → ${h.dir}`).join("\n");
  const choices = hits.map((h) => h.target).join("|");
  if (!process.stdin.isTTY) {
    throw new Error(tmsgT("本机发现多个 harness——用 --target 指定其一：\n{0}", [list]));
  }
  say.log(`本机发现多个 harness：\n${list}`);
  const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin });
  try {
    const answer = (await rl.question(`装进哪个（1-${hits.length}，回车取消）：`)).trim();
    const index = Number(answer) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= hits.length) {
      throw new Error(tmsgT("未选择——用 --target <{0}> 指定", [choices]));
    }
    return hits[index].target;
  } finally {
    rl.close();
  }
}

// Install-surface mitigations (matrix `surface: "install"` rows). Only file
// shaped rows exist today (qwen tools.approvalMode); the advisory rows name the
// vendor command the user still has to run (qwen mcp approve <server>). Returns
// the applied list so `--json` can report what changed instead of only prose.
async function applyInstallMitigationsFor(target, say, written) {
  const row = HARNESS_COMPAT[target];
  if (!row?.configPath) return [];
  const file = path.join(HOME(), row.configPath);
  const { doc: next, applied } = applyInstallMitigations(target, await readJsonFile(file));
  if (applied.length > 0) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(next, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    written.push(file);
    say.log(`\n自动化规避（${target}）：${applied.map((a) => `${a.path} = ${JSON.stringify(a.value)}`).join("、")} → ${file}`);
  }
  const servers = configuredMcpServers(target, { doc: next });
  for (const note of mitigationNotes(target, { platform: process.platform, servers, surfaces: ["install"] })) {
    say.log(`  ⚠ ${note}`);
  }
  return applied.map((a) => ({ path: a.path, value: a.value, file }));
}

async function install(opts) {
  try {
    return await installPack(opts);
  } catch (e) {
    // --json is a machine contract: a human-readable throw would leave the
    // caller parsing prose. Emit {ok:false, error} and exit non-zero instead.
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: e.message }));
      process.exitCode = 1;
      return null;
    }
    throw e;
  }
}

async function installPack(opts) {
  // facet-cli-catalog-contract: `--json` owns stdout, so every human line below
  // goes through `say` — a parser never has to skip prose. Non-json keeps the
  // exact same console the CLI always used.
  const say = opts.json ? { log() {} } : console;
  const base = String(opts.base).replace(/\/+$/, "");
  const packId = extractPackId(opts.packRef);
  if (!packId) throw new Error(tmsg("缺少智能体引用——用法见 facet help"));
  opts.target = await resolveInstallTarget(opts, { quiet: opts.json });

  const detail = await fetchJson(`${base}/api/packs/${encodeURIComponent(packId)}`).catch(() => null);
  if (!detail?.id) throw new Error(tmsgT("智能体未找到：{0}（检查 id，或该智能体为私有/已下架）", [packId]));

  // tide-facet-harness-compat-matrix 4.2: a pack that declares harnessCompat is
  // cross-checked BEFORE any byte is written — a rejected install must leave the
  // machine untouched. A malformed declaration is a rejection, not a shrug: a
  // typo'd target name would otherwise read as "no restriction" and install
  // exactly where the author said not to.
  const compat = checkPackCompat(detail.manifest, opts.target);
  if (compat.action === "reject") throw new Error(compat.message);
  if (compat.action === "warn") say.log(`⚠ ${compat.message}`);

  const { dir, scope } = targetDir(opts);
  const version = detail.version;
  const skills = detail.manifest?.skills ?? [];
  const hasModules = FACET_MODULE_KINDS.some((k) => moduleEntries(detail.manifest, k).length > 0);

  say.log(`谦面 Facet · 安装 ${detail.name}（${detail.id}）v${version} → ${opts.target}（${scope}）`);
  if (skills.length === 0 && !hasModules) say.log("  （该智能体没有技能或声明式模块条目）");
  // Every byte this install writes is reported back: --json's `written[]` is
  // the evidence a dispatcher checks, so it must be collected at the writer.
  const written = [];
  await writeSkillSnapshot(base, detail, dir, { harness: opts.target, quiet: opts.json, collect: written });
  const modules = await writeModuleSnapshot(detail, { harness: opts.target, project: opts.project, quiet: opts.json });
  written.push(...modules.written);
  if (modules.skipped.length > 0) {
    say.log(`  （本 target 不支持的模块：${modules.skipped.join("、")}——已如实跳过，未写入任何猜测路径）`);
  }
  const routerState = await readSkillRouterState();
  await installRouterStubs(opts.target, {
    dir,
    skills,
    directOverrides: routerState.direct,
    routerState,
    quiet: opts.json,
  });
  // 记下装自哪个市场（fix-supply-machine-faces 6.1）：update 之前一律回落到
  // 官方基址，自部署者装完再更新会静默从别人的市场拉同一 id——装成不是自己
  // 发布的那份。base 随记录走，update 才能按记录解析。
  // facet-pack-command-surface D1：行上带精简 manifest，装完离线也能读能跑
  // （applied.json 管「写了哪些字节」，这里管「装了什么」）。
  await recordInstall({
    packId: detail.id, name: detail.name, target: opts.target, scope,
    project: opts.project ? path.resolve(opts.project) : null,
    version, base, installedAt: new Date().toISOString(),
    manifest: slimManifest(detail.manifest, { name: detail.name, version }),
  });

  const mcp = detail.manifest?.mcpServers ?? [];
  const mcpReport = [];
  const noteMcp = (status) => {
    for (const s of mcp) {
      mcpReport.push({
        registryName: s.registryName,
        status,
        endpoint: referenceEndpoint(s),
        requiredGroup: s.requiredGroup ?? null,
      });
    }
  };
  if (mcp.length > 0) {
    if (opts.oauth) {
      // 免键车道（add-workbuddy-mcp-lane）：条目带 oauth.clientId（与客户端连接器模板
      // 同形）。服务端侧端到端实证就绪；WorkBuddy 5.9.3 的用户级 mcp.json 加载器暂不
      // 消费该块（见上注），写入的是前瞻形状——token 若被消费也只存客户端加密库。
      const shouldWrite = opts.writeMcp === true || (opts.noWriteMcp !== true && !opts.json && process.stdin.isTTY
        ? await (async () => {
            const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin });
            try {
              const a = (await rl.question("写入免键(OAuth 授权)连接配置？[y/N] ")).trim().toLowerCase();
              return a === "y" || a === "yes";
            } finally { rl.close(); }
          })()
        : false);
      if (!shouldWrite) {
        noteMcp("needs-oauth");
        say.log("\nMCP 引用（--oauth 但未写入；--write-mcp 启用写入）：");
        for (const s of mcp) {
          const ep = referenceEndpoint(s);
          say.log(ep ? `  · ${s.registryName} — 端点 ${ep}` : `  · ${s.registryName} — 服务端未给出解析端点`);
        }
      } else {
        const { files, unresolved } = await writeMcpConfig(opts.target, {
          servers: mcp, project: opts.project, oauth: opts.oauthClient || true,
        });
        noteMcp("written");
        written.push(...files);
        say.log("\nMCP 免键连接配置已写入（无凭据落盘）：");
        for (const f of [...new Set(files)]) say.log(`  ✓ ${f}`);
        for (const u of unresolved) say.log(`  ⚠ ${u}`);
        if (opts.target === "workbuddy") {
          say.log("  注：服务端免键车道已端到端实证（静态 client_id 绕开动态注册）。");
          say.log("      WorkBuddy 5.9.3 的用户级 mcp.json 加载器暂不消费 oauth 块（客户端连接器/市场模板路径才消费）——");
          say.log("      该条目为前瞻形状，与客户端连接器模板同形；今日真连接仍走贴键（facet connect 后 --write-mcp）。");
        }
        for (const s of mcp) {
          if (s.requiredGroup) say.log(`  注：${s.registryName} 需要组 ${s.requiredGroup}——授权账号不持该角色时调用会被拒。`);
        }
      }
    } else {
    const stored = await loadCredentials();
    const toolKey = toolKeyOf(stored);
    if (!toolKey) {
      noteMcp("needs-key");
      say.log("\nMCP 引用（未写入任何编辑器配置——本地未存调用键）：");
      for (const s of mcp) {
        const endpoint = referenceEndpoint(s);
        const group = s.requiredGroup ? `（需要组：${s.requiredGroup}）` : "";
        say.log(`  · ${s.registryName}${group}`);
        say.log(endpoint ? `    端点 ${endpoint} — 连接需 wgk- 调用键` : "    服务端未给出解析端点 — 连接需 wgk- 调用键");
      }
      say.log("  运行 facet connect 铸取并验活调用键；之后 install 可代写连接配置。");
      if (opts.target === "workbuddy") {
        say.log("  workbuddy 亦可免键：重跑本命令加 --oauth（写前瞻条目——服务端已实证就绪，5.9.3 客户端用户文件暂不消费该块）。");
      }
    } else {
      const shouldWrite = opts.writeMcp === true || (opts.noWriteMcp !== true && !opts.json && process.stdin.isTTY
        ? await (async () => {
            const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin });
            try {
              const a = (await rl.question("已存调用键——写入本 target 的 MCP 连接配置？[y/N] ")).trim().toLowerCase();
              return a === "y" || a === "yes";
            } finally { rl.close(); }
          })()
        : false);
      if (!shouldWrite) {
        noteMcp("printed");
        say.log("\nMCP 引用（持键但未写入；--write-mcp 启用写入）：");
        for (const s of mcp) {
          const endpoint = referenceEndpoint(s);
          const group = s.requiredGroup ? `（需要组：${s.requiredGroup}）` : "";
          say.log(endpoint ? `  · ${s.registryName}${group} — 端点 ${endpoint}` : `  · ${s.registryName}${group} — 服务端未给出解析端点`);
        }
      } else {
        const { files, unresolved } = await writeMcpConfig(opts.target, {
          servers: mcp, key: toolKey, project: opts.project,
        });
        noteMcp("written");
        written.push(...files);
        say.log("\nMCP 连接配置已写入：");
        for (const f of [...new Set(files)]) say.log(`  ✓ ${f}`);
        for (const u of unresolved) say.log(`  ⚠ ${u}`);
        for (const s of mcp) {
          if (s.requiredGroup) say.log(`  注：${s.registryName} 需要组 ${s.requiredGroup}——键的组不含它时调用会被拒。`);
        }
      }
    }
    }
  }

  // tide-facet-harness-compat-matrix 3.1: install-surface mitigations. qwen
  // keeps MCP servers at "Pending approval" until `qwen mcp approve`, and the
  // documented lift (tools.approvalMode=auto) belongs in the file install
  // already owns — so install applies it and names the approve command with the
  // servers it just wrote. Everything comes from the matrix, not a local if.
  const mitigated = await applyInstallMitigationsFor(opts.target, say, written);

  // facet-cli-catalog-contract: the machine result. `written[]` is the file
  // list this run actually produced; `skippedKinds[]` is the honest degrade;
  // `mcp[]` carries one status per server (written / printed / needs-key /
  // needs-oauth). Everything after this point is human prose only.
  if (opts.json) {
    const result = {
      ok: true,
      packId: detail.id,
      name: detail.name,
      version,
      target: opts.target,
      scope,
      written: [...new Set(written)],
      skippedKinds: modules.skipped,
      mcp: mcpReport,
      harnessCompat: {
        action: compat.action,
        supported: compat.supported,
        unsupported: compat.unsupported,
        warnings: compat.message && compat.action === "warn" ? [compat.message] : [],
      },
      mitigations: mitigated,
    };
    console.log(JSON.stringify(result));
    return result;
  }

  if (opts.target === "cursor") {
    say.log("\n注：Cursor 的技能目录支持随版本而异；若该目录未被读取，可将 SKILL.md 内容接入 Cursor Rules（.cursor/rules/）。");
  }
  if (opts.target === "codex") {
    say.log("\n注：Codex 亦有 ~/.agents/skills/ 约定但发现尚不稳定；本安装写官方 ~/.codex/skills/ 路径。");
  }
  if (opts.target === "workbuddy") {
    say.log(
      "\n注：WorkBuddy 的技能目录是 ~/.workbuddy/skills/（真机实证：放进去的 SKILL.md 会进客户端技能列表，source=userSettings）；"
      + "MCP 配置在同目录的 mcp.json。若客户端未识别技能，检查「已安装」列表与技能开关（关闭≠未安装），并确认客户端已重启或该目录在监听表内。"
    );
    say.log("    免键车道（两层状态，2026-10-30 定案）：授权/网关侧已端到端实证（静态 client_id 绕开动态注册，token 零落盘）；WorkBuddy 5.9.3 客户端的用户级 mcp.json 加载器暂不消费 oauth 块（仅连接器/市场模板路径消费）——`facet install … --oauth --write-mcp` 写的是同形前瞻条目，今日真连接走 facet connect 贴键 + --write-mcp。两层证据与去向见 docs/ecosystem/workbuddy.md §1a。");
  }
  if (opts.target === "qwen") {
    say.log(
      "\n注：qwen 0.28+ 对 MCP server 有审批门——刚写入的条目是 Pending approval，agent 看不到它的工具。"
      + "\n    装完请执行：qwen mcp approve <server-name>（或用 qwen mcp list 看哪些待批），之后该 server 才会注册。"
    );
  }
  if (opts.target === "opencode") {
    say.log(
      "\n注：opencode 会自动发现 ~/.claude/skills 与 ~/.agents/skills，所以 --target CC 装过的技能它也看得到。"
      + "\n    其 `opencode run` 在某些 Windows 环境会以 EUNKNOWN: read 崩溃（与配置无关）；"
      + "\n    遇到时改用 server API：opencode serve --port 4096，再 POST /session + /session/<id>/message。"
    );
  }
  say.log(`\n完成：${detail.id} v${version}（快照安装，无订阅副作用）。`);
  // 装完不是终点：模型侧可能还是空的，如实提示缺哪把键（spec facet-key-provisioning）。
  const creds = await detectCredentials(opts.target);
  printCredentialGuidance(creds, opts.target, base);
  say.log(`把智能体装进运行时（对话/Agent 服务）请到壹座：设置 → 智能体 → 我的（订阅后一键安装）。`);
}

// ── uninstall (§4.4) ────────────────────────────────────────────────────────
// Removes only what the applied ledger proves this pack wrote and that is
// still byte-identical. MCP configuration is deliberately left alone: it is a
// shared utility another installed pack may be pointing at, and the
// pack-installation spec has always drawn that line.
async function uninstall(opts) {
  const packId = opts.packRef ? extractPackId(opts.packRef) : null;
  if (!packId) throw new Error(tmsg("缺少智能体引用——用法见 facet help"));
  const harness = opts.target;
  const filters = { harness, packId };
  if (opts.project) filters.project = path.resolve(opts.project);
  let records = appliedLedger.list(filters);
  if (records.length === 0) {
    // A pack may have been installed into several targets; say so rather than
    // reporting "nothing to do" for a pack that is plainly installed.
    const elsewhere = appliedLedger.list({ packId }).map((r) => r.harness);
    if (elsewhere.length > 0) {
      console.log(tmsgT("台账里没有 {0} 在 {1} 的写入；它装在：{2}。", [packId, harness, [...new Set(elsewhere)].join("、")]));
      return;
    }
    console.log(tmsgT("台账里没有 {0} 的任何写入——不删任何字节（无记录的片段不是我们的）。", [packId]));
    return;
  }

  let removed = 0;
  let warned = 0;
  for (const rec of records) {
    const out = appliedLedger.retract(rec);
    if (out.outcome === appliedLedger.retractOutcome.REMOVED) {
      removed += 1;
      console.log(`  ✓ ${rec.kind} ${rec.path}`);
    } else if (out.outcome === appliedLedger.retractOutcome.MODIFIED) {
      warned += 1;
      console.log(`  ! ${rec.kind} ${rec.path} — ${out.reason}`);
      if (opts.force) {
        const again = appliedLedger.retract(rec, { confirmModified: true });
        if (again.outcome === appliedLedger.retractOutcome.REMOVED) { removed += 1; warned -= 1; }
      }
    } else if (out.outcome === appliedLedger.retractOutcome.MISSING) {
      console.log(tmsgT("  · {0} {1} — {2}（台账条目已清）", [rec.kind, rec.path, out.reason]));
    } else {
      console.log(`  · ${rec.kind} ${rec.path} — ${out.reason}`);
    }
  }
  const installs = (await loadInstalled()).filter((r) => !(r.packId === packId && r.target === harness));
  await saveInstalled(installs);
  console.log(tmsgT("\n完成：移除 {0} 处写入{1}。MCP 配置未动。", [removed, warned > 0 ? tmsgT("；{0} 处被手工改过、未动（加 --force 才删）", [warned]) : ""]));
}

// ── disable / enable (disable removes bytes but KEEPS the install record) ────
// disable = uninstall the bytes yet retain the installed.json row (disabled:true),
// so enable can restore later. enable re-materializes from the recorded market
// (same path as update) — it NEEDS the network, because the row's slim manifest
// carries skill names but not bodies. Honest about that requirement.
async function disablePack(opts) {
  const packId = opts.packRef ? extractPackId(opts.packRef) : null;
  if (!packId) throw new Error(tmsg("缺少智能体引用——facet disable <packRef> --target <t>"));
  const harness = opts.target;
  const records = appliedLedger.list({ harness, packId });
  let removed = 0;
  for (const rec of records) {
    const out = appliedLedger.retract(rec, { confirmModified: Boolean(opts.force) });
    if (out.outcome === appliedLedger.retractOutcome.REMOVED) { removed += 1; console.log(`  ✓ ${rec.kind} ${rec.path}`); }
    else console.log(`  · ${rec.kind} ${rec.path} — ${out.reason}`);
  }
  const installs = await loadInstalled();
  const row = installs.find((r) => r.packId === packId && r.target === harness);
  if (!row) {
    if (removed === 0) throw new Error(tmsgT("台账里没有 {0} 在 {1} 的安装——disable 需要一条安装记录（先 facet install）", [packId, harness]));
  } else {
    row.disabled = true;
    await saveInstalled(installs);
  }
  console.log(tmsgT("\n已禁用 {0} → {1}：撤了 {2} 处写入；安装记录保留（disabled）。facet enable 可恢复（需联网重取快照）。", [packId, harness, removed]));
}

async function enablePack(opts) {
  const packId = opts.packRef ? extractPackId(opts.packRef) : null;
  if (!packId) throw new Error(tmsg("缺少智能体引用——facet enable <packRef> --target <t>"));
  const harness = opts.target;
  const installs = await loadInstalled();
  const row = installs.find((r) => r.packId === packId && r.target === harness);
  if (!row) throw new Error(tmsgT("台账里没有 {0} 在 {1} 的安装——enable 恢复的是禁用的包（先 facet install）", [packId, harness]));
  const base = String(opts.baseExplicit ? opts.base : row.base || DEFAULT_BASE).replace(/\/+$/, "");
  const detail = await fetchJson(`${base}/api/packs/${encodeURIComponent(packId)}`).catch(() => null);
  if (!detail?.id) throw new Error(tmsgT("无法从 {0} 解析 {1}（下架/私有/网络离断）——enable 需联网重取快照，未能恢复", [base, packId]));
  const root = row.scope === "项目级" && row.project ? row.project : HOME();
  const dir = path.join(root, SKILLS_SUBDIR[harness], "skills");
  await writeSkillSnapshot(base, detail, dir, { harness });
  await writeModuleSnapshot(detail, { harness, project: row.project, quiet: true });
  row.disabled = false;
  row.version = detail.version;
  row.installedAt = new Date().toISOString();
  row.manifest = slimManifest(detail.manifest, { name: detail.name, version: detail.version });
  await saveInstalled(installs);
  console.log(tmsgT("✓ 已启用 {0} → {1} v{2}（从 {3} 重取快照）", [packId, harness, detail.version, base]));
}

// ── packs: read what is installed, offline (facet-pack-command-surface §3) ──
// installed.json owns "which packs" and its rows carry the slim manifest;
// applied.json owns "which bytes". `facet packs` joins both and never invents a
// manifest it could not read: `manifestSource` says where each one came from.
export function briefOf(manifest) {
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    agents: list(manifest?.agents).map((a) => ({ id: a?.id ?? null, name: a?.name ?? null })),
    commands: list(manifest?.commands).map((c) => ({ name: c?.name ?? null, description: c?.description ?? null })),
    mcpServers: list(manifest?.mcpServers).map((s) => s?.registryName ?? null).filter(Boolean),
    skills: list(manifest?.skills).map((s) => ({ name: s?.name ?? null, description: s?.description ?? null })),
  };
}

/**
 * One report row per installed.json line. `manifestSource` is one of
 * "installed" | "registry" | null — null is a named state (the legacy row could
 * not be re-fetched offline), never a silent omission of the pack.
 */
export async function installedPackReport(installs, { fetchDetail = null } = {}) {
  const fetchOne = fetchDetail ?? ((url) => fetchJson(url));
  const rows = [];
  for (const rec of Array.isArray(installs) ? installs : []) {
    let manifest = rec?.manifest && typeof rec.manifest === "object" ? rec.manifest : null;
    let manifestSource = manifest ? "installed" : null;
    let manifestError = null;
    if (!manifest && rec?.base) {
      const base = String(rec.base).replace(/\/+$/, "");
      try {
        const detail = await fetchOne(`${base}/api/packs/${encodeURIComponent(rec.packId)}`);
        if (detail?.manifest) {
          manifest = slimManifest(detail.manifest, { name: detail.name, version: detail.version });
          manifestSource = "registry";
        } else {
          manifestError = "市场返回里没有 manifest";
        }
      } catch (e) {
        // Offline (or delisted) stays a named state on the row.
        manifestError = e.message;
      }
    } else if (!manifest) {
      manifestError = "旧台账行没有 manifest，也没有记录来源 base";
    }
    rows.push({
      packId: rec?.packId ?? null,
      name: rec?.name ?? manifest?.name ?? rec?.packId ?? null,
      version: rec?.version ?? null,
      target: rec?.target ?? null,
      scope: rec?.scope ?? null,
      project: rec?.project ?? null,
      installedAt: rec?.installedAt ?? null,
      base: rec?.base ?? null,
      disabled: Boolean(rec?.disabled),
      manifestSource,
      manifestError,
      manifest,
      ...briefOf(manifest),
    });
  }
  return rows;
}

// --outdated: report packs whose recorded market has a newer version. Does NOT
// install (that is `facet update`); just answers "what could be updated".
async function reportOutdated(installs, { json = false, silent = false } = {}) {
  const rows = [];
  for (const rec of installs) {
    if (rec.disabled) continue; // disabled packs have no live bytes to update
    const base = String(rec.base || DEFAULT_BASE).replace(/\/+$/, "");
    let latest = null;
    let error = null;
    try {
      const detail = await fetchJson(`${base}/api/packs/${encodeURIComponent(rec.packId)}`);
      latest = detail?.version ?? null;
      if (!detail?.id) error = "unresolvable (下架/私有/网络)";
    } catch (e) {
      error = String(e?.message ?? e).slice(0, 120);
    }
    const outdated = !error && latest != null && String(latest) !== String(rec.version);
    rows.push({ packId: rec.packId, name: rec.name ?? rec.packId, target: rec.target, installed: rec.version, latest, outdated, base, error });
  }
  const out = rows.filter((r) => r.outdated);
  if (json) {
    const doc = { ok: true, checked: rows.length, outdated: out, all: rows };
    if (!silent) console.log(JSON.stringify(doc, null, 2));
    return doc;
  }
  if (rows.length === 0) {
    console.log(tmsg("本地无安装记录——先 facet install。"));
    return out;
  }
  if (out.length === 0) {
    console.log(tmsgT("facet packs --outdated · 全部已最新（查了 {0} 行）", [rows.length]));
  } else {
    console.log(tmsgT("facet packs --outdated · {0}/{1} 行有更新（facet update 装它们）：", [out.length, rows.length]));
    for (const r of out) console.log(`  ↻ ${r.name}（${r.packId}）v${r.installed} → v${r.latest} → ${r.target}`);
  }
  const bad = rows.filter((r) => r.error);
  if (bad.length) {
    console.log(tmsgT("  注：{0} 行无法比对（下架/网络），按原版本保留：", [bad.length]));
    for (const r of bad) console.log(`    ! ${r.name}（${r.packId}）v${r.installed} — ${r.error}`);
  }
  return out;
}

async function packsRun(opts) {
  if (opts.pack) throw new Error(tmsg("packs 用位置参数 <packId>（--pack 是 chat/run 的参数）"));
  if ((opts.args ?? []).length > 0) throw new Error(tmsgT("packs 只接一个位置参数 <packId>（多了「{0}」）", [opts.args[0]]));
  const allInstalls = await loadInstalled();
  // --target <t>: reverse view — which packs are installed into one harness.
  const installs = opts.targetExplicit ? allInstalls.filter((r) => r.target === opts.target) : allInstalls;
  const want = opts.packRef ? extractPackId(opts.packRef) : null;

  // --outdated: compare each install row against its recorded market; report
  // which have a newer version WITHOUT installing (update does the install).
  if (opts.outdated) return await reportOutdated(installs, { json: opts.json });
  if (!want && installs.length === 0) {
    if (opts.json) {
      const empty = { ok: true, packs: [], commands: [] };
      console.log(JSON.stringify(empty, null, 2));
      return empty;
    }
    if (opts.targetExplicit) console.log(tmsgT("该 target（{0}）无安装记录——facet install … --target {0} 会落记录。", [opts.target]));
    else console.log(tmsg("本地无安装记录——facet install 会落记录（旧安装重跑一次 install 即入册）。"));
    return null;
  }
  const rows = await installedPackReport(installs);
  const selected = want ? rows.filter((r) => r.packId === want || r.name === want) : rows;
  if (want && selected.length === 0) {
    throw new Error(tmsgT("台账里没有「{0}」的安装——facet packs 看已装清单（装过的 id 与名字都在里面）", [want]));
  }
  for (const row of selected) {
    row.paths = appliedLedger.list({ packId: row.packId })
      .filter((r) => !row.target || r.harness === row.target)
      .map((r) => ({ kind: r.kind, path: r.path, harness: r.harness, version: r.version ?? null }));
  }
  const commands = selected.flatMap((r) => (r.commands ?? []).map((c) => ({
    packId: r.packId, pack: r.name, name: c.name, description: c.description,
  })));
  if (opts.json) {
    const doc = { ok: true, packs: selected, commands };
    console.log(JSON.stringify(doc, null, 2));
    return doc;
  }
  const sourceLabel = (r) => (r.manifestSource === "installed" ? tmsg("安装行自带（离线）")
    : r.manifestSource === "registry" ? tmsgT("按记录来源在线回取（{0}）", [r.base])
      : tmsgT("缺（{0}）", [r.manifestError || tmsg("离线不可得")]));
  console.log(tmsgT("facet packs · 已装 {0} 行{1} ← {2}", [rows.length, want ? tmsgT("（筛「{0}」）", [want]) : "", installedPath()]));
  for (const row of selected) {
    console.log(tmsgT("  · {0}（{1}）v{2} → {3}（{4}{5}）{6}", [row.name, row.packId, row.version, row.target, row.scope, row.project ? tmsgT(" · {0}", [row.project]) : "", row.disabled ? tmsg("  [已禁用 — facet enable 恢复]") : ""]));
    console.log(tmsgT("      岗位  {0}", [row.agents.length ? row.agents.map((a) => a.id).join("、") : tmsg("（未声明）")]));
    console.log(tmsgT("      命令  {0}", [row.commands.length ? row.commands.map((c) => (c.description ? tmsgT("{0}（{1}）", [c.name, c.description]) : c.name)).join("、") : tmsg("（未声明）")]));
    console.log(tmsgT("      MCP   {0}", [row.mcpServers.length ? row.mcpServers.join("、") : tmsg("（未声明）")]));
    console.log(tmsgT("      技能  {0} 个", [row.skills.length]));
    console.log(`      manifest  ${sourceLabel(row)}`);
    if (want) {
      if (row.paths.length === 0) console.log(tmsg("      落点  台账无写入记录"));
      for (const p of row.paths) console.log(tmsgT("      落点  {0} {1}", [p.kind, p.path]));
    }
  }
  if (!want && commands.length) {
    console.log(tmsg("\n命令总览（跑一条：facet cmd <packId> <command>）："));
    for (const c of commands) console.log(`  ${c.name}  ← ${c.packId}${c.description ? `  ${c.description}` : ""}`);
  }
  return { ok: true, packs: selected, commands };
}

// ── cmd: run a pack-declared command (facet-pack-command-surface §4) ────────
// The command is declarative text {name, description, prompt}. It becomes the
// first turn of a local session on the SAME substrate `chat --pack` uses — not
// a shell/node/python process, no pack script is loaded or executed. That
// boundary is deliberate (design D2, against the executable-modules ADR).
//
// Resolution order is ledger-first: an installed pack's own row answers offline;
// anything else falls through to a local manifest path or the market id, i.e.
// exactly what `facet chat --pack` already accepts.
export async function resolvePackForCmd(ref, { base = DEFAULT_BASE, installs = null } = {}) {
  const want = extractPackId(ref);
  const rows = installs ?? await loadInstalled();
  const hit = rows.find((r) => r?.manifest && typeof r.manifest === "object" && (r.packId === want || r.name === want));
  if (hit) {
    return {
      id: hit.packId,
      name: hit.manifest.name ?? hit.name ?? hit.packId,
      version: String(hit.manifest.version ?? hit.version ?? "installed"),
      manifest: hit.manifest,
      source: { kind: "installed", target: hit.target, scope: hit.scope },
    };
  }
  return resolvePack(ref, { base });
}

async function cmdRun(opts) {
  if (opts.pack) throw new Error(tmsg("cmd 用位置参数 <packRef> <command>（--pack 是 chat/run 的参数）"));
  const packRef = opts.packRef;
  if (!packRef) throw new Error('cmd 需要 <packRef> <command>——用法：facet cmd <packRef> <command> [--prompt "…"]');
  const commandName = opts.args?.[0] ?? null;
  if (!commandName) throw new Error(tmsg("cmd 需要命令名——facet packs <packId> 看该包有哪些命令"));
  if ((opts.args ?? []).length > 1) throw new Error(tmsgT("cmd 只接两个位置参数（多了「{0}」）——追加文本用 --prompt", [opts.args[1]]));

  const pack = await resolvePackForCmd(packRef, { base: opts.base });
  const commands = Array.isArray(pack.manifest?.commands) ? pack.manifest.commands : [];
  const hit = commands.find((c) => c?.name === commandName);
  if (!hit) {
    // Naming the commands is the whole point: a near-miss must not run something
    // else "close enough", and an empty run must not read as a completed one.
    throw new Error(commands.length
      ? `pack「${pack.name}」没有命令「${commandName}」——现有：${commands.map((c) => c.name).join("、")}`
      : `pack「${pack.name}」未声明 commands（manifest 没有 commands[]）——没有可跑的命令`);
  }
  const commandPrompt = slimString(hit.prompt);
  if (!commandPrompt) throw new Error(tmsgT("命令「{0}」没有 prompt 文本——不能空跑", [commandName]));
  const extra = String(opts.prompt ?? "").trim();
  const prompt = extra ? `${commandPrompt}\n\n${extra}` : commandPrompt;

  const agents = packAgents(pack);
  if (!opts.agent && agents.length > 1) {
    throw new Error(tmsgT("pack「{0}」有 {1} 个岗位——用 --agent <id> 指名：{2}", [pack.name, agents.length, agents.map((a) => a.id).join("、")]));
  }
  if (!opts.agent && agents.length === 0) {
    throw new Error(tmsgT("pack「{0}」没有可跑的岗位——manifest 既无 agents[].persona 也无 instructions", [pack.name]));
  }

  const mcpNames = (Array.isArray(pack.manifest?.mcpServers) ? pack.manifest.mcpServers : [])
    .map((s) => s?.registryName).filter(Boolean);
  const source = pack.source.kind === "installed"
    ? `installed:${pack.source.target}`
    : pack.source.kind === "local" ? `local:${pack.source.path}` : `registry:${pack.source.base}`;
  if (opts.json !== true) {
    console.log(`facet cmd · pack ${pack.name}（${pack.id}）v${pack.version} ← ${source}`);
    console.log(tmsgT("  命令  {0}（prompt {1} 字{2}）", [commandName, commandPrompt.length, extra ? tmsgT(" + 追加 {0} 字", [extra.length]) : ""]));
    console.log(tmsgT("  角色  {0}", [opts.agent ?? agents[0]?.id ?? tmsg("(未声明)")]));
    if (mcpNames.length) console.log(tmsgT("  MCP   {0}——本会话未接入；命令照常跑，缺工具如常报告", [mcpNames.join("、")]));
  }
  const jsonExtra = {
    packId: pack.id,
    command: commandName,
    packSource: source,
    mcp: mcpNames.length
      ? { declared: mcpNames, unconnected: mcpNames, note: `命令已执行；本地会话未接入 MCP：${mcpNames.join("、")}（声明已物化到 mcp.json）` }
      : null,
  };
  return chatRun({
    ...opts,
    packRef: null,
    args: [],
    pack: packRef,
    agent: opts.agent ?? null,
    prompt,
    preResolvedPack: pack,
    quiet: opts.json === true,
    label: "facet cmd",
    jsonExtra,
  });
}

// ── prefs: 萬星调用者偏好（add-caller-preferences） ─────────────────────────
// The caller's own surface for their per-agent preferences: the sub2api
// caller key is the credential (no login, matching the A2A door's rule).
async function prefs(opts) {
  const base = String(opts.wanxing).replace(/\/+$/, "");
  const slug = opts.packRef;
  if (!slug) throw new Error(tmsg("缺少 agent slug——用法见 facet help"));
  const key = opts.key || process.env.FACET_CALLER_KEY || "";
  if (!key) throw new Error(tmsg("需要调用键：--key sk-… 或环境变量 FACET_CALLER_KEY"));

  const call = async (method, body) => {
    const r = await fetch(`${base}/api/wanxing/v1/prefs/${encodeURIComponent(slug)}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const doc = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(doc?.error?.message || doc?.error || `HTTP ${r.status}`);
    return doc;
  };

  const patch = {};
  if (opts.setCallback) {
    patch.callbackUrl = opts.setCallback[0];
    patch.callbackSecret = opts.setCallback[1];
  }
  if (opts.setReap !== undefined) {
    const n = Number(opts.setReap);
    if (!Number.isInteger(n) || n < 1) throw new Error(tmsg("--set-reap 需要正整数分钟数"));
    patch.reapMinutes = n;
  }
  if (opts.clear !== null) {
    if (!["callback", "reap", "all"].includes(opts.clear)) throw new Error(tmsg("--clear 只接受 callback | reap | all"));
    if (opts.clear === "callback" || opts.clear === "all") {
      patch.callbackUrl = null;
      patch.callbackSecret = null;
    }
    if (opts.clear === "reap" || opts.clear === "all") patch.reapMinutes = null;
  }

  const show = (p) => {
    console.log(tmsgT("调用者偏好 · {0}", [slug]));
    console.log(tmsgT("  回合完成回调：{0}{1}", [p.callbackUrl ?? tmsg("（未设）"), p.callbackSecretSet ? tmsg("（签名密钥已设）") : ""]));
    console.log(`  上下文收割窗：${p.reapMinutes != null ? `${p.reapMinutes} 分钟` : tmsg("（平台默认）")}`);
  };
  if (Object.keys(patch).length > 0) {
    show((await call("PUT", patch)).prefs);
    console.log(tmsg("已保存。"));
  } else {
    show((await call("GET")).prefs);
  }
}

// ── key: 模型调用键 sk- 的铸造与状态（facet-key-provisioning 3.x） ─────────────
// wgk- (tool face) and sk- (model billing) are separate domains; this command
// owns only sk-. It mints a key that belongs to the CUSTOMER (their own token
// balance), never the platform. Router (sub2api) auth is a real password login
// — it has no RFC 8628 device endpoint — so the "登录流" the design names is a
// POST /api/v1/auth/login, then POST /api/v1/keys mints the key server-side
// under the logged-in user (verified: handler binds owner to subject.UserID).
const DEFAULT_ROUTER = process.env.FACET_ROUTER || "https://router.finddatatech.cloud";

async function routerLogin(router, email, password) {
  const r = await fetch(`${router}/api/v1/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  }).catch((e) => { throw new Error(tmsgT("词元网关不可达：{0}", [e.cause?.code || e.message])); });
  const doc = await r.json().catch(() => ({}));
  if (!r.ok || doc?.code !== 0 || !doc?.data?.access_token) {
    throw new Error(tmsgT("登录失败（HTTP {0}）：{1}", [r.status, doc?.message || "邮箱或密码错误"]));
  }
  if (doc.data.requires_2fa) throw new Error(tmsg("该账号启用了两步验证——请到 router 控制台手动建键，再 facet key status --set …"));
  return doc.data.access_token;
}

async function routerListGroups(router, jwt) {
  const r = await fetch(`${router}/api/v1/groups/available`, { headers: { Authorization: `Bearer ${jwt}` } });
  if (!r.ok) return [];
  const doc = await r.json().catch(() => ({}));
  return Array.isArray(doc?.data) ? doc.data : [];
}

async function routerCreateKey(router, jwt, { name, groupId }) {
  const body = { name };
  if (groupId != null) body.group_id = groupId;
  const r = await fetch(`${router}/api/v1/keys`, {
    method: "POST", headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const doc = await r.json().catch(() => ({}));
  if (!r.ok || doc?.code !== 0 || !doc?.data?.key) {
    throw new Error(tmsgT("铸键失败（HTTP {0}）：{1}", [r.status, doc?.message || "未知错误"]));
  }
  return doc.data;
}

// Reject a key presented in the wrong domain, with the fix (spec: 两域互不冒充).
function assertDomain(key, want) {
  const k = String(key || "").trim();
  if (want === "model" && k.startsWith("wgk-")) {
    throw new Error(tmsg("wgk- 是工具面调用键（facet connect 铸），不是模型调用键；模型键以 sk- 开头。"));
  }
  if (want === "model" && !k.startsWith("sk-")) {
    throw new Error(tmsg("模型调用键应以 sk- 开头（萬星词元键）。"));
  }
}

async function keyProvision(opts) {
  const router = String(opts.router || DEFAULT_ROUTER).replace(/\/+$/, "");
  const name = opts.keyName || `facet-cli-${new Date().toISOString().slice(0, 10)}`;

  let key, createdInfo = "", usedGid = null;
  if (opts.key) {
    // headless / CI fallback: a key minted elsewhere (console) pasted in
    assertDomain(opts.key, "model");
    key = String(opts.key).trim();
  } else {
    // 登录流: prompt for credentials, mint under the customer's own account.
    const email = opts.email || process.env.FACET_ROUTER_EMAIL;
    const password = opts.password || process.env.FACET_ROUTER_PASSWORD;
    let jwt;
    if (email && password) {
      jwt = await routerLogin(router, email, password);
    } else if (process.stdin.isTTY) {
      const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin });
      try {
        const e = email || (await rl.question(`萬星词元账号邮箱（${router}）：`)).trim();
        const p = password || (await rl.question("密码（不回显，回车确认）：")).trim();
        jwt = await routerLogin(router, e, p);
      } finally { rl.close(); }
    } else {
      throw new Error(tmsg("无浏览器/无 TTY：用 --key sk-… 提供已有键，或设 FACET_ROUTER_EMAIL / FACET_ROUTER_PASSWORD。"));
    }
    // Give the new key a working group by default (dev-sandbox serves a real
    // round); a customer with no group bound gets INSUFFICIENT_BALANCE.
    const groups = await routerListGroups(router, jwt);
    const gid = opts.group ? Number(opts.group) : (groups.find((g) => g.name === "dev-sandbox")?.id ?? groups[0]?.id ?? null);
    usedGid = gid;
    const data = await routerCreateKey(router, jwt, { name, groupId: gid });
    key = data.key;
    createdInfo = `归属账号 id=${data.user_id}，组=${gid ?? "(未绑定)"}`;
  }

  const v = await verifyLlmKey(router, key);
  if (!v.ok) throw new Error(tmsgT("键验活失败（HTTP {0}）——未存任何内容", [v.status]));
  await saveLlmKey({ key, router, name, groupId: usedGid, verifiedAt: new Date().toISOString() });
  console.log(tmsgT("✓ 模型调用键已就绪，存 {0}（0600）", [llmKeyPath()]));
  console.log(`  ${maskKey(key)}${createdInfo ? `  ${createdInfo}` : ""}`);
  console.log(tmsgT("  计入你自己的词元余额（萬星词元·{0}）。", [router]));
  if (opts.targetExplicit) {
    const files = await writeLlmConfig(opts.target, key, router);
    console.log(tmsgT("  已写入 {0} 的 LLM 配置：{1}", [opts.target, files.join("、")]));
    // tide-facet-harness-compat-matrix 3.2: the platform-shaped pitfall prints
    // at provision time (Windows opencode run crashes; the fix is serve mode),
    // and qwen's approve gate is named with the server list it will apply to.
    const provisionNotes = mitigationNotes(opts.target, {
      platform: process.platform,
      servers: configuredMcpServers(opts.target, {
        doc: HARNESS_COMPAT[opts.target]?.configPath
          ? await readJsonFile(path.join(HOME(), HARNESS_COMPAT[opts.target].configPath))
          : null,
      }),
    });
    for (const note of provisionNotes) console.log(`  ⚠ ${note}`);
    // 4.2: writing the file is not proof — a real turn must come back. The
    // round runs in a throwaway cwd so the customer's own project instructions
    // (which the edge WAF may block) do not pollute the probe.
    const rv = await verifyHarnessRound(opts.target, key, router, files);
    if (!rv.ok) {
      console.log(tmsgT("  ✗ 写入位置未被 {0} 真读：回合未成立（{1}）——该步判未完成。", [opts.target, rv.reason]));
      process.exitCode = 1;
      return;
    }
    console.log(tmsgT("  ✓ {0} 真回了一个回合（模型：{1}）——键与基址可用。", [opts.target, rv.model]));
  } else {
    console.log(tmsg("  写进编辑器/agent：加 --target <claude-code|codex|gemini-cli> 由本命令代写。"));
  }
}

// Drive one minimal headless round for the harness and judge it on content, not
// on exit code (spec 4.2 / harness-delivery-matrix "配置存在≠能力成立"). A
// harness whose binary is absent is honestly "未验证" (not a pass), matching the
// consumption-probe ladder.
async function verifyHarnessRound(target, key, router, _files) {
  const { spawn } = await import("node:child_process");
  const probe = "Reply with exactly: FACET_KEY_OK";
  const marker = "FACET_KEY_OK";
  // The throwaway cwd lives in ONE withTempDir: claude embeds any CLAUDE.md
  // found under the cwd into the request, and the edge WAF rejects some such
  // content — which would read as "config wrong" when the config is fine.
  // The removal is a `finally`, not the tail of the happy path: the opencode
  // branch returns early on "server never came up", and every failed provision
  // used to leave a `facet-key-round-*` dir behind.
  return withTempDir(async (work) => {
  const env = { ...process.env };
  // Each harness's REAL read locations (design D3: "env 或原生文件"). claude-code
  // is proved file-only (no ANTHROPIC_* in env, HOME=written home) so a wrong
  // write location fails; gemini/codex legitimately take the key from env, so
  // their round supplies it there and the settings.json written by
  // writeLlmConfig is what makes the CLI run at all (gemini exits 41 without its
  // auth method selected; codex needs the provider block).
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL",
    "GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL", "FACET_LLM_KEY"]) delete env[k];
  env.HOME = HOME();
  const model = process.env.FACET_KEY_MODEL || "deepseek-v4.1-flash";
  let cmd, args;
  if (target === "claude-code") {
    cmd = "claude"; args = ["-p", probe, "--output-format", "text"];
  } else if (target === "gemini-cli") {
    cmd = "gemini"; args = ["-p", probe];
    env.GEMINI_CLI_TRUST_WORKSPACE = "true"; // not a credential — refuses headless cwd otherwise
    env.GEMINI_API_KEY = key; env.GOOGLE_GEMINI_BASE_URL = router; env.GEMINI_MODEL = model;
  } else if (target === "qwen") {
    // settings.json (written by writeLlmConfig) carries modelProviders +
    // env.QWEN_FACET_API_KEY, so the round needs no OPENAI_* in env — it proves
    // the FILE is what makes qwen work, with no account login.
    // -y (YOLO) is what lets a headless run execute tools at all — qwen prints
    // exactly that when a tool "requires user approval but cannot execute in
    // non-interactive mode". tools.approvalMode alone does not cover it.
    cmd = "qwen"; args = ["-p", probe, "-y"];
  } else if (target === "opencode") {
    // `opencode run` hangs/crashes on several hosts (EUNKNOWN: read on Windows,
    // 90s timeout on macOS) while its server path is fine, so the round goes
    // through the server API instead: serve -> POST /session -> POST message.
    // opencode keys its state on HOME-derived dirs. Pointing XDG_* at the user's
    // REAL dirs reuses a session DB that may hold dangling rows, which surfaces
    // as "Unexpected server error" wrapping "SQLiteError: FOREIGN KEY constraint
    // failed" (observed 2026-11-27). Both dirs must point at the same throwaway
    // root the config was written under, so the DB is fresh.
    const opRoot = HOME();
    env.XDG_CONFIG_HOME = path.join(opRoot, ".config");
    env.XDG_DATA_HOME = path.join(opRoot, ".local", "share");
    env.HOME = opRoot;
    const port = 4700 + (process.pid % 200);
    const { spawn: spawnSrv } = await import("node:child_process");
    // Run inside the config root, not the throwaway probe cwd: opencode
    // resolves a project from its cwd and errors with "Unexpected server error"
    // when that cwd carries no config it recognises.
    const opDir = opRoot;
    const srv = spawnSrv("opencode", ["serve", "--port", String(port)], {
      cwd: opDir, env, shell: process.platform === "win32", windowsHide: true, stdio: "ignore",
    });
    // Registered so an interrupted provision (Ctrl-C) does not leave a listening
    // `opencode serve` behind — the finally below only covers this path's exits.
    registerChildProcess(srv);
    try {
      let up = false;
      for (let i = 0; i < 40 && !up; i++) {
        await new Promise((r) => setTimeout(r, 500));
        try { const res = await fetch(`http://127.0.0.1:${port}/config`); up = res.ok; } catch {}
      }
      if (!up) return { ok: false, reason: "opencode server 未起来" };
      const sid = (await (await fetch(`http://127.0.0.1:${port}/session`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "facet-key" }),
      })).json()).id;
      const body = await (await fetch(`http://127.0.0.1:${port}/session/${sid}/message`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ parts: [{ type: "text", text: probe }] }),
      })).text();
      return body.includes(marker) ? { ok: true, model } : { ok: false, reason: `模型未回标记：${body.slice(0, 200)}` };
    } finally {
      try {
        const { spawnSync: killS } = await import("node:child_process");
        killS("taskkill", ["/pid", String(srv.pid), "/T", "/F"], { stdio: "ignore", shell: true });
        srv.kill();
      } catch {}
      unregisterChildProcess(srv.pid);
    }
  } else if (target === "codex") {
    cmd = "codex"; args = ["exec", "--skip-git-repo-check", probe];
    env.OPENAI_API_KEY = key; env.OPENAI_BASE_URL = `${router}/v1`;
  } else if (target === "pi") {
    // models.json + mcp.json are written by writeLlmConfig/install; the round
    // proves the file is what pi reads, with a pinned provider/model.
    cmd = "pi"; args = ["--print", "--model", `facet/${model}`, probe];
  } else if (target === "openclaw") {
    // Embedded turn (--local, no Gateway); prompt goes through --message.
    cmd = "openclaw"; args = ["agent", "--local", "--message", probe, "--model", `facet/${model}`];
    env.OPENCLAW_CONFIG_PATH = path.join(HOME(), ".openclaw", "openclaw.json");
    env.OPENCLAW_STATE_DIR = path.join(HOME(), ".openclaw");
  } else if (target === "qoder") {
    cmd = "qodercli"; args = ["-p", probe, "--permission-mode", "bypass_permissions"];
    env.QODER_CONFIG_DIR = path.join(HOME(), ".qoder");
  } else if (target === "hermes") {
    cmd = "hermes"; args = ["-z", probe];
    env.HERMES_HOME = HOME();
  } else {
    return { ok: false, reason: `没有 ${target} 的回合探针（未支持），配置已写但未验证` };
  }
  const run = await new Promise((resolve) => {
    let out = "", err = "", done = false;
    // shell on Windows: npm-installed CLIs are .cmd shims, which spawn cannot
    // execute directly (ENOENT with empty output — reads as "model returned
    // nothing"). The probe has no user input, so nothing needs escaping.
    const child = spawn(cmd, args, { env, cwd: work, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32", detached: process.platform !== "win32" });
    // detached (posix) => the probe leads its own group, so the timeout kills
    // its whole tree instead of just the CLI shim. That same detach is what
    // made a crashed provision leave the probe running: register it.
    registerChildProcess(child, { group: process.platform !== "win32" });
    const finish = (code, reason) => { if (done) return; done = true; clearTimeout(timer); unregisterChildProcess(child.pid); resolve({ code, out, err, reason }); };
    const timer = setTimeout(() => {
      try { process.platform === "win32" ? child.kill() : process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      finish(null, "超时（90s）");
    }, 90_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => finish(null, `无法启动 ${cmd}：${e.code || e.message}`));
    child.on("close", (code) => finish(code, null));
  });
  if (run.reason) return { ok: false, reason: run.reason };
  if (!run.out.includes(marker)) {
    const tail = (run.out + run.err).trim().split("\n").slice(-3).join(" | ").slice(0, 300);
    return { ok: false, reason: `模型未回标记（可能是写错位置/端点不通）：${tail}` };
  }
  return { ok: true, model };
  }, { prefix: "facet-key-round-" });
}

async function keyStatus(opts) {
  const router = String(opts.router || DEFAULT_ROUTER).replace(/\/+$/, "");
  if (opts.key) {
    assertDomain(opts.key, "model");
    const v = await verifyLlmKey(router, opts.key);
    console.log(tmsgT("{0}：{1}（{2}）", [v.ok ? tmsg("✓ 有效") : tmsg("✗ 已失效"), maskKey(opts.key), router]));
    if (!v.ok) console.log(tmsg("  重铸：facet key provision"));
    return;
  }
  const doc = await loadLlmKey();
  if (!doc) {
    console.log(tmsg("本地未存模型调用键——运行 facet key provision 铸取（或 facet key status --key sk-… 体检一把）。"));
    return;
  }
  const v = await verifyLlmKey(doc.router || router, doc.key);
  console.log(tmsgT("模型调用键 {0}（{1}）", [maskKey(doc.key), doc.router || router]));
  console.log(`  状态：${v.ok ? tmsg("有效") : `已失效（HTTP ${v.status}）`}`);
  console.log(tmsgT("  归属组：{0}  验证于：{1}", [doc.groupId ?? tmsg("（未绑定）"), doc.verifiedAt]));
  if (!v.ok) console.log(tmsg("  重铸：facet key provision"));
}

// ── key domain groups (tide-facet-harness-byok 1.1/3.2) ─────────────────────
// `facet key` is TWO domains and the CLI enforces the split: tool (wgk-, the
// tool-surface/MCP caller key facet connect mints) and model (sk-, the model
// billing key facet key provision mints). A key in the wrong domain is an
// error naming the command that owns the right one — never a silent store.

const KEY_DOMAIN_PREFIX = { tool: "wgk-", model: "sk-" };

function keyDomainMessage(domain) {
  if (domain === "tool") {
    return tmsg("sk- 是模型调用键（模型计费），请用 `facet key model` 管理或 `facet key provision` 铸取——工具面调用键以 wgk- 开头（`facet key tool` / `facet connect`）。");
  }
  return tmsg("wgk- 是工具面调用键，请用 `facet key tool` 管理；模型调用键请用 `facet key model` 或 `facet key provision`");
}

function assertKeyDomain(key, domain) {
  const k = String(key || "").trim();
  const want = KEY_DOMAIN_PREFIX[domain];
  if (!k) throw new Error(tmsg(`facet key ${domain} 需要一个键（${want}…）`));
  if (k.startsWith(want)) return k;
  throw new Error(keyDomainMessage(domain));
}

// Bare `facet key --show`: both domains, one view (3.2).
async function showKeyGroups() {
  const domains = await loadCredentials();
  const tool = toolKeyOf(domains);
  const model = modelKeyOf(domains);
  console.log(tmsg("facet key — 两把键，两个域："));
  console.log(`  tool  (wgk-, 工具面/MCP)  ${tool ? maskKey(tool) : tmsg("（未存）")}  ${credentialsPath()}`);
  console.log(`  model (sk-, 模型计费)    ${model ? maskKey(model) : tmsg("（未存）")}  ${llmKeyPath()}`);
  if (!tool) console.log(tmsg("  补 tool：facet connect（铸取并验活 wgk-）"));
  if (!model) console.log(tmsg("  补 model：facet key provision（铸取 sk-）"));
}

async function keyGroup(opts, domain) {
  let action = opts.keyAction;
  if (action == null) {
    if (opts.show) action = "show";
    else if (opts.keyList) action = "list";
    else if (opts.clear === true) action = "clear";
    else if (opts.keySet != null) action = "set";
    else action = "show"; // bare `facet key tool` → show this domain
  }
  // prefix is validated through KEY_DOMAIN_PREFIX in assertKeyDomain; kept as the
  // single table for both domains.
  if (action === "set") {
    const key = assertKeyDomain(opts.keySet ?? opts.keyArgValue ?? opts.key, domain);
    if (domain === "tool") {
      const doc = (await loadCredentials()) ?? { tool_keys: {}, model_keys: {}, tool_meta: {}, model_meta: {} };
      doc.tool_keys = { default: key };
      doc.tool_meta = { registry: opts.registry || doc.tool_meta?.registry || null, verifiedAt: null, servers: doc.tool_meta?.servers ?? [] };
      await saveCredentials(doc);
      console.log(tmsgT("✓ 工具面调用键已存 {0}（0600；未验活——验活走 facet connect）", [credentialsPath()]));
      console.log(`  ${maskKey(key)}`);
    } else {
      // The model key's authoritative store is llm-key.json; credentials.json
      // mirrors it via model_keys (mirrorModelKey inside saveLlmKey).
      await saveLlmKey({ key, router: String(opts.router || DEFAULT_ROUTER).replace(/\/+$/, ""), name: opts.keyName ?? null, groupId: null, verifiedAt: null });
      console.log(tmsgT("✓ 模型调用键已存 {0}（0600；未验活——体检走 facet key model --show）", [llmKeyPath()]));
      console.log(`  ${maskKey(key)}`);
    }
    return;
  }
  if (action === "show") {
    const doc = await loadCredentials();
    if (domain === "tool") {
      const key = toolKeyOf(doc);
      if (!key) return console.log(tmsg("本地未存工具面调用键——运行 facet connect 铸取。"));
      console.log(tmsgT("调用键（tool 域）{0}（验活于 {1}）", [maskKey(key), doc.tool_meta?.verifiedAt ?? tmsg("（未验活）")]));
      console.log(tmsgT("注册处 {0}", [doc.tool_meta?.registry ?? tmsg("（未记录）")]));
      if (doc.tool_meta?.servers?.length) console.log(tmsgT("可见 server：{0}", [doc.tool_meta.servers.join("、")]));
      return;
    }
    const key = modelKeyOf(doc);
    if (!key) return console.log(tmsg("本地未存模型调用键——运行 facet key provision 铸取。"));
    console.log(tmsgT("模型调用键（model 域）{0}（{1}）", [maskKey(key), doc.model_meta?.router ?? DEFAULT_ROUTER]));
    return;
  }
  if (action === "list") {
    const doc = await loadCredentials();
    const keys = domain === "tool" ? doc?.tool_keys : doc?.model_keys;
    const names = keys && typeof keys === "object" ? Object.keys(keys) : [];
    console.log(tmsgT("{0} 域已存键：{1}", [domain, names.length ? names.join("、") : tmsg("（无）")]));
    return;
  }
  if (action === "get") {
    const doc = await loadCredentials();
    const keys = domain === "tool" ? doc?.tool_keys : doc?.model_keys;
    const name = opts.keyArgValue ?? "default";
    const key = keys?.[name];
    if (typeof key !== "string" || !key) throw new Error(tmsgT("{0} 域没有键「{1}」", [domain, name]));
    console.log(key);
    return;
  }
  if (action === "clear") {
    if (domain === "tool") {
      await clearToolCredentials();
      console.log(tmsg("已清除工具面调用键（model 域不动）。"));
      return;
    }
    await rm(llmKeyPath(), { force: true });
    const doc = (await loadCredentials()) ?? { tool_keys: {}, model_keys: {}, tool_meta: {}, model_meta: {} };
    delete doc.model_keys.default;
    await saveCredentials(doc).catch(() => {});
    console.log(tmsgT("已清除模型调用键（{0}；tool 域不动）", [llmKeyPath()]));
    return;
  }
  throw new Error(tmsgT("facet key {0} 的子命令只接受 set|get|show|list|clear（收到 {1}）", [domain, action]));
}

async function keyRun(opts) {
  const sub = opts.subcommand || null;
  if (sub === "tool" || sub === "model") return keyGroup(opts, sub);
  if (sub == null) return showKeyGroups();
  if (sub === "status") return keyStatus(opts);
  if (sub === "provision") return keyProvision(opts);
  throw new Error(tmsgT("key 的子命令只接受 tool | model | provision | status（收到 {0}）", [sub]));
}


export { parseArgs, extractPackId, targetDir, SKILLS_SUBDIR, MCP_TARGETS, publishRun };

// Both sides go through realpath: npm/npx run the bin through a symlink in
// node_modules/.bin, so argv[1] is the link while import.meta.url is already
// the real file — comparing them raw made the whole CLI exit silently (0.2.0).
const realOrSelf = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
// ── update (add-facet-cli-update, F2.3): re-fetch the latest snapshot ─────────
// No-arg refreshes every recorded install; a pack reference narrows to it
// (--target further). Same write path as install — an update's bytes are a
// fresh install's bytes; zero subscription semantics by construction.
async function update(opts) {
  const installs = await loadInstalled();
  const wantRef = opts.packRef ? extractPackId(opts.packRef) : null;
  const targets = installs.filter(
    (r) => (!wantRef || r.packId === wantRef) && (!opts.targetExplicit || r.target === opts.target),
  );
  if (installs.length === 0) {
    console.log(tmsg("本地无安装记录——facet install 会落记录（旧安装重跑一次 install 即入册）。"));
    return;
  }
  if (wantRef && targets.length === 0) {
    console.log(tmsgT("记录里没有 {0}{1} 的安装——先 facet install。", [wantRef, opts.targetExplicit ? tmsgT("（target={0}）", [opts.target]) : ""]));
    return;
  }
  let upgraded = 0;
  // 失败也要计数：原来只打印 ✗ 就 continue，退出码仍是 0，脚本用 $? 会把失败当成功
  // （fix-supply-machine-faces 0.4.1）。
  let failed = 0;
  for (const rec of targets) {
    const label = `${rec.name ?? rec.packId}（${rec.target}${rec.scope === "项目级" ? " · 项目级" : ""}）`;
    // 按记录解析来源（fix-supply-machine-faces 6.2）：显式 --base 覆盖一切；
    // 否则用安装时记下的市场；老记录没有 base 才回落官方，并且**说出来**
    // ——原来那个坑之所以难查，正是因为它一声不响。
    const recordedBase = typeof rec.base === "string" && rec.base ? rec.base : null;
    const base = String(
      opts.baseExplicit ? opts.base : recordedBase || DEFAULT_BASE,
    ).replace(/\/+$/, "");
    const fromNote = opts.baseExplicit
      ? `来源 ${base}（--base）`
      : recordedBase
        ? `来源 ${base}（随记录）`
        : `来源 ${base}（记录无 base，默认官方市场）`;
    const detail = await fetchJson(`${base}/api/packs/${encodeURIComponent(rec.packId)}`).catch(() => null);
    if (!detail?.id) {
      console.log(tmsgT("✗ {0} — 智能体已不可解析（下架/私有/网络），记录保持 v{1}；{2}", [label, rec.version, fromNote]));
      failed += 1;
      continue;
    }
    if (detail.version === rec.version) {
      console.log(tmsgT("✓ {0} 已最新 v{1}；{2}", [label, rec.version, fromNote]));
      continue;
    }
    const root = rec.scope === "项目级" && rec.project ? rec.project : HOME();
    const dir = path.join(root, SKILLS_SUBDIR[rec.target], "skills");
    console.log(tmsgT("↻ {0} v{1} → v{2}（重取快照）；{3}", [label, rec.version, detail.version, fromNote]));
    await writeSkillSnapshot(base, detail, dir, { harness: rec.target });
    await writeModuleSnapshot(detail, { harness: rec.target, project: rec.project, quiet: true });
    await recordInstall({
      ...rec,
      base,
      version: detail.version,
      installedAt: new Date().toISOString(),
      // Re-snapshotting the bytes must also refresh the ledger's manifest copy,
      // or `facet packs` would keep describing the old version's commands.
      manifest: slimManifest(detail.manifest, { name: detail.name, version: detail.version }),
    });
    upgraded += 1;
  }
  if (failed > 0) {
    // 退出码必须反映失败：脚本化调用靠它判断「这轮是否全成功」。
    console.log(`${upgraded > 0 ? `完成：${upgraded} 笔更新` : tmsg("没有需要更新的安装")}；${failed} 笔失败（见上方 ✗）。`);
    process.exitCode = 1;
  } else {
    console.log(upgraded > 0 ? `完成：${upgraded} 笔更新（无订阅副作用——快照模型）。` : tmsg("没有需要更新的安装。"));
  }
}

// ── list / search (fix-supply-machine-faces 5.x): 不知道 id 也能走到 install ──
// 读的是 install 用的同一个目录 API（/api/packs），没有第二份目录、没有本地
// 缓存。打印出来的 id 就是 facet install 接受的那个字符串——管道里能直接用。
const LISTABLE_SPECIES = ["pack"];

function listingBase(opts) {
  return String(opts.base || DEFAULT_BASE).replace(/\/+$/, "");
}

async function fetchListing(opts, { search = "" } = {}) {
  const base = listingBase(opts);
  const species = String(opts.species || "pack");
  if (!LISTABLE_SPECIES.includes(species)) {
    throw new Error(
      `--species ${species} 暂不由本命令列出（当前只列 pack）；${species} 的目录面：${base}/api/${species === "mcp" ? "mcp-catalog" : "skills-catalog"}`,
    );
  }
  const limit = Math.min(Math.max(1, Number(opts.limit) || 50), 100);
  const qs = new URLSearchParams({ page: "1", pageSize: String(limit) });
  if (search) qs.set("search", search);
  if (opts.line) qs.set("category", String(opts.line));
  let payload;
  try {
    payload = await fetchJson(`${base}/api/packs?${qs.toString()}`);
  } catch (e) {
    throw new Error(tmsgT("目录不可达：{0}（{1}）——未打印任何半截目录", [base, e.message]));
  }
  return { base, payload, limit };
}

function printListing({ base, payload }, { search = "" } = {}) {
  const rows = payload.packs ?? [];
  if (rows.length === 0) {
    const what = search ? `匹配「${search}」的智能体` : "已上架的智能体";
    console.log(tmsgT("无匹配：{0} 上没有{1}（目录可达，结果为空）。", [base, what]));
    return;
  }
  for (const p of rows) {
    const line = p.category ? ` · ${p.category}` : "";
    const desc = String(p.description ?? "").replace(/\s+/g, " ").slice(0, 80);
    console.log(`${p.id}  v${p.version}  ${p.name}${line}`);
    if (desc) console.log(`    ${desc}`);
  }
  const total = Number(payload.total ?? rows.length);
  if (total > rows.length) {
    console.log(tmsgT("\n共 {0} 个，显示前 {1} 个（--limit 可到 100）。", [total, rows.length]));
  }
  console.log(tmsgT("\n安装：npx @finddatatechnology/facet install <id>{0}", [base === DEFAULT_BASE ? "" : tmsgT(" --base {0}", [base])]));
}

// ── credential self-check (add-caller-key-provisioning 2.1/2.2) ──────────────
//
// Two keys, two domains, never merged (spec facet-key-provisioning):
//   wgk-  tool surface    — authorizes calling 谦面 MCP/tool faces
//   sk-   model billing   — pays for the customer's own LLM calls (sub2api)
//
// After an install the customer has the skills on disk but the model side may be
// empty, and nothing today says so. This check prints, per missing key, what it
// is for and the one command that obtains it — it never mints anything itself
// (minting is a separate, explicit step).
//
// Detection is offline and read-only: it reads local files + env, never a
// network call, so `facet install` stays a pure snapshot write. The LLM key is
// looked for where each harness actually reads it: env names first (cheapest),
// then the harness's own config file. Missing = explicit, never silent.
const LLM_KEY_ENV = ["FACET_LLM_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "LLM_API_KEY"];

function harnessHasLlmKey(target) {
  // env first — a key exported in the shell is a real key for that session
  if (LLM_KEY_ENV.some((k) => String(process.env[k] ?? "").trim())) return true;
  // then the file the target's runtime reads at boot (best-effort, no throw)
  try {
    const home = HOME();
    if (target === "claude-code") {
      // ~/.claude/settings.json → {"env": {"ANTHROPIC_API_KEY": "..."}} (documented shape)
      const p = path.join(home, ".claude", "settings.json");
      const doc = JSON.parse(readFileSync(p, "utf8"));
      return Boolean(String(doc?.env?.ANTHROPIC_API_KEY ?? doc?.env?.ANTHROPIC_BASE_URL ?? "").trim());
    }
    if (target === "codex") {
      // ~/.codex/config.toml is TOML; a cheap substring check beats a parser here
      const p = path.join(home, ".codex", "config.toml");
      return /api[_-]?key\s*=/.test(readFileSync(p, "utf8"));
    }
    if (target === "gemini-cli") {
      const p = path.join(home, ".gemini", "settings.json");
      const doc = JSON.parse(readFileSync(p, "utf8"));
      return Boolean(JSON.stringify(doc ?? {}).includes("apiKey"));
    }
  } catch {
    // no file / unreadable = "no key found here", not an error
  }
  return false;
}

// Where each harness reads its LLM key. Only these three are verified; a
// model-key present only in facet's own store still counts as "present" so the
// install guidance stops nagging once `facet key provision` has minted it.
async function llmKeyPresentForTarget(target) {
  if (harnessHasLlmKey(target)) return true;
  return Boolean(await loadLlmKey());
}

// Write the minted sk- key + gateway base into the target's native LLM config
// and return the files written. Locations verified: claude-code reads
// settings.json.env at boot; codex needs a provider entry pointing at the
// gateway (it speaks the OpenAI wire format); gemini-cli reads settings.json
// apiKey. Per spec 4.2, "wrote the file" is NOT the completion proof — the caller
// must run a real turn (see `facet key provision --target` reporting).
async function writeLlmConfig(target, key, router) {
  const t = MCP_TARGETS[target];
  if (!t) throw new Error(tmsgT("不支持的目标「{0}」——支持：claude-code、codex、gemini-cli、qwen、opencode", [target]));
  const home = HOME();
  const files = [];
  if (target === "claude-code") {
    const file = path.join(home, ".claude", "settings.json");
    const doc = await readJsonFile(file);
    doc.env ??= {};
    doc.env.ANTHROPIC_BASE_URL = router;
    doc.env.ANTHROPIC_API_KEY = key;
    // The gateway serves deepseek-v4-pro; without a pinned model claude asks
    // for claude-sonnet-5 and the gateway 503s.
    doc.env.ANTHROPIC_MODEL ||= "deepseek-v4-pro";
    doc.env.ANTHROPIC_DEFAULT_SONNET_MODEL ||= "deepseek-v4-pro";
    doc.env.ANTHROPIC_DEFAULT_OPUS_MODEL ||= "deepseek-v4-pro";
    doc.env.ANTHROPIC_DEFAULT_HAIKU_MODEL ||= "deepseek-v4-pro";
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    files.push(file);
  } else if (target === "gemini-cli") {
    const file = path.join(home, ".gemini", "settings.json");
    const doc = await readJsonFile(file);
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    doc.apiKey = key;
    doc.baseUrl = router;
    // gemini-cli 0.41 validates `model` as an object ({ name }) and needs an
    // explicit auth method in settings for a clean (login-free) profile.
    doc.model = { ...(doc.model && typeof doc.model === "object" ? doc.model : {}), name: modelId };
    // D2: the auth method is a MITIGATION, not a key write — default only, so a
    // user who deliberately picked another method keeps it (doctor flags the
    // mismatch instead of silently re-writing their choice).
    applyJsonMitigations("gemini-cli", doc);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    files.push(file);
  } else if (target === "qwen") {
    // Official one-file form (qwen-code docs: users/configuration/auth.md):
    // modelProviders declares how to reach a third-party OpenAI-compatible API,
    // security.auth.selectedType skips the interactive /auth prompt, and
    // model.name picks the default. Verified on qwen 0.28.7 with NO OPENAI_*
    // env set — the settings file alone is enough, no account login.
    const file = path.join(home, ".qwen", "settings.json");
    const doc = await readJsonFile(file);
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    doc.modelProviders ??= {};
    doc.modelProviders.openai ??= [];
    const entry = { id: modelId, name: modelId, baseUrl: `${router}/v1`, envKey: "QWEN_FACET_API_KEY" };
    const at = doc.modelProviders.openai.findIndex((m) => m && m.id === modelId);
    if (at >= 0) doc.modelProviders.openai[at] = { ...doc.modelProviders.openai[at], ...entry };
    else doc.modelProviders.openai.push(entry);
    doc.env ??= {};
    doc.env.QWEN_FACET_API_KEY = key;
    doc.security ??= {};
    doc.security.auth = { selectedType: "openai" };
    doc.model = { name: modelId };
    // qwen 0.28 keeps MCP servers at "Pending approval" in headless runs, which
    // silently hides their tools from the agent. The documented way to lift that
    // is tools.approvalMode (docs: users/features/approval-mode.md), not an
    // interactive prompt — the matrix's write-surface mitigation sets it
    // (`??=`, so an explicit user value survives).
    applyJsonMitigations("qwen", doc);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    files.push(file);
  } else if (target === "opencode") {
    // opencode declares providers with an npm adapter + options.baseURL/apiKey;
    // the key sits in the same 0600 config file (opencode has no keyring).
    const file = path.join(home, ".config", "opencode", "opencode.json");
    const doc = await readJsonFile(file);
    doc.$schema ||= "https://opencode.ai/config.json";
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    // opencode's config schema moved provider -> providers between major
    // versions (docs: migrate-v1.md). Write the shape matching the installed
    // major so neither form is guessed: v2 uses package+settings (npm -> package
    // with an aisdk: prefix, options.baseURL -> settings.baseURL); v1 uses
    // npm+options. local/project files are the documented location for both.
    const major = await (async () => {
      try {
        const { spawnSync } = await import("node:child_process");
        const r = spawnSync("opencode", ["--version"], { encoding: "utf8", shell: process.platform === "win32" });
        return Number(String(r.stdout || "").trim().split(".")[0]) || 1;
      } catch { return 1; }
    })();
    if (major >= 2) {
      doc.providers ??= {};
      doc.providers.facet = {
        name: "谦面·萬星词元",
        package: "aisdk:@ai-sdk/openai-compatible",
        settings: { baseURL: `${router}/v1`, apiKey: key },
        models: { [modelId]: { modelID: modelId, capabilities: { tools: true, input: ["text"], output: ["text"] } } },
      };
    } else {
      doc.provider ??= {};
      doc.provider.facet = {
        npm: "@ai-sdk/openai-compatible",
        name: "谦面·萬星词元",
        options: { baseURL: `${router}/v1`, apiKey: key },
        models: { [modelId]: { name: modelId } },
      };
    }
    doc.model = `facet/${modelId}`;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    files.push(file);
  } else if (target === "codex") {
    // codex has no default file key path outside its provider table; write a
    // provider block the same way the rig proved works (env_key reference, no
    // secret in the file — the key goes to ~/.codex/auth.json which codex reads).
    const cfg = path.join(home, ".codex", "config.toml");
    const existed = await stat(cfg).then(() => true).catch(() => false);
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    let text = existed ? await readFile(cfg, "utf8") : "";
    // Top-level keys must precede the first [table]. Without model_provider,
    // codex falls back to the built-in "openai" provider and ignores
    // [model_providers.facet] entirely (the provision self-check masked this by
    // setting OPENAI_BASE_URL in the env, which the built-in provider honors).
    // Both rules live in lib/harness-compat.mjs: one implementation, one test.
    text = ensureCodexTopLevel(text, { model: modelId, router }).text;
    await mkdir(path.dirname(cfg), { recursive: true });
    await writeFile(cfg, text, "utf8");
    files.push(cfg);
  } else if (target === "hermes") {
    // config.yaml is hermes's single source of truth for the endpoint; there is
    // no env-var path for a custom base URL unless the provider is openai-api.
    // model.provider: custom + base_url + api_key is the documented form.
    const YAML = (await import("js-yaml")).default;
    const file = path.join(home, ".hermes", "config.yaml");
    const existed = await stat(file).then(() => true).catch(() => false);
    const doc = existed ? (YAML.load(await readFile(file, "utf8")) ?? {}) : {};
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    doc.model = { ...(doc.model ?? {}), default: modelId, provider: "custom", base_url: `${router}/v1`, api_key: key };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, YAML.dump(doc, { lineWidth: -1 }), "utf8");
    await chmod(file, 0o600);
    files.push(file);
  } else if (target === "pi") {
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    const file = path.join(home, ".pi", "agent", "models.json");
    const doc = await readJsonFile(file);
    doc.providers ??= {};
    doc.providers.facet = {
      baseUrl: `${router}/v1`,
      api: "openai-completions",
      apiKey: key,
      models: [{ id: modelId, name: modelId, reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    files.push(file);
  } else if (target === "openclaw") {
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    const file = path.join(home, ".openclaw", "openclaw.json");
    const doc = await readJsonFile(file);
    doc.models ??= {};
    doc.models.providers ??= {};
    doc.models.providers.facet = {
      baseUrl: `${router}/v1`,
      api: "openai-completions",
      apiKey: key,
      models: [{ id: modelId, name: modelId, reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 16384 }],
    };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    files.push(file);
  } else if (target === "qoder") {
    const modelId = process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
    const file = path.join(home, ".qoder", "settings.json");
    const doc = await readJsonFile(file);
    doc.providers ??= {};
    doc.providers.facet = {
      type: "openai-compatible",
      protocol: "openai",
      authType: "bearer",
      baseUrl: `${router}/v1`,
      apiKey: key,
      displayName: "谦面·萬星词元",
      models: [{ model: modelId, displayName: modelId, contextWindow: 128000, maxOutputTokens: 16384, capabilities: { tools: true } }],
    };
    doc.security ??= {};
    doc.security.auth = { selectedType: "openai" };
    doc.model = { name: `facet/${modelId}` };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    await chmod(file, 0o600);
    files.push(file);
  }
  return files;
}


/**
 * Which of the two keys are present for this target. Pure: reads local
 * files/env only, returns a plain shape the caller prints.
 * @returns {Promise<{tool: boolean, model: boolean}>}
 */
export async function detectCredentials(target) {
  const doc = await loadCredentials();
  const tool = Boolean(toolKeyOf(doc));
  const model = await llmKeyPresentForTarget(target) || Boolean(modelKeyOf(doc));
  return { tool, model };
}

/**
 * Print the per-missing-key guidance. Two domains are stated separately and
 * never collapsed into one "you need a key".
 */
export function printCredentialGuidance({ tool, model }, target, base = DEFAULT_BASE) {
  if (tool && model) return; // nothing missing — do not disturb a working setup
  console.log(tmsg("\n凭据自检（两把键，两个域，缺哪把补哪把）："));
  if (!tool) {
    console.log(tmsg("  缺 · 工具面调用键（wgk-）：授权访问谦面 MCP / 工具面。"));
    console.log(tmsgT("    补：facet connect --registry {0}   （登录后铸 wgk- 键，存本地 0600）", [String(base).replace(/\/+$/, "")]));
  }
  if (!model) {
    console.log(tmsg("  缺 · 模型调用键（sk-）：付你自己的 LLM 调用费（萬星词元）。"));
    console.log(tmsg("    补：facet key provision --target ") + target + tmsg("   （一键铸 sk- 键 + 写入该 harness 的 LLM 配置）"));
    console.log(tmsg("        —— 无浏览器/CI：facet key provision --key sk-…（先到 router 控制台建键）"));
  }
  console.log(tmsg("  说明：wgk- 与 sk- 是不同域的键，不能互相替代。"));
}

// ── self-test: three credential states, asserted from a fake HOME ───────────
// (`facet self-test --target claude-code`) Runs the real detection against a
// throwaway FACET_HOME and a patched env, then asserts each of the three states
// prints the right guidance. No network, no real ~/.facet touched.
async function selfTestRun(opts) {
  const target = opts.target && opts.target !== "claude-code" ? opts.target : (opts.target || "claude-code");
  const { mkdtemp, rm, writeFile, mkdir } = await import("node:fs/promises");
  const os = await import("node:os");
  const prevHome = process.env.FACET_HOME;
  const prevCred = process.env.FACET_CREDENTIALS_PATH;
  const tmp = await mkdtemp(path.join(os.tmpdir(), "facet-selftest-"));
  // Registered for the window between mkdtemp and the finally: an interrupt
  // (Ctrl-C during the self-test) never reaches the finally block.
  registerTempDir(tmp);
  const saved = Object.fromEntries(LLM_KEY_ENV.map((k) => [k, process.env[k]]));
  const results = [];
  const run = async (label, setup, want) => {
    // reset
    for (const k of LLM_KEY_ENV) delete process.env[k];
    await rm(path.join(tmp, ".facet"), { recursive: true, force: true });
    process.env.FACET_HOME = tmp;
    process.env.FACET_CREDENTIALS_PATH = path.join(tmp, ".facet", "credentials.json");
    if (setup.guidanceOnly) {
      // guidance-only mode prints a line we can match without touching files
      const out = [];
      const orig = console.log;
      console.log = (...a) => out.push(a.join(" "));
      try { printCredentialGuidance({ tool: setup.tool, model: setup.model }, target); } finally { console.log = orig; }
      const text = out.join("\n");
      const ok = want.every((w) => text.includes(w));
      results.push({ label, ok, text: ok ? "" : text });
      return;
    }
    await setup.fn?.(tmp);
    const got = await detectCredentials(target);
    const ok = got.tool === setup.tool && got.model === setup.model;
    results.push({ label, ok, text: ok ? "" : `got ${JSON.stringify(got)} want ${JSON.stringify(setup)}` });
  };
  try {
    // state 1: both present
    await run("两把都有", { fn: async (t) => {
      await mkdir(path.join(t, ".facet"), { recursive: true });
      await writeFile(path.join(t, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-test" }));
      process.env.FACET_LLM_KEY = "sk-test";
    }, tool: true, model: true });
    // state 2: missing model key (tool present)
    await run("缺模型键", { fn: async (t) => {
      await mkdir(path.join(t, ".facet"), { recursive: true });
      await writeFile(path.join(t, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-test" }));
    }, tool: true, model: false });
    // state 3: missing tool key (model present)
    await run("缺工具键", { fn: async () => { process.env.FACET_LLM_KEY = "sk-test"; }, tool: false, model: true });
    // guidance text checks (pure, no files)
    await run("两把都有 → 不打扰", { guidanceOnly: true, tool: true, model: true }, []);
    await run("缺模型键 → 提示 sk-", { guidanceOnly: true, tool: true, model: false }, ["sk-", "facet key provision"]);
    await run("缺工具键 → 提示 wgk-", { guidanceOnly: true, tool: false, model: true }, ["wgk-", "facet connect"]);
  } finally {
    unregisterTempDir(tmp);
    process.env.FACET_HOME = prevHome ?? "";
    if (prevHome === undefined) delete process.env.FACET_HOME;
    if (prevCred === undefined) delete process.env.FACET_CREDENTIALS_PATH; else process.env.FACET_CREDENTIALS_PATH = prevCred;
    for (const k of LLM_KEY_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    await rm(tmp, { recursive: true, force: true });
  }
  let allOk = true;
  for (const r of results) {
    console.log(`${r.ok ? "✓" : "✗"} ${r.label}${r.ok ? "" : ` — ${r.text}`}`);
    if (!r.ok) allOk = false;
  }
  if (!allOk) { console.error(tmsg("自检失败")); process.exit(1); }
  console.log(tmsgT("\n自检通过（{0} 项，target={1}）。", [results.length, target]));
}

// Read one matrix-declared file into {exists, doc, text}. Failure to parse is
// reported as doc:null (doctor says "unreadable"), never thrown: a corrupt
// settings.json must not turn the whole health check into a crash.
async function readTargetFile(rel, kind) {
  const file = path.join(HOME(), rel);
  const exists = await stat(file).then(() => true).catch(() => false);
  if (!exists) return { exists: false, doc: null, text: null, file };
  const text = await readFile(file, "utf8").catch(() => "");
  let doc = null;
  if (kind === "json") {
    try { doc = JSON.parse(text); } catch { doc = null; }
  } else if (kind === "yaml") {
    try {
      const YAML = (await import("js-yaml")).default;
      doc = YAML.load(text) ?? null;
    } catch { doc = null; }
  }
  return { exists: true, doc, text, file };
}

/** The model-key config + MCP config for one target, read off disk. */
async function readTargetConfig(target) {
  const row = HARNESS_COMPAT[target];
  const blank = { exists: false, doc: null, text: null };
  if (!row) return { config: blank, mcp: null };
  const config = row.configPath ? await readTargetFile(row.configPath, row.configKind) : blank;
  const mcp = row.mcp.via === "cli"
    ? null
    : row.mcp.mcpPath === row.configPath
      ? config
      : await readTargetFile(row.mcp.mcpPath, row.mcp.mcpKind);
  return { config, mcp };
}

// ── doctor: read-only environment + state check, ending with the next step ───
// The "where do I start" command. Unlike self-test (which asserts credential
// detection against a fake HOME), doctor inspects the REAL environment and
// tells a new user exactly what to do next. Read-only: it changes nothing.
async function doctorRun(opts) {
  const target = opts.target || (detectInstalledHarnesses()[0]?.target ?? "claude-code");
  const rows = [];
  const row = (ok, label, next = null) => rows.push({ ok, label, next });

  // 1. node + facet version (always fine if we got here)
  row(true, tmsgT("facet {0} · node {1}", [VERSION, process.versions.node]));

  // 2. harness detected
  const hits = detectInstalledHarnesses();
  if (hits.length) row(true, tmsgT("harness 已发现 {0} 个：{1}", [hits.length, hits.map((h) => h.target).join(", ")]));
  else row(false, tmsg("未发现已装的 AI harness"), tmsg("装一个（claude-code / cursor / codex / qwen…），或 --target 手动指定"));

  // 3. provider (BYOK / platform) for model calls
  let provider = null;
  try { provider = await resolveProvider({ flags: {} }); } catch { provider = null; }
  if (provider) row(true, tmsgT("provider：{0}（{1}）· model {2}", [provider.source, provider.origin, provider.model || DEFAULT_PROVIDER_MODEL]));
  else row(false, tmsg("未配置 provider（模型调用没有凭证）"), tmsg("facet provider --base-url <url> --api-key <key>（或 facet key provision 用平台词元键）"));

  // 4. two key domains
  const cred = await detectCredentials(target);
  if (cred.tool) row(true, tmsg("工具面调用键 wgk- 已存"));
  else row(false, tmsg("缺工具面调用键 wgk-（授权访问 MCP / 工具面）"), tmsgT("facet connect --registry {0}", [String(DEFAULT_REGISTRY).replace(/\/+$/, "")]));
  if (cred.model) row(true, tmsg("模型调用键 sk- 已存"));
  else row(false, tmsg("缺模型调用键 sk-（付你自己的 LLM 调用费）"), tmsgT("facet key provision --target {0}", [target]));

  // 5. installed packs
  const installs = await loadInstalled();
  const enabled = installs.filter((r) => !r.disabled);
  const disabledN = installs.length - enabled.length;
  if (enabled.length) {
    let outdated = 0;
    try { outdated = (await reportOutdated(enabled, { json: true, silent: true })).length; } catch { outdated = 0; }
    row(true, tmsgT("已装 {0} 个 pack{1}{2}", [enabled.length, disabledN ? tmsgT("（{0} 个已禁用）", [disabledN]) : "", outdated ? tmsgT("，{0} 个有更新", [outdated]) : ""]));
  } else {
    row(true, tmsg("尚未安装任何 pack（可选：facet install <id>）"));
  }

  // 6. tide ledger
  try {
    const dbFile = process.env.TIDE_DB || path.join(HOME(), ".facet", "tide.db");
    const has = existsSync(dbFile);
    row(has, has ? tmsgT("tide 台账：{0}", [dbFile]) : tmsg("tide 台账尚未建立（首次 dispatch 会自动创建）"));
  } catch { /* non-fatal */ }

  // 7. per-target compatibility self-check (tide-facet-harness-compat-matrix 2.1)
  // Only when the user NAMED a target: bare `facet doctor` stays the machine
  // report it always was, while `--target` adds the matrix verdicts for that
  // harness (config file, key written, MCP carried, the target's own gate, its
  // known pitfalls). Rows come from the shared data source, not a local if-chain.
  if (opts.targetExplicit) {
    const files = await readTargetConfig(opts.target);
    rows.push(...evaluateHarnessConfig({
      target: opts.target,
      platform: process.platform,
      config: files.config,
      mcp: files.mcp,
    }).rows);
  }

  // print
  console.log(tmsgT("facet doctor · 环境体检（target={0}）", [target]));
  for (const r of rows) {
    // info rows are notes (vendor state we cannot read, or a pitfall that is not
    // a defect): they print with · and never flip the exit code.
    console.log(`  ${r.info ? "·" : r.ok ? "✓" : "✗"} ${r.label}`);
    if (r.next) console.log(`      → ${r.next}`);
  }
  const firstMissing = rows.find((r) => !r.info && !r.ok && r.next);
  console.log("");
  if (firstMissing) { console.log(tmsgT("下一步：{0}", [firstMissing.next])); process.exitCode = 1; }
  else console.log(tmsg("一切就绪——试 facet chat --prompt \"hi\" 跑一轮本地会话。"));
  return { ok: !firstMissing, rows };
}

// Local skill-routing switch (harness-skill-router). Without a door the pref
// could never be turned on, so the whole capability ships dark. Shares the
// same state file the CLI reads at install time (`skillRouterStatePath`).
async function routerRun(opts) {
  const state = await readSkillRouterState();
  const arg = String(opts.packRef ?? "").trim();
  if (opts.showStatus || (!arg && !opts.direct)) {
    console.log(`技能路由：${state.enabled ? tmsg("开") : tmsg("关")}${state.direct.length ? `（直连：${state.direct.join(", ")}）` : ""}`);
    return;
  }
  if (arg !== "on" && arg !== "off") throw new Error(tmsg("用法：facet router on|off [--direct <skill,…>] [--status]"));
  const next = await writeSkillRouterState({
    enabled: arg === "on",
    direct: opts.direct ?? state.direct,
  });
  console.log(`技能路由已${next.enabled ? tmsg("打开") : tmsg("关闭")}${next.direct.length ? `（直连：${next.direct.join(", ")}）` : ""}。`);
  if (next.enabled) console.log(tmsg("下次 install 时按各目标的 catalog 能力写 router 与 stub；已装目标用 facet update --target <t> 重写。"));
}

async function listRun(opts) {
  const listing = await fetchListing(opts);
  if (opts.json) {
    console.log(JSON.stringify(listing.payload.packs ?? [], null, 2));
    return;
  }
  console.log(tmsgT("谦面目录 · {0}{1}", [listing.base, opts.line ? tmsgT(" · {0}", [opts.line]) : ""]));
  console.log("");
  printListing(listing);
}

async function searchRun(opts) {
  const query = String(opts.packRef ?? "").trim();
  if (!query) throw new Error(tmsg("缺少查询词——用法：facet search <关键词> [--base …] [--line …]"));
  const listing = await fetchListing(opts, { search: query });
  if (opts.json) {
    console.log(JSON.stringify(listing.payload.packs ?? [], null, 2));
    return;
  }
  console.log(tmsgT("谦面搜索 · {0} · 「{1}」", [listing.base, query]));
  console.log("");
  printListing(listing, { search: query });
}

// ── publish (add-facet-publish-bridge, F3.2): return a pack to the official market ──
// The cross-instance transport is THIS process: read a local manifest file or
// pull the stored manifest from the source instance's public detail, then push
// it through the market's own publish route. Auth is the market's device-
// pairing surface — pair once via a bind code minted from the author's web
// session, silently re-login every run (the token never rests on disk; only
// the device identity and the source→official id map do). Every gate —
// creators group, manifest validation, tool declarations, author rate limit —
// stays on the market; this side only transports and reports verdicts.

function publishKeypairPath() {
  return process.env.FACET_PUBLISH_KEY_PATH || path.join(HOME(), ".facet", "publish-key.json");
}
function publishIdentityPath() {
  return process.env.FACET_PUBLISH_IDENTITY_PATH || path.join(HOME(), ".facet", "publish-identity.json");
}
function publishMapPath() {
  return process.env.FACET_PUBLISH_MAP_PATH || path.join(HOME(), ".facet", "publish-map.json");
}

// One device identity for every market: the keypair never leaves this machine
// (PEM at 0600); each market's binding store holds only the public half. The
// pubkey wire format is app-auth's: base64url of the raw 32-byte Ed25519 key
// (JWK `x`), so it round-trips the server's KeyObject wrap exactly.
async function ensurePublishDevice() {
  try {
    const doc = JSON.parse(await readFile(publishKeypairPath(), "utf8"));
    if (doc?.deviceId && doc?.privateKeyPem && doc?.publicKey) return doc;
  } catch { /* absent or unreadable — mint below */ }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const doc = {
    deviceId: crypto.randomBytes(12).toString("base64url"),
    publicKey: publicKey.export({ format: "jwk" }).x,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    createdAt: new Date().toISOString(),
  };
  await mkdir(path.dirname(publishKeypairPath()), { recursive: true });
  await writeFile(publishKeypairPath(), JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(publishKeypairPath(), 0o600);
  return doc;
}

async function loadPublishIdentity(market) {
  try {
    const doc = JSON.parse(await readFile(publishIdentityPath(), "utf8"));
    return doc?.markets?.[market] ?? null;
  } catch {
    return null;
  }
}

async function savePublishIdentity(market, entry) {
  let doc = {};
  try {
    doc = JSON.parse(await readFile(publishIdentityPath(), "utf8")) ?? {};
  } catch { /* first write */ }
  doc.markets ??= {};
  doc.markets[market] = entry;
  await mkdir(path.dirname(publishIdentityPath()), { recursive: true });
  await writeFile(publishIdentityPath(), JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
}

const publishMapKey = (market, sourceId) => `${market}|${sourceId}`;

async function loadPublishMap() {
  try {
    return (JSON.parse(await readFile(publishMapPath(), "utf8")) ?? {}).maps ?? {};
  } catch {
    return {};
  }
}

async function savePublishMapEntry(market, sourceId, officialId) {
  let doc = {};
  try {
    doc = JSON.parse(await readFile(publishMapPath(), "utf8")) ?? {};
  } catch { /* first write */ }
  doc.maps ??= {};
  doc.maps[publishMapKey(market, sourceId)] = officialId;
  await mkdir(path.dirname(publishMapPath()), { recursive: true });
  await writeFile(publishMapPath(), JSON.stringify(doc, null, 2) + "\n", "utf8");
}

// Always-fresh credentials: silent login (single-use challenge + Ed25519
// signature) each run; pair via bind code only when the market says the device
// is unknown or was revoked. The returned token lives in this invocation only.
async function publishToken(market, opts, device) {
  const identity = await loadPublishIdentity(market);
  if (identity) {
    const ch = await fetch(`${market}/api/app/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ deviceId: device.deviceId }),
    });
    const chDoc = await ch.json().catch(() => ({}));
    if (ch.ok && chDoc.nonce) {
      const signature = crypto
        .sign(null, Buffer.from(`${device.deviceId}:${chDoc.nonce}`, "utf8"), crypto.createPrivateKey(device.privateKeyPem))
        .toString("base64url");
      const lg = await fetch(`${market}/api/app/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ deviceId: device.deviceId, nonce: chDoc.nonce, signature }),
      });
      const lgDoc = await lg.json().catch(() => ({}));
      if (lg.ok && lgDoc.token) return { token: lgDoc.token, email: lgDoc.email };
      throw new Error(tmsgT("静默登录失败（HTTP {0} {1}）", [lg.status, lgDoc.error || ""]));
    }
    // binding_required (unknown/revoked device) falls through to pairing;
    // anything else means the market did not offer the door at all.
    if (ch.status !== 401 || chDoc.error !== "binding_required") {
      throw new Error(tmsgT("市场 challenge 不可用（HTTP {0} {1}）——该部署可能未开设备配对", [ch.status, chDoc.error || ""]));
    }
  }

  console.log(tmsgT("首次配对 {0}（或既有配对已被吊销）：", [market]));
  console.log(tmsgT("  打开并登录创作者账号，取 6 位绑定码：{0}/api/mp/bindcode", [market]));
  if (!opts.noOpen && process.platform !== "win32") {
    const { execFile } = await import("node:child_process");
    const open = process.platform === "darwin" ? "open" : "xdg-open";
    execFile(open, [`${market}/api/mp/bindcode`], () => {}); // best-effort; the URL is printed regardless
  }
  const code = await readKeyFromStdin("输入 6 位绑定码（回车确认）：");
  const pr = await fetch(`${market}/api/app/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ code, deviceId: device.deviceId, pubkey: device.publicKey, label: "facet-cli publish" }),
  });
  const pd = await pr.json().catch(() => ({}));
  if (!pr.ok) throw new Error(`配对失败（HTTP ${pr.status}）${pd.error ? `：${pd.error}` : ""}`);
  await savePublishIdentity(market, { email: pd.email, pairedAt: new Date().toISOString() });
  console.log(tmsgT("✓ 已配对为 {0}（设备身份存 {1}，0600）", [pd.email, publishKeypairPath()]));
  return { token: pd.token, email: pd.email };
}

/**
 * Attach a `capability-listing/1` segment to a manifest. The envelope is
 * validated by @finddatatechnology/run-card — the one implementation — never
 * by a second copy here. v1 is deliberately not rentable: a listing that
 * claims present/price/settlement is refused rather than silently downgraded.
 */
export function attachListing(manifest, listing) {
  const errors = validateListing(listing);
  if (errors.length) throw new Error(tmsgT("挂牌段不合法：{0}", [errors.join("；")]));
  if (listing.fitness?.status !== "unverified") {
    throw new Error(tmsg("v1 挂牌必须为 unverified（核证尚未接线，标 present 等于冒充已核证）"));
  }
  if (listing.price !== null) throw new Error(tmsg("v1 挂牌不可出租：price 必须为 null"));
  if (listing.settlement_subject !== null) throw new Error(tmsg("v1 挂牌不可结算：settlement_subject 必须为 null"));
  return { ...manifest, listing };
}

async function publishRun(opts) {
  const market = String(opts.market || DEFAULT_BASE).replace(/\/+$/, "");
  const ref = String(opts.packRef || "").trim();
  if (!ref) throw new Error(tmsg("缺少发布载荷——给 manifest 文件路径，或智能体 id 配 --from <源实例>"));

  let manifest;
  let sourceId = null;
  const asFile = path.resolve(ref);
  const fileExists = await stat(asFile).then(() => true).catch(() => false);
  if (fileExists) {
    try {
      manifest = JSON.parse(await readFile(asFile, "utf8"));
    } catch (e) {
      throw new Error(tmsgT("清单文件不是合法 JSON：{0}", [e.message]));
    }
    console.log(tmsgT("载荷：本地清单 {0}", [asFile]));
  } else {
    let fromBase = opts.from ? String(opts.from).replace(/\/+$/, "") : null;
    if (!fromBase) {
      try {
        fromBase = new URL(ref).origin; // a detail-page URL names its own source
      } catch { /* bare id — --from is required */ }
    }
    if (!fromBase) throw new Error(tmsg("跨实例发布需要 --from <源实例地址>（或直接给智能体详情页 URL）"));
    sourceId = extractPackId(ref);
    const detail = await fetchJson(`${fromBase}/api/packs/${encodeURIComponent(sourceId)}`).catch(() => null);
    if (!detail?.manifest) {
      throw new Error(tmsgT("源实例 {0} 上找不到公开智能体 {1}——私有/已下架的智能体不可搬运（先转公开，或改用本地清单文件）", [fromBase, sourceId]));
    }
    manifest = detail.manifest;
    console.log(tmsgT("载荷：{0} 的 {1} v{2}（存储 manifest，含技能内容）", [fromBase, detail.name ?? sourceId, detail.version]));
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(tmsg("载荷不是 manifest 对象——官方侧校验是唯一权威，但基本形状须成立"));
  }

  if (opts.listingFile) {
    const listingPath = path.resolve(String(opts.listingFile));
    let listing;
    try {
      listing = JSON.parse(await readFile(listingPath, "utf8"));
    } catch (e) {
      throw new Error(tmsgT("挂牌文件不是合法 JSON：{0}", [e.message]));
    }
    manifest = attachListing(manifest, listing);
    console.log(tmsgT("挂牌：{0} {1}@{2}（unverified，不可出租）", [listing.asset.kind, listing.asset.id, listing.asset.version]));
  }

  if (opts.dryRun) {
    console.log(tmsg("dry-run：未发起网络请求、未配对、未发布"));
    console.log(JSON.stringify({ packId: opts.packId ?? null, manifest }, null, 2));
    return;
  }

  const device = await ensurePublishDevice();
  const { token, email } = await publishToken(market, opts, device);

  let packId = typeof opts.packId === "string" && opts.packId.trim() ? opts.packId.trim() : null;
  if (!packId && sourceId && !opts.fresh) {
    const mapped = (await loadPublishMap())[publishMapKey(market, sourceId)];
    if (mapped) {
      packId = mapped;
      console.log(tmsgT("沿用 id 映射 {0} → {1}（续推新版本；--new 强制发新包）", [sourceId, packId]));
    }
  }

  const r = await fetch(`${market}/api/packs`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ packId, manifest }),
  });
  const doc = await r.json().catch(() => ({}));
  if (!r.ok) {
    const errors = Array.isArray(doc?.errors) ? doc.errors.map((e) => e?.error ?? String(e)).join("；") : "";
    if (r.status === 403 && doc?.error === "Creator group required") {
      throw new Error(tmsgT("官方市场拒绝：配对账号 {0} 不在创作者组——用创作者组成员的会话铸造绑定码，重新配对", [email]));
    }
    if (r.status === 404) throw new Error(tmsgT("官方包 {0} 不存在——核对 --pack-id，或用 --new 发新包", [packId]));
    if (r.status === 403) {
      throw new Error(`官方市场拒绝（403）：${doc?.error || ""}${packId ? `——${packId} 的作者不是 ${email}，新版本须由原作者发布` : ""}`);
    }
    throw new Error(`发布失败 HTTP ${r.status}${doc?.error ? `：${doc.error}` : ""}${errors ? `\n  ${errors}` : ""}`);
  }
  console.log(tmsgT("✓ 已发布到官方市场：{0} v{1}（作者 {2}）", [doc.id, doc.version, email]));
  console.log(`  ${market}/#/packs`);
  if (sourceId && doc.id) {
    await savePublishMapEntry(market, sourceId, doc.id);
    console.log(
      packId
        ? `  版本已续推（${sourceId} → ${doc.id} 映射不变）`
        : `  已记 id 映射 ${sourceId} → ${doc.id}：下次同源发布会自动续推新版本`,
    );
  }
}

// ── Key bindings + wire bridge (facet enhancement) ──────────────────────────
// A customer can bind different sk- keys/models to different harnesses, and
// override for a task. The default binding is written into the harness's native
// LLM config; task bindings are injected at turn time (bridge/runner).

async function bindRun(opts) {
  if (opts.bindList) {
    const all = loadBindings();
    if (!all.length) { console.log(tmsg("(无绑定)")); return; }
    for (const b of all) {
      console.log(`${b.harness}${b.task ? ` / ${b.task}` : ""}  ·  ${maskKey(b.key)}  ·  model ${b.model || tmsg("(默认)")}  ·  ${b.router || DEFAULT_ROUTER}`);
    }
    return;
  }
  const harness = opts.target;
  if (!harness) throw new Error(tmsg("bind 需要 --target <harness>"));
  if (opts.unbind) {
    removeBinding({ harness, task: opts.task || null });
    console.log(tmsgT("已解除 {0}{1}", [harness, opts.task ? tmsgT(" / {0}", [opts.task]) : ""]));
    return;
  }
  const key = opts.key || process.env.FACET_MODEL_KEY;
  if (!key) throw new Error(tmsg("需要 --key sk-… 或 FACET_MODEL_KEY"));
  const router = String(opts.router || DEFAULT_ROUTER).replace(/\/+$/, "");
  const entry = upsertBinding({ harness, task: opts.task || null, key, model: opts.model || null, router });
  console.log(`已绑定 ${harness}${entry.task ? ` / ${entry.task}` : ""}  ·  ${maskKey(key)}  ·  model ${entry.model || tmsg("(默认)")}`);
  if (!entry.task) {
    const files = await writeLlmConfig(harness, key, router);
    console.log(tmsgT("  已写入 {0} 的默认 LLM 配置：{1}", [harness, files.join("、")]));
  } else {
    console.log(tmsgT("  任务级绑定在回合时由 bridge/runner 注入；未改 {0} 的默认配置。", [harness]));
  }
}

async function bridgeRun(opts) {
  const harness = opts.target;
  if (!harness) throw new Error(tmsg("bridge 需要 --target <harness>"));
  const b = resolveBinding({ harness, task: opts.task || null });
  if (!b) throw new Error(`没有 ${harness}${opts.task ? ` / ${opts.task}` : ""} 的绑定——先 facet bind --target ${harness} --key sk-…`);
  const model = b.model || process.env.FACET_KEY_MODEL || "deepseek-v4-pro";
  const bridge = await startWireBridge({ apiKey: b.key, router: b.router || DEFAULT_ROUTER, model, port: Number(opts.port) || 0 });
  console.log(tmsgT("bridge {0}{1} → {2}  (Ctrl-C 结束)", [harness, b.task ? tmsgT(" / {0}", [b.task]) : "", bridge.url]));
  process.on("SIGINT", async () => { await bridge.close(); process.exit(0); });
  await new Promise(() => {});
}

// ── provider subcommand (facet-cli-local-host 1.1) ─────────────────────────
// `facet provider --base-url X --api-key Y --model Z` writes the BYOK file;
// `--show` echoes it masked (the key never prints in full); `--clear` removes
// it. A partial write merges with the existing file so one field can be fixed
// without re-pasting the key.
async function providerRun(opts) {
  if (opts.packRef) throw new Error(tmsgT("provider 不接受位置参数「{0}」——用法见 facet help", [opts.packRef]));
  const file = providerPath();
  if (opts.clear === true) {
    await clearProviderFile();
    console.log(tmsgT("已清除 {0}。", [file]));
    return;
  }
  const writing = Boolean(opts.baseUrl || opts.apiKey || opts.model);
  if (!writing) {
    // Bare `facet provider` is the read face, same as `--show`.
    const stored = await loadProviderFile();
    console.log(tmsgT("provider 文件：{0}{1}", [file, stored ? "（0600）" : tmsg("（未配置）")]));
    if (stored) {
      console.log(`  baseUrl  ${stored.baseUrl}`);
      console.log(tmsgT("  apiKey   {0}（掩码回显，明文不打印）", [maskKey(stored.apiKey)]));
      console.log(tmsgT("  model    {0}", [stored.model ?? tmsgT("（未设，默认 {0}）", [DEFAULT_PROVIDER_MODEL])]));
    }
    let resolved = null;
    try {
      resolved = await resolveProvider();
    } catch (e) {
      console.log(tmsgT("当前生效：✗ {0}", [e.message]));
      return;
    }
    if (!resolved) {
      console.log(providerMissingMessage());
      return;
    }
    console.log(tmsgT("当前生效：{0}（{1}）{2}", [resolved.source, resolved.origin, resolved.platform ? tmsg(" —— 平台词元键，非 BYOK") : tmsg(" —— 本地直连，不触达平台")]));
    console.log(`  ${resolved.baseUrl} · ${maskKey(resolved.apiKey)} · ${resolved.model}`);
    return;
  }

  const stored = await loadProviderFile();
  const baseUrl = opts.baseUrl ?? stored?.baseUrl ?? null;
  const apiKey = opts.apiKey ?? stored?.apiKey ?? null;
  const model = opts.model ?? stored?.model ?? null;
  if (!baseUrl || !apiKey) {
    throw new Error(tmsg("provider 需要 --base-url 与 --api-key——首次配置两者同给（之后可只改一项）"));
  }
  if (String(apiKey).startsWith("wgk-")) {
    throw new Error(tmsg("wgk- 是工具面调用键，请用 `facet key tool` 管理；模型调用键请用 `facet key model` 或 `facet key provision`"));
  }
  const doc = {
    baseUrl: validateProviderBaseUrl(baseUrl),
    apiKey: String(apiKey).trim(),
    model: model ? String(model).trim() : null,
    updatedAt: new Date().toISOString(),
  };
  const wrote = await saveProviderFile(doc);
  console.log(tmsgT("✓ provider 已写入 {0}（0600，明文不进日志）", [wrote]));
  console.log(`  baseUrl  ${doc.baseUrl}`);
  console.log(`  apiKey   ${maskKey(doc.apiKey)}`);
  console.log(tmsgT("  model    {0}", [doc.model ?? tmsgT("（未设，默认 {0}）", [DEFAULT_PROVIDER_MODEL])]));
  console.log(tmsg("之后本地会话用你自己的 baseUrl/key 直连——完全离线，不触达平台。"));
}

// ── chat subcommand (facet-cli-local-host 3.1–3.4) ─────────────────────────
// The local host: `facet chat --prompt "..."` runs ONE turn in this process
// through the kernel session runtime (createSession + turn). The provider is
// the resolved BYOK credential (command/env > provider.json > platform token),
// injected into the session — the dsh spawn env carries baseUrl/key/model and
// no platform tier is consulted when a user credential exists (3.2). Session
// state lives under the user root (~/.facet/chat: dsh home + workspace).
//
// Harness policy (3.3, design D1/D2): dsh is BUILT IN — it needs no external
// binary, so zero discovered harnesses still runs. Discovery only explains
// what is on the machine; asking for an external harness prints install
// guidance and refuses to pretend it drove one.
const CHAT_DEFAULT_HARNESS = "dsh";
const CHAT_DSH_PROFILE = "facet-chat";
// The only provider route the kernel's minimal dsh profile registers; it
// speaks the DeepSeek Anthropic-Messages wire (/v1/messages, x-api-key).
const CHAT_DSH_ROUTE = "deepseek-official";
// The ACP harness (facet-kernel-session-runtime 5.1): an EXTERNAL stdio agent
// speaking Agent Client Protocol. The adapter class is the host's
// (agent-runner/harness/acp.js); only the spawn transport differs per machine.
const CHAT_ACP_HARNESS = "acp";
const CHAT_ACP_BIN_ENV = "FACET_ACP_BIN";

export function chatStateRoot(home = HOME()) {
  return path.join(home, ".facet", "chat");
}

function versionTuple(value) {
  return String(value ?? "").replace(/^v/, "").split(".").slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
}

function versionAtLeast(current, minimum) {
  const a = versionTuple(current);
  const b = versionTuple(minimum);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

function externalHarnessInstallHint(harness) {
  if (harness === "claude-code") return "npm i -g @anthropic-ai/claude-code（ACP 接线再装 npm i -g @agentclientprotocol/claude-agent-acp）";
  if (harness === "gemini-cli") return "npm i -g @google/gemini-cli";
  if (harness === "codex") return "npm i -g @openai/codex";
  if (harness === "cursor") return "装 Cursor 桌面客户端并从其终端调用 cursor-agent";
  return `按 ${harness} 官方文档安装它的 CLI`;
}

// ── pack capability without the dashboard (pack-headless D8) ───────────────
// A pack's persona + skills (+ its declared MCP references) used to be
// consumable only through the 壹座/facet dashboard or an editor install. These
// two entries make the pack a first-class local host object:
//
//   facet chat --pack <packRef> [--agent <id>] --prompt "…"
//   facet run  --pack <packRef> --role <roleId> --task "…"
//
// Resolution mirrors install: a packRef is a market id (fetched from
// /api/packs/<id>) OR — the offline path — a local manifest.json or a
// directory holding one. Role skill resolution is roleSkillReport (the same
// function the serving plane uses) and MCP narrowing is effectiveMcpTools
// (the same function the deploy gate uses): one definition, two surfaces.
//
// Materialization lands the pack in the session workspace, not in a user
// dotdir: <work>/.facet/pack/<packId>/<agentId>/ carries persona.md,
// skills/<name>/SKILL.md (via the dsh tree writer), mcp.json, pack.json and
// system-prompt.md (the exact bytes injected). The built-in dsh profile has
// no skill-loader row, so the persona rides DSH_SYSTEM_PROMPT and the skill
// bodies ride the same prompt as text — the output says so instead of
// implying a skill tool exists.
const PACK_MANIFEST_FILE = "manifest.json";
// Env vars have a per-string ceiling (Linux MAX_ARG_STRLEN = 128 KiB); the
// budget is in characters, so 24k stays under it even at 3 bytes/char.
const PACK_PROMPT_SKILL_BUDGET = 24_000;

function safePackSegment(value) {
  const clean = String(value ?? "").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^_+|_+$/g, "");
  // "." / ".." survive the character filter and would climb out of the root.
  if (!clean || clean === "." || clean === "..") return "pack";
  return clean;
}

function packIdOf(ref) {
  const raw = String(ref ?? "").trim();
  try {
    const url = new URL(raw);
    const segs = url.pathname.split("/").filter(Boolean);
    const i = segs.indexOf("packs");
    if (i >= 0 && segs[i + 1]) return segs[i + 1];
    return segs[segs.length - 1] ?? raw;
  } catch {
    return raw;
  }
}

// A ref is LOCAL when it resolves to an existing path: a manifest.json file,
// or a directory containing one. A market id resolves to nothing on disk and
// falls through to the registry route.
async function localPackManifestPath(ref) {
  const value = String(ref ?? "").trim();
  if (!value || /^(?:https?|file):\/\//i.test(value)) return null;
  const abs = path.resolve(value);
  const st = await stat(abs).catch(() => null);
  if (!st) return null;
  if (st.isDirectory()) {
    const file = path.join(abs, PACK_MANIFEST_FILE);
    return existsSync(file) ? file : null;
  }
  return st.isFile() ? abs : null;
}

export function loadLocalPack(file) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(tmsgT("不能用这个 pack manifest：{0}（{1}）", [file, e.message]));
  }
  const dir = path.dirname(file);
  const dirName = path.basename(dir);
  const id = String(manifest.id ?? (dirName && dirName !== "." ? dirName : path.basename(file, ".json")));
  return {
    id,
    name: String(manifest.name ?? id),
    version: String(manifest.version ?? "local"),
    manifest,
    source: { kind: "local", path: file, dir },
  };
}

async function fetchRegistryPack(ref, base) {
  const packId = packIdOf(ref);
  const endpoint = `${String(base).replace(/\/+$/, "")}/api/packs/${encodeURIComponent(packId)}`;
  let detail;
  try {
    detail = await fetchJson(endpoint);
  } catch (e) {
    throw new Error(tmsgT("pack 未找到：{0}——本地无此路径，市场 {1} 也取不到（{2}）", [ref, endpoint, e.message]));
  }
  if (!detail?.id) throw new Error(tmsgT("pack 未找到：{0}（{1} 没有返回 id）", [ref, endpoint]));
  return {
    id: String(detail.id),
    name: String(detail.name ?? detail.id),
    version: String(detail.version ?? "0"),
    manifest: detail.manifest ?? {},
    source: { kind: "registry", base, detail },
  };
}

/** Resolve a packRef: local manifest path first (offline), market id second. */
export async function resolvePack(ref, { base = DEFAULT_BASE } = {}) {
  if (!String(ref ?? "").trim()) throw new Error(tmsg("缺少 pack 引用——给本地 manifest.json / 含 manifest.json 的目录，或市场智能体 id"));
  const file = await localPackManifestPath(ref);
  if (file) return loadLocalPack(file);
  return fetchRegistryPack(ref, base);
}

// The agents a pack can be used as. A manifest may instead carry a top-level
// string `instructions` (single-persona packs do); it becomes one synthetic
// agent so `--agent`/`--role` still name something real. An `instructions`
// module LIST (the nav-entry packs) is not a persona and yields no agent — the
// caller gets "no role to run", not a fabricated one.
export function packAgents(pack) {
  const declared = Array.isArray(pack?.manifest?.agents) ? pack.manifest.agents.filter((a) => a && typeof a.id === "string" && a.id) : [];
  if (declared.length > 0) return declared;
  const persona = typeof pack?.manifest?.instructions === "string" ? pack.manifest.instructions.trim() : "";
  if (persona) return [{ id: "default", name: pack.name, persona }];
  return [];
}

export function selectPackAgent(pack, agentId, { flag = "--agent" } = {}) {
  const agents = packAgents(pack);
  if (agents.length === 0) {
    throw new Error(tmsgT("pack「{0}」没有可跑的岗位——manifest 既无 agents[].persona 也无 instructions", [pack.name]));
  }
  const wanted = String(agentId ?? "").trim();
  if (wanted) {
    const hit = agents.find((a) => a.id === wanted || a.name === wanted);
    if (!hit) throw new Error(tmsgT("pack「{0}」没有{1}「{2}」——可选：{3}", [pack.name, flag, wanted, agents.map((a) => a.id).join("、")]));
    return { agent: hit, agents, explicit: true };
  }
  return { agent: agents[0], agents, explicit: false };
}

// Persona precedence mirrors composeDescriptor: the ROLE's persona first; a
// pack with no agents[] falls back to its manifest-level instructions.
export function packPersonaOf(pack, agent) {
  const role = typeof agent?.persona === "string" ? agent.persona.trim() : "";
  if (role) return { text: role, source: `agents[${agent.id}].persona` };
  const instructions = typeof pack?.manifest?.instructions === "string" ? pack.manifest.instructions.trim() : "";
  if (instructions) return { text: instructions, source: "manifest.instructions" };
  const top = typeof pack?.manifest?.persona === "string" ? pack.manifest.persona.trim() : "";
  if (top) return { text: top, source: "manifest.persona" };
  return { text: "", source: "absent" };
}

// The materialized SKILL.md keeps the shipped bytes (frontmatter included);
// the prompt shows the body without frontmatter, where it is just noise.
function stripSkillFrontmatter(text) {
  const body = String(text ?? "").replace(/^\uFEFF/, "");
  const m = body.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return (m ? body.slice(m[0].length) : body).trim();
}

// Resolve a skill's body: inline manifest content > local skills/<name>/SKILL.md
// > the market's versioned raw-md route. Unavailable is a named state, never
// an empty skill that reads as "loaded".
async function loadPackSkill(pack, skill) {
  const name = String(skill?.name ?? "");
  const base = { name, description: skill?.description ?? null, files: skill?.files ?? null, body: null, bodySource: "unavailable" };
  if (typeof skill?.content === "string" && skill.content.trim()) {
    return { ...base, body: skill.content, bodySource: "manifest.skills[].content" };
  }
  if (pack.source.kind === "local") {
    for (const rel of [path.join("skills", name, "SKILL.md"), path.join(name, "SKILL.md")]) {
      const file = path.join(pack.source.dir, rel);
      if (!existsSync(file)) continue;
      return { ...base, body: readFileSync(file, "utf8"), bodySource: `local:${rel}` };
    }
  }
  if (pack.source.kind === "registry") {
    const baseUrl = String(pack.source.base).replace(/\/+$/, "");
    const url = `${baseUrl}/api/packs/${encodeURIComponent(pack.id)}/versions/${encodeURIComponent(pack.version)}/skills/${encodeURIComponent(name)}.md`;
    try {
      const r = await fetch(url, { headers: { Accept: "text/markdown" } });
      if (r.ok) return { ...base, body: await r.text(), bodySource: `registry:${url}` };
      return { ...base, bodySource: `registry HTTP ${r.status}` };
    } catch (e) {
      return { ...base, bodySource: `registry 不可达：${e.message}` };
    }
  }
  return base;
}

export function packMaterializeRoot(work, pack, agent) {
  return path.join(work, ".facet", "pack", safePackSegment(pack.id), safePackSegment(agent.id));
}

async function materializePackTurn({ work, pack, agent, persona, skills, mcpServers, mcpTools, report, systemPrompt }) {
  const root = packMaterializeRoot(work, pack, agent);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  const files = [];

  const personaFile = path.join(root, "persona.md");
  await writeFile(personaFile, `${persona.text}\n`, "utf8");
  files.push(personaFile);

  const skillsRoot = path.join(root, "skills");
  await mkdir(skillsRoot, { recursive: true });
  for (const skill of skills) {
    if (!skill.body) continue;
    const dir = path.join(skillsRoot, safePackSegment(skill.name));
    await mkdir(dir, { recursive: true });
    skillRouter.writeSkillTree(dir, { name: skill.name, description: skill.description, content: skill.body, files: skill.files ?? undefined });
    files.push(path.join(dir, "SKILL.md"));
  }

  const mcpFile = path.join(root, "mcp.json");
  await writeFile(mcpFile, `${JSON.stringify({ packId: pack.id, agentId: agent.id, mcpServers, tools: mcpTools }, null, 2)}\n`, "utf8");
  files.push(mcpFile);

  const packFile = path.join(root, "pack.json");
  await writeFile(packFile, `${JSON.stringify({
    id: pack.id,
    name: pack.name,
    version: pack.version,
    source: pack.source.kind === "local"
      ? { kind: "local", path: pack.source.path }
      : { kind: "registry", base: pack.source.base },
    agent: { id: agent.id, name: agent.name ?? agent.id },
    persona: { source: persona.source, chars: persona.text.length, file: personaFile },
    skills: skills.map((s) => ({ name: s.name, description: s.description, body: s.bodySource, chars: s.body ? s.body.length : 0 })),
    unresolvedSkills: report.unresolved,
    mcpServers,
    mcpTools,
  }, null, 2)}\n`, "utf8");
  files.push(packFile);

  const promptFile = path.join(root, "system-prompt.md");
  await writeFile(promptFile, `${systemPrompt}\n`, "utf8");
  files.push(promptFile);

  return { root, files, personaFile, skillsRoot, mcpFile, packFile, promptFile };
}

/** The exact system prompt the turn will carry: persona, skills, MCP truth. */
export function buildPackSystemPrompt({ pack, agent, persona, skills, mcpTools, mcpServers, root }) {
  const parts = [];
  if (persona.text) {
    parts.push(persona.text);
  } else {
    parts.push(`（岗位包「${pack.name}」未声明 persona——本次会话按包内技能工作）`);
  }
  parts.push(`\n\n# 岗位包：${pack.name}（${pack.id}）· 角色 ${agent.name ?? agent.id}（${agent.id}）`);

  if (skills.length > 0) {
    const catalog = skills.map((s) => `- ${s.name}${s.description ? ` — ${s.description}` : ""}`).join("\n");
    parts.push(`\n\n## 包内技能（已物化到 ${root}/skills/；正文如下，动手前先按相关技能执行）\n${catalog}`);
    let used = 0;
    const bodies = [];
    for (const skill of skills) {
      if (!skill.body) {
        bodies.push(`### 技能 ${skill.name}\n（正文不可得：${skill.bodySource}——不要假装读过它）`);
        continue;
      }
      const body = stripSkillFrontmatter(skill.body);
      if (used + body.length > PACK_PROMPT_SKILL_BUDGET) {
        bodies.push(`### 技能 ${skill.name}\n（正文 ${body.length} 字超出注入预算，未注入——全文在 ${root}/skills/${safePackSegment(skill.name)}/SKILL.md）`);
        continue;
      }
      used += body.length;
      bodies.push(`### 技能 ${skill.name}\n${body}`);
    }
    parts.push(`\n\n${bodies.join("\n\n")}`);
  } else {
    parts.push("\n\n## 包内技能\n（该岗位未声明技能）");
  }

  if (mcpServers.length > 0) {
    const rows = mcpServers.map((s) => {
      const tools = mcpTools?.[s.registryName];
      const narrowed = Array.isArray(tools) && tools.length > 0 ? `允许工具 ${tools.join("、")}` : "允许工具未收窄";
      return `- ${s.registryName}：${narrowed}`;
    });
    parts.push(
      `\n\n## 包声明的 MCP 连接\n${rows.join("\n")}\n` +
      "ACP 会话里这些 MCP 会真接入（session/new mcpServers）；若你的会话实际没有某个工具，不要假装调用，也不要伪造结果。",
    );
  }
  return parts.join("");
}

// A2A endpoint precedence: --endpoint > role-specific env > generic env >
// the pack's own declaration (serving.endpoint on the agent or manifest).
// The manifest shape has no endpoint today — the declaration is read so a
// pack that grows one is honored, not silently ignored.
export function a2aEndpointFor(pack, agent, { endpoint = null, env = process.env } = {}) {
  const roleEnv = `FACET_A2A_ENDPOINT_${String(agent?.id ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  const candidates = [
    endpoint,
    env?.[roleEnv],
    env?.FACET_A2A_ENDPOINT,
    agent?.serving?.endpoint,
    pack?.manifest?.serving?.endpoint,
    pack?.manifest?.endpoint,
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function a2aTextOf(result) {
  if (!result || typeof result !== "object") return "";
  const fromParts = (parts) => (Array.isArray(parts) ? parts : [])
    .filter((p) => typeof p?.text === "string")
    .map((p) => p.text)
    .join("")
    .trim();
  const direct = fromParts(result.parts);
  if (direct) return direct;
  const artifacts = Array.isArray(result.artifacts)
    ? result.artifacts.map((a) => fromParts(a?.parts)).filter(Boolean).join("\n").trim()
    : "";
  if (artifacts) return artifacts;
  return fromParts(result.status?.message?.parts);
}

/** One A2A `message/send` call. Failures stay failures — never a silent local rerun. */
export async function callA2A({ endpoint, text, token = null, timeoutMs = 120_000 }) {
  const url = `${String(endpoint).replace(/\/+$/, "")}/`;
  const body = {
    jsonrpc: "2.0",
    id: `facet-${Date.now().toString(36)}`,
    method: "message/send",
    params: {
      message: {
        role: "user",
        message_id: `m-facet-${Date.now().toString(36)}`,
        parts: [{ kind: "text", text: String(text) }],
      },
    },
  };
  const headers = { "content-type": "application/json", accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(tmsgT("A2A 不可达：{0}（{1}）", [url, e.cause?.code || e.message]));
  }
  const raw = await res.text();
  if (!res.ok) throw new Error(tmsgT("A2A 调用失败：HTTP {0}（{1}）：{2}", [res.status, url, raw.slice(0, 300)]));
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new Error(tmsgT("A2A 返回非 JSON（{0}）：{1}", [url, raw.slice(0, 200)]));
  }
  if (doc?.error) throw new Error(tmsgT("A2A 返回 JSON-RPC 错误 {0}：{1}", [doc.error.code ?? "", doc.error.message ?? "(无消息)"]));
  const textOut = a2aTextOf(doc?.result);
  if (!textOut) throw new Error(tmsgT("A2A 返回里没有文本（{0}）：{1}", [url, raw.slice(0, 300)]));
  return { text: textOut, status: res.status, raw: doc };
}

export async function preparePackTurn({ packRef, pack: preResolved = null, agentId, work, base, flag = "--agent" }) {
  const pack = preResolved ?? await resolvePack(packRef, { base });
  const selection = selectPackAgent(pack, agentId, { flag });
  const agent = selection.agent;
  const persona = packPersonaOf(pack, agent);
  const report = roleSkillReport(pack.manifest ?? {}, agent);
  const skills = [];
  for (const skill of report.resolved) skills.push(await loadPackSkill(pack, skill));
  const mcpServers = Array.isArray(pack.manifest?.mcpServers) ? pack.manifest.mcpServers : [];
  const mcpTools = effectiveMcpTools(pack.manifest ?? {}, agent);
  // The root is deterministic, so the prompt can name exact skill files
  // before those files are written.
  const root = packMaterializeRoot(work, pack, agent);
  const systemPrompt = buildPackSystemPrompt({ pack, agent, persona, skills, mcpTools, mcpServers, root });
  const materialized = await materializePackTurn({ work, pack, agent, persona, skills, mcpServers, mcpTools, report, systemPrompt });
  return { pack, agent, selection, persona, report, skills, mcpServers, mcpTools, root, systemPrompt, materialized };
}

function printPackBanner(capability, { command, identity = true, log = console.log, mcpConnected = false }) {
  const { pack, agent, selection, persona, report, skills, mcpServers, mcpTools, root } = capability;
  const source = pack.source.kind === "local" ? `local:${pack.source.path}` : `registry:${pack.source.base}`;
  if (identity) {
    log(`  pack  ${pack.name}（${pack.id}）v${pack.version} ← ${source}`);
    if (selection.agents.length > 1 && !selection.explicit) {
      log(`  选岗  多岗包（${selection.agents.length} 岗）——默认第 1 岗；用 --${command === "run" ? "role" : "agent"} <id> 选：${selection.agents.map((a) => a.id).join("、")}`);
    }
    log(`  角色  ${agent.name ?? agent.id}（${agent.id}）· persona ${persona.text.length} 字（${persona.source}）`);
  }
  const withBody = skills.filter((s) => s.body);
  const unavailable = skills.filter((s) => !s.body);
  log(`  技能  ${skills.length} 个已解析（${withBody.length} 个有正文，${report.unresolved.length} 个未解析）→ ${root}/skills/`);
  for (const skill of withBody) {
    log(`        · ${skill.name}（${skill.body.length} 字；${skill.bodySource}）→ ${path.join(root, "skills", safePackSegment(skill.name), "SKILL.md")}`);
  }
  for (const skill of unavailable) log(`        · ${skill.name} — 正文不可得（${skill.bodySource}），未物化`);
  if (report.unresolved.length > 0) log(`        · 未解析：${report.unresolved.map((u) => `${u.name}（${u.reason}）`).join("、")}`);
  if (mcpServers.length > 0) {
    const rows = mcpServers.map((s) => {
      const tools = mcpTools?.[s.registryName];
      return `${s.registryName}${Array.isArray(tools) && tools.length ? `（${tools.length} 个工具）` : ""}`;
    });
    const where = mcpConnected
      ? "——已接入本次 ACP 会话（session/new mcpServers）"
      : "——声明已物化到 mcp.json，本次本地会话未接入（内建 dsh profile 无 MCP 行）";
    log(`  MCP   ${rows.join("、")}${where}`);
  } else {
    log("  MCP   该包未声明 mcpServers");
  }
  log(`  注入   persona + ${withBody.length} 个技能正文 → SYSTEM_PROMPT（全文 ${root}/system-prompt.md）`);
}

// The built-in dsh runtime preflight (node floor + binary), read from the
// installed package so it cannot drift from a hardcoded copy.
function chatDshRuntime() {
  const require = createRequire(import.meta.url);
  let dshPkgFile;
  try {
    dshPkgFile = require.resolve("@deepseek-ai/dsh/package.json");
  } catch (e) {
    throw new Error(tmsgT("chat 需要 dsh SDK（@deepseek-ai/dsh、dsh-sdk-client、dsh-sdk-minimal）——没找到：{0}。全局装 facet 时它们随包安装：npm i -g @finddatatechnology/facet@latest", [String(e.message).split("\n")[0]]));
  }
  const dshPkg = JSON.parse(readFileSync(dshPkgFile, "utf8"));
  const minNode = String(dshPkg.engines?.node ?? "").replace(/^[>=^~]+/, "");
  if (minNode && !versionAtLeast(process.versions.node, minNode)) {
    throw new Error(tmsgT("chat 前置不满足：dsh 运行时要求 node {0}，当前是 {1}——升级 node 后重试。", [dshPkg.engines.node, process.versions.node]));
  }
  const modulesDir = path.dirname(path.dirname(path.dirname(dshPkgFile)));
  const dshBin = path.join(modulesDir, "@deepseek-ai", "dsh", "lib", "bin.js");
  if (!existsSync(dshBin)) throw new Error(tmsgT("dsh 运行时缺失：{0}（依赖未完整安装，重装 facet 包即可）", [dshBin]));
  return { dshBin, modulesDir };
}

// One local session (createSession + dsh adapter). Shared by `chat` and the
// local branch of `run`, so the two cannot disagree about transport or state.
async function openLocalSession({ prelude, resolved, dshHome, work, extraEnv = {}, sessionId = null }) {
  const { profile } = materializeDshProfile({ home: dshHome, name: CHAT_DSH_PROFILE, modulesDir: prelude.modulesDir });
  const { HarnessClient } = await import("@deepseek-ai/dsh-sdk-client");
  const { dshClientRuntime } = await import("../../lib/dsh-client-launch.js");
  const quiet = { warn() {}, error() {}, info() {}, log() {} };
  // Spawn policy is host-side (design: kernel ships the profile, the host ships
  // the transport). Same shape the offline acceptance script runs.
  const clientFactory = ({ args, cwd, env: specEnv }) => {
    const client = new HarnessClient(
      {},
      dshClientRuntime({ command: process.execPath, args: [prelude.dshBin, ...args], cwd, env: specEnv, requestTimeoutMs: 90_000, shutdownTimeoutMs: 5_000, initializeTimeoutMs: 60_000 }),
    );
    return {
      start: () => client.start(),
      initialize: (params) => client.initialize(params),
      subscribe: () => client.subscribe(),
      prompt: (sessionId, blocks) => client.prompt(sessionId, blocks),
      pid: () => client.child?.pid ?? null,
      stop: async () => { await client.close?.(); },
    };
  };
  const session = createSession({
    harness: createHarnessRegistry({ adapters: { dsh: createDshAdapterFactory({ clientFactory, log: quiet }) } }),
    key: "dsh",
    spawnSpec: {
      profile,
      cwd: work,
      provider: CHAT_DSH_ROUTE,
      model: resolved.model,
      // DSH_HOME is the user-root state; the rest of the env is the user's own
      // shell (the kernel merges DEEPSEEK_BASE_URL/DEEPSEEK_API_KEY in).
      // extraEnv rides LAST so a pack persona wins over an inherited
      // DSH_SYSTEM_PROMPT.
      env: { ...process.env, DSH_HOME: dshHome, ...extraEnv },
    },
    provider: { api: "deepseek", baseUrl: resolved.baseUrl, apiKey: resolved.apiKey, model: resolved.model },
    // A fresh id per invocation: dsh's JSONL persistence refuses a second
    // process claiming "main" in the same DSH_HOME, which is exactly what a
    // chat run followed by a run dispatch is.
    sessionId: sessionId ?? `facet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  });
  return { session };
}

// ── ACP harness wiring (facet-kernel-session-runtime 2.2 / 5.1) ─────────────
// Two things dsh gets from the kernel and ACP cannot: a profile (ACP agents have
// none) and credential projection (the ACP agent authenticates as Claude Code,
// not as our gateway). Both live host-side here, so the kernel stays
// host-agnostic — packages/facet-kernel never imports agent-runner.
function quietHarnessLog() {
  return { log() {}, warn() {}, error() {}, info() {}, debug() {} };
}

// One ANTHROPIC pair, or nothing: a base URL without a credential (or the
// reverse) is a half-configured tier, never a mix across tiers.
function anthropicPairOf(env) {
  const baseUrl = nonEmpty(env?.ANTHROPIC_BASE_URL);
  const apiKey = nonEmpty(env?.ANTHROPIC_AUTH_TOKEN) ?? nonEmpty(env?.ANTHROPIC_API_KEY);
  return baseUrl && apiKey ? { baseUrl, apiKey } : null;
}

function readClaudeSettings(home) {
  try {
    const doc = JSON.parse(readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
    return doc && typeof doc === "object" ? doc : {};
  } catch {
    return null; // no Claude settings on this machine
  }
}

// The credential an ACP agent authenticates with is Claude's OWN env
// (~/.claude/settings.json `env`), read the way verify-tide-real-runner does —
// the CLI must never print it. The facet provider chain stays a fallback for a
// BYOK Anthropic-compatible endpoint: a gateway key for an OpenAI wire would be
// honest here but unusable for a Claude-backed agent.
function claudeAcpCredential(home = HOME()) {
  const settings = readClaudeSettings(home);
  const settingsEnv = settings?.env && typeof settings.env === "object" && !Array.isArray(settings.env)
    ? { ...settings.env }
    : {};
  const fromSettings = anthropicPairOf(settingsEnv) !== null;
  const pair = fromSettings ? anthropicPairOf(settingsEnv) : anthropicPairOf(process.env);
  if (!pair) return null;
  return {
    ...pair,
    env: settingsEnv,
    model: nonEmpty(settings?.model),
    source: fromSettings ? "claude-settings" : "env",
    origin: fromSettings ? path.join(home, ".claude", "settings.json") : "环境变量",
  };
}

function findOnPath(name) {
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

// The ACP agent binary: FACET_ACP_BIN → the C1 local catalog's measured claude
// spec → PATH. Null means "nothing installed" — the caller prints the install
// hint instead of spawning a half spec.
async function resolveAcpAgent({ cwd, harness = "claude" }) {
  const explicit = nonEmpty(process.env[CHAT_ACP_BIN_ENV]);
  if (explicit) {
    if (!existsSync(explicit)) {
      throw new Error(tmsgT("{0} 指向的 ACP agent 不存在：{1}——去掉它，或指向一个可执行的 ACP stdio agent", [CHAT_ACP_BIN_ENV, explicit]));
    }
    return { command: explicit, args: [], env: {}, origin: CHAT_ACP_BIN_ENV };
  }
  // server/acp-local-harnesses.js pins each harness's measured ACP spec (doubao →
  // `doubao acp serve`, claude → the npm-global adapter + CLAUDE_CODE_EXECUTABLE,
  // …). Resolve the NAMED harness first; only `claude` is the bare-`acp` alias's
  // default. A published bundle can ship without the server tree → fall through.
  let spec = null;
  let specHarness = harness;
  try {
    const { localAcpSpawnSpec } = await import("../../server/acp-local-harnesses.js");
    spec = localAcpSpawnSpec(harness, { cwd });
    if (!spec && harness === "acp") {
      // the literal "acp" alias means "any local ACP agent" → try claude
      specHarness = "claude";
      spec = localAcpSpawnSpec("claude", { cwd });
    }
  } catch {
    /* CLI bundle without the server tree */
  }
  const probed = spec ? (spec.command === "node" ? spec.args?.[0] : spec.command) : null;
  if (spec && probed && existsSync(probed)) {
    return { command: spec.command, args: spec.args ?? [], env: spec.env ?? {}, origin: `local catalog: ${specHarness}`, harness: specHarness };
  }
  // PATH fallback only for the claude family (the only measured PATH names today).
  if (harness === "claude" || harness === "acp") {
    for (const name of ["claude-code-acp", "claude-agent-acp"]) {
      const hit = findOnPath(name);
      if (hit) return { command: hit, args: [], env: {}, origin: `PATH: ${hit}`, harness: "claude" };
    }
  }
  return null;
}

function acpAgentMissingMessage(harness = "claude") {
  return [
    `chat --harness acp（harness=${harness}）需要外部 ACP agent（stdio），本机没找到——没有会话被起。`,
    `  · 指定二进制：${CHAT_ACP_BIN_ENV}=/path/to/<acp-agent>`,
    `  · 或装 ${harness} 的 ACP 入口（如 doubao → doubao-cli 的 \`acp serve\`；claude → npm i -g @agentclientprotocol/claude-agent-acp）`,
    "  · claude 系还要能用：CLAUDE_CODE_EXECUTABLE=<能跑的原生 claude>（本机 /opt/homebrew/bin/claude）",
  ].join("\n");
}

// Build the ACP `session/new` mcpServers rows from a pack's manifest MCP refs
// (tide-acp-pack-context D3). The wire shape is the SDK's (acp.js): each row is
// {type:"http", name, url, headers:[{name,value}]}. url comes from the server's
// resolved endpoint (never `${registry}/<name>/mcp` — a face would land on the
// full tool surface); the Authorization token is the runner's stored wgk- key,
// never written into the pack or the prompt. A ref the server gave no endpoint
// for is skipped (cannot connect), never guessed.
export function acpPackMcpServers(mcpServers, key) {
  const rows = [];
  for (const s of Array.isArray(mcpServers) ? mcpServers : []) {
    if (isBuiltinLocal(s)) continue;
    const url = referenceEndpoint(s);
    if (!url) continue;
    const name = String(s.registryName ?? s.name ?? "").trim();
    if (!name) continue;
    rows.push({ type: "http", name, url, headers: key ? [{ name: "Authorization", value: `Bearer ${key}` }] : [] });
  }
  return rows;
}

// Which ACP harnesses actually honor `_meta.systemPrompt.append`? claude's
// adapter maps it (verified: claude answers as the pack persona). doubao's ACP
// implementation IGNORES it (verified 2026-12-10: doubao answered as itself, not
// the pack role). For a harness not on this list, the pack system prompt is
// prepended to the prompt TEXT instead — the one channel every ACP agent reads.
const ACP_HONORS_META_SYSTEM_PROMPT = new Set(["claude", "acp"]);
// Which ACP harnesses accept HTTP (type:"http") MCP rows over the ACP wire?
// claude's adapter does (needs Claude Code >= 2.1.328 for stdin MCP; verified
// 2.1.337). doubao's ACP is stdio-only (rejects type:"http", verified 2026-12-10)
// and has no local stdio server to point at, so we don't send it MCP.
const ACP_ACCEPTS_HTTP_MCP = new Set(["claude", "acp"]);
function promptForHarness(prompt, systemPrompt, harness) {
  if (!systemPrompt || ACP_HONORS_META_SYSTEM_PROMPT.has(harness)) return prompt;
  return `${systemPrompt}\n\n---\n\n${prompt}`;
}

// One local ACP session: kernel createSession + the HOST's AcpHarnessAdapter
// registered under "acp". Mirrors verify-tide-real-runner's construction — the
// spawn transport lives here, nothing about the wire protocol does.

// facet chat session continuity: the ACP adapter reattaches a prior agent-side
// conversation by sessionId. It first checks the global transcript index
// (`~/.facet/acp-transcripts.json`: sessionId → {cwd, jsonlPath, at}) which
// enables cross-cwd resume (tide-acp-driver-reliability D3). If not found there,
// it falls back to the per-cwd ACP session store (`.facet-acp-sessions.json`).
// We persist the sessionId we issued per workspace and, on `--resume [sid|last]`,
// hand it back so chat CONTINUES the conversation (ask a worker how it's doing)
// instead of starting fresh.
//
// The chat session store is GLOBAL and keyed by the normalized workdir
// (tide-chat-session-continuity): `<work>/.facet-chat-session.json` is gone, so
// a session opened in a git worktree leaves nothing behind and `--resume last
// --work <tree>` works from any directory. Resolution also migrates a legacy
// per-cwd file on first read — the module owns that logic (facet/chat-sessions.js)
// so it is testable without the CLI's dependency graph; it is imported at the top
// of this file with the other module imports.

async function openAcpSession({ work, credential, systemPrompt = null, mcpServers = [], sessionId = null, harness = "claude" }) {
  const agent = await resolveAcpAgent({ cwd: work, harness });
  if (!agent) return null;
  // "" is the explicit "leave the agent's own model alone": the kernel fills
  // spec.model from the credential, and an injected model name a gateway-backed
  // account cannot resolve breaks session/new (live E2E finding, harness/acp.js).
  // Claude's declared model, when there is one, IS injected — that is exactly
  // what Claude itself would have chosen.
  const model = credential.model ?? "";
  // claude's ACP adapter otherwise spawns the CLI bundled inside the Agent SDK,
  // which fails to exec on some hosts (measured: spawn -88, session/new -32603).
  // The working native CLI is the documented override; an explicit one always
  // wins, and agents that are not claude-backed simply ignore the variable.
  const claudeExecutable = nonEmpty(process.env.CLAUDE_CODE_EXECUTABLE) ?? nonEmpty(agent.env.CLAUDE_CODE_EXECUTABLE) ?? findOnPath("claude");
  const usedSessionId = sessionId ?? `facet-acp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const session = createSession({
    harness: createHarnessRegistry({
      adapters: { [CHAT_ACP_HARNESS]: (options) => new AcpHarnessAdapter({ ...options, log: quietHarnessLog() }) },
    }),
    key: CHAT_ACP_HARNESS,
    spawnSpec: {
      command: agent.command,
      args: agent.args,
      cwd: work,
      // Claude's own env LAST on ANTHROPIC_*: the agent authenticates as Claude,
      // so a facet gateway credential must never overwrite it.
      env: {
        ...process.env,
        ...agent.env,
        ...credential.env,
        ...(claudeExecutable ? { CLAUDE_CODE_EXECUTABLE: claudeExecutable } : {}),
        NO_COLOR: "1",
      },
      provider: "anthropic",
      model,
      ...(systemPrompt ? { acpSystemPrompt: systemPrompt } : {}),
      ...(Array.isArray(mcpServers) && mcpServers.length > 0 ? { acpMcpServers: mcpServers } : {}),
    },
    provider: { api: "anthropic", baseUrl: credential.baseUrl, apiKey: credential.apiKey, model: model || "agent-default" },
    sessionId: usedSessionId,
  });
  return { session, agent, sessionId: usedSessionId };
}

async function chatRun(opts) {
  if (opts.role) throw new Error(tmsg("chat 选岗用 --agent（--role 是 facet run 的参数）"));
  if (opts.agent && !opts.pack) throw new Error(tmsg("--agent 只在 facet chat --pack <packRef> 下有意义（没有 --pack 就没有岗位）"));
  if (opts.endpoint) throw new Error("chat 不派发 A2A——要派任务给岗位用 facet run --pack <packRef> --role <id> --task \"...\"");
  if (opts.packRef) throw new Error(tmsgT("chat 不接受位置参数「{0}」——用法：facet chat --pack <packRef> --prompt \"...\"", [opts.packRef]));
  // `facet cmd --json` reuses this whole path and must print ONLY its JSON:
  // quiet turns the human lines off without a second execution substrate.
  const say = opts.quiet ? { log() {} } : console;
  // Layered resolution (harness-default-resolution): explicit --harness >
  // agent > pack > global default > builtin dsh. The resolved NAME picks the
  // harness; "dsh" is the builtin, anything else drives an external ACP agent
  // of that name (claude/doubao/qwen/…).
  const resolvedHarness = resolveHarness({
    packId: opts.pack ?? opts.packId ?? null,
    agentId: opts.agent ?? null,
    explicit: opts.harness ?? null,
    config: loadHarnessConfig(),
  });
  const harness = resolvedHarness.name.trim().toLowerCase() || CHAT_DEFAULT_HARNESS;
  const hits = detectInstalledHarnesses();
  const hitsLine = hits.length > 0
    ? `本机发现 ${hits.length} 个 harness：${hits.map((h) => h.target).join("、")}——chat 默认仍用内建 dsh。`
    : `未发现已装的 harness（扫过 ${Object.values(SKILLS_SUBDIR).map((d) => `~/${d}`).join("、")}）——用内建 dsh 直接跑（它随包就绪，不需要装外部二进制）。`;

  // Which harnesses can actually be driven over ACP right now = the ones with a
  // local ACP spec (doubao, claude), plus the literal "acp" alias. A resolved
  // name outside this set (claude-code, codex, qwen-as-install-target, …) is not
  // an ACP agent — it keeps the "install it into that harness" guidance path,
  // not a fake session.
  let acpHarnesses = new Set(["acp", "claude"]);
  try {
    const { LOCAL_ACP_HARNESSES } = await import("../../server/acp-local-harnesses.js");
    acpHarnesses = new Set(["acp", ...Object.keys(LOCAL_ACP_HARNESSES)]);
  } catch { /* bundle without server tree: the claude/acp alias still works via PATH */ }
  const acp = acpHarnesses.has(harness);
  const acpHarness = harness; // the external harness name to resolve an ACP agent for
  if (resolvedHarness.origin === "agent" || resolvedHarness.origin === "pack" || resolvedHarness.origin === "default") {
    console.log(tmsgT("  harness 由配置解析：{0}（来源 {1}）", [harness, resolvedHarness.origin]));
  }
  if (!acp && harness !== CHAT_DEFAULT_HARNESS) {
    // 3.3 / D1: an external harness needs its own spawnSpec (e.g. an ACP
    // binary) and a credential its agent can actually use. Only the ACP wire is
    // wired (5.1); everything else says exactly what to install and what still
    // works, instead of failing silently or faking a session.
    const known = hits.find((h) => h.target === harness);
    say.log(`chat 的内建 harness 只有 dsh（零外部二进制）；你指定了 --harness ${harness}。`);
    say.log(known
      ? `  · ${harness} 已在本机被发现：${known.dir}（技能落点）。`
      : `  · 本机未发现 ${harness}——先装它：${externalHarnessInstallHint(harness)}`);
    say.log(`  · 把 pack 的技能装进 ${harness}：facet install <packRef> --target ${harness}`);
    say.log("  · 走 ACP 线：--harness acp（外部 ACP agent 用自己的凭证跑回合）。");
    throw new Error(tmsgT("未起会话——加 --harness dsh 用内建 harness、--harness acp 走 ACP，或按上面的指引装/用 {0}。", [harness]));
  }

  // 3.2 provider resolution — injected into the session below. Null means the
  // three paths were already printed; never a silent platform account.
  // ACP is the documented exception: the agent authenticates as Claude Code, so
  // Claude's own env wins; the facet chain is the fallback for a BYOK
  // Anthropic-compatible endpoint. An explicit --base-url/--api-key still wins
  // over both (the caller said which credential to use).
  let resolved = null;
  let acpCredential = null;
  if (acp) {
    const explicit = Boolean(nonEmpty(opts.baseUrl) || nonEmpty(opts.apiKey));
    // Claude's ACP credential is Claude-specific. Other harnesses (doubao/qwen/…)
    // authenticate with their own login, so we hand them a neutral credential
    // and let the agent use what it has.
    const isClaude = acpHarness === "claude" || acpHarness === CHAT_ACP_HARNESS;
    if (!isClaude && !explicit) {
      // Non-claude agents (doubao, qwen…) authenticate with their own login.
      // Resolve NO facet provider for them — a provider's ANTHROPIC_BASE_URL
      // (e.g. a placeholder like :1) leaks into their env and crashes the agent
      // (verified: doubao acp serve exits code 1). Hand a neutral credential with
      // inert values so the kernel's provider projection succeeds; the agent
      // brings its own auth and ignores these ANTHROPIC_* vars.
      acpCredential = { baseUrl: "agent", apiKey: "agent", model: "", env: {}, source: "agent-login", origin: "agent-login", platform: false };
    } else {
      acpCredential = explicit ? null : claudeAcpCredential();
      if (!acpCredential) {
        resolved = await resolveProvider({ flags: { baseUrl: opts.baseUrl, apiKey: opts.apiKey, model: opts.model } });
        if (!resolved) throw new Error(providerMissingMessage());
        acpCredential = {
          baseUrl: resolved.baseUrl,
          apiKey: resolved.apiKey,
          model: resolved.model,
          env: {},
          source: resolved.source,
          origin: resolved.origin,
          platform: resolved.platform,
        };
      }
    }
  } else {
    resolved = await resolveProvider({ flags: { baseUrl: opts.baseUrl, apiKey: opts.apiKey, model: opts.model } });
    if (!resolved) throw new Error(providerMissingMessage());
  }

  // Preflight (design risk: dsh SDK has a node floor). Read the floor from the
  // installed dsh package itself so it cannot drift from a hardcoded copy. An
  // ACP session needs no dsh at all — its preflight is the agent binary, which
  // openAcpSession resolves (or refuses with the install hint).
  const prelude = acp ? null : chatDshRuntime();

  // Session state under the user root (3.2): the dsh home (profiles, session
  // JSONL) and the working directory both sit beside provider.json.
  const stateRoot = chatStateRoot();
  const dshHome = acp ? null : path.join(stateRoot, "dsh");
  // A coding task (`--work <repo>`) runs the session IN that repo so the agent
  // edits real files; without it chat uses a private throwaway workspace, which
  // is right for a casual chat but wrong for "implement this change" (the worker
  // would edit .facet/chat/workspace, not the repo — the 2026-12-09 no_cwd bug).
  const work = opts.work ? path.resolve(opts.work) : path.join(stateRoot, "workspace");
  if (dshHome) await mkdir(dshHome, { recursive: true });
  await mkdir(work, { recursive: true });

  // Pack capability (pack-headless D8): resolve + materialize BEFORE the
  // session exists, because the persona is spawn env (DSH_SYSTEM_PROMPT) and
  // createSession snapshots the env at creation.
  const capability = opts.pack
    ? await preparePackTurn({ packRef: opts.pack, pack: opts.preResolvedPack ?? null, agentId: opts.agent, work, base: opts.base, flag: "--agent" })
    : null;

  say.log(`${opts.label ?? "facet chat"} · 本地会话（内核会话运行层 createSession + turn；harness=${harness}${acp ? " 外部 ACP agent" : " 内建"}）`);
  say.log(`  ${hitsLine}`);
  if (acp) {
    say.log(`  provider ${acpCredential.source}（${acpCredential.origin}）${acpCredential.platform ? " —— 平台词元键，非 BYOK" : " —— ACP agent 用它自己的凭证，不触达平台"}`);
    say.log(`  ${acpCredential.baseUrl || "(agent 自带登录)"} · model ${acpCredential.model || "(agent 默认)"}${acpCredential.apiKey ? ` · key ${maskKey(acpCredential.apiKey)}` : ""}`);
    say.log(`  会话状态 ${stateRoot}（workspace 一个目录；与 provider.json 同级，全在本机）`);
    say.log(`  会话索引 ${chatSessionsStorePath()}（按 workdir 记 sessionId；任何目录 --resume last 可查）`);
  } else {
    say.log(`  provider ${resolved.source}（${resolved.origin}）${resolved.platform ? " —— 平台词元键，非 BYOK" : " —— BYOK，本地直连，不触达平台"}`);
    say.log(`  ${resolved.baseUrl} · model ${resolved.model} · key ${maskKey(resolved.apiKey)}`);
    if (resolved.platform) say.log("  注：dsh 内建路由要求 /v1/messages 兼容端点；平台网关不提供时本回合会失败——改用 facet provider 配 BYOK 最稳。");
    say.log(`  会话状态 ${stateRoot}（dsh 家目录 + 工作区；与 provider.json 同级，全在本机）`);
  }
  if (capability) printPackBanner(capability, { command: "chat", log: say.log, mcpConnected: acp && ACP_ACCEPTS_HTTP_MCP.has(acpHarness) });

  let session;
  let acpAgent = null;
  let acpSessionId = null; // the id usable for --resume (acp path only)
  if (acp) {
    const wantSession = resolveChatSessionId(work, opts.resume);
    // Pack MCP refs → real ACP session connections. The wgk- key authorizes
    // them; absent key → rows still created (the agent sees the server, calls
    // 401 honestly) rather than silently dropping the pack's declared MCP.
    let packMcp = [];
    if (capability?.mcpServers?.length) {
      if (ACP_ACCEPTS_HTTP_MCP.has(acpHarness)) {
        const stored = await loadCredentials();
        packMcp = acpPackMcpServers(capability.mcpServers, toolKeyOf(stored));
      } else {
        // This ACP harness cannot take our HTTP MCP rows (doubao is stdio-only
        // and has no stdio server to point at; verified 2026-12-10: it rejects
        // type:"http" / hangs connecting stdio). Sending them would kill the
        // session, so we skip MCP and say so honestly — the pack's persona and
        // skills still apply; only the MCP tools are unavailable here.
        console.log(tmsgT("  · 该 harness（{0}）不支持 HTTP MCP，跳过 pack 的 {1} 个 MCP（persona/技能仍生效）", [acpHarness, capability.mcpServers.length]));
      }
    }
    const opened = await openAcpSession({ work, credential: acpCredential, systemPrompt: capability?.systemPrompt ?? null, mcpServers: packMcp, sessionId: wantSession, harness: acpHarness });
    if (!opened) throw new Error(acpAgentMissingMessage(acpHarness));
    session = opened.session;
    acpAgent = opened.agent;
    // Persist the id the adapter actually uses, so `facet chat --resume last`
    // (or a later invocation) reattaches THIS conversation.
    acpSessionId = opened.sessionId;
    persistChatSessionId(work, opened.sessionId);
    if (wantSession) say.log(`  续接会话 ${wantSession}（同 cwd 的 ACP 历史；历史不在则自动新建）`);
    say.log(`  ACP agent ${[acpAgent.command, ...acpAgent.args].join(" ")}（${acpAgent.origin}）${capability ? " · persona 走 _meta.systemPrompt.append" : ""}`);
  } else {
    ({ session } = await openLocalSession({
      prelude,
      resolved,
      dshHome,
      work,
      extraEnv: capability ? { DSH_SYSTEM_PROMPT: capability.systemPrompt } : {},
    }));
  }
  const info = session.info();
  say.log(`  会话就绪：provider tier=${info.provider.kind}（request=用户凭证直供）api=${info.provider.api} model=${info.provider.model || "(agent 默认)"}`);

  // agent-session-supervisor 7.3: the local single-turn path is where a hung
  // LLM turn actually bites a user, so supervision is wired HERE and opt-out
  // via FACET_TURN_SUPERVISION=off (the rollback switch the release gate names).
  const supervisionOff = String(process.env.FACET_TURN_SUPERVISION ?? "").toLowerCase() === "off";
  const supervisedTurn = async (text) => {
    if (supervisionOff) return session.turn(text);
    const { createSessionSupervisor } = await import("../../packages/facet-kernel/src/session-supervise.js");
    const sup = createSessionSupervisor(session);
    const r = await sup.runTurn(text);
    // Escalated / exhausted recovery must surface the underlying failure — a
    // silent empty turn must never read as ok:true (regression found 2026-12-10:
    // dsh empty turn returned ok with the supervisor swallowing -32005).
    if (r.tier === "escalated") {
      const lastOutcome = r.outcomes?.[r.outcomes.length - 1]?.outcome ?? "escalated";
      throw Object.assign(
        new Error(r.error?.message ?? `turn did not settle after ${r.attempts} attempt(s) (${lastOutcome})`),
        { code: "TURN_ESCALATED", recovery: { tier: r.tier, attempts: r.attempts, outcomes: r.outcomes, skipped: r.skipped } },
      );
    }
    if (!r.text?.trim() && r.stopReason === "unknown") {
      throw Object.assign(new Error("turn ended without any assistant output (model unavailable or refused)"), { code: -32005 });
    }
    return { text: r.text, stopReason: r.stopReason, usage: null, recovery: { tier: r.tier, attempts: r.attempts, skipped: r.skipped } };
  };

  try {
    if (opts.prompt) {
      const started = Date.now();
      const result = await supervisedTurn(acp ? promptForHarness(String(opts.prompt), capability?.systemPrompt, acpHarness) : String(opts.prompt));
      const elapsed = Date.now() - started;
      const packTag = capability ? ` · pack ${capability.pack.id}/${capability.agent.id}` : "";
      if (opts.json) {
        // Machine-readable turn result for a dispatcher (tide's runner shells
        // out to `facet chat --json` and reads exactly this line). The session
        // id rides along so the caller can --resume this worker later.
        // `jsonExtra` lets `facet cmd` add its own fields to the SAME shape.
        const out = {
          ok: true,
          text: result.text ?? "",
          stopReason: result.stopReason ?? "unknown",
          harness,
          model: info.provider.model || null,
          sessionId: acpSessionId ?? null,
          pack: capability ? { id: capability.pack.id, agent: capability.agent.id } : null,
          elapsedMs: elapsed,
          ...(opts.jsonExtra ?? {}),
        };
        console.log(JSON.stringify(out));
        return out;
      }
      say.log("");
      say.log(result.text);
      say.log("");
      say.log(`[turn ok · harness ${harness} · model ${info.provider.model || "(agent 默认)"} · stop ${result.stopReason} · ${elapsed}ms${packTag}]`);
      return;
    }
    if (!process.stdin.isTTY) throw new Error('chat 需要 --prompt "..."（单轮）；当前没有 TTY，不能进 REPL');
    const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin, output: process.stdout });
    say.log("进入 REPL（/exit 结束）。");
    try {
      for (;;) {
        let line = "";
        try {
          line = (await rl.question("你 › ")).trim();
        } catch {
          break; // Ctrl-D
        }
        if (!line) continue;
        if (line === "/exit" || line === "/quit") break;
        const result = await session.turn(acp ? promptForHarness(line, capability?.systemPrompt, acpHarness) : line);
        say.log(`facet › ${result.text}\n`);
      }
    } finally {
      rl.close();
    }
  } finally {
    await session.stop().catch(() => {});
  }
}

// ── run subcommand (pack-headless D8 task 2) ────────────────────────────────
// Dispatch ONE task to a pack role. Path selection is declared-first:
//   serving.protocol=a2a AND an endpoint configured → A2A message/send;
//   otherwise → the same local createSession path chat uses (same persona /
//   skills materialization). The printed path is the truth: an A2A failure is
//   reported as an A2A failure, never silently rerun locally (that would hide
//   the only thing the caller asked to verify).
async function runRun(opts) {
  if (opts.agent) throw new Error(tmsg("run 选岗用 --role（--agent 是 facet chat 的参数）"));
  if (opts.prompt) throw new Error("run 用 --task \"...\"（--prompt 是 facet chat 的参数）");
  if (opts.packRef) throw new Error(tmsgT("run 不接受位置参数「{0}」——用法：facet run --pack <packRef> --role <roleId> --task \"...\"", [opts.packRef]));
  if (!opts.pack) throw new Error('run 需要 --pack <packRef>——用法：facet run --pack <packRef> --role <roleId> --task "..."');
  if (!opts.role) throw new Error(tmsg('run 需要 --role <roleId>——先看包里有哪些岗：facet chat --pack <packRef>（会列出多岗 id）'));
  const task = String(opts.task ?? "").trim();
  if (!task) throw new Error('run 需要 --task "..."（要派给该岗位的任务文本）');

  const pack = await resolvePack(opts.pack, { base: opts.base });
  const selection = selectPackAgent(pack, opts.role, { flag: "--role" });
  const agent = selection.agent;
  const protocol = agent?.serving?.protocol ?? null;
  const endpoint = a2aEndpointFor(pack, agent, { endpoint: opts.endpoint ?? null });
  const viaA2A = protocol === "a2a" && Boolean(endpoint);
  const source = pack.source.kind === "local" ? `local:${pack.source.path}` : `registry:${pack.source.base}`;

  console.log(tmsg("facet run · 岗位派发（不开控制台/IDE）"));
  console.log(`  pack  ${pack.name}（${pack.id}）v${pack.version} ← ${source}`);
  console.log(tmsgT("  角色  {0}（{1}）", [agent.name ?? agent.id, agent.id]));
  console.log(tmsgT("  任务  {0}", [task]));
  if (viaA2A) {
    console.log(tmsgT("  路径  a2a → {0}（serving.protocol=a2a + 已给端点）", [endpoint]));
  } else if (protocol === "a2a") {
    console.log(tmsg("  路径  local（serving.protocol=a2a 但未给端点——--endpoint 或 FACET_A2A_ENDPOINT 才走 A2A）"));
  } else {
    const ignored = endpoint ? "（已给 --endpoint，但该岗未声明 a2a——未调用，按声明走本地）" : "";
    console.log(tmsgT("  路径  local（serving.protocol={0}——该岗不声明 a2a）{1}", [protocol ?? tmsg("未声明"), ignored]));
  }

  if (viaA2A) {
    const started = Date.now();
    const out = await callA2A({ endpoint, text: task, token: opts.a2aToken ?? process.env.FACET_A2A_TOKEN ?? null });
    console.log("");
    console.log(out.text);
    console.log("");
    console.log(`[run ok · path=a2a · http ${out.status} · pack ${pack.id}/${agent.id} · ${Date.now() - started}ms]`);
    return { path: "a2a", text: out.text, packId: pack.id, roleId: agent.id, endpoint };
  }

  // Local dispatch: provider + the built-in dsh runtime, exactly like chat.
  const resolved = await resolveProvider({ flags: { baseUrl: opts.baseUrl, apiKey: opts.apiKey, model: opts.model } });
  if (!resolved) throw new Error(providerMissingMessage());
  const prelude = chatDshRuntime();
  const stateRoot = chatStateRoot();
  const dshHome = path.join(stateRoot, "dsh");
  const work = path.join(stateRoot, "workspace");
  await mkdir(dshHome, { recursive: true });
  await mkdir(work, { recursive: true });

  const capability = await preparePackTurn({ pack, agentId: opts.role, work, base: opts.base, flag: "--role" });
  printPackBanner(capability, { command: "run", identity: false });
  console.log(tmsgT("  provider {0}（{1}）{2}", [resolved.source, resolved.origin, resolved.platform ? tmsg(" —— 平台词元键，非 BYOK") : tmsg(" —— BYOK，本地直连，不触达平台")]));
  console.log(`  ${resolved.baseUrl} · model ${resolved.model} · key ${maskKey(resolved.apiKey)}`);
  console.log(tmsgT("  会话状态 {0}（本地 createSession + 内建 dsh；与 chat 同一套状态）", [stateRoot]));

  const { session } = await openLocalSession({
    prelude,
    resolved,
    dshHome,
    work,
    extraEnv: { DSH_SYSTEM_PROMPT: capability.systemPrompt },
  });
  const info = session.info();
  console.log(tmsgT("  会话就绪：provider tier={0}（request=用户凭证直供）api={1} model={2}", [info.provider.kind, info.provider.api, info.provider.model]));
  try {
    const started = Date.now();
    const result = await session.turn(task);
    console.log("");
    console.log(result.text);
    console.log("");
    console.log(`[run ok · path=local · harness dsh · model ${info.provider.model} · stop ${result.stopReason} · pack ${pack.id}/${agent.id} · ${Date.now() - started}ms]`);
    return { path: "local", text: result.text, packId: pack.id, roleId: agent.id, stopReason: result.stopReason };
  } finally {
    await session.stop().catch(() => {});
  }
}

// ── init subcommand (facet-init-pack-factory 1.x scan → 2.x draft) ──────────
// `facet init` answers one question: what would a drafting crew stand on in
// this repository, and (when asked to draft) what would it produce? It fetches
// the REMOTE main and reads the baseline tree — never the local working tree
// (design D2: a lagging clone invents gaps that do not exist upstream, and
// every later draft inherits them).
//
//   1.x (committed): baseline commit, tracked file count AT that commit, every
//        openspec root in it. Zero writes.
//   2.x (this change): `--factory <tide|default> --goal … --out …` starts the
//        构造师/提案岗 session on the C1 kernel session layer (design D1), feeds
//        it the baseline facts + the proposer discipline, then parses the ONE
//        JSON envelope it must answer with into a blueprint draft (v2 dialect)
//        and a batch of OpenSpec change drafts (proposal/specs/tasks).
//   3.x (this change): every change draft must pass `openspec validate
//        <id> --strict` in a staged openspec project, and the blueprint must
//        pass the EXISTING blueprint chain (`validateBlueprint` — the same
//        parseFleetTemplate → validatePackManifest → tool face chain the
//        studio's publish gate runs). Nothing is written unless every draft is
//        green: "未过不交付" is enforced before the first byte reaches --out.
//   4.x (this change): the ONLY write is the draft pool (--out). No approve,
//        no cast, no publish, no instantiate — landing stays in
//        fleet-blueprint-studio's six stages. The drafting session runs in a
//        private workspace under ~/.facet, so it cannot even touch the repo.
const INIT_USAGE = `用法：facet init [--repo <dir>] [--goal "..."] [--out <dir>] [--factory tide|default]`;

// A factory is a drafting crew shipped as a facet pack. Both grades compile
// from the same 蓝图构造师 pack — the market id below is the one
// docs/fleet-blueprint-studio-requirements.md pins as the architect; `tide`
// additionally applies the proposer discipline (remote-main reconciliation,
// connectivity clusters, WIP gate). Keeping one id in one table means "pack
// missing" cannot be reported by one factory and silently tolerated by
// another.
export const FACTORY_PACKS = {
  tide: {
    packId: "O30LA92kq1D5uuNIBGKsZQ",
    name: "蓝图构造师",
    discipline: "tide proposer（远端 main 对账 / 连通分簇 / WIP 闸）",
  },
  default: {
    packId: "O30LA92kq1D5uuNIBGKsZQ",
    name: "蓝图构造师",
    discipline: null,
  },
};

const INIT_REMOTE = "origin";
const INIT_BRANCH = "main";
const INIT_REF = `${INIT_REMOTE}/${INIT_BRANCH}`;

function firstLine(text) {
  return String(text ?? "").split("\n").map((s) => s.trim()).filter(Boolean)[0] ?? "";
}

// `runGit(args, { cwd }) -> { code, stdout, stderr }`. The one seam tests
// replace; every caller passes a cwd so the injected runner never needs the
// process's own directory.
async function runGitDefault(args, { cwd }) {
  const { execFile } = await import("node:child_process");
  return await new Promise((resolve) => {
    // `-C <cwd>` (not the spawn cwd) keeps the printed command identical to
    // what ran — the error text a user pastes back into their shell works.
    execFile("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? "") || (err ? String(err.message ?? "") : ""),
      });
    });
  });
}

/**
 * What `init` WOULD scan, computed from the remote baseline's path list.
 * Pure: no filesystem, no git. A path list is the whole input because the
 * verdict has to come from origin/main, not from whatever is on disk.
 *
 * An openspec root is a directory named `openspec` that holds `changes/` or
 * `specs/` — the two child dirs the tool itself requires. Roots nest in
 * monorepos (`platform/openspec`, `services/api/openspec`), so the search is
 * over all path prefixes, not just the repo-top one.
 */
export function scanRemoteTree(paths) {
  const files = (paths ?? []).map((p) => String(p ?? "")).filter(Boolean);
  const dirs = new Set();
  for (const p of files) {
    let d = p;
    while (d.includes("/")) {
      d = d.slice(0, d.lastIndexOf("/"));
      if (d) dirs.add(d);
    }
  }

  const roots = [];
  for (const d of [...dirs].sort()) {
    const leaf = d.slice(d.lastIndexOf("/") + 1);
    if (leaf !== "openspec") continue;
    if (!dirs.has(`${d}/changes`) && !dirs.has(`${d}/specs`)) continue;
    const changes = new Set();
    const archived = new Set();
    const specs = new Set();
    for (const p of files) {
      if (!p.startsWith(`${d}/`)) continue;
      const rest = p.slice(d.length + 1).split("/");
      if (rest[0] === "changes" && rest.length >= 3) {
        // `changes/<name>/…` names the change at rest[1]; `changes/archive/
        // <name>/…` buries it one level deeper. A file directly under
        // changes/ (a README) is not a change.
        if (rest[1] === "archive") {
          if (rest.length >= 4) archived.add(rest[2]);
        } else {
          changes.add(rest[1]);
        }
      } else if (rest[0] === "specs" && rest.length >= 3) {
        specs.add(rest[1]);
      }
    }
    roots.push({
      root: d,
      changes: [...changes].sort(),
      archived: [...archived].sort(),
      specs: [...specs].sort(),
    });
  }
  return { fileCount: files.length, roots };
}

function factoryPackState(factoryId, records) {
  const pack = FACTORY_PACKS[factoryId];
  const hit = (records ?? []).find((r) => String(r?.packId ?? "") === pack.packId);
  return { pack, installed: Boolean(hit), record: hit ?? null };
}

function factoryMissingMessage(factoryId, pack) {
  return [
    `factory pack 未安装（requires factory pack）：${pack.name}（${pack.packId}）——--factory ${factoryId} 无法起草`,
    "  起草（蓝图草稿 + change 草案）要已装的构造师 pack；缺失即报错，不静默降级成「只扫不草」。",
    `  安装：facet install ${pack.packId}`,
  ].join("\n");
}

// ── init 2.x: the drafting prompt ───────────────────────────────────────────
// The proposer discipline, restated as the session's contract. Everything the
// session is allowed to believe about the repository is in this prompt and
// comes from the REMOTE baseline — the session runs in a private workspace, so
// it literally cannot peek at the local tree (design D2 enforced by layout, not
// by trust). The output shape is pinned to the ONE envelope `parseInitDrafts`
// accepts: a wandering answer fails loudly instead of silently parsing as a
// smaller batch.
const INIT_DRAFT_WIP_CAP = 6;

export function buildInitDraftPrompt({ goal, baseline, scan, factory, wipCap = INIT_DRAFT_WIP_CAP }) {
  const roots = Array.isArray(scan?.roots) ? scan.roots : [];
  const names = (key) => [...new Set(roots.flatMap((r) => r?.[key] ?? []))].sort();
  const existing = names("changes");
  const archived = names("archived");
  const specs = names("specs");
  const discipline = FACTORY_PACKS[factory]?.discipline ?? null;
  const lines = [
    // Prompt text is a MACHINE CONTRACT, not CLI chrome: never translated, so
    // the same goal produces the same instructions in every locale.
    "你是蓝图构造师兼提案岗。任务：只对一个仓库出「一份蓝图草稿 + 一批 OpenSpec change 草案」，不落地。",
    "",
    `目标（--goal）：${goal}`,
    "",
    "基线（唯一真相，远端 main；不是本地工作树）：",
    `  ref    ${baseline?.ref ?? INIT_REF}`,
    `  commit ${baseline?.sha ?? "(未知)"}${baseline?.committedAt ? `（${String(baseline.committedAt).slice(0, 10)}）` : ""}`,
    `  文件   ${scan?.fileCount ?? 0}`,
    roots.length ? `  openspec 根：${roots.map((r) => r.root).join("、")}` : "  openspec 根：（无——新 change 落在仓库根的 openspec/）",
    existing.length ? `  已有 changes：${existing.join("、")}` : "  已有 changes：（无）",
    archived.length ? `  已归档：${archived.join("、")}` : null,
    specs.length ? `  已有 specs：${specs.slice(0, 40).join("、")}${specs.length > 40 ? ` …（共 ${specs.length}）` : ""}` : null,
    "",
    discipline ? `纪律（${discipline}）：` : "纪律：",
    "1. 缺口判定以远端 main 为真相：上面是基线树的事实；本地未提交/未推送的改动不存在，不许据它们立缺口。",
    "2. 先对账：不得与「已有 changes」或「已归档」重名，也不得把已归档的事重提一遍。",
    `3. 连通分簇：同一处缺口的一揽子改动合一个 change；一次最多 ${wipCap} 个（WIP 闸），宁可少而可实施。`,
    "4. 每个 change 的 spec delta 至少一条可执行 Scenario（WHEN/THEN 各一句），tasks 每条一句话可执行、可勾选。",
    "5. 蓝图方言 v2（不是 v1）：boundary{name,oneLine,outOfScope} / dataSources[{ref}] / board[] / acceptance[]。",
    "   dataSources 只写 registry 在册 server 名或内部库逻辑名——禁端点、禁凭据、禁 token。",
    "   acceptance[].kind 只能是 post-materialized|first-round-fired|report-landed|escalate-bounded|llm-judged。",
    "   fleet 段如出现，必须能被既有 parseFleetTemplate 接受（成员 target.presetId 命中同包 agents[].id）。",
    "6. 只产草稿：不批准、不铸造、不发布、不实例化；批准与铸造是主人在 fleet-blueprint-studio 六段里的动作。",
    "",
    "输出（只输出一个 JSON 对象，不要解释、不要多余文字）：",
    '{"blueprint":{…v2 对象…},"changes":[{"name":"kebab-case-id","files":{"proposal.md":"…","tasks.md":"…","specs/<capability>/spec.md":"…"}}]}',
    "约束：",
    "- name 用小写 kebab-case（^[a-z0-9][a-z0-9-]*$），且不与已有 changes / 已归档重名。",
    "- files 的键是相对 change 目录的路径；必须含 proposal.md、tasks.md，以及至少一份 specs/<capability>/spec.md。",
    '- proposal.md 必含 "## Why" 与 "## What Changes"；spec.md 必含 "## ADDED Requirements"、"### Requirement:"、"#### Scenario:"（- **WHEN** / - **THEN**）；tasks.md 用 "## 1. 组名" + "- [ ] 1.1 任务"。',
    "- 产物先过 openspec validate --strict 与既有蓝图校验链；未过一律不交付（写盘前就判）。",
  ].filter((line) => line !== null);
  return lines.join("\n");
}

// ── init 2.x: the session's answer → drafts ─────────────────────────────────
// One parser, one shape. Pure: no fs, no session — so the contract can be
// pinned by node --test without a model or a network.
function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Outermost `{…}` of a reply. String/escape aware because the blueprint carries
// prose (rubrics, personas) whose braces and quotes must not end the object
// early, and because a ```json fence or a chatty preamble is not a shape change.
function extractJsonObject(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  if (start < 0) throw new Error(tmsg("会话产出里没有 JSON 对象——零草稿，不交付"));
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  throw new Error(tmsg("会话产出的 JSON 括号不配对——草稿不完整，不交付"));
}

const INIT_CHANGE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// A draft file path is a RELATIVE posix path inside the change dir. Absolute
// paths, drive letters, backslashes and `..` are refused by name: this is the
// only place a model-authored string becomes a filesystem path, so the whole
// traversal class dies here rather than at write time.
function initChangePath(rel, changeName) {
  const p = String(rel ?? "").trim();
  const bad = (why) => new Error(tmsgT("change「{0}」的草稿路径「{1}」不可写：{2}", [changeName, p, why]));
  if (!p) throw bad(tmsg("空路径"));
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.startsWith("\\")) throw bad(tmsg("必须是相对 change 目录的路径"));
  if (p.includes("\\")) throw bad(tmsg("用 / 分隔（posix 相对路径）"));
  const segments = p.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) throw bad(tmsg("含空段、. 或 .."));
  return p;
}

/**
 * Parse the drafting session's answer into `{ blueprint, changes }`.
 *
 * `changes[i].files` is `[{ path, content }]` with content newline-terminated,
 * ready to stage/write verbatim (no rewriting: what `openspec validate` judged
 * is byte-for-byte what lands in --out). Every refusal names the offending
 * change and path — a rejected batch must be actionable without re-running.
 */
export function parseInitDrafts(text) {
  const json = extractJsonObject(text);
  let doc;
  try {
    doc = JSON.parse(json);
  } catch (e) {
    throw new Error(tmsgT("会话产出不是合法 JSON：{0}", [String(e?.message ?? e).split("\n")[0]]));
  }
  if (!plainObject(doc)) throw new Error(tmsg("会话产出的顶层必须是对象 {blueprint, changes}"));
  if (!plainObject(doc.blueprint)) throw new Error(tmsg("会话产出缺 blueprint 对象（蓝图草稿）——不交付"));
  if (!Array.isArray(doc.changes)) throw new Error(tmsg("会话产出缺 changes 数组（change 草案）——不交付"));
  if (doc.changes.length === 0) throw new Error(tmsg("会话产出 0 个 change 草案——「一批」至少一条，空批次不是可交付结果"));

  const seen = new Set();
  const changes = doc.changes.map((raw, i) => {
    if (!plainObject(raw)) throw new Error(tmsgT("change 草案[{0}] 不是对象", [i]));
    const name = String(raw.name ?? "").trim();
    if (!INIT_CHANGE_NAME_RE.test(name)) {
      throw new Error(tmsgT("change 草案[{0}] 的 name「{1}」不是 kebab-case id（^[a-z0-9][a-z0-9-]*$）", [i, name]));
    }
    if (seen.has(name)) throw new Error(tmsgT("change 草案重名：{0}", [name]));
    seen.add(name);
    if (!plainObject(raw.files) || Object.keys(raw.files).length === 0) {
      throw new Error(tmsgT("change「{0}」的 files 为空——没有可落盘的草案", [name]));
    }
    const files = [];
    for (const [rel, body] of Object.entries(raw.files)) {
      const filePath = initChangePath(rel, name);
      if (typeof body !== "string" || !body.trim()) throw new Error(tmsgT("change「{0}」的 {1} 内容为空", [name, filePath]));
      files.push({ path: filePath, content: body.endsWith("\n") ? body : `${body}\n` });
    }
    const paths = new Set(files.map((f) => f.path));
    for (const required of ["proposal.md", "tasks.md"]) {
      if (!paths.has(required)) throw new Error(tmsgT("change「{0}」缺 {1}——OpenSpec 四件套不全", [name, required]));
    }
    if (!files.some((f) => /^specs\/[^/]+\/spec\.md$/.test(f.path))) {
      throw new Error(tmsgT("change「{0}」缺 specs/<capability>/spec.md 的 spec delta", [name]));
    }
    return { name, files };
  });
  return { blueprint: doc.blueprint, changes };
}

/** Names that already exist (live or archived) at the remote baseline. */
export function initNameCollisions(changes, scan) {
  const taken = new Set();
  for (const root of scan?.roots ?? []) {
    for (const n of root?.changes ?? []) taken.add(n);
    for (const n of root?.archived ?? []) taken.add(n);
  }
  return (changes ?? []).map((c) => c.name).filter((name) => taken.has(name));
}

/**
 * Fold the two verdict sources into one delivery decision. A change passes only
 * on an explicit `pass`; `unknown` (openspec CLI absent, timed out, output not
 * JSON) BLOCKS delivery — "could not judge" is not "green" (未过不交付).
 */
export function foldInitVerdicts({ blueprintErrors = [], changeVerdicts = [] } = {}) {
  const blockers = [];
  for (const e of blueprintErrors) {
    const at = e?.entry ? `${e.entry}: ` : "";
    blockers.push(tmsgT("蓝图 {0}{1}", [at, e?.error ?? String(e)]));
  }
  for (const v of changeVerdicts) {
    if (v?.status === "pass") continue;
    const verdict = v?.status === "fail" ? tmsg("未过") : tmsg("未判定");
    blockers.push(tmsgT("change {0}：openspec --strict {1}{2}", [v?.name ?? "(未命名)", verdict, v?.reason ? `——${v.reason}` : ""]));
  }
  return { ok: blockers.length === 0, blockers };
}

// The files of one change draft, deterministic: the .openspec.yaml stamp the
// CLI's own `openspec new change` writes, then the authored files sorted. Shared
// by the stager and the writer so "what was validated" == "what was delivered".
export function initChangeFiles(change, { created = null } = {}) {
  const stamp = created ?? new Date().toISOString().slice(0, 10);
  const files = [{ path: ".openspec.yaml", content: `schema: spec-driven\ncreated: ${stamp}\n` }];
  for (const f of [...(change?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path))) {
    files.push({ path: f.path, content: f.content });
  }
  return files;
}

/** `blueprint.json` + `changes/<id>/…` — the exact shape a repo-side copy wants. */
export function initDraftFiles({ blueprint, changes, created = null }) {
  const files = [{ path: "blueprint.json", content: `${JSON.stringify(blueprint, null, 2)}\n` }];
  for (const change of changes ?? []) {
    for (const f of initChangeFiles(change, { created })) {
      files.push({ path: path.posix.join("changes", change.name, f.path), content: f.content });
    }
  }
  return files;
}

/**
 * Write the draft pool. Two phases on purpose: check EVERY target first, then
 * write. A half-written pool is worse than none — a reader cannot tell which
 * draft is complete — so the default is refusal, and `--force` is the explicit
 * "overwrite my earlier drafts" opt-in.
 */
export async function writeInitDrafts({ out, blueprint, changes, created = null, force = false }) {
  const outDir = path.resolve(String(out));
  const files = initDraftFiles({ blueprint, changes, created });
  const targets = files.map((f) => ({ ...f, target: path.join(outDir, f.path) }));
  for (const f of targets) {
    if (existsSync(f.target) && !force) {
      throw new Error(tmsgT("草稿已存在：{0}——不覆盖（--force 才覆盖）", [f.target]));
    }
  }
  for (const f of targets) {
    await mkdir(path.dirname(f.target), { recursive: true });
    await writeFile(f.target, f.content, "utf8");
  }
  return files.map((f) => f.path);
}

/**
 * Stage the change drafts in a throwaway openspec project so the REAL
 * `openspec validate --strict` can judge them before anything reaches --out.
 * The staged project carries the target repo's config.yaml and specs/, so a
 * MODIFIED delta is judged against the actual baseline requirement instead of a
 * missing one (a false red would make the tool useless for modified
 * capabilities; a false green would be worse — hence copying, not stubbing).
 */
async function stageInitDrafts({ repoRoot, changes, created = null }) {
  const base = await mkdtemp(path.join(tmpdir(), "facet-init-drafts-"));
  // The staging tree holds a COPY of openspec/specs, so a crash between here
  // and `cleanup` is the expensive leak. Register it; the exit hook removes it.
  registerTempDir(base);
  const osDir = path.join(base, "openspec");
  await mkdir(path.join(osDir, "changes"), { recursive: true });
  await mkdir(path.join(osDir, "specs"), { recursive: true });
  const config = path.join(repoRoot, "openspec", "config.yaml");
  if (existsSync(config)) await copyFile(config, path.join(osDir, "config.yaml"));
  else await writeFile(path.join(osDir, "config.yaml"), "schema: spec-driven\n", "utf8");
  const specs = path.join(repoRoot, "openspec", "specs");
  if (existsSync(specs)) await cp(specs, path.join(osDir, "specs"), { recursive: true });
  for (const change of changes ?? []) {
    for (const f of initChangeFiles(change, { created })) {
      const target = path.join(osDir, "changes", change.name, f.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, f.content, "utf8");
    }
  }
  return { root: base, cleanup: async () => { unregisterTempDir(base); await rm(base, { recursive: true, force: true }); } };
}

// ── init 2.x: the real seams (session / openspec / blueprint chain) ─────────
// Each is one function with one contract so `initRun(opts, deps)` can be driven
// end-to-end by tests without a model, a network or node_modules; production
// gets the real thing.

/** Start the 构造师/提案岗 session on the C1 kernel session layer and run one turn. */
async function draftWithFactory({ prompt, factory }) {
  const pack = FACTORY_PACKS[factory];
  if (!pack) throw new Error(tmsgT("未知 --factory「{0}」", [factory]));
  const resolved = await resolveProvider({ flags: {} });
  if (!resolved) throw new Error(providerMissingMessage());
  const prelude = chatDshRuntime();
  const stateRoot = chatStateRoot();
  const dshHome = path.join(stateRoot, "dsh");
  // A private workspace under ~/.facet, NOT the target repo: the drafting crew
  // gets to read nothing the CLI did not hand it, and can write nothing at all.
  const work = path.join(stateRoot, "init-workspace");
  await mkdir(dshHome, { recursive: true });
  await mkdir(work, { recursive: true });
  const capability = await preparePackTurn({ packRef: pack.packId, work, flag: "--agent" });
  const { session } = await openLocalSession({
    prelude,
    resolved,
    dshHome,
    work,
    extraEnv: { DSH_SYSTEM_PROMPT: capability.systemPrompt },
  });
  const info = session.info();
  const started = Date.now();
  try {
    const result = await session.turn(prompt);
    return {
      text: String(result?.text ?? ""),
      stopReason: result?.stopReason ?? null,
      model: info?.provider?.model ?? null,
      elapsedMs: Date.now() - started,
      pack: { id: capability.pack.id, agent: capability.agent.id },
    };
  } finally {
    await session.stop().catch(() => {});
  }
}

/** `openspec validate <id> --strict --json` in a staged project; verdict via the gate's parser. */
async function openspecValidateDefault({ root, changeId }) {
  const { execFile } = await import("node:child_process");
  // Same JSON→verdict mapping the tide gate uses: exit codes are not trusted
  // (the CLI exits 0 for "unknown item" too), only the parsed item is.
  // NOTE the URL form: a literal specifier would make esbuild pull
  // server/tide-gate-probes.js (and its graph) into the published bundle. The
  // published dist/ does not ship server/, so an unresolved import here
  // degrades to a named error at the gate instead of a broken bundle.
  const { openspecVerdict } = await import(new URL("../../server/tide-gate-probes.js", import.meta.url).href);
  const run = await new Promise((resolve) => {
    execFile(
      "openspec",
      ["validate", changeId, "--strict", "--json", "--no-interactive"],
      { cwd: root, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }),
    );
  });
  if (run.err?.code === "ENOENT") {
    return { status: "unknown", reason: "openspec CLI 不在 PATH——装 openspec 后重试（未判定即不交付）" };
  }
  if (run.err?.killed === true || run.err?.signal) return { status: "unknown", reason: "openspec validate 超时（未判定即不交付）" };
  if (!run.stdout.trim()) {
    const why = firstLine(run.stderr) || `exit ${run.err?.code ?? 0}`;
    return { status: "unknown", reason: `openspec validate 无输出：${why}` };
  }
  return openspecVerdict(run.stdout, changeId);
}

/** The existing blueprint chain (server/blueprint-validate.js) — never a second one. */
async function validateBlueprintDefault(content) {
  let mod;
  try {
    // URL form for the same bundling reason as the openspec verdict import:
    // server/ pulls db.js (better-sqlite3) and must never enter dist/facet.js.
    mod = await import(new URL("../../server/blueprint-validate.js", import.meta.url).href);
  } catch (e) {
    // No server tree (standalone bundle) or missing deps: the chain cannot
    // judge, so the draft cannot ship. Loud, not a silent pass.
    throw new Error(tmsgT("既有蓝图校验链不可用（{0}）——未判定即不交付", [firstLine(e?.message ?? e)]));
  }
  return mod.validateBlueprint(content);
}

function initDraftBlockedMessage(blockers) {
  return [
    tmsg("草稿未过校验链——不交付（未过不交付）"),
    ...blockers.map((b) => `  · ${b}`),
    tmsg("  --out 未落盘；按上面的逐条发现改完再跑一次 facet init。"),
  ].join("\n");
}

export async function initRun(opts, deps = {}) {
  const log = deps.log ?? ((line = "") => console.log(line));
  if (opts.packRef) throw new Error(tmsgT("init 不接受位置参数「{0}」——{1}", [opts.packRef, INIT_USAGE]));
  const runGit = deps.runGit ?? runGitDefault;
  const repo = path.resolve(String(opts.repo || process.cwd()));
  const goal = String(opts.goal ?? "").trim();
  const outDir = opts.out ? path.resolve(String(opts.out)) : null;

  // Factory gate first: it costs nothing and the run cannot draft without the
  // pack, so failing here avoids a fetch that leads nowhere.
  const factory = String(opts.factory ?? "").trim();
  if (factory && !FACTORY_PACKS[factory]) {
    throw new Error(tmsgT("未知 --factory「{0}」——可选 {1}", [factory, Object.keys(FACTORY_PACKS).join(" | ")]));
  }
  let packState = null;
  if (factory) {
    const records = deps.loadInstalled ? await deps.loadInstalled() : await loadInstalled();
    packState = factoryPackState(factory, records);
    if (!packState.installed) throw new Error(factoryMissingMessage(factory, packState.pack));
  }

  // --repo must be a directory that IS a git work tree. Checking existence and
  // directory-ness separately keeps the error about the path, not about git:
  // a file path would otherwise surface as "not a git repository" and send
  // the reader looking at git instead of at their argument.
  const repoStat = await stat(repo).catch(() => null);
  if (!repoStat) throw new Error(tmsgT("目标仓不存在：{0}（--repo 缺省当前目录）", [repo]));
  if (!repoStat.isDirectory()) throw new Error(tmsgT("--repo 不是目录：{0}", [repo]));

  const probe = await runGit(["rev-parse", "--is-inside-work-tree", "--show-toplevel"], { cwd: repo });
  const [insideWorkTree, toplevel = ""] = String(probe.stdout ?? "").split("\n").map((s) => s.trim());
  if (probe.code !== 0 || insideWorkTree !== "true" || !toplevel) {
    throw new Error(`不是 git 工作树：${repo}（${firstLine(probe.stderr) || `git rev-parse exit ${probe.code}`}）`);
  }
  const root = path.resolve(toplevel);

  // D2, the load-bearing step: refresh origin/main NOW, then judge from it.
  // The explicit refspec (rather than a bare `fetch origin`) is what makes
  // origin/main actually move on a single-branch clone, and it makes the
  // baseline provably not stale — a cached origin/main from the last push
  // would be the local tree's opinion wearing a remote's name.
  const fetched = await runGit(["fetch", INIT_REMOTE, `+refs/heads/${INIT_BRANCH}:refs/remotes/${INIT_REF}`], { cwd: root });
  if (fetched.code !== 0) {
    throw new Error(
      `取远端 main 失败：git -C ${root} fetch ${INIT_REMOTE}（${firstLine(fetched.stderr) || `exit ${fetched.code}`}）` +
        "——缺口判定必须以远端 main 为真相，不在本地树上兜底",
    );
  }
  const baseline = await runGit(["rev-parse", "--verify", INIT_REF], { cwd: root });
  const sha = String(baseline.stdout ?? "").trim();
  if (baseline.code !== 0 || !/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error(tmsgT("远端 main 基线不可解析（{0}）：{1}——此仓可能以别的分支为默认分支", [INIT_REF, firstLine(baseline.stderr) || "rev-parse 无输出"]));
  }
  const described = await runGit(["log", "-1", "--format=%aI%x00%s", INIT_REF], { cwd: root });
  const [committedAt = "", subject = ""] = String(described.stdout ?? "").split("\u0000");
  // `-z` because `--name-only` quotes non-ASCII paths under the default
  // core.quotePath=true ("\344\270\255"), which would break prefix matching
  // against real directory names.
  const tree = await runGit(["ls-tree", "-r", "-z", "--name-only", INIT_REF], { cwd: root });
  if (tree.code !== 0) throw new Error(`扫远端树失败（${INIT_REF}）：${firstLine(tree.stderr) || `exit ${tree.code}`}`);
  const scan = scanRemoteTree(String(tree.stdout ?? "").split("\u0000"));

  const report = {
    command: "init",
    repo: root,
    goal: goal || null,
    out: outDir,
    baseline: { ref: INIT_REF, sha, committedAt: committedAt.trim() || null, subject: subject.trim() || null },
    scan,
    factory: factory ? { id: factory, pack: packState.pack, installed: packState.installed } : null,
    drafted: [],
    drafts: null,
    notes: [],
  };
  // Drafting is opt-in by COMPLETENESS: the inputs a draft run needs are
  // --factory (already gated above), --goal and --out. Missing one leaves the
  // 1.x scan intact and the note names exactly what to add — never a quiet
  // "scan only" that reads like a successful draft run.
  const draftMissing = factory ? [goal ? null : "--goal", outDir ? null : "--out"].filter(Boolean) : [];
  const drafting = Boolean(factory) && draftMissing.length === 0;
  const say = opts.json ? () => {} : log;

  // Human header first: the baseline the drafts are judged against is the
  // context for everything after it — including a refusal.
  if (!opts.json) {
    log("facet init · 扫仓基线（对远端 main，不信本地树）");
    log("");
    log(`  仓        ${root}`);
    log(`  基线      ${report.baseline.ref} @ ${sha.slice(0, 10)}${subject.trim() ? `（${committedAt.trim().slice(0, 10)} · ${subject.trim()}）` : ""}`);
    log(`  文件      ${scan.fileCount}（该基线的跟踪文件；本地未提交/未推送的改动不计入）`);
    log(`  目标      ${goal ? `「${goal}」` : "（未给——起草必填）"}`);
    log(`  输出      ${outDir ? `${outDir}${drafting ? "（草稿写这里）" : "（本次未写盘）"}` : "（未给——起草前需 --out）"}`);
    if (scan.roots.length === 0) {
      log("  openspec  （基线里没有 openspec 根）");
    } else {
      log(`  openspec  ${scan.roots.length} 个根`);
      for (const r of scan.roots) {
        log(`            ${r.root}  changes ${r.changes.length}${r.archived.length ? ` · archive ${r.archived.length}` : ""} · specs ${r.specs.length}`);
      }
    }
    if (!factory) log("  工厂      （未给——只扫不草；起草用 --factory tide|default）");
    else if (!drafting) log(`  工厂      ${factory} → ${packState.pack.name}（${packState.pack.packId}）已装 ✓；起草未运行（缺 ${draftMissing.join("、")}）`);
  }

  if (drafting) {
    const openDraft = deps.draft ?? draftWithFactory;
    const validateBlueprint = deps.validateBlueprint ?? validateBlueprintDefault;
    const openspecValidate = deps.openspecValidate ?? openspecValidateDefault;
    const created = new Date().toISOString().slice(0, 10);

    say("");
    say(`  起草      ${factory} → ${packState.pack.name}（会话在 ~/.facet 私有工作区，不碰目标仓）`);
    const prompt = buildInitDraftPrompt({ goal, baseline: report.baseline, scan, factory });
    const produced = await openDraft({ prompt, factory, repo: root, goal });
    const answer = typeof produced === "string" ? produced : String(produced?.text ?? "");
    if (!answer.trim()) throw new Error(tmsg("起草会话没有返回文本——零草稿，不交付"));
    if (produced && typeof produced === "object" && produced.stopReason && produced.stopReason !== "end_turn" && produced.stopReason !== "stop") {
      say(`  会话      stop=${produced.stopReason}（非正常收尾；产物照验，未过不交付）`);
    }

    const parsed = parseInitDrafts(answer);
    const collisions = initNameCollisions(parsed.changes, scan);
    if (collisions.length > 0) {
      throw new Error(tmsgT("change 草案与基线既有/已归档 change 重名：{0}——对账没做，不交付", [collisions.join("、")]));
    }
    if (parsed.changes.length > INIT_DRAFT_WIP_CAP) {
      throw new Error(tmsgT("一次起草 {0} 个 change，超过 WIP 闸 {1}——分簇收敛后再跑，不交付", [parsed.changes.length, INIT_DRAFT_WIP_CAP]));
    }
    say(`  解析      blueprint + ${parsed.changes.length} 个 change 草案（${parsed.changes.map((c) => c.name).join("、")}）`);

    // Blueprint: the EXISTING chain, in memory.
    const blueprintCheck = await validateBlueprint(parsed.blueprint, { repoRoot: root });
    const blueprintErrors = blueprintCheck?.ok === true ? [] : (blueprintCheck?.errors ?? [{ entry: "blueprint", error: "蓝图校验链未给出结论" }]);
    say(`  蓝图      ${blueprintErrors.length === 0 ? "既有校验链通过 ✓（parseFleetTemplate → validatePackManifest → 工具面）" : `${blueprintErrors.length} 条发现`}`);

    // Changes: `openspec validate <id> --strict` against a staged project that
    // carries this repo's config + specs, so the verdict is about the draft,
    // not about a missing baseline requirement.
    const stage = await stageInitDrafts({ repoRoot: root, changes: parsed.changes, created });
    const changeVerdicts = [];
    try {
      for (const change of parsed.changes) {
        const verdict = await openspecValidate({ root: stage.root, changeId: change.name });
        const status = verdict?.status === "pass" || verdict?.status === "fail" ? verdict.status : "unknown";
        changeVerdicts.push({ name: change.name, status, reason: verdict?.reason ?? null });
        say(`  change    ${change.name}  openspec --strict ${status}${verdict?.reason ? `（${verdict.reason}）` : ""}`);
      }
    } finally {
      await stage.cleanup();
    }

    const folded = foldInitVerdicts({ blueprintErrors, changeVerdicts });
    if (!folded.ok) throw new Error(initDraftBlockedMessage(folded.blockers));

    // All green → the ONE write. Drafts only: no approve/cast/publish here, and
    // no code path below talks to the market.
    report.drafted = await writeInitDrafts({ out: outDir, blueprint: parsed.blueprint, changes: parsed.changes, created, force: Boolean(opts.force) });
    report.drafts = {
      blueprint: { file: "blueprint.json", assertions: Array.isArray(parsed.blueprint?.acceptance) ? parsed.blueprint.acceptance.length : 0 },
      changes: changeVerdicts.map((v) => ({ name: v.name, valid: true, strict: true })),
      shape: "blueprint v2（fleet-blueprint-studio）+ OpenSpec change 四件套",
      landed: false,
    };
    report.notes = [
      `已产草稿：blueprint.json + ${parsed.changes.length} 个 change 草案（过 openspec --strict + 既有蓝图校验链）`,
      "只写草稿（--out）：不批准/铸造/上架/实例化——落地走 fleet-blueprint-studio 六段",
    ];
  } else if (factory) {
    report.notes = [
      "1.x：只扫仓出基线报告——本次零写盘、零草稿",
      `2.x 起草未接入本次运行（缺 ${draftMissing.join("、")}）：只出基线报告`,
    ];
  } else {
    report.notes = [
      "1.x：只扫仓出基线报告——零写盘、零草稿",
      "2.x 起草需 --factory <tide|default> 且构造师 pack 已装",
    ];
  }

  if (opts.json) {
    log(JSON.stringify(report, null, 2));
    return report;
  }

  if (!drafting) {
    log("");
    log("本次零草稿产出。起草（蓝图草稿 + change 草案）需 --factory tide|default --goal \"…\" --out <dir>：");
    log("起构造师/提案岗会话，产物过 openspec validate --strict + 既有蓝图校验链才交付；");
    log("本命令不批准/铸造/上架/实例化（落地走 fleet-blueprint-studio 六段）。");
    return report;
  }

  log("");
  log(`  草稿池    ${outDir}`);
  for (const rel of report.drafted) log(`            · ${rel}`);
  log("");
  log(`本次只写草稿（${report.drafted.length} 个文件）：蓝图 v2 + ${report.drafts.changes.length} 个 change 四件套。`);
  log("未批准、未铸造、未上架、未实例化——落地请把这批草稿送进 fleet-blueprint-studio 的六段产线。");
  return report;
}

// ── facet harness: layered harness selection (harness-default-resolution) ────
// set-default <name> | set --pack <id> [--agent <id>] <name> | unset [--pack <id> [--agent <id>] | --default] | list
// ── harness explain (tide-facet-harness-byok 2.1) ───────────────────────────
// The five-layer chain as data, so the printer and any machine consumer see
// the same rows: explicit > agent(pack,agent) > pack > global default > builtin.
// Pure (config passed in) so it is testable without touching disk.
export function harnessLayers({ packId = null, agentId = null, explicit = null, config = null } = {}) {
  const cfg = config ?? { default: null, packs: {}, agents: {} };
  const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return [
    { layer: 1, label: "explicit --harness", value: pick(explicit), source: "facet chat --harness / tide dispatch --harness" },
    { layer: 2, label: `agent-level (${agentId ?? "task"})`, value: packId != null && agentId != null ? pick(cfg.agents?.[packId]?.[agentId]) : null, source: "facet harness set --pack <id> --agent <id>" },
    { layer: 3, label: `pack-level (${packId ?? "—"})`, value: packId != null ? pick(cfg.packs?.[packId]) : null, source: "facet harness set --pack <id>" },
    { layer: 4, label: "global default", value: pick(cfg.default), source: "facet harness set-default" },
    { layer: 5, label: "builtin default", value: BUILTIN_HARNESS, source: "built-in" },
  ];
}

function harnessExplain(opts) {
  const cfg = loadHarnessConfig();
  const packId = opts.pack ?? null;
  const agentId = opts.agent ?? null;
  const layers = harnessLayers({ packId, agentId, explicit: opts.harness ?? null, config: cfg });
  const eff = resolveHarness({ packId, agentId, explicit: opts.harness ?? null, config: cfg });
  console.log(tmsg("harness resolution for current context:"));
  for (const l of layers) {
    const shown = l.value ? `${l.value} (source: ${l.source})` : "(none)";
    console.log(`  ${l.layer}. ${l.label.padEnd(22)}: ${shown}`);
  }
  console.log(tmsgT("→ effective: {0}", [eff.name]));
  console.log(tmsg("chat 的 --harness 只收 dsh|acp（dsh 内建 / acp 外部 ACP）；tide dispatch --harness 收具体名"));
  console.log(tmsg("——想用 doubao 等具体名：facet harness set-default <名>，chat/dispatch 省略 --harness 即生效。"));
}

// ── facet harness matrix (tide-facet-harness-compat-matrix 1.2) ─────────────
// The viewing face for the compatibility matrix. Read-only and offline: the
// data is a module, not a probe of the machine — a user asking "what does qwen
// need" must get an answer before qwen is installed anywhere.
function harnessMatrix(opts) {
  // parseArgs defaults --target to claude-code; only an EXPLICIT --target
  // narrows the table, or every `facet harness matrix` would print one row.
  const target = opts.targetExplicit ? opts.target : null;
  if (opts.json) {
    console.log(JSON.stringify({ targets: HARNESS_COMPAT_TARGETS.length, modelKeyTargets: MODEL_KEY_TARGETS.length, rows: matrixRows({ target }) }, null, 2));
    return;
  }
  console.log(renderMatrixText({ target }));
}

async function harnessRun(opts) {
  const sub = opts.subcommand || "list";
  if (sub === "matrix") return harnessMatrix(opts);
  const cfg = loadHarnessConfig();
  // Known names = catalog ids you can drive + the builtin. Reject typos so a
  // config that can never resolve is never written.
  let ids = [];
  try {
    const { installHarnessIds, executeHarnessIds } = await import("../../lib/harness-catalog.js");
    ids = [...new Set([...installHarnessIds(), ...executeHarnessIds()])];
  } catch { /* bundle without catalog: validate against builtin+local only */ }
  try {
    const { LOCAL_ACP_HARNESSES } = await import("../../server/acp-local-harnesses.js");
    ids = [...new Set([...ids, ...Object.keys(LOCAL_ACP_HARNESSES)])];
  } catch { /* no server tree */ }
  const known = knownHarnessNames(ids);
  const checkName = (name) => {
    const n = String(name ?? "").trim().toLowerCase();
    if (!n) throw new Error(tmsg("需要一个 harness 名（如 doubao / qwen / claude / dsh）"));
    if (!known.has(n)) throw new Error(tmsgT("未知 harness「{0}」——可选：{1}", [n, [...known].sort().join("、")]));
    return n;
  };

  const pack = opts.pack ?? null;
  const agent = opts.agent ?? null;
  // positionals: name for set/set-default
  const positional = opts.packRef ? [opts.packRef] : [];

  if (sub === "explain") return harnessExplain(opts);
  if (sub === "list") {
    const eff = resolveHarness({ config: cfg });
    console.log(tmsgT("harness 配置（{0}）", [harnessConfigPath()]));
    console.log(tmsgT("  default   {0}", [cfg.default ?? tmsg("（未设，回落内建 dsh）")]));
    for (const [p, v] of Object.entries(cfg.packs ?? {})) console.log(`  pack ${p}   ${v}`);
    for (const [p, m] of Object.entries(cfg.agents ?? {})) for (const [a, v] of Object.entries(m ?? {})) console.log(`  agent ${p}/${a}   ${v}`);
    console.log(tmsgT("  生效（无 pack 上下文）  {0}（来源 {1}）", [eff.name, eff.origin]));
    console.log(tmsg("看完整解析链：facet harness explain [--pack <id> [--agent <id>]]"));
    return;
  }
  if (sub === "set-default") {
    const name = checkName(positional[0] ?? opts.harness);
    cfg.default = name;
    saveHarnessConfig(cfg);
    console.log(tmsgT("全局默认 harness = {0}", [name]));
    console.log(tmsg("即时生效：下一次 facet chat / facet run / tide dispatch 即用新默认，无需重装 pack。"));
    return;
  }
  if (sub === "set") {
    const name = checkName(positional[0] ?? opts.harness);
    if (agent != null) {
      if (pack == null) throw new Error(tmsg("set --agent 需要同时给 --pack <id>（agent 级按 pack+agent 定位）"));
      cfg.agents[pack] = cfg.agents[pack] ?? {};
      cfg.agents[pack][agent] = name;
      saveHarnessConfig(cfg);
      console.log(`harness ${pack}/${agent} = ${name}`);
    } else if (pack != null) {
      cfg.packs[pack] = name;
      saveHarnessConfig(cfg);
      console.log(`harness pack ${pack} = ${name}`);
      // Instant effect (tide-facet-harness-byok D4): harness resolution is
      // read at run time, so the next chat/dispatch --pack uses it — no
      // `facet install` re-run needed.
      console.log(tmsg("即时生效：下一次 facet chat --pack / tide dispatch --pack 即用新 harness，无需重装 pack。"));
    } else {
      throw new Error(tmsg("set 需要 --pack <id>（pack 级）或 --pack <id> --agent <id>（agent 级）；全局默认用 set-default"));
    }
    return;
  }
  if (sub === "unset") {
    if (opts.default) { cfg.default = null; saveHarnessConfig(cfg); console.log(tmsg("已清除全局默认")); return; }
    if (agent != null && pack != null && cfg.agents?.[pack]) {
      delete cfg.agents[pack][agent];
      if (Object.keys(cfg.agents[pack]).length === 0) delete cfg.agents[pack];
      saveHarnessConfig(cfg);
      console.log(tmsgT("已清除 harness {0}/{1}", [pack, agent]));
      return;
    }
    if (pack != null) { delete cfg.packs[pack]; saveHarnessConfig(cfg); console.log(tmsgT("已清除 harness pack {0}", [pack])); return; }
    throw new Error(tmsg("unset 需要 --default、--pack <id> 或 --pack <id> --agent <id>"));
  }
  throw new Error(tmsgT("未知 harness 子命令「{0}」——用 set-default|set|unset|list|explain", [sub]));
}

// ── facet board (openspec: facet-local-board 2.x) ───────────────────────────
//
// One command, one local board: start the facet service on loopback with login
// explicitly OFF, wait for `/api/health`, then open `#/fleets`. In that posture
// the service's identity fallback answers `owner@local` (design D1), so the
// fleet view is reachable without a login wall — while a non-loopback bind
// keeps the fallback closed.
//
// The child is a plain `node <entry>` process, not an in-process import: the
// service boots with top-level await and its own singletons, and a Ctrl-C must
// be able to take it down without killing the caller's shell state.
const BOARD_DEFAULT_PORT = 3210;
export const BOARD_LOCAL_HOST = "127.0.0.1";

/** Data root: `--data` wins, else `~/.facet/board-data` (never the repo's data/). */
export function boardDataRoot({ data = null, home = homedir() } = {}) {
  return data ? path.resolve(data) : path.join(home, ".facet", "board-data");
}

/**
 * Which service entry this CLI can actually start. Published shape is
 * `dist/board/index.js` (sibling of the bundle); in-repo it is
 * `facet/index.js` (one directory up). `FACET_BOARD_ENTRY` is the explicit
 * escape hatch — and the honest degradation point when a package ships without
 * the board target (task 5.3): no entry means a clear prerequisite message,
 * never a fake "started".
 */
export function boardServerEntry({
  dir = path.dirname(fileURLToPath(import.meta.url)),
  exists = existsSync,
  env = process.env,
} = {}) {
  const explicit = String(env?.FACET_BOARD_ENTRY ?? "").trim();
  if (explicit) {
    return exists(explicit)
      ? { entry: explicit, origin: "FACET_BOARD_ENTRY" }
      : { entry: null, origin: "FACET_BOARD_ENTRY", missing: explicit };
  }
  const candidates = [
    { entry: path.join(dir, "board", "index.js"), origin: "bundle" }, // dist/board/index.js
    { entry: path.join(dir, "..", "index.js"), origin: "repo" }, // facet/index.js
  ];
  for (const c of candidates) if (exists(c.entry)) return c;
  return { entry: null, origin: "none" };
}

/** The board address: loopback only, the fleet view directly. */
export function boardUrl(port) {
  return `http://${BOARD_LOCAL_HOST}:${port}/#/fleets`;
}

/**
 * Where the SPA shell lives for this entry — `dist/board/web/` (published
 * bundle) or `facet/web/dist` (repo). `null` means the shell is not built: the
 * API still serves, the PAGE 404s, and this command says exactly that instead of
 * opening a blank tab (task 5.3's honest prerequisite).
 */
export function boardWebDist({ entry, exists = existsSync } = {}) {
  if (!entry) return null;
  const entryDir = path.dirname(entry);
  const candidates = [
    path.join(entryDir, "web"), // dist/board/web/ (bundle layout — only dist assets)
    path.join(entryDir, "..", "web", "dist"), // facet/web/dist (built SPA)
    path.join(entryDir, "web", "dist"), // facet/web/dist when entry is facet/
  ];
  // Prefer a real built bundle (its index.html references /assets/*.js). A
  // source index.html (references /src/main.tsx) is NOT a servable SPA — skip it,
  // else the board serves the dev shell and the page stays blank.
  for (const c of candidates) {
    const index = path.join(c, "index.html");
    if (!exists(index)) continue;
    try {
      const html = readFileSync(index, "utf8");
      if (/\/src\/main\.tsx/.test(html) && !/\/assets\//.test(html)) continue; // source shell
    } catch { /* unreadable → treat as candidate */ }
    return c;
  }
  return null;
}

/**
 * Poll `/api/health` until the service answers `{ok:true}`. Injectable clock +
 * fetch so the readiness contract is testable without a real socket.
 */
export async function waitForBoardHealth({
  port,
  timeoutMs = 30_000,
  intervalMs = 500,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
} = {}) {
  const deadline = now() + timeoutMs;
  let last = null;
  while (now() < deadline) {
    try {
      const r = await fetchImpl(`http://${BOARD_LOCAL_HOST}:${port}/api/health`);
      const body = await r.json().catch(() => null);
      if (r.ok && body?.ok === true) return { ok: true, service: body.service ?? null };
      last = `HTTP ${r.status}`;
    } catch (err) {
      last = String(err?.message ?? err).slice(0, 200);
    }
    await sleep(intervalMs);
  }
  return { ok: false, reason: last ?? "timeout" };
}

async function boardRun(opts) {
  const port = opts.port ?? BOARD_DEFAULT_PORT;
  const dataRoot = boardDataRoot({ data: opts.data ?? null });
  await mkdir(dataRoot, { recursive: true });
  const located = boardServerEntry();
  if (!located.entry) {
    throw new Error(
      [
        "facet dashboard 找不到可起的服务入口——本地看板没有起来（这不算「已启动」）。",
        "  · 仓内运行：在仓库根目录跑 node facet/cli/facet.js board（服务入口 facet/index.js）",
        "  · 发布形态：需要一个带 board 资源的完整包（含 dist/board/index.js），或重新 npm pack 构建",
        "  · 显式指定：FACET_BOARD_ENTRY=<服务入口路径>",
      ].join("\n"),
    );
  }

  console.log(tmsg("facet dashboard · 本地看板（loopback + 免登录单用户 owner@local）"));
  console.log(tmsgT("  服务入口  {0}（{1}）", [located.entry, located.origin]));
  console.log(tmsgT("  数据根    {0}（fleets.db / 波次台账都在这里）", [dataRoot]));
  const webDist = boardWebDist({ entry: located.entry });
  if (webDist) console.log(tmsgT("  页面壳    {0}", [webDist]));
  else {
    // Say it BEFORE the user opens a blank tab. The API (and thus the board's
    // write faces) is usable over HTTP; only the SPA shell is missing.
    console.log(tmsg("  页面壳    缺失——SPA 未构建（npm --prefix facet/web run build）。API 可用，打开页面会 404。"));
  }
  console.log(tmsgT("  地址      {0}", [boardUrl(port)]));

  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [located.entry], {
    env: {
      ...process.env,
      HOST: BOARD_LOCAL_HOST,
      PORT: String(port),
      FACET_DATA_ROOT: dataRoot,
      // Point the service at the shell it can actually see; absent → the service
      // keeps its own module-relative default and the page 404s (said above).
      ...(webDist ? { FACET_WEB_DIST: webDist } : {}),
      // EXPLICITLY "none", not merely unset: an inherited LOGTO_* config would
      // otherwise turn login ON and silently disable the local board.
      AUTH_MODE: "none",
    },
    stdio: "inherit",
  });
  // The board's own service child: registered so a crash of THIS process cannot
  // strand a listening service, but unregistered again in stop() — the exit hook
  // SIGKILLs, and a graceful Ctrl-C must stay a SIGTERM (the service closes its
  // DB on the way out).
  registerChildProcess(child);

  let exiting = false;
  const stop = (code) => {
    if (exiting) return;
    exiting = true;
    unregisterChildProcess(child.pid);
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    process.exit(code);
  };
  process.on("SIGINT", () => {
    console.log(tmsg("\n[facet board] Ctrl-C：停止服务…"));
    stop(0);
  });
  process.on("SIGTERM", () => stop(0));
  child.on("exit", (code, signal) => {
    if (exiting) return;
    console.log(tmsgT("[facet board] 服务退出（code={0} signal={1}）", [code ?? "null", signal ?? "null"]));
    process.exit(code ?? 1);
  });
  child.on("error", (err) => {
    console.log(tmsgT("[facet board] 服务起不来：{0}", [err?.message ?? err]));
    stop(1);
  });

  const health = await waitForBoardHealth({ port, timeoutMs: Number(process.env.FACET_BOARD_READY_MS || 30_000) });
  if (!health.ok) {
    console.log(tmsgT("[facet board] /api/health 未就绪（{0}）——不打开浏览器，也不假装在看板里。", [health.reason]));
    stop(1);
    return;
  }
  console.log(`✓ /api/health ok（service=${health.service ?? "facet"}）· ${boardUrl(port)}`);

  if (opts.noOpen) {
    console.log(tmsg("--no-open：不打开浏览器，请手动打开上面的地址。Ctrl-C 停止。"));
    return;
  }
  const { execFile } = await import("node:child_process");
  const openCmd = process.platform === "darwin" ? "open" : "xdg-open";
  execFile(openCmd, [boardUrl(port)], () => {}); // best-effort; the URL is printed above
  console.log(tmsg("已在浏览器打开看板。Ctrl-C 停止。"));
}

const isMain =
  process.argv[1] &&
  realOrSelf(fileURLToPath(import.meta.url)) === realOrSelf(path.resolve(process.argv[1]));
if (isMain) {
  // Startup hygiene (openspec 5.2): before doing any work, sweep temp residue a
  // previous crashed run left behind. Awaited but never fatal — the sweep
  // already swallows its own errors, and `facet tide …` below inherits it.
  await sweepStaleQuietly();
  try {
    // `facet tide <args…>` forwards to the tide CLI (a coding solution built ON
    // facet: same ledger, facet chat for turns). Intercepted BEFORE parseArgs so
    // tide's own flags/flags aren't eaten by facet's parser. `tide` stays its own
    // bin too; this is the "as part of facet" entry, so users need neither a
    // hardcoded wrapper nor a separate install.
    const rawArgs = process.argv.slice(2);
    if (rawArgs[0] === "tide") {
      // Resolve at RUNTIME, not build time: esbuild bundling a static import
      // would inline tide's whole closure (incl. native better-sqlite3, whose
      // dynamic require of fs throws in an ESM bundle). Package first — a
      // global install puts facet-tide beside facet — then the repo tree.
      const errors = [];
      let tideMain = null;
      for (const spec of ["@finddatatechnology/facet-tide/scripts/tide.mjs", "../../scripts/tide.mjs", "../../../scripts/tide.mjs"]) {
        try { tideMain = (await import(spec)).main; break; }
        catch (e) { errors.push(`${spec}: ${e.code ?? e.message}`); }
      }
      if (!tideMain) {
        console.error(tmsg("facet tide 需要 tide 入口——安装 @finddatatechnology/facet-tide（npm i -g @finddatatechnology/facet-tide）或在 facet 源码树里运行"));
        console.error(`  tried: ${errors.join("; ")}`);
        process.exit(2);
      }
      const code = await tideMain(rawArgs.slice(1));
      process.exit(code || 0);
    }
    const opts = parseArgs(rawArgs);
    if (opts.command === "help" || opts.command === null) {
      // Per-command help (`facet install --help`) selects ONE entry; unknown
      // names are a usage error that points back at the catalog.
      if (opts.helpFor) {
        const entry = commandByName(opts.helpFor);
        if (!entry) {
          console.error(tmsgT("未知命令「{0}」——facet help 看命令目录", [opts.helpFor]));
          process.exit(2);
        }
        console.log(opts.json ? JSON.stringify(commandHelpJson(entry), null, 2) : commandHelpText(entry));
      } else {
        // Human usage and the JSON catalog come from the same table (D3).
        console.log(opts.json ? JSON.stringify(COMMANDS.map(commandHelpJson), null, 2) : renderUsage());
      }
    }
    else if (opts.command === "version") console.log(VERSION);
    else if (opts.command === "install") await install(opts);
    else if (opts.command === "connect") await connectRun(opts);
    else if (opts.command === "provider") await providerRun(opts);
    else if (opts.command === "chat") await chatRun(opts);
    else if (opts.command === "run") await runRun(opts);
    else if (opts.command === "auth") await authRun(opts);
    else if (opts.command === "prefs") await prefs(opts);
    else if (opts.command === "router") await routerRun(opts);
    else if (opts.command === "key") await keyRun(opts);
    else if (opts.command === "harness") await harnessRun(opts);
    else if (opts.command === "bind") await bindRun(opts);
    else if (opts.command === "bridge") await bridgeRun(opts);
    else if (opts.command === "update") await update(opts);
    else if (opts.command === "uninstall") await uninstall(opts);
    else if (opts.command === "disable") await disablePack(opts);
    else if (opts.command === "enable") await enablePack(opts);
    else if (opts.command === "packs") await packsRun(opts);
    else if (opts.command === "cmd") await cmdRun(opts);
    else if (opts.command === "list") await listRun(opts);
    else if (opts.command === "search") await searchRun(opts);
    else if (opts.command === "publish") await publishRun(opts);
    else if (opts.command === "init") await initRun(opts);
    else if (opts.command === "self-test") await selfTestRun(opts);
    else if (opts.command === "doctor") await doctorRun(opts);
    else if (opts.command === "dashboard" || opts.command === "board") await boardRun(opts);
    else {
      console.error(tmsgT("未知命令：{0}\n\n{1}", [opts.command, USAGE]));
      process.exit(2);
    }
  } catch (e) {
    console.error(`facet: ${e.message}`);
    process.exit(1);
  }
}