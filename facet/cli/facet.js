#!/usr/bin/env node
// ── @finddatatechnology/facet — 千面 CLI (add-facet-platform S3; add-ecosystem-bridge) ──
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

import { chmodSync, existsSync, mkdirSync, realpathSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, stat, statfs, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
// facet-pack-deps-base 1.0: `pack deps` 要回答的是「装之前要不要先起本地基座」，
// 归类逻辑是纯函数，单独成模块以便单测（facet/cli/pack-deps.mjs）。
import { buildDependencyReport, infraVerdict } from "./pack-deps.mjs";
// 能力放哪（ability-hosting/1）：定义层只写逻辑名，部署层给端点。这里给的是「人用的入口」。
import { abilityEndpointsPath, normalizeAbilityEndpoint } from "./ability-endpoints.mjs";
import { planAbilitySet, applyAbilitySet, describeAbilityRows, probeAbilityEndpoint, ABILITY_MODE_LABEL, LOCAL_DEFAULTS } from "./ability-hosting.mjs";

import crypto from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
// facet-cli-local-host 3.1: `facet chat` runs the kernel session runtime
// (createSession + turn) in THIS process — the CLI is the host, no platform
// service in the path. Imported from the vendored tree; the published
// dependency is declared in package.json (3.4).
import { createSession, providerEnv } from "../../packages/facet-kernel/src/session.js";
// facet-init-pack-factory 5.4: both chains are db-free now (the provider-doc
// subset moved to lib/llm-provider-doc.js), so they can be static — the bundle
// carries them and `facet init --factory` works from the published package.
import { validateBlueprint as validateBlueprintChain } from "../../server/blueprint-validate.js";
import { openspecVerdict } from "../../server/tide-gate-probes.js";
import { createHarnessRegistry } from "../../packages/facet-kernel/src/harness.js";
import { createDshAdapterFactory, materializeDshProfile } from "../../packages/facet-kernel/src/dsh.js";
// facet-kernel-session-runtime 2.2 / 5.1: ACP is a HOST-owned harness adapter.
// The kernel must not import it (no host dependency in the kernel), so the CLI —
// which IS the host in this process — injects the factory. Pure module (node
// builtins only, no side effects): importing it costs nothing until a turn runs,
// and dsh-only machines never spawn it.
import { AcpHarnessAdapter } from "../../agent-runner/harness/acp.js";
import { compileSandboxPolicy, filterSandboxEnv, buildSandboxSpawnSpec, allowedDomainForUrl, allowedDomainsFromValue } from "../../lib/runtime-sandbox.js";
import { LANE, LANE_LABEL, findCapability, selectLane } from "./mcp-auth-capability.js";
import { loadBindings, upsertBinding, removeBinding, resolveBinding } from "./key-bindings.mjs";
import { resolveHarness, loadHarnessConfig, saveHarnessConfig, knownHarnessNames, harnessConfigPath } from "./harness-config.mjs";
import { t, tmsg, tmsgT, setLocale, getLocale } from "./i18n.mjs";
// Harness → wire-shape mapping for pack MCP rows. Pure, zero IO: it only sees
// the rows `acpPackMcpServers` already assembled (add-doubao-mcp-parity D1).
import { mcpRowsForHarness, harnessMcpTransport } from "./acp-mcp-rows.mjs";
import { stdioBaseEnv } from "./stdio-mcp-env.mjs";
import { probeMcpBridge, probeAbilityGateway } from "./mcp-bridge-probe.mjs";
export { probeMcpBridge, probeAbilityGateway };
import {
  ABILITY_PLAN_SCHEMA,
  abilityGatewayRow,
  buildChatAbilityPlan,
  formatAbilityMount,
  resolveChatMode,
} from "./mcp-abilities.mjs";
import { resolveLibraryMcpScript, obligationSummary } from "./acp-obligations.mjs";
import { builtinByAnyName } from "../../lib/builtin-capabilities.js";
import { recordAbilitySpawnExecution, recordAbilityExecutionOutcome } from "../../lib/ability-runtime.js";
import { openChatWorkStore, recordChatTaskPlanEvent, recordChatTaskPlanOutcome } from "../../lib/chat-task-plan.js";
import { randomUUID } from "node:crypto";
import { NO_ABILITY_MOUNT_ID } from "../../lib/ability-store.js";
import { coreAcpStdioRow, coreEnvFilePath, loadCliCoreEnvDefaults, writeCoreEnvFile } from "./core-install.mjs";
import {
  acknowledgePlatformConnections,
  loadPlatformConnections,
  platformConnectionsPath,
  resolvePlatformObligations,
  resolveYongyiCredentials,
  savePlatformConnections,
} from "./platform-connections.mjs";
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
import * as appliedLedger from "../../lib/applied-ledger.js";
import * as skillRouter from "../../skill-materialize.js";
// Pack capability without the dashboard (pack-headless D8): a role's declared
// skills resolve through the SAME function the serving plane uses
// (roleSkillReport), and the role's MCP narrowing through the SAME
// effectiveMcpTools the deploy gate uses — two surfaces, one definition.
import { roleSkillReport } from "../../lib/agent-serving.js";
import { effectiveMcpSurface, effectiveMcpTools } from "../../lib/pack-manifest.js";
import { harnessInitGateLimit, harnessProfileKey } from "../../lib/harness-failure-profiles.js";
import { budgetSkillPrompt, formatSkillPromptLine } from "../../scripts/lib/skill-prompt-budget.mjs";
// 插件清单（openspec: facet-plugin-host，ADR-0007）：CLI 与宿主共用同一份逻辑，
// 免得「命令行看到的」和「服务装上的」是两套判定。
import { createPluginHost } from "../plugin-host.js";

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
const USAGE_PREAMBLE = `facet v${VERSION} — 千面智能体安装器 / 万星调用者偏好

用法：`;

// The hand-written long notes that follow the command block (content unchanged
// from the pre-catalog USAGE string; the catalog supplies the command lines).
const GLOBAL_NOTES = `
  <packRef>  智能体 id（市场详情页可见）或含 id 的 URL；--pack 另接受本地
             manifest.json 路径或含 manifest.json 的目录（离线可用）
  --target   安装目标（CC 是别名）：写技能到目标编辑器的技能目录。不给时自动
             发现本机已装的 harness（唯一命中即用，多个列出让你选，零命中回落 claude-code）
  --project  项目级安装：写进 <dir>/<dotdir>/skills/ 而非用户级目录
  --base     千面地址（默认 ${DEFAULT_BASE}）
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
  Claude env）。--harness <catalog-id> 直接指名 catalog 里已装 ACP 入口的
  harness（claude / doubao / qwen / codex / gemini-cli …）；未安装或不支持
  ACP 的名字给出安装指引并以 exit 1 结束，不静默失败。dsh 内建路由走
  DeepSeek 的 Anthropic-Messages 兼容线：base url 需提供 /v1/messages，
  key 以 x-api-key 发送。
  前置：node 版本需满足随包 dsh 的 engines（当前 >=24.9）。

  prefs 子命令（万星调用者偏好，调用键即凭证）：
  <agent-slug>   目录页的 agent 标识（如 packs-xxxx-agent）
  --key          sub2api 调用键（sk-…）；缺省读环境变量 FACET_CALLER_KEY
  --wanxing      万星门面地址（默认 https://wanxing.finddatatech.cloud）
  --set-callback 回合完成回调：URL 与 HMAC 签名密钥（两者同设同清）
  --set-reap     上下文收割窗（分钟）；--clear 显式清除即回落平台默认

  key 子命令（模型调用键 sk-，付你自己的词元费 facet-key-provisioning）：
  provision      登一次万星词元账号 → 铸一把属于你自己的 sk- 键，存本地 0600；
                 --target 顺带写入该编辑器的 LLM 配置；--key 供无浏览器/CI 粘贴已有键
  status         看本地模型键是否在、归属哪组、是否有效（打一次 /v1/models）
  注：sk-（模型调用）与 facet connect 铸的 wgk-（工具面调用）是不同域，不能互换。

  init 子命令（facet-init-pack-factory 1.x）：扫目标仓的「远端 main」——先
  fetch 再 rev-parse origin/main，缺口判定基于远端，不信本地工作树（本地
  落后会造出假缺口）。打印基线 commit / 该基线的跟踪文件数 / 发现的 openspec
  根（每个根的 changes·archive·specs 计数），然后 exit 0。
  --repo 目标仓（缺省当前目录）、--goal 这次要立的缺口方向（2.x 会话的输入）、
  --out 草稿目录、--factory tide|default 起草工厂档。
  本命令零写盘、零草稿：蓝图草稿 + change 草案是 2.x（C1 内核会话层起
  构造师/提案岗会话），产物过 openspec validate --strict 才交付，落地走
  fleet-blueprint-studio 六段。给了 --factory 而构造师 pack 未装 → 明确报错，
  不静默降级成「只扫不草」。

目标布局（技能同为 <dotdir>/skills/<skill>/SKILL.md）：
  claude-code ~/.claude/skills/…   cursor  ~/.cursor/skills/…
  zcode       ~/.zcode/skills/…    codex   ~/.codex/skills/…
  gemini-cli  ~/.gemini/skills/…   workbuddy  ~/.workbuddy/skills/…
  （项目级均为 <dir>/<dotdir>/skills/…；workbuddy 的 MCP 配置同为 .workbuddy 下：
    用户级 ~/.workbuddy/mcp.json、项目级 <dir>/.workbuddy/mcp.json）

  update 子命令（F2.3）：按 ~/.facet/installed.json 的记录重取各包最新版——已最新
  即 no-op，升级打印 v旧 → v新；零订阅副作用（快照模型）。来源市场随记录走：
  装自哪个千面就从哪个千面更新（--base 可覆盖；老记录无 base 才回落官方并明说）。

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

  tide 子命令：facet tide <status|list|show|events|dispatch|ask|flow|closeout> …
  ——把 facet 当执行底座的编码方案（同一份 fleets.db 台账、facet chat 跑回合）。
  flow list|show|summary|resolve 查看内置开发流程模板与 change 选择；closeout 对已落地 change 做确定性归档。
  独立的 tide 命令等价于 facet tide；两者都指向同一入口。`;

export const COMMANDS = [
  {
    name: "install",
    summary: "安装一个 pack 的版本快照：技能 + 声明式模块（commands/rules/subagents/instructions）+ MCP 引用",
    usage: "  facet install <packRef> [--target claude-code|cursor|zcode|codex|gemini-cli|qwen|opencode|qoder|pi|openclaw|hermes|trae|workbuddy]\n                          [--project <dir>] [--base <url>] [--registry <url>]\n                          [--write-mcp|--no-write-mcp] [--oauth [--oauth-client <id>]]\n                          [--force|--skip-conflicts|--rename-conflicts] [--dry-run]",
    usageLines: [
      "  facet install <packRef> [--target claude-code|cursor|zcode|codex|gemini-cli|qwen|opencode|qoder|pi|openclaw|hermes|trae|workbuddy]",
      "                          [--project <dir>] [--base <url>] [--registry <url>]",
      "                          [--write-mcp|--no-write-mcp] [--oauth [--oauth-client <id>]]",
      "                          [--force|--skip-conflicts|--rename-conflicts] [--dry-run]",
    ],
    flags: [
      { flag: "<packRef>", desc: "智能体 id，或含 id 的 URL" },
      { flag: "--target <t>", desc: "安装目标；不给时自动发现本机已装的 harness" },
      { flag: "--project <dir>", desc: "项目级安装（写进 <dir>/<dotdir>/skills/）" },
      { flag: "--base <url>", desc: "千面地址" },
      { flag: "--registry <url>", desc: "注册处地址（MCP 端点与验活）" },
      { flag: "--write-mcp / --no-write-mcp", desc: "写入（或不写）目标编辑器的 MCP 连接配置" },
      { flag: "--oauth [--oauth-client <id>]", desc: "workbuddy 免键条目（写静态 oauth.clientId）" },
      { flag: "--json", desc: "机器可读的安装结果（抑制人读 prose）" },
      { flag: "--force", desc: "冲突时强制覆盖" },
      { flag: "--skip-conflicts", desc: "跳过冲突项继续安装其余部分" },
      { flag: "--rename-conflicts", desc: "冲突项自动重命名（加 pack 前缀 packname-）" },
      { flag: "--dry-run", desc: "只扫描冲突并显示 diff，不写盘" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"安装完成（部分降级时 skippedKinds[] 如实列出）","1":"pack 未找到 / 网络失败 / 参数缺失 / 冲突拒绝（默认）","2":"未知参数"},
    examples: [
      "facet install <id> --target claude-code --json",
      "facet install <id> --target workbuddy --oauth --write-mcp --json",
      "facet install <id> --force --json",
      "facet install <id> --skip-conflicts --json",
      "facet install <id> --rename-conflicts --json",
      "facet install <id> --dry-run --json",
    ],
    details: [
      "安装是版本快照：不产生订阅、不推更新。装完在 ~/.facet/installed.json 落一行，行上带该 pack 的精简 manifest，所以离线也能用 facet packs 读、facet cmd 跑。",
      "--json 输出一行结构化结果 {ok, packId, name, version, target, scope, written[], skippedKinds[], mcp[], conflicts[]}；失败是 {ok:false, error} 且退出码 1。--json 存在时不输出人读 prose。",
      "默认拒绝安装有冲突的项并报告冲突清单（类型、名称、来源 pack、本地路径）。三种策略二选一：--force 强制覆盖、--skip-conflicts 跳过冲突项、--rename-conflicts 自动重命名（加 pack 前缀）。",
      "--dry-run 只显示冲突扫描结果与 diff 预估，不写任何文件。",
      "写盘前先量盘：目标卷可用空间低于门槛（默认 1 GB，FACET_DISK_MIN_MB 可调）时直接拒绝，报「可用 X GB，需至少 Y GB」并列出可安全清理的缓存与离线安装办法——不会等到写入中途才抛 ENOSPC。--json 下该失败是 {ok:false, error:\"disk-full\", disk:{…}}。",
      "用户级安装目录跟着 FACET_HOME 走：设成非系统盘目录（如 D:\\facet-home）即可让技能/MCP 配置不落系统盘。",
    ],
  },
  {
    name: "update",
    summary: "按安装台账重取各 pack 的最新版快照（已最新即 no-op），三向合并保留本地改动",
    usage: "  facet update [packRef] [--target <t>] [--base <url>] [--dry-run]   # 重取最新版快照，三向合并（base/ours/theirs）",
    usageLines: [
      "  facet update [packRef] [--target <t>] [--base <url>] [--dry-run]   # 重取最新版快照，三向合并（base/ours/theirs）",
    ],
    flags: [
      { flag: "[packRef]", desc: "只更新这个 pack；省略则更新全部" },
      { flag: "--target <t>", desc: "只更新这个 target 的安装行" },
      { flag: "--base <url>", desc: "覆盖来源市场（缺省随安装记录）" },
      { flag: "--dry-run", desc: "只显示 diff 与冲突预估，不写盘" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"全部成功（或没有可更新的）","1":"有安装行失败（见 ✗ 行）","2":"未知参数"},
    examples: [
      "facet update",
      "facet update <id> --target claude-code",
      "facet update <id> --dry-run --json",
    ],
    details: [
      "来源随安装记录走：装自哪个千面就从哪个千面更新；老记录没有 base 才回落官方并明说。",
      "升级使用三向合并：base=旧 pack 版本（注册表缓存或本地备份）、theirs=新 pack 版本、ours=本地文件。无冲突自动合并，冲突生成 .rej 文件供人工处理，不静默覆盖。",
      "--dry-run 只显示 diff 与冲突预估，不写盘。",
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
      { flag: "--base <url>", desc: "千面地址" },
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
      { flag: "--base <url>", desc: "千面地址" },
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
    usage: "  facet connect [--key wgk-…] [--registry <url>] [--clear] [--show] [--no-open]\n                          [--platform on|off|status] [--target <harness>] [--project <dir>]\n                          [--no-guides] [--no-core]",
    usageLines: [
      "  facet connect [--key wgk-…] [--registry <url>] [--clear] [--show] [--no-open]",
      "  facet connect --platform on|off|status",
      "  facet connect [--target <harness>] [--project <dir>] [--no-guides] [--no-core]",
    ],
    flags: [
      { flag: "--key wgk-…", desc: "免交互粘贴" },
      { flag: "--registry <url>", desc: "注册处地址（验活）" },
      { flag: "--show", desc: "看已存状态" },
      { flag: "--clear", desc: "清除本地键" },
      { flag: "--no-open", desc: "不自动打开铸造页" },
      { flag: "--platform on|off|status", desc: "平台默认连接（永忆+知库）：启用 / 取消 / 查看" },
      { flag: "--target <harness>", desc: "指南与 facet-core 落进哪个 harness（缺省自动发现）" },
      { flag: "--project <dir>", desc: "项目级安装第一方指南" },
      { flag: "--no-guides", desc: "只铸键：不装 facet-guide / tide-guide 指南" },
      { flag: "--no-core", desc: "装指南但不写本地 facet-core MCP 条目" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet connect --key wgk-…",
      "facet connect --platform status",
      "facet connect --platform off",
      "facet connect --show",
    ],
    details: [
      "wgk- 是工具面调用键；install 之后可代写各编辑器的 MCP 连接配置。",
      "首次 connect/chat 会通知并默认连接永忆(fd-memory) + 知库(library)；--platform off 可主动取消，--platform on 重新启用。",
    ],
  },
  {
    name: "provider",
    summary: "配置你自己的模型凭证（BYOK），落 ~/.facet/provider.json（0600）",
    usage: "  facet provider [--base-url <url> --api-key <key> [--model <name>] [--provider <type>]] [--show] [--clear]\n                          # 你自己的模型凭证（BYOK）：落 ~/.facet/provider.json（0600）",
    usageLines: [
      "  facet provider [--base-url <url> --api-key <key> [--model <name>] [--provider <type>]] [--show] [--clear]",
      "                          # 你自己的模型凭证（BYOK）：落 ~/.facet/provider.json（0600）",
    ],
    flags: [
      { flag: "--base-url <url>", desc: "自定义兼容端点（anthropic 需 /v1/messages；openai 需 /v1/chat/completions）" },
      { flag: "--api-key <key>", desc: "你的模型 key（明文不回显）" },
      { flag: "--model <name>", desc: "默认模型" },
      { flag: "--provider <type>", desc: "openai-compatible|anthropic-compatible（缺省按端点路径/响应探测）" },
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
    usage: "  facet chat [--prompt \"...\" ] [--harness dsh|acp|<catalog-id>] [--pack <packRef> [--agent <id>]]\n                          [--mode auto|solo|coordinator] [--base-url <url> --api-key <key> --model <name>]\n                          # 在本机跑一轮会话（状态在 ~/.facet/chat）；默认内建 dsh，\n                          # 用 provider 解析出的凭证直连，不触达平台\n                          # --harness 可指名任何已装 ACP 入口的 catalog harness（codex/qwen/gemini/doubao/…）\n                          # --pack：把包的 persona+技能装进会话工作区再跑（不开控制台/IDE）\n                          # --mode：MCP tool=ability 的挂载策略。auto(默认)=有包 solo/无包 coordinator；\n                          #         solo=单窗口拿当前岗位能力；coordinator=主理人窗口，只挂 7 个控制面工具（看/查市场/装包/派发）",
    usageLines: [
      "  facet chat [--prompt \"...\" ] [--harness dsh|acp|<catalog-id>] [--pack <packRef> [--agent <id>]]",
      "                          [--mode auto|solo|coordinator] [--base-url <url> --api-key <key> --model <name>]",
      "                          # 在本机跑一轮会话（状态在 ~/.facet/chat）；默认内建 dsh，",
      "                          # 用 provider 解析出的凭证直连，不触达平台",
      "                          # --pack：把包的 persona+技能装进会话工作区再跑（不开控制台/IDE）",
      "                          # --mode：MCP tool=ability 挂载策略；auto 有包=solo/无包=coordinator",
    ],
    flags: [
      { flag: "--prompt \"…\"", desc: "单轮输入；缺省在 TTY 上进 REPL" },
      { flag: "--harness dsh|acp|<catalog-id>", desc: "dsh 内建（默认）/ 外部 ACP stdio agent（catalog 里装了的都能指名：codex、qwen、gemini、doubao…）" },
      { flag: "--pack <packRef>", desc: "把包的 persona+技能装进会话工作区再跑" },
      { flag: "--agent <id>", desc: "多岗包里选哪个岗" },
      { flag: "--mode auto|solo|coordinator", desc: "执行模式/ability 挂载策略：auto 有包→solo、无包→coordinator；solo 单窗口直接执行（岗位+义务+Core 能力）；coordinator=主理人窗口，只挂 7 个控制面 Core 工具（看已装/查市场/装包/派发），执行用 facet_core_role_dispatch 派给岗位" },
      { flag: "--work <dir>", desc: "会话在哪个目录跑（缺省 ~/.facet/chat/workspace）" },
      { flag: "--resume <sid|last>", desc: "续接同 cwd 的 ACP 会话" },
      { flag: "--base-url / --api-key / --model", desc: "显式覆盖 provider" },
      { flag: "--provider <type>", desc: "自定义端点的协议：openai-compatible|anthropic-compatible（dsh 线）" },
      { flag: "--json", desc: "输出一行结构化回合结果（含 mode/abilities）" },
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
      "--json 输出 {ok, text, stopReason, harness, model, sessionId, pack, mode, abilities, elapsedMs, usage?}，分发器读这一行。",
      "MCP tool 视为 ability：solo 按角色收窄 MCP allowlist（网关拦截 tools/list 与 tools/call），coordinator 只挂 7 个控制工具（status / packs_list / pack_show / market_list / market_search / pack_install / role_dispatch）；岗位包 MCP 与平台义务 MCP 不进入协调者窗口。",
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
    summary: "万星调用者偏好（回调 / 收割窗）",
    usage: "  facet prefs <agent-slug> [--key sk-…] [--wanxing <url>]\n                          [--set-callback <url> <secret>] [--set-reap <minutes>]\n                          [--clear callback|reap|all] [--show]",
    usageLines: [
      "  facet prefs <agent-slug> [--key sk-…] [--wanxing <url>]",
      "                          [--set-callback <url> <secret>] [--set-reap <minutes>]",
      "                          [--clear callback|reap|all] [--show]",
    ],
    flags: [
      { flag: "<agent-slug>", desc: "目录页的 agent 标识" },
      { flag: "--key sk-…", desc: "sub2api 调用键；缺省读 FACET_CALLER_KEY" },
      { flag: "--wanxing <url>", desc: "万星门面地址" },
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
    summary: "分层选 harness + ACP 偏好（模型 / 优先级 / 并发 / 子智能体）",
    usage: "  facet harness set-default <name> | set --pack <id> [--agent <id>] <name> | unset [...] | list [--json]\n  facet harness model <name> <model> | priority a,b,c | limits --total N --per k=v,... | subagents max|prefer|off\n  facet harness matrix [--target <t>] [--json]\n                          # 序：--harness > agent > pack > default > priority > dsh",
    usageLines: [
      "  facet harness set-default <name>",
      "  facet harness set --pack <id> [--agent <id>] <name>",
      "  facet harness unset [--pack <id> [--agent <id>] | --default]",
      "  facet harness list [--json]",
      "  facet harness model <name> <model>",
      "  facet harness priority a,b,c",
      "  facet harness limits [--total N] [--per name=N,...]",
      "  facet harness subagents max|prefer|off",
      "  facet harness matrix [--target <t>] [--json]",
    ],
    flags: [
      { flag: "--pack <id>", desc: "pack 级选择" },
      { flag: "--agent <id>", desc: "agent 级选择（需同时 --pack）" },
      { flag: "--default", desc: "unset 时清全局默认" },
      { flag: "--total <n>", desc: "limits：全部 harness 合计并发上限" },
      { flag: "--per <k=v,...>", desc: "limits：每 harness 并发上限（如 doubao=7,claude=5）" },
      { flag: "--target <t>", desc: "matrix：只看该安装目标的全字段" },
      { flag: "--json", desc: "matrix / list：结构化输出" },
    ],
    subcommands: [
      { name: "set-default", desc: "设全局默认 harness" },
      { name: "set", desc: "设 pack 级或 agent 级" },
      { name: "unset", desc: "清除某层" },
      { name: "list", desc: "看全部配置与有效值（--json 供脚本/看板）" },
      { name: "model", desc: "每 harness 的模型（如 doubao deepseek-v4.1-flash）" },
      { name: "priority", desc: "无显式选择时的优先顺序，取首个本机可用的" },
      { name: "limits", desc: "并发上限：总数 + 每 harness" },
      { name: "subagents", desc: "派发任务里的子智能体偏好：max|prefer|off" },
      { name: "matrix", desc: "13 个安装目标的兼容矩阵（配置文件 / 模型键 / MCP / 坑 / 自检）" },
    ],
    exitCodes: {"0":"成功","1":"失败（未知 harness 名 / 缺参数）","2":"用法错误（未知参数）"},
    examples: [
      "facet harness set-default doubao",
      "facet harness set --pack my-pack --agent reviewer qwen",
      "facet harness priority doubao,claude",
      "facet harness model claude deepseek-flash",
      "facet harness limits --total 11 --per doubao=7,claude=5",
      "facet harness subagents max",
      "facet harness list",
    ],
    details: [
    ],
  },
  {
    name: "key",
    summary: "模型调用键（sk-）：铸取 / 查看",
    usage: "  facet key provision [--target <t>] [--key sk-…] [--router <url>]\n                          [--email <e> --password <p>] [--group <id>] [--name <n>]\n  facet key status [--key sk-…] [--router <url>]",
    usageLines: [
      "  facet key provision [--target <t>] [--key sk-…] [--router <url>]",
      "                          [--email <e> --password <p>] [--group <id>] [--name <n>]",
      "  facet key status [--key sk-…] [--router <url>]",
    ],
    flags: [
      { flag: "--target <t>", desc: "顺带写入该编辑器的 LLM 配置" },
      { flag: "--key sk-…", desc: "无浏览器/CI 粘贴已有键" },
      { flag: "--router <url>", desc: "词元网关地址" },
      { flag: "--email / --password", desc: "登一次万星词元账号" },
      { flag: "--group <id>", desc: "键所属组" },
      { flag: "--name <n>", desc: "键名" },
    ],
    subcommands: [
      { name: "provision", summary: "登一次万星词元账号 → 铸一把属于你自己的 sk- 键，存本地 0600" },
      { name: "status", summary: "看本地模型键是否在、归属哪组、是否有效" },
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数）"},
    examples: [
      "facet key status",
      "facet key provision --target claude-code",
    ],
    details: [
      "sk-（模型调用）与 connect 铸的 wgk-（工具面调用）是不同域，不能互换。",
      "铸取前同样过磁盘门：键存 ~/.facet/llm-key.json（0600），盘不够时会先拒绝并给清理/离线办法，不会铸完才发现存不下。FACET_HOME 可把这套数据指到非系统盘。",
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
    summary: "扫目标仓的远端 main 出基线报告（零写盘、零草稿）",
    usage: "  facet init [--repo <dir>] [--goal \"...\"] [--out <dir>] [--factory tide|default] [--force]\n                          # 扫目标仓的远端 main 出基线报告（零写盘、零草稿）",
    usageLines: [
      "  facet init [--repo <dir>] [--goal \"...\"] [--out <dir>] [--factory tide|default] [--force]",
      "                          # 扫目标仓的远端 main 出基线报告（零写盘、零草稿）",
    ],
    flags: [
      { flag: "--repo <dir>", desc: "目标仓（缺省当前目录）" },
      { flag: "--goal \"…\"", desc: "这次要立的缺口方向" },
      { flag: "--out <dir>", desc: "草稿目录" },
      { flag: "--factory tide|default", desc: "起草工厂档（需要构造师 pack 已装）" },
      { flag: "--json", desc: "结构化报告" },
    ],
    subcommands: [
    ],
    exitCodes: {"0":"扫描完成","1":"目标仓不可读 / 工厂 pack 未装","2":"未知参数"},
    examples: [
      "facet init --repo . --json",
    ],
    details: [
      "缺口判定基于 fetch 后的 origin/main，不信本地工作树（本地落后会造出假缺口）。",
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
      "数据落盘也在这里看：FACET_HOME（没设就是默认的 ~/.facet）与实际数据目录、PLATFORM_DATA_DIR 是否缺、目标卷可用空间与写盘门槛（默认 1 GB，FACET_DISK_MIN_MB 可调）。磁盘不够时直接列可安全清理的缓存与离线安装办法。",
    ],
  },
  {
    name: "metrics",
    summary: "Facet 通用观测：collector 注册表、宿主机快照、历史与基线对比（只读除 snapshot 落快照）",
    usage: "  facet metrics <collectors|ontology|snapshot|show|history> [--json] [--store <path>] [--days N]",
    usageLines: [
      "  facet metrics collectors [--json]",
      "  facet metrics ontology [--json] [--layer <layer>]",
      "  facet metrics snapshot [--json] [--store <path>] [--retention N]",
      "  facet metrics show [--json] [--store <path>] [--days N]",
      "  facet metrics history [--json] [--store <path>] [--days N]",
    ],
    flags: [
      { flag: "--json", desc: "机器可读 JSON" },
      { flag: "--store <path>", desc: "快照存储路径（默认 ~/.facet/metrics/snapshots.json）" },
      { flag: "--days <n>", desc: "history 窗口 / show 基线窗口" },
    ],
    subcommands: [],
    exitCodes: {"0":"成功","1":"无快照或读不到","2":"未知子命令/参数"},
    examples: ["facet metrics snapshot", "facet metrics show --json"],
    details: [
      "Facet 持有通用观测底座：collector 注册表、宿主机采集、按 Asia/Shanghai 日桶的本地快照存储与基线对比。组件领域指标（例如 tide metrics）通过 collector 接入，不在 Tide 内重复建通用监控栈。",
    ],
  },
  {
    name: "slots",
    summary: "本机槽位总量、各 workstream 已派额度、租约与现场 ACP 会话数（只读）",
    usage: "  facet slots <show|leases> [--json]",
    usageLines: [
      "  facet slots show [--json]      本机槽位总量、各 workstream 已派额度、租约与现场会话数",
      "  facet slots leases [--json]    只看租约文件（用于排查 shell 重启后卡住的槽位）",
    ],
    flags: [
      { flag: "--json", desc: "机器可读 JSON" },
    ],
    subcommands: [
      { name: "show", summary: "本机槽位总量、工作流占用与租约总览" },
      { name: "leases", summary: "只看全局槽位租约文件" },
    ],
    exitCodes: {"0":"成功","1":"读取失败","2":"未知子命令/参数"},
    examples: ["facet slots show", "facet slots leases --json"],
    details: [
      "槽位总量归千面 FACET（FACET_SLOT_TOTAL / 硬件上限），Tide workstream 只是领额度的消费者；show 会把总量、在跑、名义额度、租约与现场会话数摊开，便于核对是否超配。",
    ],
  },
  {
    name: "expose",
    summary: "跨机对外入口：把某台机器上的本地端口登记为 <slug>.<domain>，按授权（private/granted/public-anonymous）转发给该机出站节点代理，默认拒绝、逐次审计",
    usage: "  facet expose <status|machine|service|grant|revoke|audit|auth|node|endpoints> [选项]",
    usageLines: [
      "  facet expose status [--hub <url>] [--json]",
      "  facet expose machine add <name> | list | rm <id> | rotate <id|name>",
      "  facet expose service add --machine <id> --name <名> --slug <slug> --upstream 127.0.0.1:8790 --mode private|granted|public-anonymous [--path /a,/b] [--ability fd-memory]",
      "  facet expose service list | rm <id|slug> | update <id|slug> [--mode …] [--path …] [--enabled true|false] [--ability <逻辑名>|none]",
      "  facet expose grant add <id|slug> --sub <主体> [--scope /path] [--ttl 秒] [--public-hub <url>] | list | revoke <grantId>",
      "  facet expose audit [--limit N]",
      "  facet expose auth | auth login --email <邮箱> --password <密码> [--bootstrap-token <令牌>]",
      "  facet expose node --machine <id> --token <nodeToken> --hub <边缘 URL|url1,url2>",
      "  facet expose node install [--machine <id> --token <nodeToken> --hub <url>] [--label <名>] [--dry-run] | status | uninstall [--purge]",
      "  facet expose endpoints sync [--config <node.json>] [--out <path>] [--dry-run]",
    ],
    flags: [
      { flag: "--hub <url>", desc: "千面地址（缺省 FACET_HUB_URL / FACET_URL / http://127.0.0.1:3155）" },
      { flag: "--cookie <facet_auth>", desc: "远程 hub 的登录会话（也可设 FACET_EXPOSE_COOKIE）" },
      { flag: "--json", desc: "机器可读 JSON" },
      { flag: "--machine <id>", desc: "service add：机器 id 或名称（必给）" },
      { flag: "--token <nodeToken>", desc: "node：machine add 返回的一次性节点密钥（exn_…，只显示一次）" },
      { flag: "--ability <逻辑名>", desc: "service add/update：把服务登记为能力端点（如 fd-memory / library；none 取消）" },
      { flag: "--config <node.json>", desc: "endpoints sync / node：节点配置（缺省读 ~/.facet/expose/node.json）" },
      { flag: "--public-hub <url>", desc: "grant add：枢纽直连链接（hubGrantUrl）里的枢纽地址，如 http://chengs-mac:3155" },
    ],
    subcommands: [
      { name: "status", summary: "总览：机器 / 服务 / grant / 最近审计" },
      { name: "machine", summary: "add <name> | list | rm <id> | rotate <id|name>：登记/列出/移除/轮换节点密钥（rotate 后旧密钥与旧连接立即失效）" },
      { name: "service", summary: "add | list | update | rm：登记/管理对外入口（slug → upstream + 授权模式）" },
      { name: "grant", summary: "add <id|slug> --sub <主体> | list | revoke <grantId>：签发/查看/撤销短时访问令牌" },
      { name: "revoke", summary: "grant revoke <grantId> 的简写" },
      { name: "audit", summary: "[--limit N]：访问审计（谁、从哪、哪条路径、ALLOW/DENY）" },
      { name: "auth", summary: "查看鉴权 provider 与登录状态；auth login 登录 local provider 拿会话 cookie" },
      { name: "node", summary: "run：前台跑出站节点代理（--hub a,b 或 node.json edges[] 可多边缘）；install / status / uninstall：装成常驻用户服务（macOS LaunchAgent / Linux systemd --user，配置 0600 在 ~/.facet/expose/node.json）" },
      { name: "endpoints", summary: "sync：凭节点凭据从 hub 拉取 expose 目录投影成 ability-endpoints/1（~/.facet/ability-endpoints.json，0600）；节点常驻运行时会定期自动同步" },
    ],
    exitCodes: {"0":"成功","1":"失败（HTTP/网络/参数/未找到）","2":"未知 expose 子命令"},
    examples: [
      "facet expose status",
      "facet expose machine add mac-mini --json",
      "facet expose machine rotate mac-mini",
      "facet expose node --machine m_… --token exn_… --hub http://127.0.0.1:3155",
      "facet expose service add --machine m_… --name 看板 --slug dash --upstream 127.0.0.1:3155 --mode private",
      "facet expose grant add dash --sub guest@example.com --ttl 600 --public-hub http://chengs-mac:3155",
      "facet expose service add --machine m_… --name 永忆 --slug fd-memory --upstream 127.0.0.1:7391 --mode private --ability fd-memory --path /mcp/fd-memory",
      "facet expose endpoints sync",
      "facet expose audit --limit 50",
    ],
    details: [
      "授权裁决在千面边缘（lib/expose-authorize.js 纯函数，默认拒绝、现读目录不缓存）：private 同账号、granted 持 Ed25519 令牌（?grant= 或 Bearer，撤销下一请求生效）、public-anonymous 必须显式 pathPrefixes 且有限流/TTL。节点代理主动出站，不需要公网 IP/入站端口。",
      "能力端点投影：带 --ability 的服务是能力端点的单一来源；同账号机器凭节点凭据（x-expose-machine + Bearer exn_…）可直达这类服务，并在 GET /api/expose/ability-endpoints 拉到 ability-endpoints/1（只有 url）。节点上 `facet expose endpoints sync` 或常驻 node 代理把它落成 ~/.facet/ability-endpoints.json（含调用头，0600），ACP 会话启动时按逻辑名挂载。",
      "枢纽直连（不依赖泛域名 DNS/TLS）：机器调用走 <hub>/api/expose/x/<slug><path>（只认同账号节点凭据、只放能力服务）；人类浏览器走 <hub>/api/expose/b/<slug><path>（正常 private 登录 / ?grant= 短链 / public-anonymous 裁决，私有页未登录会跳到 /api/expose/auth/login）。grant add 返回的 hubGrantUrl 就是给别的机器直接打开的链接。",
      "鉴权 provider 由 FACET_AUTH_MODE 配置（local 缺省 / oidc / forward-auth / tailscale / none）；本机回环直连 local/none 自动认作 owner。数据落 <DATA_ROOT>/expose/ 与 <DATA_ROOT>/auth/。",
    ],
  },
  {
    name: "verify",
    summary: "验证能力层：列出 verify abilities 并按 ability 调用同一套确定性求值（CI 证据 / UI 证据 / 指标断言）",
    usage: "  facet verify <abilities|ability> [options]",
    usageLines: [
      "  facet verify abilities [--json]",
      "  facet verify ability ci-evidence --workspace <dir> --change <changeId> [--head <sha>] [--changed-file <path> ...] [--bundle <bundle.json>] [--json]",
      "  facet verify ability ui-evidence --bundle <bundle.json> [--changed-file <path> ...] [--json]",
      "  facet verify ability metric-assertion --workspace <dir> --metric <id> --op <op> --threshold <n> [--evidence <rel>] [--change <changeId>] [--max-age-sec N] [--id <id>] [--now <ts>] [--json]",
    ],
    flags: [
      { flag: "--workspace <dir>", desc: "工作区目录（ci-evidence / metric-assertion）" },
      { flag: "--change <changeId>", desc: "change id（ci-evidence 必填；metric-assertion 可选，用于默认证据路径）" },
      { flag: "--bundle <bundle.json>", desc: "verify-evidence-bundle/1 清单路径（ui-evidence 必填；ci-evidence 可覆盖默认 bundle 路径）" },
      { flag: "--changed-file <path>", desc: "可重复：改动文件，用于 UI 证据判定" },
      { flag: "--metric <id> --op <op> --threshold <n>", desc: "metric-assertion 声明（op 支持 gt/gte/lt/lte/eq/neq 及符号别名）" },
      { flag: "--json", desc: "结构化输出" },
    ],
    subcommands: [
      { name: "abilities", summary: "列出 verify ability 注册表（id/schema/gateCheck/acceptanceKind）" },
      { name: "ability", summary: "按 ability id 求值：ci-evidence | ui-evidence | metric-assertion" },
    ],
    exitCodes: {"0":"pass 或 not_applicable","1":"fail / unknown（证据缺失、过期、校验失败等）","2":"用法或参数错误"},
    examples: [
      "facet verify abilities --json",
      "facet verify ability ci-evidence --workspace . --change my-change --json",
      "facet verify ability metric-assertion --workspace . --change my-change --metric tide.done_cards --op gte --threshold 1 --json",
    ],
    details: [
      "verify abilities 是验证证据源的统一注册表（schema verify-ability/1）：ci-evidence 包装 verify-evidence-bundle/1 与来源校验，ui-evidence 要求 UI 改动具备客户可见截图/录屏，metric-assertion 复用 facet-metrics 快照的确定性阈值校验（不调 LLM）。CLI 与 gate / acceptance probe 调同一个 evaluateVerifyAbility()，不在命令面重复实现规则。",
    ],
  },
  {
    name: "packs",
    summary: "列已装 pack（岗位 / 命令 / MCP）与单包详情——读安装台账，离线可用；可查可更新 / 按 harness 反查",
    usage: "  facet packs [--json] [--target <t>] [--outdated]\n  facet packs <packId> [--json]",
    usageLines: [
      "  facet core <status|tools|call|mcp|install>         # harness-agnostic core: CLI fallback + local stdio MCP",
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
    name: "skills",
    summary: "同步已安装的第一方能力指南（facet-guide/tide-guide）到各 harness 与 ~/.agents/skills",
    usage: "  facet skills sync [--target <harness>] [--json]",
    usageLines: [
      "  facet skills sync [--target <harness>] [--json]  # 刷新已落地的 facet-core / facet-connect / tide-onboard 等指南",
    ],
    flags: [
      { flag: "sync", desc: "子命令：从当前 CLI 自带指南重写已安装副本（幂等）" },
      { flag: "--target <harness>", desc: "只同步这个目标（如 claude-code / codex / agents）；缺省扫描所有已装指南的目录" },
      { flag: "--json", desc: "结构化输出" },
    ],
    subcommands: [
      { name: "sync", desc: "刷新所有已安装的第一方指南技能副本并更新 applied 台账" },
    ],
    exitCodes: {"0":"同步完成","1":"指南源缺失或同步失败","2":"未知子命令/参数"},
    examples: [
      "facet skills sync",
      "facet skills sync --json",
      "facet skills sync --target claude-code",
    ],
    details: [
      "升级 CLI 不会自动改写各 harness 已落地的技能副本；升级后跑一次本命令即可让既有会话读到最新 facet-core 指南（含 Core 写工具、环境快照与 ACP 自动挂载说明），不需要重新铸键。",
      "缺省同时覆盖 ~/.agents/skills 兼容目录（opencode/pi/豆包等会扫描它）。",
    ],
  },
  {
    name: "permission",
    summary: "pack 权限查询与授权（group/scope/metering）",
    usage: "  facet permission check <packRef> [--json]           # 查某 pack 需要的权限及满足情况\n  facet permission grant <packRef> <scope> [--group <id>] [--ttl <days>]  # 授予权限\n  facet permission revoke <packRef> <scope> [--group <id>]           # 撤销权限\n  facet permission list [--json]                        # 列出当前用户/组所有权限",
    usageLines: [
      "  facet permission check <packRef> [--json]           # 查某 pack 需要的权限及满足情况",
      "  facet permission grant <packRef> <scope> [--group <id>] [--ttl <days>]  # 授予权限",
      "  facet permission revoke <packRef> <scope> [--group <id>]           # 撤销权限",
      "  facet permission list [--json]                        # 列出当前用户/组所有权限",
    ],
    flags: [
      { flag: "check|grant|revoke|list", desc: "子命令" },
      { flag: "<packRef>", desc: "pack 引用（id/URL/本地 manifest）" },
      { flag: "<scope>", desc: "权限域（group/scope/metering 之一）" },
      { flag: "--group <id>", desc: "目标组 id（缺省当前用户）" },
      { flag: "--ttl <days>", desc: "授权有效期天数（grant 时）" },
      { flag: "--json", desc: "结构化输出" },
    ],
    subcommands: [
      { name: "check", desc: "列出 pack 需要的权限及当前满足情况" },
      { name: "grant", desc: "为用户/组授予权限（写注册表）" },
      { name: "revoke", desc: "撤销权限" },
      { name: "list", desc: "列出当前用户/组所有权限及过期时间" },
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/凭证/未找到）","2":"用法错误（未知参数/子命令）"},
    examples: [
      "facet permission check <packId> --json",
      "facet permission grant <packId> scope --group <gid> --ttl 30",
      "facet permission revoke <packId> metering --group <gid>",
      "facet permission list --json",
    ],
    details: [
      "权限模型沿用现有 group/scope/metering。check 读取 pack manifest 的需求声明与注册表的当前授权，对比显示 ✓/✗ 与过期时间。",
      "grant/revoke 直连注册表 API（或本地缓存），不经过 marketplace。权限注册表 API 变更仅改 CLI 适配层。",
    ],
  },
  {
    name: "hosting",
    summary: "能力放哪：一个能力三种放法（本机 / 客户自己的服务器 / 我们托管），写进部署层并真连一次",
    usage: "  facet hosting list [--json]                                  # 每个能力现在落在哪\n" +
           "  facet hosting set <name> local|self|managed [--mcp-url <u>] [--token-env <ENV>]\n" +
           "  facet hosting unset <name>                                   # 删覆盖，回落同机装配\n" +
           "  facet hosting probe <name> [--mcp-url <u>] [--json]    # initialize + tools/list",
    usageLines: [
      "  facet hosting list [--json]",
      "  facet hosting set <name> local|self|managed [--mcp-url <u>] [--token-env <ENV>]",
      "  facet hosting unset <name>",
      "  facet hosting show [--json]",
      "  facet hosting probe <name> [--mcp-url <u>] [--json]",
    ],
    flags: [
      { flag: "<sub>", desc: "list | set | unset | show | probe" },
      { flag: "<name>", desc: "能力逻辑名（fd-memory、library、steward…）" },
      { flag: "local|self|managed", desc: "放法：本机装配 / 客户自己的服务器 / 我们托管（托管必须带令牌）" },
      { flag: "--mcp-url <u>", desc: "MCP 端点（self/managed 必填；probe 可临时指定）" },
      { flag: "--token-env <ENV>", desc: "保存端点令牌的环境变量名（明文不落盘）" },
      { flag: "--key <tok>", desc: "直接给令牌（会写进 0600 的部署层文件，优先用 --token-env）" },
      { flag: "--json", desc: "结构化输出" },
    ],
    subcommands: [
      { name: "list", summary: "每个能力的来源（覆盖 / 同机默认 / 无）与模式" },
      { name: "set", summary: "选定放法并写 ~/.facet/ability-endpoints.json（0600）" },
      { name: "unset", summary: "删掉覆盖，回落到同机默认装配" },
      { name: "show", summary: "原样打印部署层注册表" },
      { name: "probe", summary: "真实连通性：initialize + tools/list（能识别假握手）" },
    ],
    exitCodes: {"0":"成功","1":"参数/端点不合法、探测失败","2":"未知参数"},
    examples: [
      "facet hosting list",
      "facet hosting set fd-memory local",
      "facet hosting set library self --mcp-url http://203.0.113.9:7392/mcp/library --token-env FACET_GATEWAY_TOKEN",
      "facet hosting probe fd-memory --json",
    ],
    details: [
      "定义层只写逻辑名（pack manifest 的 mcpServers[].registryName），部署层把它解析成真实端点；本命令改的是部署层。",
      "local = 删除覆盖，回落同机装配（永忆 127.0.0.1:49375、知库本机 stdio 脚本）；managed 必须带令牌，门在能力与工具级。",
      "probe 会额外跑 tools/list：2027-01-02 实测网关对任意名字的 initialize 都返回 200，只有 tools/list 才报「未知 server」——只看握手会把空壳当连上。",
    ],
  },
  {
    name: "pack",
    summary: "pack 依赖图与元数据查询",
    usage: "  facet pack deps <packRef> [--json]   # 打印依赖树（技能/MCP/人设）",
    usageLines: [
      "  facet pack deps <packRef> [--json]   # 打印依赖树（技能/MCP/人设）",
    ],
    flags: [
      { flag: "deps", desc: "子命令：依赖可视化" },
      { flag: "<packRef>", desc: "pack 引用（id/URL/本地 manifest/目录）" },
      { flag: "--json", desc: "结构化输出" },
    ],
    subcommands: [
      { name: "deps", desc: "读 manifest + 已装技能依赖声明，打印依赖树" },
    ],
    exitCodes: {"0":"成功","1":"失败（网络/参数/未找到）","2":"用法错误（未知参数/子命令）"},
    examples: [
      "facet pack deps <packId> --json",
      "facet pack deps ./packs/demo --json",
    ],
    details: [
      "读 pack manifest 的 skills/mcpServers/agents 声明，并结合已装技能的依赖声明（如有）组装依赖树。循环依赖会被检测并标注，不死循环。",
      "<packRef> 可以是「本地目录（读 manifest.json / pack.json）」「manifest JSON 文件」或市场 id/URL：本地优先，离线也能看自己正在做的包；只有本地路径不存在时才去市场，市场 5xx 会明说「暂时不可用」，不再误报「智能体未找到」。",
    ],
  },
  {
    name: "plugin",
    summary: "插件清单：add/remove/list/enable/disable/events（同一份核心 + 不同插件清单）",
    usage: "  facet plugin list [--json]\n  facet plugin add <目录|packId> [--force] [--json]\n  facet plugin remove <id> [--force] [--json]\n  facet plugin enable|disable <id> [--json]\n  facet plugin events [--json]",
    usageLines: [
      "  facet plugin list [--json]",
      "  facet plugin add <目录|packId> [--force] [--json]",
      "  facet plugin remove <id> [--force] [--json]",
      "  facet plugin enable|disable <id> [--json]",
      "  facet plugin events [--json]",
    ],
    flags: [
      { flag: "list", desc: "子命令：已装插件（id/版本/状态/面/声明哈希）" },
      { flag: "add <目录|packId>", desc: "子命令：从含 facetPlugin 段的 manifest 装载" },
      { flag: "remove <id>", desc: "子命令：先停用再删资产（--force 跳过停用）" },
      { flag: "enable|disable <id>", desc: "子命令：启停（热生效，不重启进程）" },
      { flag: "events", desc: "子命令：装/卸/启停的审计事件史" },
      { flag: "--json", desc: "机器可读输出" },
      { flag: "--force", desc: "add 时替换同 id；remove 时跳过停用" },
    ],
    subcommands: [
      { name: "list", desc: "读插件仓的注册表" },
      { name: "add", desc: "校验声明 → 落 staging → 换指针 → 事件" },
      { name: "remove", desc: "先 disable 再删资产" },
      { name: "enable", desc: "挂回路由组" },
      { name: "disable", desc: "摘掉路由组（路径变 404，不掉进 SPA）" },
      { name: "events", desc: "审计读面（time/operator/pluginId/declarationHash）" },
    ],
    exitCodes: {"0":"成功","1":"校验失败 / 未安装 / 参数缺失","2":"用法错误（未知子命令/参数）"},
    examples: [
      "facet plugin list",
      "facet plugin add ./my-plugin --json",
      "facet plugin add ./packs/my-pack",
      "facet plugin disable tide-dashboard",
      "facet plugin events --json",
    ],
    details: [
      "CLI 只改插件仓（注册表 + 内容），不激活插件：跑着的 facet 按注册表 mtime 在下一次请求时同步，所以命令对「没起服务」和「已经起了服务」都成立。",
      "声明纪律在 lib/plugin-contribution-spec.js：路由只能挂 /<id>/ 下、id 不能占用核心命名空间、contributes 里 tool 仍被拒。",
      "没有 manifest 的 facetPlugin 段的包不是插件——它照样可以是一个 pack，两件事互不替代。",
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
      "页面壳（SPA）来自预先构建的 dist：发布包带 dist/board/web；开源用户也可以在仓库里自己构建（npm --prefix facet/web install && npm --prefix facet/web run build → facet/web/dist），或用 FACET_WEB_DIST 指到已有构建产物。这条路径不需要登录我们的任何服务，完整步骤见 docs/local-dashboard-self-build.md。",
    ],
  },
  {
    name: "work",
    summary: "千面本地任务执行面：声明/查看/驱动 work 卡（与内核 work 路由同一本账、同一引擎）",
    usage: "  facet work <declare|list|show|ledger|pause|resume|run-now|cancel|tick|up> [options]",
    usageLines: [
      "  facet work <declare|list|show|ledger|pause|resume|run-now|cancel|tick|up> [options]",
      "                          # 本地 work 台账（~/.facet/work）与内核 work 引擎的用户面；输出为单行 JSON",
    ],
    flags: [
      { flag: "--root <dir>", desc: "work 根目录（缺省 ~/.facet/work）" },
      { flag: "--space <name>", desc: "工作空间名（缺省 local）" },
      { flag: "--holder <id>", desc: "持有者标识" },
      { flag: "--packet <pktId>", desc: "owner: 目标工作包 id" },
      { flag: "--action <claim|assign|takeover|release>", desc: "owner: claim 认领（默认 --by 本人）/ assign 转交（必须 --to）/ takeover 接管（--to 或 --by 本人 + 必填 --note 理由）/ release 释放" },
      { flag: "--to <who>", desc: "owner: 目标负责人（assign 必填；takeover 省略时默认为 --by）" },
      { flag: "--by <who>", desc: "owner/approve: 操作人（默认 operator）" },
      { flag: "--note <text>", desc: "owner/approve: 审计备注（takeover 必填）" },
      { flag: "--harness <name>", desc: "执行用的 harness" },
      { flag: "--cwd <abs dir>", desc: "执行工作目录" },
      { flag: "--now <iso|ms>", desc: "注入当前时间（测试/回放用）" },
      { flag: "--json", desc: "结构化输出（每个子命令默认也输出单行 JSON）" },
    ],
    subcommands: [
      { name: "declare", summary: "声明一张 work 卡（--card <path|json>）" },
      { name: "list", summary: "列出 work 卡" },
      { name: "show", summary: "查看单张 work 卡" },
      { name: "ledger", summary: "查看 work 台账（可按 --task 过滤）" },
      { name: "pause", summary: "暂停一张 work 卡" },
      { name: "resume", summary: "恢复一张 work 卡" },
      { name: "run-now", summary: "立即驱动一张 work 卡运行" },
      { name: "cancel", summary: "取消一张 work 卡" },
      { name: "tick", summary: "推进一轮（--once）" },
      { name: "up", summary: "常驻定时器循环驱动（--interval-ms N）" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet work list",
      "facet work ledger --json",
      "facet work tick --once",
    ],
    details: [
      "与内核 work 路由（packages/facet-kernel/src/work.js）共用同一本账（~/.facet/work）和同一引擎；harness 执行走 createSessionHarnessExecutor + ACP 会话，无可解析 ACP agent 时如实落 not_executed/no_executor。",
    ],
  },
  {
    name: "capability",
    summary: "千面能力集装配：从 pack 的能力清单按目标 + 角色 + 权限 + 预算装配最小充分集（capability-set/1 快照）",
    usage: "  facet capability <catalog|resolve> [options]",
    usageLines: [
      "  facet capability <catalog|resolve> [options]",
      "                          # 列能力原子（catalog）或按目标装配能力集快照（resolve）；输出单行 JSON",
    ],
    flags: [
      { flag: "--packs-dir <dir>", desc: "pack 目录（缺省仓库 packs/ 或 FACET_PACKS_DIR）" },
      { flag: "--goal <text>", desc: "resolve：本次会话/任务的目标文本" },
      { flag: "--role <r>", desc: "resolve：岗位名；声明了该岗位的能力必选" },
      { flag: "--require <id,id>", desc: "resolve：额外必选的能力 id（可重复）" },
      { flag: "--max-tokens <n>", desc: "resolve：上下文预算上限（缺省 8000）" },
      { flag: "--max-optional <n>", desc: "resolve：命中的可选能力上限（缺省 8）" },
      { flag: "--allow-permission <a,b>", desc: "resolve：授予的权限动作名（可重复；缺省不授予，声明了 permissions 的能力选不进）" },
      { flag: "--allow-all-permissions", desc: "resolve：授予全部权限（*）" },
      { flag: "--pack <id>", desc: "catalog：只看某个 pack 的原子" },
      { flag: "--json", desc: "结构化输出（默认也为单行 JSON）" },
    ],
    subcommands: [
      { name: "catalog", summary: "列出 pack 的能力原子（声明 + 派生）" },
      { name: "resolve", summary: "按目标装配 capability-set/1 快照（selected/deferred/excluded/budget/digest）" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      'facet capability catalog --json',
      'facet capability resolve --goal "把新需求对齐目标并判断走 deep 还是 demo" --role proposer --json',
    ],
    details: [
      "装配纯函数在 packages/facet-kernel/src/capability-assembly.js（无 IO）；宿主目录来自 lib/capability-catalog.js。能力声明写在各 pack manifest.json 的 capabilities[]，没声明的 skills/mcpServers 自动派生为 origin=derived 原子。",
    ],
  },
  {
    name: "cred",
    summary: "运维凭据的唯一读面：密文库（AES-256-GCM）+ 按主机反查 + 临时私钥直连 + 明文残留审计；裁决复用 RBAC credential.read|write",
    usage: "  facet cred <ls|get|resolve|ssh|set|rotate|rm|audit> [options]",
    usageLines: [
      "  facet cred ls [--for-host <h>] [--project <p>] [--space <s>] [--json]",
      "  facet cred get <id> [--reveal] [--json]",
      "  facet cred resolve <host> [--json]",
      "  facet cred ssh <host> [--as <user>] -- <remote command...>",
      "  facet cred set <id> --kind <ssh-key|password|token|url|note> [--host <h,..>] [--user <u>] [--port <n>] (--file <p>|--stdin)",
      "  facet cred rotate <id> (--file <p>|--stdin)",
      "  facet cred rm <id>",
      "  facet cred audit [--path <p> ...] [--json]",
    ],
    flags: [
      { flag: "--for-host <h>", desc: "ls：只看该主机可用的凭据" },
      { flag: "--reveal", desc: "get：输出明文（需 credential.read + scope 命中，否则 deny 并审计）" },
      { flag: "--as <user>", desc: "ssh：覆盖条目里的登录用户名" },
      { flag: "--file <p> / --stdin", desc: "set/rotate：凭据内容来源（口令走 stdin，避免进 history）" },
      { flag: "--verbose", desc: "把审计事件回显到 stderr（默认写 FACET_CRED_AUDIT_LOG）" },
      { flag: "--json", desc: "机器可读输出" },
    ],
    subcommands: [
      { name: "ls", summary: "只列元数据（id/kind/scope/rotatedAt），永不输出明文" },
      { name: "get", summary: "取一条；默认遮罩，--reveal 出明文" },
      { name: "resolve", summary: "按主机反查该用哪条凭据（id/user/port/candidates）" },
      { name: "ssh", summary: "解析凭据 → 临时私钥 0600 → 起 ssh → 退出即清理" },
      { name: "set", summary: "入库或覆盖一条凭据" },
      { name: "rotate", summary: "轮换一条凭据（旧值即刻失效）" },
      { name: "rm", summary: "删除一条凭据" },
      { name: "audit", summary: "扫描仍在明文保存凭据的文件" },
    ],
    exitCodes: { 0: "成功", 1: "被拒 / 未找到 / audit 发现明文残留", 2: "用法或参数缺失" },
    examples: [
      "facet cred ls",
      "facet cred resolve windows-admin",
      "facet cred ssh windows-admin -- hostname",
      "facet cred audit --path ~/finddata/secrets/ssh-config.json",
    ],
    details: [
      "库在 ~/.facet/credentials/（vault.json 只存密文，master.key 0600 只在本机）；AAD 绑定 id+kind，改 id 即解密失败。裁决调用 lib/rbac-decision.js 的 evaluate（action credential.read|write），无策略来源时只放行元数据、其余 fail-closed。迁移脚本：scripts/import-ssh-config.mjs。",
    ],
  },
  {
    name: "ability",
    summary: "本地 Ability registry 运维 CLI：校验、发布、差异/影响预览、通道/生命周期与挂载管理（HTTP 发布仍受 RBAC 约束）",
    usage: "  facet ability <validate|publish|list|show|health|events|diff|impact|channel|lifecycle|mount> [options]",
    usageLines: [
      "  facet ability validate --file <manifest.json|->",
      "  facet ability publish --file <manifest.json|-> [--channel stable] [--published-by <actor>] [--url <postgres-url>]",
      "  facet ability list",
      "  facet ability show <abilityId> [--version <version>]",
      "  facet ability health <abilityId> [--window-days <n>] [--now <iso>]",
      "  facet ability events <abilityId> [--version <v>] [--ok true|false] [--code <code>] [--limit <n>]",
      "  facet ability diff <abilityId> --from <v> --to <v>",
      "  facet ability impact <abilityId> --version <v> [--channel <name>]",
      "  facet ability channel <abilityId> --version <v> [--channel <name>] [--reason <text>] [--actor <actor>]",
      "  facet ability lifecycle <abilityId> --version <v> --status <deprecated|archived|retired> [--replaced-by <id@v>] [--reason <text>]",
      "  facet ability mount <list|refresh> [--ability-id <id>] [--agent-id <id>] [--dry-run] [--limit <n>]",
    ],
    flags: [
      { flag: "--file <path>", desc: "validate/publish：ability manifest JSON 文件路径，或 - 读取 stdin" },
      { flag: "--channel <name>", desc: "publish/channel/impact：频道名（缺省 stable）" },
      { flag: "--published-by <actor>", desc: "publish：写入审计的发布者（缺省 facet-cli）" },
      { flag: "--url <postgres-url>", desc: "覆盖本地 PG 目标（缺省 FACET_PG_URI / FACET_PG_*）" },
      { flag: "--version <version>", desc: "show/channel/lifecycle/impact：目标版本" },
      { flag: "--window-days <n> / --now <iso>", desc: "health：统计窗口天数（1..365）与固定基准时间" },
      { flag: "--version <v> / --ok <bool> / --code <code> / --limit <n>", desc: "events：按版本/结果/违规码过滤契约事件与条数上限" },
      { flag: "--from <v> / --to <v>", desc: "diff：对比基准版本和目标版本" },
      { flag: "--status <status>", desc: "lifecycle：deprecated|archived|retired" },
      { flag: "--replaced-by <id@v>", desc: "lifecycle：替代版本" },
      { flag: "--reason <text> / --actor <actor>", desc: "channel/lifecycle：审计原因与操作者" },
      { flag: "--ability-id <id> / --agent-id <id>", desc: "mount：按能力/消费方过滤" },
      { flag: "--dry-run", desc: "mount refresh：只预览不写入" },
      { flag: "--limit <n>", desc: "mount：返回上限" },
      { flag: "--json", desc: "结构化输出（默认也是单行 JSON）" },
    ],
    subcommands: [
      { name: "validate", summary: "校验 ability/1 manifest（不读写能力库）" },
      { name: "publish", summary: "通过本地 store 发布不可变版本（同内容幂等，同版本不同内容拒绝）" },
      { name: "list", summary: "列出本地能力库的 ability" },
      { name: "show", summary: "查看单个 ability 及全部已发布版本" },
      { name: "health", summary: "只读报告各版本挂载/执行/契约健康度与通道指针" },
      { name: "events", summary: "只读列出契约事件（含版本归因），可按版本/结果/违规码过滤" },
      { name: "diff", summary: "对比两个版本的契约/技能/MCP/权限差异与升级提示" },
      { name: "impact", summary: "只读预览通道切换对现有挂载的影响" },
      { name: "channel", summary: "移动通道指针（晋级/回滚）并追加审计" },
      { name: "lifecycle", summary: "追加版本生命周期关系" },
      { name: "mount", summary: "列出挂载或刷新到通道当前位置" },
    ],
    exitCodes: {"0":"成功","1":"执行失败或校验不通过（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      'facet ability validate --file ability.json',
      'facet ability publish --file ability.json --published-by local-operator',
      'facet ability show local-ops-smoke',
    ],
    details: [
      "HTTP `POST /api/abilities` 仍要求 creators/platform/admin 组身份；本命令仅面向持有本地 PG 凭据的单机运维者，复用同一 ability-store 校验与不可变版本约束，不改变 HTTP RBAC，也不提供匿名 HTTP 写入。",
    ],
  },
  {
    name: "distribute",
    summary: "pack.distribute：把一个 pack 生成可独立托管的静态分发页、各 Harness 的安装/人工步骤、分享文案与二维码",
    usage: "  facet distribute <packDir|manifest.json> [--out <dir>] [--pack-id <id>] [--targets a,b,c] [--base-url <url>] [--public-url <url>] [--publish fd-pages [--slug <slug>] [--site-id <id>]] [--telemetry [--telemetry-endpoint <url>]] [--record] [--json] [--dry-run]",
    usageLines: [
      "  facet distribute <packDir|manifest.json> [--out <dir>] [--pack-id <id>] [--targets a,b,c]",
      "                    [--base-url <url>] [--public-url <url>] [--publish fd-pages [--slug <slug>] [--site-id <id>]]",
      "                    [--telemetry [--telemetry-endpoint <url>]] [--record] [--json] [--dry-run]",
      "  facet distribute releases <list|record|show|revoke> [options]",
    ],
    flags: [
      { flag: "<packDir|manifest.json>", desc: "本地 pack 目录（读 manifest.json / pack.json）或 manifest JSON 文件" },
      { flag: "--out <dir>", desc: "输出目录（缺省 ./dist/<pack-slug>）" },
      { flag: "--pack-id <id>", desc: "覆盖 pack id（manifest 不含 id 时建议提供）" },
      { flag: "--targets <a,b,c>", desc: "分发目标；缺省 workbuddy,codex,claude-code,doubao,wechat,feishu；可选 fd-pages" },
      { flag: "--base-url <url>", desc: "千面市场地址（缺省 https://facet.finddatatech.cloud）" },
      { flag: "--public-url <url>", desc: "分发页发布后的 HTTPS 链接；提供后生成二维码与分享链接" },
      { flag: "--publish fd-pages", desc: "调用 fd-pages 管理 API 真实发布：preflight → publish/复用站点 → 回填公网 URL 重建二维码 → version upload" },
      { flag: "--slug <slug> / --site-id <id> / --ttl-hours <h>", desc: "publish：fd-pages 分享 slug、复用已有 siteId、新分享有效期（小时）" },
      { flag: "--fd-pages-cli <path>", desc: "publish：fd-pages CLI 路径（也可用 FD_PAGES_CLI；凭据读 FD_PAGES_URL / PAGES_API_TOKEN）" },
      { flag: "--telemetry / --telemetry-endpoint <url>", desc: "publish fd-pages：为发布页启用无 Cookie 访问统计（view/qr_click/copy_command），可覆盖上报端点" },
      { flag: "--record / --tenant <id> / --actor <name>", desc: "发布后写入千面 PostgreSQL 发布台账（仅 published 目标可入账；记录平台分享 expiresAt）" },
      { flag: "releases <list|record|show|revoke> [--platform]", desc: "发布台账管理：列表、登记 release.json、查看详情（含 eventStats）、撤回登记；revoke 加 --platform 会调用 fd-pages revoke 真实撤回分享后再入账" },
      { flag: "--now <iso>", desc: "固定生成时间（测试/可复现构建）" },
      { flag: "--json", desc: "结构化输出（单行 JSON）" },
      { flag: "--dry-run", desc: "只生成计划、不写盘" },
    ],
    subcommands: ["releases list", "releases record <release.json>", "releases show <releaseId>", "releases revoke <releaseId> [--reason <text>] [--platform]"],
    exitCodes: {"0":"成功（生成文件、台账操作或 dry-run 计划）","1":"参数/读取/构建/发布/台账失败（结构化错误落 stderr 或 JSON）","2":"未知参数"},
    examples: [
      'facet distribute ./packs/my-pack --out ./dist/my-pack --pack-id <packId> --public-url https://example.com/p/my-pack --json',
      'facet distribute ./packs/my-pack --publish fd-pages --telemetry --record --json',
      'facet distribute releases list --json',
      'facet distribute releases record ./dist/my-pack/release.json --json',
      'facet distribute releases revoke <releaseId> --reason "下线" --platform --json',
    ],
    details: [
      "pack.distribute 是全局 Ability（abilities/pack-distribute/pack.distribute.json）；输出 schema 为 pack-distribution-plan/1，包含 release.json、index.html、share-copy.md、targets/<target>.md 与可选 qr.svg。",
      "安装类目标复用现有 facet install（WorkBuddy / Codex / Claude Code）；静态托管走 fd-pages。没有稳定公开 API 的平台只生成导入包与人工步骤，不模拟点击、不保存凭据，也不把未真实发起的发布记成 published。",
      "发布台账（pack_distribution_releases）只接受 status=published 且带真实 publicUrl 的目标；revoke 默认只登记台账撤回（platformRevoked=false），加 --platform 或 HTTP body platform:true 才会调用 fd-pages revoke 真实撤回分享后再登记台账（platformRevoked=true）。人侧台账管理面在 /pack-distributions，展示分享有效期/过期提示、访问统计，并可勾选真实撤回。",
      "访问统计默认关闭；加 --telemetry 后在发布页嵌入无 Cookie 内联 beacon，只上报 view/qr_click/copy_command 到 POST /api/pack-distribute/events（按 IP+siteId 限流、按 siteId+shareId 归因到最新发布记录），不采集身份信息；台账详情返回 eventStats。",
      "生成的 index.html 自包含样式与脚本，不依赖千面服务；manifest 的 dashboards[].files 会原样落到 dashboard/<id>/ 以便整目录托管。",
    ],
  },
  {
    name: "goal",
    summary: "千面目标驱动自迭代控制面（goal-loop/1）：目标契约、证据候选排序、双层收敛轮次与停机决策（PG 持久化）",
    usage: "  facet goal <declare|add-candidate|list|show|status|tick|event|pause|resume|scan|drive|continue> [options]",
    usageLines: [
      "  facet goal <declare|add-candidate|list|show|status|tick|event|pause|resume|scan|drive|continue> [options]",
      "                          # 声明目标契约、追加证据候选、推进轮次（本地收敛→CI 裁决）与查看停机决策",
    ],
    flags: [
      { flag: "--file <path>", desc: "declare/add-candidate：goal-loop/1 契约或候选 JSON 文件（- 读 stdin）" },
      { flag: "--goal <id>", desc: "目标 id（add-candidate/show/status/tick/event/pause/resume/scan/drive/continue 必填；continue 也可用 --all）" },
      { flag: "--space <name>", desc: "list：按工作空间过滤" },
      { flag: "--status <status>", desc: "list：按 active|paused|completed 过滤" },
      { flag: "--type <event>", desc: "event：local_attempt_failed|local_green|ci_red|ci_green|abandon|pause" },
      { flag: "--note <text>", desc: "event/pause：附加说明" },
      { flag: "--url <postgres-url>", desc: "覆盖 PG 目标（默认 FACET_GOAL_DATABASE_URL 或共享 TIDE_PG_* 的 facet 库）" },
      { flag: "--json", desc: "结构化输出（默认也为单行 JSON）" },
    ],
    subcommands: [
      { name: "declare", summary: "声明 goal-loop/1 目标契约（目标/完成定义/非目标/预算/候选）" },
      { name: "add-candidate", summary: "追加带证据的候选缺口；已完成的 goal 自动恢复 active" },
      { name: "list", summary: "列出目标摘要与轮次统计" },
      { name: "show", summary: "查看目标契约、全部 round、统计与下一步动作" },
      { name: "status", summary: "紧凑状态（巡检/脚本用）" },
      { name: "tick", summary: "推进一拍：选最高分候选开 round，或给出暂停/完成决策" },
      { name: "event", summary: "记录本地收敛/CI 反馈/放弃/暂停事件" },
      { name: "pause", summary: "暂停目标与进行中的 round" },
      { name: "resume", summary: "恢复暂停的目标（暂停中的 round 取消，下一拍重开）" },
      { name: "scan", summary: "扫描蓝图/OpenSpec 缺口与 Artifact Ledger 缺口，追加证据候选" },
      { name: "drive", summary: "推进目标（可用 --harness 直连 ACP；--auto-continue 同进程自动续跑）" },
      { name: "continue", summary: "续跑 harness_blocked 目标；自动复用 driveContext，--all --watch 常驻巡守，--all --due-only 适合定时巡检" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet goal declare --file goal.json",
      "facet goal tick --goal mobile-work-details",
      "facet goal event --goal mobile-work-details --type local_green",
      "facet goal continue --all --watch --space tide --poll-ms 60000 --progress",
    ],
    details: [
      "内核纯函数在 lib/goal-loop.js，控制器在 lib/goal-loop-controller.js，PG 表 goal_loops/goal_rounds 由 lib/goal-loop-store.js 管理（共享 5432 实例，无 sqlite 回退）。目标状态与决策持久化后可经 GET /api/goal/loops 读取。",
    ],
  },
  {
    name: "fleet",
    summary: "跨机器 Goal Loop 部署入口（facet-fleet/1）：一份配置声明 controller 与 node，内置 init/doctor/status/up/node 生命周期，以及共享租户配额账本的 tenant-quota 运维入口",
    usage: "  facet fleet <init|doctor|status|up|node|tenant-quota> [options]",
    usageLines: [
      "  facet fleet <init|doctor|status|up|node|tenant-quota> [options]",
      "                          # 用一份 fleet.json 启动控制面常驻循环或 worker 节点，替代 per-machine 脚本",
    ],
    flags: [
      { flag: "--config <path>", desc: "facet-fleet/1 配置文件（默认 $FACET_FLEET_CONFIG 或 ~/.facet/fleet.json）" },
      { flag: "--role controller|node|all", desc: "doctor：只校验控制面、节点或两者（默认 all）" },
      { flag: "--space <name>", desc: "覆盖 controller/node 的 work space" },
      { flag: "--poll-ms <N>", desc: "up：控制面轮询 active goals 的间隔" },
      { flag: "--max-cycles <N>", desc: "up：最多跑几轮（默认 0 = 常驻）" },
      { flag: "--max-steps <N>", desc: "up：单次 goal drive 的最大步数" },
      { flag: "--goal <id>", desc: "up/status：只看指定 goal" },
      { flag: "--interval-ms <N>", desc: "node：work up 的 tick 间隔" },
    ],
    subcommands: [
      { name: "init", summary: "写入 facet-fleet/1 配置模板（不覆盖已有文件，除非 --force）" },
      { name: "doctor", summary: "校验配置字段、repo/packs 路径和 PG 连通性；不健康退出 1" },
      { name: "status", summary: "汇总 goals、work 任务状态和节点心跳" },
      { name: "up", summary: "控制面常驻：轮询 active goals 并逐个执行 goal drive" },
      { name: "node", summary: "worker 节点常驻：映射配置后调用 facet work up" },
    ],
    exitCodes: {"0":"成功","1":"执行失败或 doctor 不健康（结构化错误 JSON 落 stderr/stdout）","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet fleet init --file ~/.facet/fleet.json",
      "facet fleet doctor --config ~/.facet/fleet.json --role controller",
      "facet fleet status --config ~/.facet/fleet.json",
      "facet fleet up --config ~/.facet/fleet.json",
      "facet fleet node --config /etc/facet/fleet.json",
    ],
    details: [
      "配置 schema 与映射在 lib/fleet-config.js，常驻控制面循环在 lib/fleet-controller.js（可被万星等云端产品面直接复用的同一内核）；fleet up 调用 goal drive，fleet node 调用 work up，不复制调度状态机。",
    ],
  },
  {
    name: "plan",
    summary: "AI 执行计划（execution-plan/1）：AI 统筹给出实现方案、卡片聚类、波次、角色权限与合并收口，并可物化到 Tide",
    usage: "  facet plan <propose|list|show|validate|apply|status> [options]",
    usageLines: [
      "  facet plan <propose|list|show|validate|apply|status> [options]",
      "                          # 规划/校验/查看/物化执行计划；输出单行 JSON",
    ],
    flags: [
      { flag: "--file <path>", desc: "propose: goal JSON；validate: execution-plan/1 JSON" },
      { flag: "--repo <dir>", desc: "目标仓库（propose 收集仓库事实；apply 解析 base/branch）" },
      { flag: "--id <planId>", desc: "show/apply/status 的执行计划 id" },
      { flag: "--harness <name>", desc: "propose 调用的 facet chat harness（默认 doubao）" },
      { flag: "--model <name>", desc: "propose 调用的模型（可选）" },
      { flag: "--attempts <n>", desc: "propose 校验失败重试次数（1..3，默认 1）" },
      { flag: "--out <path>", desc: "propose 额外导出计划 JSON" },
      { flag: "--dry-run", desc: "propose 只输出规划 prompt，不调用 AI" },
      { flag: "--no-save", desc: "propose 不写入本地计划库" },
      { flag: "--base <sha>", desc: "apply 的 base commit（默认 git HEAD）" },
      { flag: "--branch <name>", desc: "apply 的分支（默认当前分支）" },
      { flag: "--wave <id>", desc: "apply 指定 wave id" },
      { flag: "--fleet <id>", desc: "apply 的 fleet 归属（默认 plan-<planId>）" },
      { flag: "--capacity <n>", desc: "apply 的 wave 并发（1..TIDE_SLOT_TARGET）" },
      { flag: "--db <path>", desc: "apply/status 的 sqlite 台账路径（缺省按 Tide PG 环境或 ~/.facet/tide.db）" },
      { flag: "--force", desc: "apply 允许对已物化计划再次物化" },
      { flag: "--json", desc: "结构化输出（默认也为单行 JSON）" },
    ],
    subcommands: [
      { name: "propose", summary: "把 goal 交给 AI 生成并校验 execution-plan/1" },
      { name: "list", summary: "列出本地保存的执行计划" },
      { name: "show", summary: "查看计划全文、摘要、波次与物化状态" },
      { name: "validate", summary: "校验一份 execution-plan/1 JSON" },
      { name: "apply", summary: "把计划物化为 Tide wave + task_ledger 卡片（含自动 merge 卡）" },
      { name: "status", summary: "结合 Tide 台账判断下一动作（run/wait/merge/done/blocked）" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet plan propose --file goal.json --repo . --harness doubao",
      "facet plan validate --file plan.json",
      "facet plan apply --id demo-plan --repo .",
      "facet plan status --id demo-plan",
    ],
    details: [
      "纯核心在 lib/execution-plan.js（权限最小化、聚类、波次、同波文件冲突门禁、自动 merge），AI 适配器在 lib/execution-plan-planner.js，本地存储在 ~/.facet/execution-plans，Tide 物化在 server/execution-plan-tide.js。只读 HTTP 面：GET /api/execution-plans 与 /api/execution-plans/:planId。",
    ],
  },
  {
    name: "surface",
    summary: "人的信息面（human-brief/1）：AI→人的统一投递信封、入口校验、处理回写与检索；场景无关的人机协作机制",
    usage: "  facet surface <validate|submit|list|show|act|search|ask|budget> [options]",
    usageLines: [
      "  facet surface <validate|submit|list|show|act|search|ask|budget> [options]",
      "                          # 投递/校验/查看/处理/检索 AI 给人安排的信息；输出单行 JSON",
    ],
    flags: [
      { flag: "--file <path>", desc: "validate/submit: human-brief/1 JSON 文件" },
      { flag: "--id <briefId>", desc: "show/act 的条目 id" },
      { flag: "--action <name>", desc: "act: seen|read|decide|do|reply|snooze|dismiss|delegate|ask_back" },
      { flag: "--option <id>", desc: "act decide: 所选选项 id" },
      { flag: "--text <text>", desc: "act reply/ask_back: 回复文本" },
      { flag: "--until <iso>", desc: "act snooze: 推迟到何时（ISO 时间）" },
      { flag: "--reason <r>", desc: "act dismiss: irrelevant|too_deep|duplicate|later" },
      { flag: "--to <who>", desc: "act delegate: 转给谁" },
      { flag: "--note <text>", desc: "act do/dismiss: 备注" },
      { flag: "--state <s>", desc: "list/search: 按状态过滤" },
      { flag: "--kind <k>", desc: "list/search: 按 kind 过滤" },
      { flag: "--owner <o>", desc: "list/search: 按收件人过滤" },
      { flag: "--needs-human", desc: "list: 只看需要人动手的条目" },
      { flag: "--open", desc: "list/search: 只看未关闭条目" },
      { flag: "--q <kw>", desc: "list/search: 关键词" },
      { flag: "--actor <who>", desc: "submit/act: 操作者标识（默认当前系统用户）" },
    ],
    subcommands: [
      { name: "validate", summary: "校验一份 human-brief/1 信封（不合格列错误码）" },
      { name: "submit", summary: "投递一条信息面条目（入口校验 + 去重 + 落库）" },
      { name: "list", summary: "列出条目 + 计数 + 注意力预算 + 过滤" },
      { name: "show", summary: "查看单条详情与处理历史" },
      { name: "act", summary: "处理回写（seen/read/decide/do/reply/snooze/dismiss/delegate/ask_back）" },
      { name: "search", summary: "关键词检索信息面条目" },
      { name: "ask", summary: "问「我现在要处理什么」：按优先级/截止排序的待处理清单与预算" },
      { name: "budget", summary: "查看打开条目的注意力预算读数" },
    ],
    exitCodes: { "0": "成功", "1": "执行失败（结构化错误 JSON 落 stderr）", "2": "未知子命令 / 参数缺失" },
    examples: [
      "facet surface validate --file brief.json",
      "facet surface submit --file brief.json",
      "facet surface list --open --needs-human",
      "facet surface act --id brief-001 --action decide --option merge",
      "facet surface ask",
    ],
    details: [
      "纯核心在 lib/human-brief.js（human-brief/1 校验 + 状态机 + 检索），本地存储在 ~/.facet/human-briefs（FACET_HUMAN_BRIEFS_DIR），HTTP 面：GET/POST /api/human-briefs 与 POST /api/human-briefs/:briefId/actions。",
    ],
  },
  {
    name: "mode",
    summary: "开发模式插件（tide-development-mode/1）：模式声明 sprint 规划来源、story 分组、辅助材料、文档计划与可选 method（阶段/门禁/角色），内核共享执行/集成/看板；可切换泵当前生效模式",
    usage: "  facet mode <list|show|validate|recommend|stats|use|init> [options]",
    usageLines: [
      "  facet mode <list|show|validate|recommend|stats|use|init> [options]",
      "                          # 列出/查看/校验/推荐/统计/切换/脚手架开发模式插件；输出单行 JSON",
    ],
    flags: [
      { flag: "--repo <dir>", desc: "仓库根目录（默认当前目录；从 <repo>/modes/<id>/mode.json 读取）" },
      { flag: "--dir <dir>", desc: "覆盖 modes 插件目录（默认 <repo>/modes；也可用 FACET_DEV_MODES_DIR）" },
      { flag: "--id <id>", desc: "show/validate 指定模式 id（默认 fast-sprint）；use 也可用位置参数 <id|none>" },
      { flag: "--file <path>", desc: "use/list/show 的 active 模式文件（默认 ~/.facet/dispatch/dev-mode，支持 TIDE_DISPATCH_DIR）" },
      { flag: "--sprint-dir <dir>", desc: "recommend/stats 读取历史 sprint 记录的目录（默认 ~/.facet/sprint 或 FACET_SPRINT_DIR）" },
      { flag: "--no-history", desc: "recommend 不读取历史 sprint 效果统计，只用关键词/来源评分" },
      { flag: "--from <baseId>", desc: "init 指定继承的基础模式（默认 fast-sprint），生成 extends 最小 manifest" },
      { flag: "--name <text>", desc: "init 设置自定义模式名称" },
      { flag: "--description <text>", desc: "init 设置自定义模式描述" },
      { flag: "--version <ver>", desc: "init 设置模式版本（默认 0.1.0）" },
      { flag: "--force", desc: "init 覆盖已存在的同名模式 manifest" },
      { flag: "--json", desc: "结构化输出（默认也为单行 JSON）" },
    ],
    subcommands: [
      { name: "list", summary: "列出可用开发模式插件及校验状态、当前 active 模式" },
      { name: "show", summary: "查看一个模式的规划策略、执行默认值、提示词与辅助材料" },
      { name: "validate", summary: "校验 manifest、材料路径与内容、documents/method/bindings；不合法返回非零" },
      { name: "recommend", summary: "按目标描述与历史 sprint 效果给内置模式排序建议（选择权交给 AI/客户；候选 history 附带 stages 阶段证据，reason 标注最低通过阶段/阻断率/均耗/高频阻断门禁）" },
      { name: "stats", summary: "按模式汇总历史 sprint 完成率、重试率、平均耗时、文档问题、门禁失败与阶段级效果（stages: 尝试/通过/阻断/失败/通过率/阻断率/平均耗时/高频阻断门禁）" },
      { name: "use", summary: "校验模式后写入 active 模式文件（~/.facet/dispatch/dev-mode），泵下一拍生效；none 关闭模式注入" },
      { name: "init", summary: "基于现有模式脚手架自定义模式（写 extends 最小 manifest，继承后校验）" },
    ],
    exitCodes: {"0":"成功","1":"执行或校验失败","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet mode list --repo .",
      "facet mode show --id fast-sprint --repo .",
      "facet mode validate --repo .",
      "facet mode recommend --goal \"做领域建模和限界上下文\" --repo .",
      "facet mode stats --sprint-dir ~/.facet/sprint",
      "facet mode use fast-sprint --repo .",
      "facet mode init acme-ability --from hybrid --name \"Acme 能力建设\" --repo .",
    ],
    details: [
      "开发模式插件目录：modes/<id>/mode.json + 辅助材料文件；schema=tide-development-mode/1。自定义模式可声明可选 extends=<baseId> 继承基础模式：planning/execution/prompt 浅合并，materials/documents/method stages/gates/roles 按 id 覆盖或追加、新条目追加，bindings 递归合并；快照带 extends/lineage 继承链并在看板展示；继承环/缺基础/越界材料 fail-closed；可用 `facet mode init <id> --from <base>` 生成最小 extends manifest。内置模式：fast-sprint（Scrum）、bdd、spec-driven、ddd、discovery、tdd、hybrid（阶段级方法组合）。manifest 可声明 documents（固定 template id/version/digest，可选输出 path 与 format=file|object；对象文档启动时初始化 instance.json 并用 object-template 校验模板 pin/blocks schema/占位符/refs/review 状态，file 文档校验存在且非空；包会话 DONE 并提交后运行器自动按真实提交、改动文件与会话结论起草未被改动的 change-summary 对象并 amend 进包提交，记录在 packet.documentAutofill，自动起草的 verification 优先采用运行器执行 verify-command 的真实回执（passed/failed 含 exit 与输出摘要），未配置 verify-command 时标 pending；已填写内容不覆盖）与 method（id/name/description/stages/gates/roles/bindings；auto 门禁 check=result-done|documents-required|documents-stage|verify-command|integration-verify 或 shell command（documents-stage 只检查 gate.stage 上的必选文档）；bindings 绑定 fd-memory keyBy/scope 与 A2A channel/notifyOn；documents[].stage 必须引用 method.stages 之一）；method 随 modeSnapshot 固定、注入工作包提示词并在 packet 完成与集成阶段执行，同时投影到 /api/tide/sprint 与 /sprint 看板（stageProgress/gateResults/documentResults）。facet sprint plan/loop 默认加载 fast-sprint 模式（仓库无 modes/ 时回退旧行为），--mode <id> 指定其他模式，--mode recommend|auto --goal \"...\" 按目标自动推荐，--mode none 显式关闭。模式选择同步写入 ~/.facet/dispatch/dev-mode（TIDE_DEV_MODE / TIDE_SPRINT_DEV_MODE 优先），供 tide-sprint-supervisor 与 /sprint 看板读取；对应技能见 tide-guide 的 tide-sprint。",
    ],
  },
  {
    name: "object-template",
    summary: "对象模板作者面（object-template/1）：脚手架、校验、不可变发布、列表、查看、版本差异与废弃替换；公司可自定义文档模板并由开发模式 documents[].template 固定引用",
    usage: "  facet object-template <init|validate|publish|list|show|diff|replace> [options]",
    usageLines: [
      "  facet object-template <init|validate|publish|list|show|diff|replace> [options]",
      "                          # 在公司/仓库对象库 objects/ 中制作并发布可追溯、不可变的自定义模板；输出单行 JSON",
    ],
    flags: [
      { flag: "--root <dir>", desc: "对象库根目录（含 registry/index.json 与 templates/；默认 --repo 时取 <repo>/objects，否则 FACET_OBJECTS_ROOT 或 <cwd>/objects）" },
      { flag: "--repo <dir>", desc: "仓库根目录（对象库为 <repo>/objects，与 mode 校验/对象文档落盘使用同一注册表）" },
      { flag: "--runtime", desc: "直接使用用户级运行态 overlay <DATA_ROOT>/objects（FACET_DATA_ROOT > DATA_ROOT > PLATFORM_DATA_DIR/facet > ./data）；publish 首次会从当前 release 内置 objects 拷贝种子，不能与 --root/--repo 同用" },
      { flag: "--version <ver>", desc: "init: 模板版本（X.Y.Z，默认 1.0.0）；发布后不可原地修改，需提升版本" },
      { flag: "--kind <kind>", desc: "init: 模板 kind（小写字母/数字/连字符，默认与 id 相同）" },
      { flag: "--object-type <type>", desc: "init: 对象类型（默认 document）" },
      { flag: "--title <text>", desc: "init: 模板标题（默认 id）" },
      { flag: "--description <text>", desc: "init: 模板描述" },
      { flag: "--dir <dir>", desc: "validate/publish 的模板包目录（也可用位置参数）" },
      { flag: "--all", desc: "validate 全量检查模板作者层：已发布模板完整性/摘要、templates 未发布孤儿" },
      { flag: "--deep", desc: "配合 validate --all：额外检查 instances 实例 refs/结构与 modes 文档计划" },
      { flag: "--force", desc: "init 覆盖已存在的模板包目录（谨慎：已发布版本应提升版本而不是覆盖）" },
      { flag: "--json", desc: "结构化输出（默认也为单行 JSON）" },
    ],
    subcommands: [
      { name: "init", summary: "在对象库 templates/<id>/<version>/ 脚手架 template.json + blocks.schema.json + prompt.md，并立即校验可发布" },
      { name: "validate", summary: "校验单个模板包目录、对象库中已发布的 id@version、或 --all 模板完整性（--deep 追加 instances/modes）" },
      { name: "publish", summary: "校验模板包并写入 registry/index.json（同版本同内容幂等，同版本不同内容拒绝）" },
      { name: "list", summary: "列出对象库中已发布模板版本及 active/deprecated 状态" },
      { name: "show", summary: "按 id[@version|@latest] 查看模板 manifest、摘要与文件清单" },
      { name: "diff", summary: "对比两个模板版本的文件与 blocks 必填/可选字段变化" },
      { name: "replace", summary: "将旧模板版本标记 deprecated 并记录 replacedBy 新版本（实例升级与模式迁移可追踪）" },
    ],
    exitCodes: { "0": "成功", "1": "校验/发布失败", "2": "未知子命令 / 参数缺失" },
    examples: [
      "facet object-template init doc-company-adr --title \"公司架构决策记录\" --repo .",
      "facet object-template validate --all --repo .",
      "facet object-template publish objects/templates/doc-company-adr/1.0.0 --repo .",
      "facet object-template init doc-company-adr --title \"公司架构决策记录\" --runtime",
      "facet object-template publish \"$FACET_DATA_ROOT/objects/templates/doc-company-adr/1.0.0\" --runtime",
      "facet object-template show doc-company-adr@1.0.0 --repo .",
      "facet object-template diff doc-company-adr@1.0.0 doc-company-adr@1.1.0 --repo .",
    ],
    details: [
      "对象库根解析顺序：--root > <--repo>/objects > --runtime > FACET_OBJECTS_ROOT > <DATA_ROOT>/objects（已存在 registry 时） > <cwd>/objects；--runtime 直接选择用户级运行态 overlay，供 /api/object-documents 读面与运行时使用，首次 publish 会先从当前 release 内置 objects 种子拷贝，再发布自定义模板，避免 overlay 遮蔽内置模板。Tide 开发模式的 documents[].template 以固定 {id, version, digest} 引用同一对象库，mode validate 会核对摘要与弃用状态。推荐流程：init 生成包 → 编辑 blocks.schema.json/prompt.md → validate <dir> → publish <dir> → 在 modes/<id>/mode.json 的 documents 中按 show 输出的 digest 固定模板并设 format=object。模板包以 Git 管理工作树内的 objects/，发布后的版本内容不可变；升级请提升版本并可用 replace 标记旧版本弃用。",
    ],
  },
  {
    name: "workstream",
    summary: "并行开发工作流（tide-workstream/1）：每个 Workstream 固定一个 mode 快照与仓库范围，按 mode 的编排策略（batch/per-item/scope-stream/exploration-round）持续领取工作项；多个 Workstream 并行共享全局槽位（TIDE_SLOT_TARGET）与串行落地锁",
    usage: "  facet workstream <create|list|show|status|pause|resume|remove|tick> [options]",
    usageLines: [
      "  facet workstream <create|list|show|status|pause|resume|remove|tick> [options]",
      "                          # 创建/查看/切换并行 mode 工作流，tick 为活跃工作流规划下一批或下一项 Run；输出单行 JSON",
    ],
    flags: [
      { flag: "--id <id>", desc: "工作流 id（create 必填，规则 ^[a-z][a-z0-9-]{1,63}$）" },
      { flag: "--mode <modeId>", desc: "绑定的开发模式（默认 fast-sprint；快照在创建时固定，不随仓库 manifest 漂移）" },
      { flag: "--repo <dir>", desc: "仓库根目录（默认当前目录）" },
      { flag: "--blueprint <id>", desc: "限定蓝图 id；不填表示全仓范围" },
      { flag: "--domain <name>", desc: "限定 blueprint domain；不填表示全仓范围" },
      { flag: "--strategy <name>", desc: "覆盖 mode 默认编排策略：batch|per-item|scope-stream|exploration-round" },
      { flag: "--max-items <n>", desc: "非 per-item 策略每个 Run 最多领取的工作项数（默认取 mode.orchestration.maxItems）" },
      { flag: "--max-slots <n>", desc: "本工作流并发上限（per-item 同时活跃的单项 Run 数；其他策略为单 Run 本地 worker 上限）" },
      { flag: "--verify-command <cmd>", desc: "绑定到本工作流的仓库验证命令（supervisor 拉起 Run 时传给 sprint loop；edit 用 --clear-verify-command 清空）" },
      { flag: "--clear-verify-command", desc: "edit 时清空工作流验证命令" },
      { flag: "--force", desc: "create 覆盖已存在同 id 工作流" },
      { flag: "--dry-run", desc: "tick 只说明将创建多少个 Run，不写记录/claim" },
    ],
    subcommands: [
      { name: "create", summary: "创建 Workstream：固定 modeSnapshot 到仓库范围（mode 的 orchestration 决定策略与标签）" },
      { name: "list", summary: "列出 Workstream 及活跃 Run、全局槽位占用" },
      { name: "show", summary: "查看单个 Workstream、快照与历史/活跃 Run" },
      { name: "status", summary: "汇总工作流、workstream Run 与全局槽位状态" },
      { name: "pause", summary: "暂停 Workstream，不再规划新 Run" },
      { name: "resume", summary: "恢复 Workstream 调度" },
      { name: "remove", summary: "删除 Workstream 配置（不删除已产生的 Run 记录）" },
      { name: "tick", summary: "按策略规划下一批/下一项 Run 并原子 claim 工作项（supervisor 与定时任务调用）" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet workstream create --id sprint-main --mode fast-sprint --repo . --blueprint my-blueprint --max-slots 10",
      "facet workstream create --id tdd-loop --mode tdd --repo . --blueprint my-blueprint --max-slots 4 --verify-command 'npm test'",
      "facet workstream edit --id tdd-loop --verify-command 'npm test'",
      "facet workstream list --repo .",
      "facet workstream tick --id tdd-loop",
    ],
    details: [
      "Workstream 是 mode 的运行主体，不是 Sprint：mode 的 orchestration 声明策略；batch 的 Run 对 fast-sprint 才叫 Sprint，per-item 的 Run 是单个工作项（如 TDD 循环/BDD 切片），scope-stream 是领域连续流，exploration-round 是探索轮。工作项通过 <dispatch>/claims 原子占用，防止多个工作流重复领取同一蓝图故事/change；workstream Run 在共享 <dispatch>/slots 租约池中占用全局槽位（TIDE_SLOT_TARGET，默认 18，可配置），落地走 <dispatch>/locks 全局串行锁避免并行合并冲突。旧 `facet sprint` 与 facet-sprint/1 记录保持兼容。",
    ],
  },
  {
    name: "sprint",
    summary: "Fast Sprint 快速迭代模式（facet-sprint/1）：由开发模式插件声明规划/分组/材料/治理模板，从实时蓝图/OpenSpec 缺口拆工作包，每包独立 worktree + 持久 ACP 会话并发执行，阶段级恢复，批次统一集成 → 批次 CI 留证 → 显式发布审批落地 main",
    usage: "  facet sprint <plan|list|show|run|loop|status|recover|ci|release|worktree|cleanup|approve|owner|judge|integrate|land> [options]",
    usageLines: [
      "  facet sprint <plan|list|show|run|loop|status|recover|ci|release|worktree|cleanup|approve|owner|judge|integrate|land> [options]",
      "                          # 实时盘点→模式规划→多会话并发→集成批次→批次 CI→显式发布；输出单行 JSON",
    ],
    flags: [
      { flag: "--repo <dir>", desc: "目标仓库（plan/loop 扫描蓝图与模式）" },
      { flag: "--mode <id|recommend|auto|none>", desc: "开发模式插件 id；缺省解析链：显式 --mode → env/active 文件（auto 走推荐）→ manifest default:true → fast-sprint；none 显式关闭模式注入" },
      { flag: "--goal <text>", desc: "配合 --mode recommend|auto：描述目标，用于推荐最匹配的开发模式" },
      { flag: "--limit <n>", desc: "plan 生成的工作包数量（1..200，默认按模式或 capacity）" },
      { flag: "--capacity <n>", desc: "run 并发会话数（1..TIDE_SLOT_TARGET，默认取 TIDE_SPRINT_CAPACITY/TIDE_SLOT_TARGET）" },
      { flag: "--blueprint <name>", desc: "plan 只扫描指定蓝图" },
      { flag: "--domain <name>", desc: "plan 只扫描指定领域" },
      { flag: "--include-changes", desc: "plan 同时纳入活跃 openspec 目录缺口（fast-sprint 模式已默认包含）" },
      { flag: "--include-planned", desc: "plan 不跳过其它 sprint 已覆盖的候选缺口" },
      { flag: "--id <sprintId>", desc: "指定/读取 sprint id" },
      { flag: "--dir <dir>", desc: "sprint 记录与 worktree 根目录（默认 ~/.facet/sprint）" },
      { flag: "--only <ids>", desc: "run/integrate 只处理指定包（逗号分隔）" },
      { flag: "--harness <name>", desc: "run 使用的 ACP harness（默认 doubao-acp）；judge 可指定评审用 harness（如 doubao）" },
      { flag: "--command <cmd>", desc: "judge: 在 packet worktree 执行的外部评审命令，stdin/env 传入 tide-judge-context/1，stdout 返回 JSON 裁决" },
      { flag: "--rubric <text>", desc: "judge: 覆盖模式声明的评审标准" },
      { flag: "--timeout-ms <n>", desc: "单会话/验收超时（毫秒）" },
      { flag: "--verify-command <cmd>", desc: "批次 CI 验证命令（run 记录为 sprint.integration.verifyCommand；不再在包内逐包执行）" },
      { flag: "--packet-verify-command <cmd>", desc: "包内定向局部验证命令（仅 targeted/full 治理允许时在包内执行并写入验证回执）" },
      { flag: "--auto-integrate / --no-auto-integrate", desc: "完成后自动串行集成（模式可提供默认值；loop 默认开启）" },
      { flag: "(removed) --auto-land / --land-remote", desc: "已移除：任务包不能自动落 main；必须走 facet sprint ci → facet sprint release --approve --by <name> [--land]" },
      { flag: "--dry-run", desc: "plan/run 只输出计划，不落盘/不发会话" },
      { flag: "--json", desc: "结构化输出（默认也为单行 JSON）" },
    ],
    subcommands: [
      { name: "plan", summary: "实时扫描蓝图/OpenSpec 缺口，加载开发模式（来源/分组/材料/并发），生成 facet-sprint/1 工作包与 sprint 记录" },
      { name: "list", summary: "列出本地 sprint 记录" },
      { name: "show", summary: "查看 sprint 全部工作包、模式快照与 story 分组" },
      { name: "run", summary: "为工作包创建独立 worktree，并发启动持久 ACP 会话（额度提示自动同会话续跑），继承模式执行默认值" },
      { name: "loop", summary: "全速模式：按模式排缺口包，按配置槽位持续补位，自动串行集成并落 main，低磁盘/系统级故障自动暂停与恢复" },
      { name: "status", summary: "查看工作包状态、会话、分支、提交、阻塞与运行态" },
      { name: "recover", summary: "阶段级恢复：复用已通过阶段与中间提交，把失败/阻断包重新入队；--reset 才重建包（清空阶段记录与重置分支后缀）" },
      { name: "cleanup", summary: "回收已集成/blocked/no_changes 等终态包 worktree（保留分支与提交）" },
      { name: "approve", summary: "批准/撤销 required manual/judge 门禁（--packet --gate [--by --note --revoke]），驱动 verify_failed ↔ awaiting_integration 状态流转并写审批审计" },
      { name: "owner", summary: "工作包人工责任面：claim 认领 / assign 转交 / takeover 接管（必须填写理由）/ release 释放；记录 owner、assignedBy/assignedAt 与 append-only ownershipLog 审计，integrated/landed/no_changes 冻结" },
      { name: "judge", summary: "执行 judge 门禁自动评审：按 gate.judge.command 或 gate.judge.harness（或 --command/--harness）运行评审器，严格解析 JSON 裁决并写入 gateApprovals/gateJudgeRuns 审计" },
      { name: "integrate", summary: "把等待集成包合并进 sprint/<id>/integration 并 git diff --check，记录集成 headSha（不逐包完整 verify；跳过仍有阻断门禁的包）" },
      { name: "ci", summary: "在集成批次精确 SHA 上运行批次 CI 并保存回执（--provider github-actions|local --workflow --remote --verify-command --observe）" },
      { name: "release", summary: "显式发布：--check 查看门禁；--approve --by <name> [--note] 记录审批（要求 CI 已通过）；--land 落地 main；缺条件抛 RELEASE_GATE_REQUIRED" },
      { name: "worktree", summary: "worktree 租约维护：facet sprint worktree sweep 清扫终态/死 PID/丢失 worktree/过期租约并 git worktree remove+prune" },
      { name: "land", summary: "显式落地 main（同样受 release 门禁约束：集成批次 + 精确 SHA passed CI + 审批；成功后记录 landedSha）" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet mode show --id fast-sprint --repo .",
      "facet mode use fast-sprint --repo .",
      "facet sprint plan --repo . --mode fast-sprint --limit 18 --capacity 18 --dry-run",
      "facet sprint plan --repo . --mode recommend --goal \"先写规格和接口契约\" --dry-run",
      "facet sprint loop --repo . --mode fast-sprint --capacity 18 --limit 200",
      "facet sprint ci --id <sprintId> --provider github-actions --workflow ci.yml",
      "facet sprint release --id <sprintId> --check && facet sprint release --id <sprintId> --approve --by alice --land",
      "facet sprint worktree sweep",
      "facet sprint status --id <sprintId>",
      "facet sprint approve --id <sprintId> --packet pkt-001 --gate <gateId> --by <who> --note '证据已复核'",
      "facet sprint owner --id <sprintId> --packet pkt-001 --action claim --by alice",
      "facet sprint judge --id <sprintId> --packet pkt-001 --gate method-review --harness doubao",
      "facet sprint integrate --id <sprintId> --verify-command 'node --test test/foo.test.mjs'",
    ],
    details: [
      "工作包来自 lib/goal-loop-scanner.js 的实时扫描（蓝图故事 + 活跃 openspec 缺口），不读历史 changes 台账。开发模式插件位于 modes/<id>/mode.json，声明 planning.sources/selection/groupBy/capacity/limit、execution 默认值、prompt、materials、可选 documents 与可选 method（阶段/门禁/角色）；材料全文以 sha256 快照进 sprint.modeSnapshot 并注入每个 packet 提示词，documents 以固定 template {id, version, digest} 声明随 modeSnapshot 与 digest 固定（模式校验核对 objects/registry；format=object 文档由运行时初始化和校验对象实例，不内置模板渲染），method 的阶段/方法/实践/门禁/角色和文档阶段绑定随快照固定并注入提示词，story 按 groupBy 分组写入 sprint.storyGroups；mode recommend 默认读取本地 sprint 记录给出历史完成率/重试率/耗时/门禁失败证据（--no-history 关闭，--sprint-dir 指定目录）。required manual/judge 门禁默认 pending 阻断，用 sprint approve（--revoke 撤销）写入带审批人/备注/时间的 gateApprovals 与 gateApprovalLog，批准最后一个阻断门禁后包回到 awaiting_integration，已集成/落地包审批冻结；judge 门禁可在 method.gates[].judge 声明外部 command 或模型 harness（command 通过 stdin/env TIDE_JUDGE_CONTEXT 接收 tide-judge-context/1，harness 走 facet chat --json），用 sprint judge 执行自动评审：仅接受严格 JSON 裁决（approved/decision + summary/findings/score），无效输出或命令失败 fail-closed 不改审批状态，成功裁决写入 gateJudgeRuns 并经同一 decideSprintGate 写 gateApprovals/gateApprovalLog；sprint integrate 跳过仍有非 integration 阻断门禁的 verify_failed 包。流程制度硬约束：每个包独立 worktree 必须持有租约（<dispatch>/worktrees/leases.json，配额跟随槽位配置，终态/死 PID/丢失/过期租约由 worktree sweep 与启动清扫回收）；状态与完成由运行时状态机与证据判定（SPRINT_RESULT DONE 仅 advisory，BLOCKED 仍阻断；workflowState/stateLog/stageStateLog/completionEvidence/preflight）；任务包不能 auto merge/land（execution.autoLand=true 判非法，run 强制 autoLand=false），批次统一 integrate → ci（回执绑定精确集成 SHA，GitHub Actions 适配器校验 github.com + gh CLI）→ release 显式审批落地 main；serial 阶段级恢复复用已通过阶段。治理模板在 workflow-templates/*.json，mode 通过 governance.template + params 可调但不可关闭不变量；每个 mode 的人类可读流程在 docs/tide/modes/<id>.md（facet mode explain 返回同源 playbook/diffFromDefault，node scripts/check-mode-docs.mjs 校验漂移）。看板：http://127.0.0.1:3155/sprint（只读 API GET /api/tide/sprint；本地 loopback 无登录模式另挂 POST /api/tide/sprint/approve 与 POST /api/tide/sprint/ownership，供看板详情直接批准/撤销 manual/judge 门禁并展示审批记录、认领/转交/接管/释放人工责任并展示 ownershipLog，托管模式只读不挂写路由）；对应技能：tide-guide 的 tide-sprint。",
    ],
  },
  {
    name: "artifact",
    summary: "产出物账本（work-artifact/1）：登记/评审/发布/归档人可读成果（架构图、规范、报告、证据包、交互页），版本绑定评审，发布需当前版本通过",
    usage: "  facet artifact <register|list|show|preview|review|publish|archive|stats> [options]",
    usageLines: [
      "  facet artifact <register|list|show|preview|review|publish|archive|stats> [options]",
      "                          # 人侧产出物账本；输出单行 JSON",
    ],
    flags: [
      { flag: "--file <path>", desc: "register: 内容文件（md/html/svg/json…）或 artifact 描述 JSON" },
      { flag: "--id <artifactId>", desc: "show/review/publish/archive 的产出物 id；register 可指定 id" },
      { flag: "--title <text>", desc: "register: 标题" },
      { flag: "--summary <text>", desc: "register: 摘要" },
      { flag: "--kind <kind>", desc: "register/list: architecture/spec/diagram/document/report/dashboard/form/record-view/evidence/interactive/code/release_note/asset/other" },
      { flag: "--audience <human|agent|both>", desc: "register: 读者，默认 human" },
      { flag: "--renderer <id>", desc: "register: markdown/diagram/html/image/evidence/json/pdf/code/link" },
      { flag: "--source <ref>", desc: "register: 来源引用，可重复（goal:tide-plan / change:xxx / card:xxx）" },
      { flag: "--evidence <ref>", desc: "register: 证据引用，可重复" },
      { flag: "--tag <tag>", desc: "register: 标签，可重复" },
      { flag: "--url <url>", desc: "register: 外部链接" },
      { flag: "--status <draft|in_review>", desc: "register: 初始状态，默认 draft" },
      { flag: "--decision <approve|reject|request_change|comment>", desc: "review: 评审决定（绑定当前 revision）" },
      { flag: "--note <text>", desc: "review/publish/archive: 说明" },
      { flag: "--tenant <id>", desc: "租户（默认 default / FACET_ARTIFACT_TENANT_ID）" },
      { flag: "--limit <n>", desc: "list: 条数上限（1..200）" },
      { flag: "--q <text>", desc: "list: 按标题/摘要搜索" },
      { flag: "--json", desc: "结构化输出（默认即为单行 JSON）" },
    ],
    subcommands: [
      { name: "register", summary: "登记或更新一份产出物；内容变化自动递增 revision 并使旧评审失效" },
      { name: "list", summary: "列出产出物、状态与统计" },
      { name: "show", summary: "查看产出物详情、评审、事件与新鲜度" },
      { name: "preview", summary: "预览当前草稿（不改动线上版本）" },
      { name: "review", summary: "对当前版本给出评审结论（approve/reject/request_change/comment）" },
      { name: "publish", summary: "发布当前版本（必须结构合规且已通过评审）" },
      { name: "archive", summary: "归档产出物" },
      { name: "stats", summary: "按类型/状态/读者汇总" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 参数缺失"},
    examples: [
      "facet artifact register --file architecture.html --title \"Tide 架构\" --kind architecture --source goal:tide",
      "facet artifact review art-demo --decision approve --note 通过",
      "facet artifact publish art-demo",
      "facet artifact list --status published",
    ],
    details: [
      "契约在 lib/artifact-ledger.js（work-artifact/1：版本/评审/发布门禁/渲染器注册表），PG 存储在 lib/artifact-ledger-store.js（work_artifacts/work_artifact_reviews/work_artifact_events，共享 5432 实例），HTTP 面在 facet/artifact-routes.js（GET/POST /api/artifacts），人类协作面在 /artifacts。",
    ],
  },
  {
    name: "msg",
    summary: "千面 agent 通讯面：一份信封多种形式（notice/topic/alert/request/ask/handoff/delegate）的收发、认领、回复、结案与卡点扫描",
    usage: "  facet msg <send|inbox|list|ack|reply|resolve|promote|scan> [options]",
    usageLines: [
      "  facet msg <send|inbox|list|ack|reply|resolve|promote|scan> [options]",
      "                          # 收件箱/发件/认领/回复/结案/晋升永忆/卡点扫描；输出单行 JSON",
    ],
    flags: [
      { flag: "--store <path>", desc: "SQLite 夹具路径（缺省走 PG facet 库，回落 ~/.facet/agent-messages.db）" },
      { flag: "--now <ms>", desc: "注入当前时间（epoch ms，测试/回放用）" },
      { flag: "--json", desc: "结构化输出（默认也是单行 JSON）" },
    ],
    subcommands: [
      { name: "send", summary: "发一条消息（--from --to --form --title [--body] [--refs] [--priority] [--due-at] [--dedupe-key]）" },
      { name: "inbox", summary: "看某地址的未结收件箱（--to <kind:id> [--limit N]）" },
      { name: "list", summary: "列消息（--state / --to / --overdue / --limit）" },
      { name: "ack", summary: "认领一条消息（ack <id> [--by <addr>]）" },
      { name: "reply", summary: "回复一条消息（reply <id> --from <addr> [--body] [--title]）" },
      { name: "resolve", summary: "结案（resolve <id> [--by <addr>] [--note <text>]），并在输出 JSON 带 promotion（resolved 结论晋升永忆，幂等）" },
      { name: "promote", summary: "重试晋升一条已结案消息到永忆（promote <id>；幂等，非候选 skipped=not_eligible，无配置 skipped=no_memory_config）" },
      { name: "scan", summary: "从 Tide 收尾发言抽取卡点并投进 role:tide-steward 收件箱" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（不存在 / 非法状态迁移等；结构化错误 JSON 落 stderr）","2":"未知子命令 / 非法地址 / 参数缺失"},
    examples: [
      "facet msg inbox --to role:tide-steward",
      "facet msg send --from role:tide-worker --to role:tide-steward --form request --title \"旧 sqlite 影子台账 vs PG 真台账\"",
      "facet msg resolve amsg_xxx --by role:tide-steward --note \"fixed in b533d62c96\"",
      "facet msg promote amsg_xxx",
      "facet msg scan --dry-run",
    ],
    details: [
      "信封 schema=facet-agent-message/v0；地址 <kind>:<id>（user/agent/role/team/topic），会话/任务 id 进 refs 不进地址。",
      "形式决定义务：notice/topic 无义务；alert/request/handoff 需 ack；ask 需 reply；delegate 需 result。状态机 open→acked→resolved、open→answered→resolved、resolved/expired→open（reopen）。",
      "存储 PG-first：同一台 5432 的 facet 库（表 agent_messages）；未配置 PG 目标时回落到 ~/.facet/agent-messages.db。同 dedupeKey 未结消息合并为 occurrences+1。",
      "resolve 之后的晋升：request/ask/handoff/delegate 且 resolution 非空的已结案消息 → 永忆 memory_write_page 一条 type=note 页（metadata 带 source=agent_messages + message_id 锚）；写前 memory_query 查锚幂等。无 CELL_MEMORY_* 配置 / 写失败时 degrade-open（promotion.ok=false），不影响结案；回滚闸 FACET_MSG_PROMOTE=0。",
    ],
  },
  {
    name: "attention",
    summary: "协作待拍板/审批队列：list/scan/metrics/create/approve/reject/assign",
    usage: "  facet attention <list|scan|metrics|create|approve|reject|assign> [options]",
    usageLines: [
      "  facet attention <list|scan|metrics|create|approve|reject|assign> [options]",
    ],
    flags: [{ flag: "--status <s>", desc: "list 过滤：pending|approved|rejected|cancelled|all" }],
    subcommands: [
      { name: "list", summary: "列出待办/审批项（可按状态、kind、关键字过滤）" },
      { name: "scan", summary: "扫描来源生成待拍板项" },
      { name: "metrics", summary: "队列计数与健康度" },
      { name: "create", summary: "手工创建待拍板项" },
      { name: "approve", summary: "批准一项" },
      { name: "reject", summary: "拒绝一项" },
      { name: "assign", summary: "指派负责人" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet attention list --status pending --json", "facet attention metrics"],
    details: [
      "待拍板/审批队列的 CLI 读面与动作；与 Core 的 facet_core_attention_list 读同一份核心。",
      "action_approval 类审批只能由已认证的人拍板；权限走 governance.approve 动作，owner 快捷通道不适用。",
    ],
  },
  {
    name: "governance",
    summary: "动作治理：RBAC 之上的动作权限 + 模式化流程 + 人工审批（action-governance/1）",
    usage: "  facet governance <modes|show|actions|validate|decide|request-approval|consume-approval> [options]",
    usageLines: [
      "  facet governance <modes|show|actions|validate|decide|request-approval|consume-approval> [options]",
    ],
    flags: [
      { flag: "--action <action>", desc: "被治理的动作 id（如 release.apply）" },
      { flag: "--resource <resource>", desc: "动作作用的资源（如 service:facet@production）" },
      { flag: "--modes <m1,m2>", desc: "显式模式；省略时按 config/governance/bindings 解析，无绑定保持现状" },
      { flag: "--rbac allow|deny", desc: "RBAC 裁决结果；未提供按 fail-closed 处理" },
    ],
    subcommands: [
      { name: "modes", summary: "列出预置与自定义治理模式" },
      { name: "show", summary: "查看单个模式定义" },
      { name: "actions", summary: "列出 Ability 动作声明（action-descriptor/1）" },
      { name: "validate", summary: "校验治理配置或单个模式/绑定/动作文件" },
      { name: "decide", summary: "评估一个动作：allow / deny / require_checks / require_approval" },
      { name: "request-approval", summary: "把 require_approval 决策写入 attention 队列生成 action_approval" },
      { name: "consume-approval", summary: "动作执行后一次性消费已批准项" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: [
      "facet governance modes",
      "facet governance show production-release-approval",
      "facet governance decide --action release.apply --resource service:facet@production --rbac allow",
    ],
    details: [
      "动作治理只叠加约束：RBAC deny 永远优先，模式不能授予或放宽权限；未知动作/坏配置 fail-closed。",
      "预置模式：autonomous / guarded / production-release-approval（L5 生产发布可选模式）/ manual-only；客户可在 config/governance/ 自定义模式与绑定。",
      "审批复用统一 attention 队列（kind=action_approval），人通过 facet attention approve/reject 或网页拍板；审批绑定 action/resource/ability/paramsDigest 与过期时间，执行后 consume 防重放。",
    ],
  },
  {
    name: "collab-memory",
    summary: "协作记忆：writeback/retry/search/list/retrievals/stats",
    usage: "  facet collab-memory <writeback|retry|search|list|retrievals|stats> [options]",
    usageLines: ["  facet collab-memory <writeback|retry|search|list|retrievals|stats> [options]"],
    flags: [{ flag: "--include-superseded", desc: "读面包含已被取代的条目" }],
    subcommands: [
      { name: "writeback", summary: "写回协作记忆" },
      { name: "retry", summary: "重试失败的写回" },
      { name: "search", summary: "检索协作记忆" },
      { name: "list", summary: "列出协作记忆" },
      { name: "retrievals", summary: "查看检索/复用回执" },
      { name: "stats", summary: "统计" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet collab-memory search --query 部署约定 --json"],
    details: ["协作记忆命令族的 CLI 入口；与 Core 的 facet_core_memory_search 同一读面。"],
  },
  {
    name: "collab-metrics",
    summary: "协作指标：snapshot/cohorts/trend/compare/catalog/token-record 等",
    usage: "  facet collab-metrics <snapshot|cohorts|trend|compare|catalog|show|token-record|token-list|tenant-audit> [options]",
    usageLines: ["  facet collab-metrics <snapshot|cohorts|trend|compare|catalog|show|token-record|token-list|tenant-audit> [options]"],
    flags: [{ flag: "--window <w>", desc: "时间窗：24h|7d|14d|30d" }],
    subcommands: [
      { name: "snapshot", summary: "生成指标快照" },
      { name: "cohorts", summary: "列出队列/分组" },
      { name: "trend", summary: "指标趋势" },
      { name: "compare", summary: "对比两代/两个配置" },
      { name: "catalog", summary: "指标目录" },
      { name: "show", summary: "查看单个 cohort" },
      { name: "token-record", summary: "记录 token 用量" },
      { name: "token-list", summary: "列出 token 用量" },
      { name: "tenant-audit", summary: "租户审计" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet collab-metrics snapshot --window 7d --json"],
    details: ["协作指标与 token 账的 CLI 入口。"],
  },
  {
    name: "collab-notifications",
    summary: "协作通知：list/emit/ack/feedback/deliver-due",
    usage: "  facet collab-notifications <list|emit|ack|feedback|deliver-due> [options]",
    usageLines: ["  facet collab-notifications <list|emit|ack|feedback|deliver-due> [options]"],
    flags: [{ flag: "--unread", desc: "只列未读通知" }],
    subcommands: [
      { name: "list", summary: "列出通知" },
      { name: "emit", summary: "发出一条通知" },
      { name: "ack", summary: "确认通知" },
      { name: "feedback", summary: "反馈 useful/noisy/muted" },
      { name: "deliver-due", summary: "投递到期的通知" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet collab-notifications list --unread --json"],
    details: ["协作通知的 CLI 读写入口。"],
  },
  {
    name: "core",
    summary: "不打开看板用 Facet Core：status/tools/call/mcp/install",
    usage: "  facet core <status|tools|call|mcp|install> [options]",
    usageLines: ["  facet core <status|tools|call|mcp|install> [options]"],
    flags: [
      { flag: "--args <json>", desc: "call 的 JSON 对象参数" },
      { flag: "--args-file <path>", desc: "从文件读 call 的 JSON 参数" },
      { flag: "--target <harness>", desc: "install 写入本地 MCP 配置的目标" },
    ],
    subcommands: [
      { name: "status", summary: "自检 Facet Core 是否接通" },
      { name: "tools", summary: "列出 facet_core_* 工具及 inputSchema" },
      { name: "call", summary: "调用一个工具，返回统一信封" },
      { name: "mcp", summary: "启动本地 stdio MCP 服务" },
      { name: "install", summary: "把 facet-core 写进 harness 本地 MCP 配置" },
    ],
    exitCodes: {"0":"成功","1":"工具返回 ok:false 或执行失败","2":"用法错误"},
    examples: ["facet core status", "facet core call facet_core_tide_status --args '{}'"],
    details: ["Facet Core 的 Bash 兜底入口；与 facet_core_* MCP 工具读写同一本账，无需打开看板。"],
  },
  {
    name: "narrative",
    summary: "持续工作叙事：list/show/sync/read/digest/export/context/projection",
    usage: "  facet narrative <list|show|sync|read|digest|export|context|projection> [options]",
    usageLines: ["  facet narrative <list|show|sync|read|digest|export|context|projection> [options]"],
    flags: [{ flag: "--id <narrativeId>", desc: "指定叙事" }],
    subcommands: [
      { name: "list", summary: "列出叙事" },
      { name: "show", summary: "查看单个叙事" },
      { name: "sync", summary: "从 goal/change/work/fleet 同步叙事" },
      { name: "read", summary: "按 seq 读取增量" },
      { name: "digest", summary: "生成里程碑/周报摘要" },
      { name: "export", summary: "导出叙事" },
      { name: "context", summary: "生成岗位上下文包" },
      { name: "projection", summary: "看板投影" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet narrative list --limit 10 --json"],
    details: ["复用智语话题投影形成跨目标工作叙事；与 Core 的 facet_core_narrative_list 同一读面。"],
  },
  {
    name: "profiles",
    summary: "交互配置档：list/show/resolve/validate/save/diff/audit/digest",
    usage: "  facet profiles <list|show|resolve|validate|save|diff|audit|digest> [options]",
    usageLines: ["  facet profiles <list|show|resolve|validate|save|diff|audit|digest> [options]"],
    flags: [{ flag: "--versions", desc: "列出多版本" }],
    subcommands: [
      { name: "list", summary: "列出配置档" },
      { name: "show", summary: "查看配置档" },
      { name: "resolve", summary: "解析生效配置" },
      { name: "validate", summary: "校验配置档" },
      { name: "save", summary: "保存配置档" },
      { name: "diff", summary: "对比两个配置档" },
      { name: "audit", summary: "审计配置变更" },
      { name: "digest", summary: "生成摘要" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet profiles list --json"],
    details: ["协作交互配置档（interaction profile）的命令入口。"],
  },
  {
    name: "standards",
    summary: "长期标准：list/show/refresh/revisions/propose/approve/reject",
    usage: "  facet standards <list|show|refresh|revisions|propose|approve|reject> [options]",
    usageLines: ["  facet standards <list|show|refresh|revisions|propose|approve|reject> [options]"],
    flags: [{ flag: "--json", desc: "机器可读输出" }],
    subcommands: [
      { name: "list", summary: "列出标准" },
      { name: "show", summary: "查看标准" },
      { name: "refresh", summary: "刷新标准投影" },
      { name: "revisions", summary: "查看修订历史" },
      { name: "propose", summary: "提出修订" },
      { name: "approve", summary: "批准修订" },
      { name: "reject", summary: "拒绝修订" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet standards list --json"],
    details: ["长期标准目录与修订流的 CLI 入口。"],
  },
  {
    name: "spec",
    summary: "规范驱动面：contract/capability/memory/perspective/interaction/runtime",
    usage: "  facet spec <contract|capability|memory|perspective|interaction|runtime> [subcommand] [options]",
    usageLines: ["  facet spec <contract|capability|memory|perspective|interaction|runtime> [subcommand] [options]"],
    flags: [{ flag: "--format <fmt>", desc: "输出 json|md" }],
    subcommands: [
      { name: "contract", summary: "契约审计（--ledger/--static，--strict）" },
      { name: "capability", summary: "能力账本与候选" },
      { name: "memory", summary: "记忆层读面" },
      { name: "perspective", summary: "视角账本投影" },
      { name: "interaction", summary: "结构化智能体交互" },
      { name: "runtime", summary: "运行时装配/执行/检查点/租约/回合" },
    ],
    exitCodes: {"0":"成功","1":"执行失败","2":"用法错误"},
    examples: ["facet spec contract --strict", "facet spec runtime list --limit 10"],
    details: ["PG-only 规范/运行时读面；默认共享 5432 facet 库。"],
  },
  {
    name: "adm",
    summary: "ADM（Ability Decision Model）命令面：决策数据集、registry 冒烟→重训、适配器登记、训练资源计划审批/封顶/对账与生效模式",
    usage: "  facet adm <dataset build|registry diff|adapter register|adapter promote|adapter rollback|plan submit|plan list|plan show|plan approve|plan reject|train|mode> [options]",
    usageLines: ["  facet adm <dataset build|registry diff|adapter register|adapter promote|adapter rollback|plan submit|plan list|plan show|plan approve|plan reject|train|mode> [options]"],
    flags: [
      { flag: "--root <dir>", desc: "work 根目录" },
      { flag: "--space <name>", desc: "工作空间" },
      { flag: "--store <url>", desc: "覆盖 work store 的 PG URL" },
      { flag: "--since <iso|ms>", desc: "dataset build：起始时间" },
      { flag: "--until <iso|ms>", desc: "dataset build：结束时间" },
      { flag: "--domain <d>", desc: "dataset build：按领域过滤" },
      { flag: "--out <dir>", desc: "dataset build：数据集输出目录" },
      { flag: "--min-label-coverage <n>", desc: "dataset build：G1 最小标签覆盖率（默认 0.8）" },
      { flag: "--max-ambiguity <n>", desc: "dataset build：G2 最大歧义率（默认 0.15）" },
      { flag: "--max-rejected <n>", desc: "dataset build：G3 最大拒收率（默认 0.05）" },
      { flag: "--packs-dir <dir>", desc: "registry diff：packs 目录（默认 repo packs/ 或 FACET_PACKS_DIR）" },
      { flag: "--probes <file>", desc: "registry diff：固定 probe 文件（默认内置 64 条）" },
      { flag: "--drop-threshold <n>", desc: "registry diff：probe 掉点阈值（默认 0.05）" },
      { flag: "--replay-ratio <n>", desc: "registry diff：重训卡 replay 比例（0.20–0.30，默认 0.25）" },
      { flag: "--kl-coefficient <n>", desc: "registry diff：KL anchor 系数（默认 0.5）" },
      { flag: "--kl-temperature <n>", desc: "registry diff：KL anchor 温度（默认 2.0）" },
      { flag: "--file <adapter.json>", desc: "adapter register：新适配器记录（parentAdapterId + trainingWindow + eval）" },
      { flag: "--id <adapterId>", desc: "adapter promote/rollback：适配器 id" },
      { flag: "--stage <shadow|canary|active>", desc: "adapter promote：目标阶段（candidate→shadow→canary→active 逐级推进）" },
      { flag: "--registry-digest <digest>", desc: "adapter promote active：覆盖当前 registryDigest（默认从 packs-dir 计算）" },
      { flag: "--to <adapterId>", desc: "adapter rollback：回滚到的旧适配器（默认 previousActiveAdapterId）" },
      { flag: "--no-derive", desc: "registry diff：只冒烟不派生重训卡" },
      { flag: "--dry-run", desc: "registry diff：不写状态/不落卡" },
      { flag: "--file <resource-plan.json>", desc: "plan submit：resource-plan/1 文件（dataset+estimate+cap=estimate×1.2+gate）" },
      { flag: "--owner <id>", desc: "plan submit：覆盖计划 owner" },
      { flag: "--actor <id>", desc: "plan approve/reject：拍板人 id（owner / collaboration owner / RBAC）" },
      { flag: "--reason <text>", desc: "plan approve/reject：拍板理由" },
      { flag: "--now <iso|ms>", desc: "plan/train：固定当前时间（可复现）" },
      { flag: "--status <status>", desc: "plan list：按状态过滤" },
      { flag: "--plan <planId|plan.json>", desc: "train：已批准的 resource-plan/1（planId 或文件路径）" },
      { flag: "--gpu-minutes <n>", desc: "train：本次训练计费 GPU 分钟（默认等于 estimate）" },
      { flag: "--no-attention", desc: "plan submit：只落盘计划，不投影 attention queue" },
      { flag: "--no-narrative", desc: "plan approve/reject：不写 work narrative 事件" },
      { flag: "--json", desc: "结构化输出（默认也为单行 JSON）" },
    ],
    subcommands: [
      { name: "dataset build", summary: "从 adm-decision/1 记录与结算事实构建 adm-dataset/1 数据集（G1–G4 质检门）" },
      { name: "registry diff", summary: "对比 packs capability registryDigest；变了先跑 50–100 条固定 probe 重放，掉点超阈值才派生重训 work 卡（20–30% 分层 replay + KL anchor）" },
      { name: "adapter register", summary: "登记重训适配器（parentAdapterId + 训练窗口）并过 eval gate；过 gate 前 active 指针不动" },
      { name: "adapter promote", summary: "把过 eval gate 的适配器按 candidate→shadow→canary→active 推进并写审计；active 要求 registryDigest 在训练覆盖内" },
      { name: "adapter rollback", summary: "把 active 指针回滚到上一个适配器，保留新旧适配器记录并写审计" },
      { name: "mode", summary: "查看生效的 FACET_ADM 模式（off|shadow|canary:<pct>|enforce）" },
      { name: "plan submit", summary: "校验 resource-plan/1（dataset 达到 minRequiredRows、estimate、cap=预估×1.2、gate），draft→pending_approval 并投影为 attention queue 的 adm.resource_plan 待批项（sourceRef/owner/deadline）" },
      { name: "plan approve", summary: "经统一 attention 队列批准 plan：幂等只出一条决策并写 agent_messages resolve，未批不产生执行" },
      { name: "plan reject", summary: "经统一 attention 队列驳回 plan，状态回写 rejected，不可再执行" },
      { name: "train", summary: "执行已批准的 plan：GPU 分钟到 cap 100% 强停为 over_budget 并发告警；结束后 actual vs estimate 写回对账，偏差 >20% 产出 estimate 修订草稿" },
    ],
    exitCodes: {"0":"成功","1":"执行失败（结构化错误 JSON 落 stderr）","2":"未知子命令 / 用法错误"},
    examples: [
      "facet adm mode",
      "facet adm dataset build --root <dir> --out <dir> --json",
      "facet adm registry diff --root <dir> --json",
      "facet adm adapter promote --id adm-next --stage canary --root <dir> --json",
      "facet adm adapter rollback --root <dir> --json",
      "facet adm plan submit --file resource-plan.json --root <dir> --json",
      "facet adm plan approve --id <planId> --actor owner@local --root <dir> --json",
      "facet adm train --plan <planId> --gpu-minutes 780 --root <dir> --json",
    ],
    details: [
      "ADM 是 learning option-scorer 轨道的构建/只读用户面；G1–G4 质检门任一失败退出非零且不写数据集包。",
      "registry diff 只在掉点超过阈值时派生重训 work 卡，且永远不会移动 active 适配器指针；只有过了 eval gate 的 adapter register 才移动指针。",
      "训练资源计划走 预估→人批→封顶→对账：plan submit 只到 pending_approval（attention kind=adm.resource_plan），未批准 train 直接拒绝；cap=estimate×1.2，GPU 分钟到 cap 100% 强停为 over_budget 并写 alerts.jsonl；对账偏差 >20% 产出 draft 修订草稿（仍需重新提交审批）。",
      "环境变量 FACET_ADM=off|shadow|canary:<0-100>|enforce；默认 off。",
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
      console.warn("[facet] --expect-json 已废弃，请用 --json");
      out.json = true;
    }
    else if (a === "--outdated") out.outdated = true;
    else if (a === "--new") out.fresh = true;
    else if (a === "--total") out.total = rest.shift();
    else if (a === "--per") out.per = rest.shift();
    else if (a === "--priority") out.priorityList = rest.shift();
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
    else if (a === "--no-core") out.noCore = true;
    else if (a === "--oauth") out.oauth = true;
    else if (a === "--force") out.force = true;
    else if (a === "--skip-conflicts") out.skipConflicts = true;
    else if (a === "--rename-conflicts") out.renameConflicts = true;
    else if (a === "--oauth-client") out.oauthClient = rest.shift();
    else if (a === "--platform") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--platform 需要 on|off|status"));
      out.platform = v;
    }
    else if (a === "--refresh") out.refresh = true;
    else if (a === "--self-test") out.selfTest = true;
    else if (a === "--server") out.server = rest.shift();
    else if (a === "--auth-url") out.authUrl = rest.shift();
    else if (a === "--router") out.router = rest.shift();
    else if (a === "--task") out.task = rest.shift();
    else if (a === "--model") out.model = rest.shift();
    else if (a === "--provider") out.provider = rest.shift();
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
    else if (a === "--mode") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--mode 需要一个值：auto|solo|coordinator"));
      out.mode = v;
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
    else if (a === "--ttl") out.ttl = rest.shift();
    // 能力放哪（facet hosting）：MCP 端点与令牌来源。放法本身是位置参数，不占 --mode；
    // 也不用 --endpoint（那是 A2A 端点的旗标）。
    else if (a === "--mcp-url") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--mcp-url 需要一个值（MCP 端点地址）"));
      out.mcpUrl = v;
    }
    else if (a === "--token-env") {
      const v = rest.shift();
      if (v === undefined || v === "" || v.startsWith("--")) throw new Error(tmsg("--token-env 需要一个值（保存令牌的环境变量名）"));
      out.tokenEnv = v;
    }
    else if (a === "--name") out.keyName = rest.shift();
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
    else if (!a.startsWith("-") && out.command === "harness" && (out.harnessArgs ?? []).length < 3) {
      out.harnessArgs = [...(out.harnessArgs ?? []), a];
    }
    else if (!a.startsWith("-") && out.command === "plugin" && (out.pluginArgs ?? []).length < 2) {
      out.pluginArgs = [...(out.pluginArgs ?? []), a];
    }
    // `facet pack deps <id>` / `facet permission check <id>` / `facet skills sync <ref>`
    // / `facet key provision` 都要两个位置参数（子命令 + 目标）。以前第一个位置参数
    // 抢走 packRef，第二个直接撞进「未知参数」，于是文档里写的 `pack deps <id>` 根本跑
    // 不通（0.5.6~0.5.8 一直如此）。这里给这几个命令单独攒位置参数，后面统一拆。
    else if (!a.startsWith("-") && (out.command === "pack" || out.command === "permission" || out.command === "skills" || out.command === "key" || out.command === "hosting") && (out.subArgs ?? []).length < (out.command === "permission" || out.command === "hosting" ? 3 : 2)) {
      out.subArgs = [...(out.subArgs ?? []), a];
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
    if (args[2] != null) out.modelName = args[2]; // `harness model <name> <model>`
    out.harnessArgs = undefined;
  }
  // `facet help <cmd>` means the same thing as `facet <cmd> --help`.
  if (out.command === "help" && out.packRef) {
    out.helpFor = out.packRef;
    out.packRef = null;
  }
  // `facet key|permission|pack|skills <sub> [ref]` — 第一个位置参数是子命令，
  // 第二个是目标（packRef）。普通命令仍然只接一个位置参数（多余的就是误输入）。
  if (out.command === "key" || out.command === "permission" || out.command === "pack" || out.command === "skills" || out.command === "hosting") {
    const args = out.subArgs ?? [];
    if (args.length > 0) {
      out.subcommand = args[0];
      out.packRef = args[1] ?? null;
      // `facet permission grant <packRef> <scope>` 的 scope 是第三个位置参数，
      // permissionGrant 从 opts.args[0] 读，这里原样递过去。
      if ((out.command === "permission" || out.command === "hosting") && args[2] != null) out.args = [args[2]];
    }
    out.subArgs = undefined;
  }
  // `facet plugin <sub> [ref]` — 位置参数最多两个：子命令 + 目标。
  if (out.command === "plugin") {
    const args = out.pluginArgs ?? [];
    out.subcommand = args[0] ?? "list";
    if (args[1] != null) out.packRef = args[1];
    out.pluginArgs = undefined;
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
  // Repo packs FIRST: in a checkout they are the truth, and a stale
  // dist/guides/ copy (missing a skill added since the last build) must not
  // shadow them — that made capability-guides fail locally on 2026-12-11
  // while CI (fresh tree, no dist) passed. A published package has no
  // packs/ dir, so it still falls back to the bundled copy.
  for (const cand of [
    path.join(here, "..", "..", "packs"), // repo checkout: facet/cli -> <repo>/packs
    path.join(here, "guides"),             // bundled CLI: facet/cli/dist/guides
    path.join(here, "dist", "guides"),     // published package layout: dist/facet.js
  ]) {
    if (existsSync(path.join(cand, "facet-guide", "manifest.json"))) return cand;
  }
  return null;
}

// New capability = add a name here + a packs/<name>/ dir; landing is generic.
export const FIRST_PARTY_GUIDES = Object.freeze(["facet-guide", "tide-guide"]);

// ── Onboarding surface (tide-portable-onboarding D3) ───────────────────────
// The guides assume a `tide` binary; nothing guarantees it is on PATH. These
// four helpers are the single source for the three moments a user/AI actually
// reads: `facet connect` output, `facet doctor`, and the skills themselves.
// Pure (probes are injected) so the tests never depend on this machine's PATH.

/** Entry ladder: which prefix to type, decided — not executed. */
export function tideEntryLadder({ hasTide = false, hasFacet = false } = {}) {
  if (hasTide) return { command: "tide", via: "tide", argsPrefix: [] };
  if (hasFacet) return { command: "facet tide", via: "facet", argsPrefix: ["tide"] };
  return { command: "npx --yes @finddatatechnology/facet tide", via: "npx", argsPrefix: ["tide"] };
}

/** The `facet connect` next-step block (human prose; `--json` never calls it). */
export function onboardingNextSteps({ entry = null } = {}) {
  const e = entry && typeof entry === "object" ? entry : tideEntryLadder({});
  const base = String(e.command ?? "tide");
  const alias = e.via === "tide" ? "（facet tide status 等价）" : "";
  return [
    "下一步（装完先自检，再派发）：",
    "  · facet doctor                        # 环境体检：缺什么、下一步敲什么",
    `  · ${base} status                      # 看波次与任务${alias}`,
    "  · 让 AI 跑 tide-onboard 技能           # 入口三级探测 + 档位判定（命令/工具/对话）",
  ].join("\n");
}

/**
 * One `facet doctor` row: ok=true when `tide` is on PATH, ok=null (advisory)
 * when only the equivalent entries are reachable. An advisory never decides
 * the exit code — the machine face stays `--json` + exit status.
 */
export function doctorTideRow({ hasTide = false, hasFacet = true } = {}) {
  if (hasTide) return { ok: true, label: "tide 入口：tide（PATH）", next: null };
  const prefix = hasFacet ? "facet tide" : "npx --yes @finddatatechnology/facet tide";
  return {
    ok: null,
    label: `tide 入口：${prefix}（等价；tide 不在 PATH）`,
    next: hasFacet
      ? "想直接敲 tide：npm i -g @finddatatechnology/facet（自带 tide 子命令）；不装就一律用 facet tide …；开局先读 tide-onboard 技能"
      : "npm i -g @finddatatechnology/facet，或每次用 npx --yes @finddatatechnology/facet tide …（需网络）；开局先读 tide-onboard 技能",
  };
}

/** Recursive byte copy; returns every file path written. */
function copyTreeSync(fromDir, toDir) {
  const out = [];
  const walk = (src, dest) => {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, entry.name);
      const d = path.join(dest, entry.name);
      if (entry.isDirectory()) { walk(s, d); continue; }
      if (!entry.isFile()) continue;
      writeFileSync(d, readFileSync(s));
      out.push(d);
    }
  };
  walk(fromDir, toDir);
  return out;
}

/**
 * Land a first-party skill's aux tree next to its SKILL.md: `references/**`
 * from the pack source (the agent-only flag tables live there, never in the
 * human SKILL body) plus any declared `skill.files`. Returns the paths written
 * so install can report them and the applied ledger hashes the whole tree
 * (uninstall then retracts the whole dir, not just SKILL.md).
 */
export function copySkillAux({ pack = null, skill = null, skillDir = "" } = {}) {
  const landed = [];
  if (!skillDir) return landed;
  const name = String(skill?.name ?? "");
  const sourceDir = pack?.source?.kind === "local" ? String(pack.source.dir ?? "") : "";
  if (name && sourceDir) {
    const from = [
      path.join(sourceDir, "skills", name, "references"),
      path.join(sourceDir, name, "references"),
    ].find((p) => existsSync(p) && statSync(p).isDirectory());
    if (from) landed.push(...copyTreeSync(from, path.join(skillDir, "references")));
  }
  const files = skill?.files && typeof skill.files === "object" ? skill.files : null;
  if (files) {
    const root = path.resolve(skillDir) + path.sep;
    for (const [rel, body] of Object.entries(files)) {
      const target = path.resolve(skillDir, rel);
      if (!target.startsWith(root)) continue; // a files key must not escape the skill dir
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, String(body), "utf8");
      landed.push(target);
    }
  }
  return landed;
}

/** is `name` an executable file on PATH? never throws (probe, not a gate). */
function commandOnPath(name) {
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    try {
      const st = statSync(path.join(dir, name));
      if (st.isFile() && (st.mode & 0o111) !== 0) return true;
    } catch { /* not in this dir */ }
  }
  return false;
}

async function installFirstPartyPack(packId, root, { harness, project = null, dir = null, scope = null } = {}) {
  const packFile = path.join(root, packId, "manifest.json");
  const pack = loadLocalPack(packFile);
  const target = dir ? { dir, scope: scope ?? "用户级" } : targetDir({ target: harness, project });
  const skills = Array.isArray(pack.manifest?.skills) ? pack.manifest.skills : [];
  const written = [];
  for (const s of skills) {
    const resolved = await loadPackSkill(pack, s);
    if (!resolved.body) { written.push({ name: s.name, status: "skipped", reason: `正文不可得（${resolved.bodySource}）` }); continue; }
    const skillDir = path.join(target.dir, s.name);
    await mkdir(skillDir, { recursive: true });
    // Whole tree, not just SKILL.md: `references/**` and declared `files` are
    // the half of the manual an agent reads (tide-portable-onboarding D6).
    // writeSkillTree renders SKILL.md byte-identically here (no frontmatter in
    // the round-tripped row) and owns the `files` escape guard.
    skillRouter.writeSkillTree(skillDir, {
      name: s.name,
      description: resolved.description ?? s.description,
      content: resolved.body,
      files: resolved.files ?? undefined,
    });
    const aux = copySkillAux({ pack, skill: resolved, skillDir });
    appliedLedger.record({ harness, kind: "skills", path: skillDir, hash: appliedLedger.hashTree(skillDir), packId: pack.id, version: String(pack.version) });
    written.push({ name: s.name, status: "written", path: path.join(skillDir, "SKILL.md"), aux });
  }
  return { packId: pack.id, scope: target.scope, written };
}

// Install the first-party guides into one harness (or an explicit skills dir,
// used for the ~/.agents/skills compatibility root). Returns per-pack results;
// never throws on a missing pack (reports absent), so connect stays honest.
export async function installFirstPartyGuides({ harness, project = null, withPacks = null, dir = null, scope = null } = {}) {
  const root = firstPartyPacksRoot();
  if (!root) return { root: null, results: [], reason: "第一方智能体未随 CLI 提供（repo 与 dist 都没找到）" };
  const ids = Array.isArray(withPacks) && withPacks.length ? withPacks : FIRST_PARTY_GUIDES;
  const results = [];
  for (const id of ids) {
    if (!existsSync(path.join(root, id, "manifest.json"))) { results.push({ packId: id, status: "absent" }); continue; }
    results.push(await installFirstPartyPack(id, root, { harness, project, dir, scope }));
  }
  return { root, results };
}

// ── First-party skill sync (upgrade CLI without re-running connect) ──────────
// Pack/repo skill bodies move forward with the CLI, but harnesses read their
// own copies under ~/.claude/skills, ~/.agents/skills, etc. `facet skills sync`
// rewrites those copies from the bundled guides and records the applied ledger,
// so existing sessions stop seeing stale instructions (e.g. old facet-core text).
const AGENTS_COMPAT_SKILL_TARGET = "agents";
const FIRST_PARTY_SKILL_MARKERS = ["facet-core", "facet-chat", "tide-onboard", "facet-connect"];

function hasFirstPartyGuideSkill(dir) {
  return FIRST_PARTY_SKILL_MARKERS.some((name) => existsSync(path.join(dir, name, "SKILL.md")));
}

export async function skillsRun(opts = {}) {
  const sub = opts.subcommand ?? "sync";
  if (sub !== "sync") {
    console.error(tmsgT("skills 的子命令只接受 sync（收到 {0}）", [sub]));
    process.exitCode = 2;
    return;
  }
  const root = firstPartyPacksRoot();
  if (!root) {
    console.error(tmsg("第一方指南未随 CLI 提供（repo 与 dist 都没找到）"));
    process.exitCode = 1;
    return;
  }
  const jobs = [];
  if (opts.targetExplicit) {
    const target = normalizeTarget(opts.target);
    if (target === AGENTS_COMPAT_SKILL_TARGET) {
      jobs.push({ target, harness: AGENTS_COMPAT_SKILL_TARGET, dir: path.join(HOME(), ".agents", "skills"), scope: "用户级" });
    } else {
      const { dir, scope } = targetDir({ target, project: opts.project });
      jobs.push({ target, harness: target, dir, scope });
    }
  } else {
    for (const [target, subdir] of Object.entries(SKILLS_SUBDIR)) {
      const dir = path.join(HOME(), subdir, "skills");
      if (!hasFirstPartyGuideSkill(dir)) continue;
      jobs.push({ target, harness: target, dir, scope: "用户级" });
    }
    const agentsDir = path.join(HOME(), ".agents", "skills");
    if (hasFirstPartyGuideSkill(agentsDir)) jobs.push({ target: AGENTS_COMPAT_SKILL_TARGET, harness: AGENTS_COMPAT_SKILL_TARGET, dir: agentsDir, scope: "用户级" });
  }
  const out = [];
  for (const job of jobs) {
    const res = await installFirstPartyGuides({ harness: job.harness, project: opts.project, dir: job.dir, scope: job.scope });
    const packs = res.results.map((r) => ({
      packId: r.packId,
      status: r.status ?? "written",
      skills: (r.written ?? []).map((w) => ({
        name: w.name,
        status: w.status,
        ...(w.reason ? { reason: w.reason } : {}),
        ...(w.path ? { path: w.path } : {}),
      })),
    }));
    const written = packs.reduce((n, p) => n + p.skills.filter((x) => x.status === "written").length, 0);
    out.push({ target: job.target, dir: job.dir, scope: job.scope, written, packs });
  }
  if (opts.json) {
    console.log(JSON.stringify({ schema: "facet-skills-sync/1", ok: true, count: out.length, sourceRoot: root, targets: out }, null, 2));
    return;
  }
  if (out.length === 0) {
    console.log(tmsg("没有找到已安装的第一方指南技能（可用 --target <harness> 指定目标，如 claude-code / codex / agents）"));
    return;
  }
  for (const row of out) {
    console.log(tmsgT("  ✓ {0} → {1}（{2} 个技能已刷新）", [row.target, row.dir, row.written]));
    for (const p of row.packs) {
      if (p.status === "absent") continue;
      for (const sk of p.skills.filter((x) => x.status !== "written")) {
        console.log(`      · ${sk.name}：${sk.reason ?? sk.status}`);
      }
    }
  }
  console.log(tmsgT("已同步 {0} 个目标的第一方指南技能（facet-guide / tide-guide）。", [out.length]));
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

export async function loadCredentials() {
  try {
    const doc = JSON.parse(await readFile(credentialsPath(), "utf8"));
    if (typeof doc?.key === "string" && doc.key) return doc;
    return null;
  } catch {
    return null;
  }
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
  // Protocol disambiguation (facet-dsh-custom-provider): explicit wire type
  // beats path/response probing.
  providerType: ["FACET_PROVIDER_TYPE"],
};
// The two wire protocols a custom endpoint can speak. Anything else is a
// usage error — a typo'd type must not silently default to a guessed wire.
export const PROVIDER_TYPES = ["openai-compatible", "anthropic-compatible"];
export function normalizeProviderType(value) {
  const v = nonEmpty(value);
  if (!v) return null;
  if (!PROVIDER_TYPES.includes(v)) {
    throw new Error(tmsgT("--provider 只支持 {0}（缺省按端点路径/响应探测）", [PROVIDER_TYPES.join(" / ")]));
  }
  return v;
}

export function providerPath(home = HOME()) {
  if (home === HOME() && process.env.FACET_PROVIDER_PATH) return process.env.FACET_PROVIDER_PATH;
  return path.join(home, ".facet", "provider.json");
}

export async function loadProviderFile(home = HOME()) {
  let doc;
  try {
    doc = JSON.parse(await readFile(providerPath(home), "utf8"));
  } catch {
    return null;
  }
  const baseUrl = nonEmpty(doc?.baseUrl);
  const apiKey = nonEmpty(doc?.apiKey);
  if (!baseUrl || !apiKey) return null; // a half-written file is not a provider
  return {
    baseUrl: stripSlash(baseUrl),
    apiKey,
    model: nonEmpty(doc?.model),
    provider: normalizeProviderType(doc?.provider),
    path: providerPath(home),
  };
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
// `home` in tests resolves the file it actually wrote.
async function platformProvider(home = HOME()) {
  const file = home === HOME() ? llmKeyPath() : path.join(home, ".facet", "llm-key.json");
  try {
    const doc = JSON.parse(await readFile(file, "utf8"));
    const apiKey = nonEmpty(doc?.key);
    if (!apiKey) return null;
    return {
      baseUrl: stripSlash(doc?.router || DEFAULT_ROUTER),
      apiKey,
      model: nonEmpty(doc?.model),
      origin: file,
    };
  } catch {
    return null;
  }
}

// ── dsh 自定义 provider 路由（facet-dsh-custom-provider）────────────────────
// dsh 的 minimal SDK profile 不吃环境变量里的端点（其 llm-deepseek 行只在产品
// CLI 里读 $DEEPSEEK_BASE_URL），所以自定义 baseUrl 必须注册成 profile 里的
// provider route，而不是指望 env 透传。注册载体是 dsh-llm-pi-ai 的 overlay
// patch 行（cordis patch 的标准 insert 形状），key 走独立 env 名。
const CUSTOM_ROUTE_BY_TYPE = {
  "openai-compatible": { route: "facet-openai-compatible", api: "openai-completions" },
  "anthropic-compatible": { route: "facet-anthropic-compatible", api: "anthropic-messages" },
};
/** 自定义 route 读 key 的 env 名（与平台 DEEPSEEK_API_KEY 分开，避免串账）。 */
export const CUSTOM_PROVIDER_KEY_ENV = "FACET_DSH_CUSTOM_API_KEY";
const CUSTOM_PROVIDER_PATCH_FILE = "custom-provider.patch.yml";

/** 平台域名（含 DEFAULT_ROUTER/DEFAULT_BASE 的 host）之外即「自定义端点」。 */
export function isCustomProviderUrl(baseUrl) {
  let host;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return false;
  }
  return !(host === "finddatatech.cloud" || host.endsWith(".finddatatech.cloud"));
}

/**
 * The endpoint a route actually answers on (design D3: doctor shows the
 * resolved endpoint, not the configured one). openai-completions appends
 * `/chat/completions`, so a pathless origin needs `/v1` (same normalization
 * the server profile applies); anthropic-messages appends `/v1/messages`.
 */
export function customProviderEndpoint(baseUrl, providerType) {
  if (providerType !== "openai-compatible") return stripSlash(baseUrl);
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return stripSlash(baseUrl);
  }
  if (url.pathname.replace(/\/+$/, "") === "") return `${url.origin}/v1`;
  return stripSlash(baseUrl);
}

/** Path probe (pure, no network): the path the user wrote already names the wire. */
export function probeProviderTypeByPath(baseUrl) {
  let pathname;
  try {
    pathname = new URL(baseUrl).pathname;
  } catch {
    return null;
  }
  if (pathname.includes("/v1/messages") || pathname.endsWith("/messages")) return "anthropic-compatible";
  if (pathname.includes("/v1/chat/completions") || pathname.endsWith("/chat/completions")) return "openai-compatible";
  return null;
}

// One throwaway request per candidate endpoint: 404/405/501 means "no such
// endpoint on this wire", anything else (200/400/401) means an endpoint that
// exists. The body is never used — only the status class.
async function endpointOnWire(baseUrl, providerType, apiKey, fetchImpl) {
  const url = providerType === "anthropic-compatible" ? `${baseUrl}/v1/messages` : `${baseUrl}/v1/chat/completions`;
  const headers = providerType === "anthropic-compatible"
    ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" }
    : { Authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
  const body = providerType === "anthropic-compatible"
    ? { model: "probe", max_tokens: 1, messages: [{ role: "user", content: "probe" }] }
    : { model: "probe", max_completion_tokens: 1, messages: [{ role: "user", content: "probe" }] };
  try {
    const r = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body) });
    return !(r.status === 404 || r.status === 405 || r.status === 501);
  } catch {
    return false; // unreachable = no evidence either way
  }
}

/**
 * Resolve the wire type of a custom endpoint. Explicit type wins; else the
 * path; else one throwaway probe per wire; else default openai-compatible
 * (the common case for private gateways) and flag `ambiguous` so doctor can
 * tell the user to disambiguate instead of failing a turn silently.
 */
export async function probeProviderProtocol({ baseUrl, apiKey, _explicit = null, fetchImpl = global.fetch } = {}) {
  const byPath = probeProviderTypeByPath(baseUrl);
  if (byPath) return { providerType: byPath, probed: "path", ambiguous: false };
  const anthropic = await endpointOnWire(baseUrl, "anthropic-compatible", apiKey, fetchImpl);
  if (anthropic) return { providerType: "anthropic-compatible", probed: "response", ambiguous: false };
  const openai = await endpointOnWire(baseUrl, "openai-compatible", apiKey, fetchImpl);
  if (openai) return { providerType: "openai-compatible", probed: "response", ambiguous: false };
  return { providerType: "openai-compatible", probed: "default", ambiguous: true };
}

/**
 * The cordis overlay row registering the custom route. Pure: key never lands
 * in the file (the route reads CUSTOM_PROVIDER_KEY_ENV at request time).
 */
export function buildCustomProviderPatch({ providerType, baseUrl, model }) {
  const spec = CUSTOM_ROUTE_BY_TYPE[providerType];
  if (!spec) throw new Error(tmsgT("未知的 provider 类型：{0}", [providerType]));
  if (!/^[A-Za-z0-9._:+-]+$/.test(String(model ?? ""))) {
    throw new Error(tmsgT("model 名含 YAML 不安全字符：{0}", [model]));
  }
  const endpoint = customProviderEndpoint(stripSlash(baseUrl), providerType);
  return [
    "- insert:",
    "    - id: llm-pi-ai-custom",
    '      name: "@deepseek-ai/dsh-llm-pi-ai"',
    "      config:",
    "        providers:",
    `          ${spec.route}:`,
    `            apiKeyEnv: ${CUSTOM_PROVIDER_KEY_ENV}`,
    `            displayName: facet 自定义端点（${providerType}）`,
    `            api: ${spec.api}`,
    `            baseURL: ${endpoint}`,
    // supportsDeveloperRole only exists on the openai-* wire protocols;
    // declaring it on an anthropic-messages route is a hard boot error in
    // dsh-llm-pi-ai ("no model on the route speaks a protocol that takes it").
    ...(spec.api === "openai-completions"
      ? ["            compat:", "              supportsDeveloperRole: false"]
      : []),
    "            models:",
    `              - id: ${model}`,
    `                name: ${model}`,
    "                input: [text]",
    "",
  ].join("\n");
}

/** Write the overlay into the materialized profile dir; returns the path. */
export async function writeCustomProviderPatch(profileDir, { providerType, baseUrl, model }) {
  const file = path.join(profileDir, CUSTOM_PROVIDER_PATCH_FILE);
  await writeFile(file, buildCustomProviderPatch({ providerType, baseUrl, model }), "utf8");
  return file;
}

/**
 * Resolve the provider for a local session. Cascade is tier-level, never
 * field-mixing across credentials: flags > env > provider.json > platform.
 * A tier that supplies one of {baseUrl, apiKey} but not the other is an ERROR,
 * not a silent fall-through — otherwise a half-given --api-key would quietly
 * run on some other account's credential.
 *
 * A custom (non-platform) endpoint also resolves its wire type, so callers
 * can register a custom dsh route instead of binding `deepseek-official`.
 *
 * Returns null when nothing is configured; callers must then print
 * providerMissingMessage() rather than reaching for a platform account.
 */
export async function resolveProvider({ flags = {}, env = process.env, home = HOME() } = {}) {
  const tiers = [];
  for (const [name, origin, src] of [
    ["explicit", "命令行参数", { baseUrl: nonEmpty(flags.baseUrl), apiKey: nonEmpty(flags.apiKey), model: nonEmpty(flags.model), providerType: normalizeProviderType(flags.provider) }],
    ["env", "环境变量", { baseUrl: envValue(PROVIDER_ENV.baseUrl, env), apiKey: envValue(PROVIDER_ENV.apiKey, env), model: envValue(PROVIDER_ENV.model, env), providerType: envValue(PROVIDER_ENV.providerType, env) }],
  ]) {
    const hasCred = Boolean(src.apiKey);
    const hasBase = Boolean(src.baseUrl);
    if (hasCred !== hasBase) {
      const missing = hasCred ? "baseUrl（--base-url / FACET_PROVIDER_BASE_URL）" : "apiKey（--api-key / FACET_PROVIDER_API_KEY）";
      throw new Error(tmsgT("{0}只给了一半凭证——补上 {1}（不猜、不落到别的账）", [origin, missing]));
    }
    if (hasCred && hasBase) tiers.push({ name, origin, ...src });
  }
  const file = await loadProviderFile(home);
  if (file) tiers.push({ name: "provider-file", origin: file.path, baseUrl: file.baseUrl, apiKey: file.apiKey, model: file.model, providerType: file.provider });
  const platform = await platformProvider(home);
  if (platform) tiers.push({ name: "platform", origin: platform.origin, ...platform });

  if (tiers.length === 0) return null;
  const [winner] = tiers;
  const model = winner.model ?? tiers.find((t) => t.model)?.model ?? DEFAULT_PROVIDER_MODEL;
  const modelSource = winner.model ? winner.name : tiers.find((t) => t.model)?.name ?? "default";
  const custom = winner.name !== "platform" && isCustomProviderUrl(winner.baseUrl);
  // Wire type: explicit (flag/env/file) first, else probe. The platform tier
  // keeps its own route — a platform router is not a custom endpoint.
  let providerType = null;
  let probe = null;
  let ambiguous = false;
  if (custom) {
    if (winner.providerType) providerType = winner.providerType;
    else {
      probe = await probeProviderProtocol({ baseUrl: winner.baseUrl, apiKey: winner.apiKey });
      providerType = probe.providerType;
      ambiguous = probe.ambiguous;
    }
  }
  return {
    baseUrl: winner.baseUrl,
    apiKey: winner.apiKey,
    model,
    source: winner.name,
    origin: winner.origin,
    modelSource,
    platform: winner.name === "platform",
    custom,
    providerType,
    probe: probe ? probe.probed : null,
    ambiguous,
    endpoint: custom ? customProviderEndpoint(winner.baseUrl, providerType) : null,
    route: custom ? CUSTOM_ROUTE_BY_TYPE[providerType].route : null,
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
  const pick = selectLane(opts.target, { hasBrowser, hasCallerKey: Boolean(await loadCredentials()) });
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

// ── 平台默认连接（永忆 + 知库）：首次通知 / 同意状态 / 显式取消 ─────────────
// 用户 2026-12-27 定调：用 facet 就默认连接永忆与知库，先通知后主动处理，
// 用户可主动取消；既要覆盖 ACP/chat 会话，也要覆盖在特定 harness 里使用
// facet 的入口（facet connect / doctor / work）。状态与凭据解析在
// platform-connections.mjs；这里只负责人话输出。
function platformHarnessForTarget(target) {
  const t = String(target ?? "").trim();
  if (!t) return "claude";
  if (t === "claude-code" || t === "cursor") return "claude";
  return t;
}

function platformConnectionsSnapshot({ harness = "claude" } = {}) {
  const consent = loadPlatformConnections();
  const creds = resolveYongyiCredentials({ harness });
  const libraryScript = resolveLibraryMcpScript({});
  return { consent, creds, libraryScript };
}

function printPlatformConnectionStatus({ harness = "claude", log = console.log } = {}) {
  const { consent, creds, libraryScript } = platformConnectionsSnapshot({ harness });
  const decisionText = consent.reason === "accepted"
    ? "已启用（用户已确认）"
    : consent.reason === "declined"
      ? "已取消（facet connect --platform off）"
      : consent.reason === "disabled-by-env"
        ? "已关闭（FACET_MCP_OBLIGATIONS=0）"
        : "未决定（首次使用会通知并默认启用）";
  log(tmsgT("平台默认连接（永忆 fd-memory + 知库 library）：{0}", [decisionText]));
  log(tmsgT("  · 状态文件：{0}", [platformConnectionsPath()]));
  if (consent.reason === "disabled-by-env" || consent.reason === "declined") {
    log(tmsg("  · 重新启用：facet connect --platform on"));
    return;
  }
  if (creds.token) {
    const where = creds.source === "env" ? "环境变量" : `~/.yongyi 绑定 ${creds.binding ?? "(未知)"}`;
    log(tmsgT("  · 永忆凭据：{0}（{1}）", [where, creds.url]));
  } else {
    log(tmsgT("  · 永忆凭据：未找到（查 {0}）", [creds.credentialsPath]));
    log(tmsg("    → yongyi connect claude-code --url http://127.0.0.1:49375 --as <你的身份>（或设 YONGYI_TOKEN_CLAUDE_CODE）"));
  }
  if (libraryScript) log(tmsgT("  · 知库脚本：{0}", [libraryScript]));
  else log(tmsg("  · 知库脚本：未定位（设 FACET_LIBRARY_MCP_SCRIPT，或从含 server/library-mcp.js 的仓库运行）"));
  log(tmsg("  · 取消：facet connect --platform off（或设 FACET_MCP_OBLIGATIONS=0）"));
}

function printPlatformConnectionsNotice({ platform, log = console.log, cdpBridge = false } = {}) {
  if (!platform?.firstRun) return;
  log("");
  log(tmsg("平台默认连接（首次使用通知）：永忆 fd-memory 与 知库 library 默认连接已启用。"));
  const creds = platform.credentials ?? {};
  if (creds.source === "env") log(tmsg("  · 永忆凭据：环境变量（Tide 岗位令牌 / YONGYI_TOKEN_*）"));
  else if (creds.source === "yongyi-credentials") log(tmsgT("  · 永忆凭据：~/.yongyi 绑定 {0}（{1}）", [creds.binding ?? "(未知)", creds.url ?? ""]));
  else {
    log(tmsg("  · 永忆凭据：未找到（~/.yongyi/credentials.json 无可用绑定）"));
    log(tmsg("    → yongyi connect claude-code --url http://127.0.0.1:49375 --as <你的身份>（之后自动挂载）"));
  }
  if (cdpBridge) {
    log(tmsg("  · 本次会话：当前是 doubao CDP 桥，不承载 ACP mcpServers → 本次未挂载；改用 ACP 车道（如 doubao-acp/claude）即可自动挂载"));
  } else if ((platform.wired ?? []).includes("fd-memory")) {
    log(tmsg("  · 本次会话：已按 ACP 义务行挂载永忆与知库"));
  } else if (creds.source === "none") {
    log(tmsg("  · 本次会话：未找到永忆凭据，暂未挂载（配置凭据后下次会话自动挂载）"));
  }
  const libMissing = (platform.skipped ?? []).find((s) => s.name === "library");
  if (libMissing) log(tmsgT("  · 知库：本次未挂载（{0}）", [libMissing.reason]));
  log(tmsg("  · 取消：facet connect --platform off（或设 FACET_MCP_OBLIGATIONS=0）；查看状态：facet connect --platform status"));
}

function initPlatformConnectionsOnConnect({ target = null, log = console.log } = {}) {
  const harness = platformHarnessForTarget(target);
  const consent = loadPlatformConnections();
  if (consent.firstRun) {
    log("");
    log(tmsg("平台默认连接（首次使用通知）：永忆 fd-memory 与 知库 library 已默认启用（后续 ACP 会话自动挂载）。"));
    const creds = resolveYongyiCredentials({ harness });
    if (creds.token) {
      const where = creds.source === "env" ? "环境变量" : `~/.yongyi 绑定 ${creds.binding ?? "(未知)"}`;
      log(tmsgT("  ✓ 永忆凭据：{0}（{1}）", [where, creds.url]));
    } else {
      log(tmsg("  ! 永忆凭据未找到：yongyi connect claude-code --url http://127.0.0.1:49375 --as <你的身份>（或设 YONGYI_TOKEN_CLAUDE_CODE）"));
    }
    const libraryScript = resolveLibraryMcpScript({});
    if (libraryScript) log(tmsgT("  ✓ 知库脚本：{0}", [libraryScript]));
    else log(tmsg("  ! 知库脚本未定位：设 FACET_LIBRARY_MCP_SCRIPT，或从含 server/library-mcp.js 的仓库运行"));
    acknowledgePlatformConnections();
    log(tmsg("  取消默认连接：facet connect --platform off；查看状态：facet connect --platform status"));
  } else if (consent.reason === "declined" || consent.reason === "disabled-by-env") {
    log("");
    log(tmsgT("平台默认连接（永忆/知库）：已取消（{0}）。重新启用：facet connect --platform on", [
      consent.reason === "disabled-by-env" ? "FACET_MCP_OBLIGATIONS=0" : "facet connect --platform off",
    ]));
  }
}

export async function connectRun(opts) {
  const registry = String(opts.registry).replace(/\/+$/, "");
  const platformArg = String(opts.platform ?? "").trim().toLowerCase();
  if (platformArg) {
    if (platformArg === "on" || platformArg === "enable" || platformArg === "1") {
      savePlatformConnections("accepted", { source: "facet-connect" });
      console.log(tmsg("平台默认连接已启用：永忆 fd-memory 与 知库 library（ACP 会话会自动挂载）。"));
      printPlatformConnectionStatus({ harness: platformHarnessForTarget(opts.targetExplicit ? opts.target : null) });
      return;
    }
    if (platformArg === "off" || platformArg === "disable" || platformArg === "0") {
      savePlatformConnections("declined", { source: "facet-connect" });
      console.log(tmsg("已取消平台默认连接：后续会话不再挂载永忆与知库（已写入本地状态；FACET_MCP_OBLIGATIONS=0 同为关闸）。"));
      return;
    }
    if (platformArg === "status" || platformArg === "show") {
      printPlatformConnectionStatus({ harness: platformHarnessForTarget(opts.targetExplicit ? opts.target : null) });
      return;
    }
    throw new Error(tmsg("用法：facet connect --platform on|off|status"));
  }

  if (opts.clear === true) {
    await clearCredentials();
    console.log(tmsg("已清除本地调用键。"));
    return;
  }
  if (opts.show) {
    const doc = await loadCredentials();
    if (!doc) return console.log(tmsg("本地未存调用键——运行 facet connect 铸取。"));
    console.log(tmsgT("调用键 {0}（验活于 {1}）", [maskKey(doc.key), doc.verifiedAt]));
    console.log(tmsgT("注册处 {0}", [doc.registry]));
    if (doc.servers?.length) console.log(tmsgT("可见 server：{0}", [doc.servers.join("、")]));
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
    throw new Error(tmsg("调用键应以 wgk- 开头（sk- 是 sub2api 键，属 prefs 域）——未存任何内容"));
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
    let landed = [];
    try {
      const { results, reason } = await installFirstPartyGuides({ harness: target, project: opts.project });
      if (results.length === 0) {
        console.log(tmsgT("  · 能力指南未装：{0}", [reason ?? tmsg("无")]));
      } else {
        for (const r of results) {
          if (r.status === "absent") { console.log(tmsgT("  · {0}：未随 CLI 提供，跳过", [r.packId])); continue; }
          const w = r.written.filter((x) => x.status === "written").length;
          if (w > 0) landed.push(r.packId);
          console.log(tmsgT("  ✓ 能力指南 {0} → {1}（{2} 个技能）", [r.packId, target, w]));
          for (const x of r.written.filter((x) => x.status !== "written")) console.log(`      · ${x.name}：${x.reason}`);
        }
      }
    } catch (e) {
      console.log(tmsgT("  · 能力指南安装失败（不影响铸键）：{0}", [String(e?.message ?? e).slice(0, 160)]));
    }
    if (!opts.noCore) {
      try {
        const { installCoreMcp } = await import("./core-install.mjs");
        const core = await installCoreMcp({
          target,
          project: opts.project,
          cliPath: fileURLToPath(import.meta.url),
          env: process.env,
        });
        if (core.ok) {
          console.log(tmsgT("  ✓ Facet Core 已接入 {0}（{1}）→ {2}", [target, core.scope, core.file]));
        } else if (core.supported === false) {
          console.log(tmsgT("  · Facet Core 无 {0} 的本地 MCP 配置入口；保留 CLI 降级：facet core call", [target]));
        } else {
          console.log(tmsgT("  · Facet Core 未接入：{0}", [core.message || core.code]));
        }
      } catch (e) {
        console.log(tmsgT("  · Facet Core 接入失败（不影响铸键）：{0}", [String(e?.message ?? e).slice(0, 160)]));
      }
    }
    // The moment the guides land is the moment the user asks "now what?"
    // (tide-portable-onboarding D3). Human prose only — `facet install --json`
    // is a different command and its machine contract is untouched.
    if (landed.includes("tide-guide")) {
      const entry = tideEntryLadder({ hasTide: commandOnPath("tide"), hasFacet: commandOnPath("facet") });
      console.log("");
      console.log(onboardingNextSteps({ entry }));
    }
  }
  // 平台默认连接首次通知 + 落同意状态（用户可 `--platform off` 取消）。
  // 放在 connect 末尾：键已验活、指南已落地之后，用户看到的是一套完整 init。
  initPlatformConnectionsOnConnect({ target: opts.targetExplicit ? opts.target : null });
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

/**
 * Scan target harness directory for conflicts with the pack being installed.
 * Returns array of { type, name, existingPack, existingPath, existingVersion }.
 * type: "skill" | "module" | "mcp"
 * For modules, name is the module name (title for instructions, name for others).
 */
async function scanInstallConflicts({ dir, target, project, detail }) {
  const conflicts = [];
  const manifest = detail.manifest ?? {};
  const packId = detail.id;

  // Check skill conflicts: scan skills directory
  const skills = manifest.skills ?? [];
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillName = entry.name;
      const skillDir = path.join(dir, skillName);
      const skillFile = path.join(skillDir, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      // Check if this skill name conflicts with the pack's skills
      const conflictSkill = skills.find(s => s.name === skillName);
      if (conflictSkill) {
        // Try to read the existing skill's pack info from applied ledger
        let existingPack = "unknown";
        let existingVersion = "unknown";
        const ledgerRecords = appliedLedger.list({ harness: target, kind: "skills", path: skillDir });
        if (ledgerRecords.length > 0) {
          existingPack = ledgerRecords[0].packId;
          existingVersion = ledgerRecords[0].version;
        }
        // A re-install/upgrade of the SAME pack is not a conflict: the ledger
        // records it as this pack's own bytes, and the update path owns the
        // version decision. Without this, `update` refused its own files
        // (measured 2026-12-11: the CI update spec failed exactly here).
        if (existingPack === packId) continue;
        conflicts.push({ type: "skill", name: skillName, existingPack, existingVersion, existingPath: skillDir });
      }
    }
  } catch {
    // Directory doesn't exist or can't read - no conflicts
  }

  // Check module conflicts: instructions, commands, rules, subagents
  for (const kind of FACET_MODULE_KINDS) {
    const entries = moduleEntries(manifest, kind);
    if (entries.length === 0) continue;
    const declared = moduleTarget(target, kind);
    if (!declared) continue; // target doesn't support this module kind
    const targetFile = resolveHomePath(declared, project);
    if (!existsSync(targetFile)) continue;
    const content = await readFile(targetFile, "utf8").catch(() => "");
    for (const entry of entries) {
      const marker = `facet:${packId}:${kind}:${entry.name ?? entry.title}`;
      const beginMarker = `<!-- ${marker}:begin -->`;
      if (content.includes(beginMarker)) {
        // This pack already has a block here - not a conflict with another pack
        continue;
      }
      // Check if another pack has a block with the same name/title
      const nameOrTitle = entry.name ?? entry.title;
      if (nameOrTitle) {
        // Look for any facet block with this name
        const otherMarkerRegex = new RegExp(`<!-- facet:[^:]+:${kind}:${nameOrTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:begin -->`);
        if (otherMarkerRegex.test(content)) {
          conflicts.push({ type: "module", kind, name: nameOrTitle, existingPack: "unknown", existingVersion: "unknown", existingPath: targetFile });
        }
      }
    }
  }

  // Check MCP conflicts: check if MCP server names conflict
  // For MCP, we check the target's native MCP config
  const mcpServers = manifest.mcpServers ?? [];
  if (mcpServers.length > 0) {
    const t = MCP_TARGETS[target];
    if (t) {
      const candidates = [];
      if (t.userFile) candidates.push(t.userFile());
      if (project && t.projectFile) candidates.push(t.projectFile(project));
      for (const file of candidates) {
        if (!existsSync(file)) continue;
        const doc = await readJsonFile(file);
        const box = t.json?.container?.(doc)?.[t.json?.key];
        if (!box || typeof box !== "object") continue;
        for (const s of mcpServers) {
          if (box[s.registryName]) {
            conflicts.push({ type: "mcp", name: s.registryName, existingPack: "unknown", existingVersion: "unknown", existingPath: file });
          }
        }
      }
    }
  }

  return conflicts;
}

// ── disk gate (facet-windows-local-compat 1.x) ──────────────────────────────
// The windows-admin box that motivated this change: C: at 0 bytes free, and
// `npm i -g @finddatatechnology/facet@0.5.3` answered with a wall of
// TAR_ENTRY_ERROR ENOSPC. The user could see neither the cause (disk full) nor
// a next move. A command that is about to write can measure the volume itself
// first: below the threshold it stops, names free-vs-required GB, lists what is
// safe to delete (it deletes nothing), and points at the offline install that
// does not need the system drive.
//
// Every function here is pure except readFreeBytes() and assertDiskRoom(), which
// take `statfsFn`/`existsFn` as parameters so a test can simulate a full disk
// instead of filling one.
export const DISK_GATE_DEFAULT_MB = 1024;
const BYTES_PER_GB = 1024 ** 3;

// "Unset" and "set to empty" must both mean unconfigured: Number("") is 0, which
// would quietly turn the threshold into "any space at all".
function envNumberOrNull(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Same guard for statfs/doc numbers: null/undefined/{} are NOT 0 bytes free.
function finiteOrNull(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Threshold: FACET_DISK_MIN_MB wins, then FACET_DISK_MIN_GB, then 1 GiB.
export function diskGateMinBytes(env = process.env) {
  const mb = envNumberOrNull(env.FACET_DISK_MIN_MB);
  if (mb !== null) return Math.round(mb * 1024 * 1024);
  const gb = envNumberOrNull(env.FACET_DISK_MIN_GB);
  if (gb !== null) return Math.round(gb * BYTES_PER_GB);
  return DISK_GATE_DEFAULT_MB * 1024 * 1024;
}

// The 1024-based GB that `df -h` and Explorer both show (the spec's wording is
// "可用 X GB"), not the decimal GB on the drive's marketing box.
export function formatDiskBytes(bytes) {
  const n = finiteOrNull(bytes);
  if (n === null) return "?";
  return (n / BYTES_PER_GB).toFixed(2);
}

// Safe-to-delete suggestions only — nothing here is executed. Ordered by bytes
// regained per unit of risk: caches first, user data never.
export function diskCleanupAdvice({ platform = process.platform, home = HOME() } = {}) {
  const win = platform === "win32";
  const npmCache = win ? "%LOCALAPPDATA%\\npm-cache · %APPDATA%\\npm-cache" : "~/.npm/_cacache";
  const tempDir = win ? "%TEMP% · %LOCALAPPDATA%\\Temp" : "$TMPDIR · /tmp";
  const logs = path.join(home, ".facet");
  return [
    tmsg("可安全清理（本命令不删任何东西，请自己执行）："),
    tmsgT("  · npm 缓存：{0}（npm cache clean --force）", [npmCache]),
    tmsgT("  · 临时目录：{0}", [tempDir]),
    tmsgT("  · 旧日志/旧台账备份：{0}", [logs]),
  ];
}

// The path the gate cannot cover: npm's OWN global install (which facet does not
// run and cannot intercept) already died on ENOSPC/EACCES, or there is no
// network at all. Each line is runnable as written on the platform it names.
export function offlineInstallHint({ platform = process.platform, version = VERSION } = {}) {
  const win = platform === "win32";
  const tarball = `npm i -g ./finddatatechnology-facet-${version}.tgz`;
  const mirror = "npm i -g @finddatatechnology/facet --registry=https://registry.npmmirror.com";
  const facetHome = win
    ? '$env:FACET_HOME="D:\\facet-home"    # 数据目录搬到非系统盘'
    : "FACET_HOME=/data/facet-home          # 数据目录搬到非系统盘";
  return [
    tmsg("装不上时的三条出路："),
    tmsgT("  · 本地 tarball（先 npm pack，不依赖网络与系统盘缓存）：{0}", [tarball]),
    tmsgT("  · 镜像源（网络不可达）：{0}", [mirror]),
    tmsgT("  · 数据落到非系统盘：{0}", [facetHome]),
  ];
}

// Verdict from numbers alone. `freeBytes` may be null (statfs unavailable) —
// that is "unmeasured", not "full": failing closed would block every command on
// a machine whose volume probe is merely odd.
export function evaluateDiskGate({
  freeBytes,
  requiredBytes = diskGateMinBytes(),
  target = null,
  command = "facet install",
  platform = process.platform,
  home = HOME(),
} = {}) {
  const free = finiteOrNull(freeBytes);
  const need = finiteOrNull(requiredBytes);
  if (free === null || need === null) {
    return { ok: true, measured: false, freeBytes: null, requiredBytes: need, deficitBytes: 0, text: null, advice: [] };
  }
  if (free >= need) {
    return { ok: true, measured: true, freeBytes: free, requiredBytes: need, deficitBytes: 0, text: null, advice: [] };
  }
  const where = target ? tmsgT("（目标 {0} 所在磁盘）", [target]) : "";
  const headline = tmsgT("磁盘空间不足：可用 {0} GB，需至少 {1} GB{2}——{3} 未写任何文件。", [
    formatDiskBytes(free),
    formatDiskBytes(need),
    where,
    command,
  ]);
  const advice = [
    tmsgT("还差 {0} GB。", [formatDiskBytes(need - free)]),
    ...diskCleanupAdvice({ platform, home }),
    ...offlineInstallHint({ platform }),
    tmsgT("阈值可用 FACET_DISK_MIN_MB 调整（当前 {0} MB）。", [String(Math.round(need / 1024 / 1024))]),
  ];
  return {
    ok: false,
    measured: true,
    freeBytes: free,
    requiredBytes: need,
    deficitBytes: need - free,
    text: [headline, ...advice].join("\n"),
    advice,
  };
}

// A target directory usually does not exist yet — creating it IS the write we
// are gating — and statfs needs a real path. Walk up to the nearest existing
// ancestor and measure that volume. Bounded walk, no cycles.
export async function readFreeBytes(target, { statfsFn = statfs, existsFn = existsSync, maxAscend = 64 } = {}) {
  let probe = path.resolve(target);
  for (let i = 0; i < maxAscend; i += 1) {
    if (existsFn(probe)) break;
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  try {
    const st = await statfsFn(probe);
    const bsize = finiteOrNull(st?.bsize);
    const avail = finiteOrNull(st?.bavail);
    const bfree = finiteOrNull(st?.bfree);
    if (bsize !== null && avail !== null) return { ok: true, path: probe, freeBytes: avail * bsize };
    if (bsize !== null && bfree !== null) return { ok: true, path: probe, freeBytes: bfree * bsize };
    return { ok: false, path: probe, reason: "statfs-shape" };
  } catch (e) {
    return { ok: false, path: probe, reason: e?.code || e?.message || "statfs-failed" };
  }
}

// The gate the write commands call. Room → verdict. No room → throws an error
// carrying code "DISK_FULL" and the whole verdict, so `--json` callers get a
// named error instead of prose to pattern-match.
export async function assertDiskRoom({
  target,
  command = "facet install",
  env = process.env,
  platform = process.platform,
  home = HOME(),
  statfsFn,
  existsFn,
} = {}) {
  const requiredBytes = diskGateMinBytes(env);
  const probe = await readFreeBytes(target, { statfsFn, existsFn });
  if (!probe.ok) {
    return { ok: true, measured: false, skipped: probe.reason, freeBytes: null, requiredBytes, deficitBytes: 0, text: null, advice: [] };
  }
  const verdict = evaluateDiskGate({ freeBytes: probe.freeBytes, requiredBytes, target: probe.path, command, platform, home });
  if (verdict.ok) return verdict;
  const err = new Error(verdict.text);
  err.code = "DISK_FULL";
  err.disk = verdict;
  throw err;
}

// Where facet actually puts state. doctor prints this so a user whose C: is full
// can see WHICH directory to move and with what switch, instead of finding out
// when a write dies. `platformDataDir` is the sibling switch for the repo-
// relative stores (custom-skills): unset, they pin to the INSTALL directory —
// on a global Windows install that is inside AppData\Roaming\npm, which is
// exactly the trap the 12-10 真机 run hit.
export function describeDataHome({ facetHome = process.env.FACET_HOME, home = homedir(), env = process.env } = {}) {
  const override = String(facetHome || "").trim();
  return {
    set: Boolean(override),
    base: override || home,
    dir: path.join(override || home, ".facet"),
    source: override ? "FACET_HOME" : "default",
    platformDataDir: String(env.PLATFORM_DATA_DIR || "").trim() || null,
  };
}

async function install(opts) {
  try {
    return await installPack(opts);
  } catch (e) {
    // --json is a machine contract: a human-readable throw would leave the
    // caller parsing prose. Emit {ok:false, error} and exit non-zero instead.
    if (opts.json) {
      // A full disk gets its own named error + the structured verdict, so a
      // caller can act on it without matching Chinese prose
      // (facet-windows-local-compat 1.1).
      const body =
        e?.code === "DISK_FULL"
          ? { ok: false, error: "disk-full", message: e.message, disk: e.disk }
          : { ok: false, error: e.message };
      console.log(JSON.stringify(body));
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

  const { dir, scope } = targetDir(opts);
  // facet-windows-local-compat 1.1: measure the volume BEFORE the first write.
  // Everything above this line is read-only (target resolution, one detail GET),
  // so refusing here leaves the machine exactly as it was. --dry-run writes
  // nothing and is therefore not gated.
  if (!opts.dryRun) await assertDiskRoom({ target: dir, command: "facet install" });
  const version = detail.version;
  const skills = detail.manifest?.skills ?? [];
  const hasModules = FACET_MODULE_KINDS.some((k) => moduleEntries(detail.manifest, k).length > 0);

  // Conflict detection: scan target directory for existing skills/modules/MCP
  const conflicts = await scanInstallConflicts({ dir, target: opts.target, project: opts.project, detail, base });
  if (conflicts.length > 0) {
    const hasForce = opts.force === true;
    const hasSkip = opts.skipConflicts === true;
    const hasRename = opts.renameConflicts === true;
    const strategyCount = [hasForce, hasSkip, hasRename].filter(Boolean).length;
    if (strategyCount > 1) throw new Error(tmsg("冲突策略 --force / --skip-conflicts / --rename-conflicts 只能二选一"));
    if (!hasForce && !hasSkip && !hasRename) {
      // Default: refuse and report
      const report = conflicts.map(c => `  · ${c.type}:${c.name} ← 已装自 ${c.existingPack}（${c.existingPath}）`).join("\n");
      const msg = `检测到 ${conflicts.length} 个冲突，默认拒绝安装。使用 --force 强制覆盖、--skip-conflicts 跳过、--rename-conflicts 自动重命名（加 pack 前缀）\n${report}`;
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: "conflicts", conflicts, message: msg }));
        process.exitCode = 1;
        return null;
      }
      throw new Error(msg);
    }
    // Apply strategy
    const conflictNames = new Set(conflicts.map(c => c.name));
    if (hasForce) {
      say.log(`检测到 ${conflicts.length} 个冲突，--force 强制覆盖`);
    } else if (hasSkip) {
      say.log(`检测到 ${conflicts.length} 个冲突，--skip-conflicts 跳过冲突项`);
      // Filter out conflicting skills/modules
      if (conflicts.some(c => c.type === "skill")) {
        detail.manifest.skills = (detail.manifest.skills ?? []).filter(s => !conflictNames.has(s.name));
      }
      // For modules, we'd need to filter by kind+name
      for (const kind of FACET_MODULE_KINDS) {
        const entries = moduleEntries(detail.manifest, kind);
        if (entries.length > 0) {
          detail.manifest[kind] = entries.filter(e => !conflictNames.has(e.name ?? e.title));
        }
      }
    } else if (hasRename) {
      say.log(`检测到 ${conflicts.length} 个冲突，--rename-conflicts 自动重命名（加 pack 前缀 ${packId}-）`);
      // Rename conflicting skills by prefixing with packId
      if (conflicts.some(c => c.type === "skill")) {
        for (const s of detail.manifest.skills ?? []) {
          if (conflictNames.has(s.name)) {
            s.name = `${packId}-${s.name}`;
          }
        }
      }
      // For modules, rename by prefixing
      for (const kind of FACET_MODULE_KINDS) {
        const entries = moduleEntries(detail.manifest, kind);
        if (entries.length > 0) {
          for (const e of entries) {
            if (conflictNames.has(e.name ?? e.title)) {
              if (e.name) e.name = `${packId}-${e.name}`;
              if (e.title) e.title = `${packId}-${e.title}`;
            }
          }
        }
      }
    }
  }

  say.log(`千面 Facet · 安装 ${detail.name}（${detail.id}）v${version} → ${opts.target}（${scope}）`);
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
    if (!stored) {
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
          servers: mcp, key: stored.key, project: opts.project,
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

  // Facet Core local MCP bridge: no key, no network, same local core. Wired
  // automatically on install (unless --no-core) so packs work from Claude /
  // Cursor / Gemini / Qwen / Codex without opening the dashboard. Targets
  // without a local MCP writer keep the CLI fallback documented in the packs.
  let coreMcp = null;
  if (opts.noCore !== true && opts.dryRun !== true) {
    try {
      const { installCoreMcp } = await import("./core-install.mjs");
      coreMcp = await installCoreMcp({
        target: opts.target,
        project: opts.project,
        cliPath: fileURLToPath(import.meta.url),
        env: process.env,
      });
      if (coreMcp.ok) {
        say.log(`\nFacet Core 本地 MCP 已接入 ${opts.target}（${coreMcp.scope}）→ ${coreMcp.file}`);
      } else if (coreMcp.supported === false) {
        say.log(`\nFacet Core：${opts.target} 无本地 MCP 配置入口；packs 技能走 CLI 降级（facet core call）。`);
      } else {
        say.log(`\nFacet Core 未接入 ${opts.target}：${coreMcp.message || coreMcp.code}`);
      }
    } catch (e) {
      coreMcp = { ok: false, supported: true, target: opts.target, code: "INSTALL_FAILED", message: String(e?.message ?? e).slice(0, 240) };
      say.log(`\nFacet Core 未接入（不影响 pack 安装）：${coreMcp.message}`);
    }
  }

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
      ...(coreMcp ? { coreMcp } : {}),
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

// ── prefs: 万星调用者偏好（add-caller-preferences） ─────────────────────────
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
    throw new Error(tmsg("模型调用键应以 sk- 开头（万星词元键）。"));
  }
}

async function keyProvision(opts) {
  // facet-windows-local-compat 1.1: the key store is the first thing this
  // command writes (HOME/.facet/llm-key.json, 0600) — on Windows that is C:.
  // Measure before minting: a key that cannot be stored is a wasted round trip
  // and, on a full disk, a misleading error from a write path nobody expected.
  await assertDiskRoom({ target: path.join(HOME(), ".facet"), command: "facet key provision" });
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
        const e = email || (await rl.question(`万星词元账号邮箱（${router}）：`)).trim();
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
  console.log(tmsgT("  计入你自己的词元余额（万星词元·{0}）。", [router]));
  if (opts.targetExplicit) {
    const files = await writeLlmConfig(opts.target, key, router);
    console.log(tmsgT("  已写入 {0} 的 LLM 配置：{1}", [opts.target, files.join("、")]));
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
  const os = await import("node:os");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const probe = "Reply with exactly: FACET_KEY_OK";
  const marker = "FACET_KEY_OK";
  // Clean throwaway cwd: claude embeds any CLAUDE.md found under the cwd into
  // the request, and the edge WAF rejects some such content — which would read
  // as "config wrong" when the config is fine.
  const work = await mkdtemp(path.join(os.tmpdir(), "facet-key-round-"));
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
    await rm(work, { recursive: true, force: true });
    return { ok: false, reason: `没有 ${target} 的回合探针（未支持），配置已写但未验证` };
  }
  const run = await new Promise((resolve) => {
    let out = "", err = "", done = false;
    // shell on Windows: npm-installed CLIs are .cmd shims, which spawn cannot
    // execute directly (ENOENT with empty output — reads as "model returned
    // nothing"). The probe has no user input, so nothing needs escaping.
    const child = spawn(cmd, args, { env, cwd: work, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32", detached: process.platform !== "win32" });
    const finish = (code, reason) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, err, reason }); };
    const timer = setTimeout(() => {
      try { process.platform === "win32" ? child.kill() : process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      finish(null, "超时（90s）");
    }, 90_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => finish(null, `无法启动 ${cmd}：${e.code || e.message}`));
    child.on("close", (code) => finish(code, null));
  });
  await rm(work, { recursive: true, force: true });
  if (run.reason) return { ok: false, reason: run.reason };
  if (!run.out.includes(marker)) {
    const tail = (run.out + run.err).trim().split("\n").slice(-3).join(" | ").slice(0, 300);
    return { ok: false, reason: `模型未回标记（可能是写错位置/端点不通）：${tail}` };
  }
  return { ok: true, model };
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

async function keyRun(opts) {
  const sub = opts.subcommand || "provision";
  if (sub === "status") return keyStatus(opts);
  if (sub === "provision") return keyProvision(opts);
  throw new Error(tmsgT("key 的子命令只接受 provision | status（收到 {0}）", [sub]));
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

// Three-way merge helpers for upgrade (tide-facet-pack-install-upgrade)
// base = old pack version, theirs = new pack version, ours = local modifications
async function fetchSkillVersion(baseUrl, packId, version, skillName) {
  const url = `${baseUrl}/api/packs/${encodeURIComponent(packId)}/versions/${encodeURIComponent(version)}/skills/${encodeURIComponent(skillName)}.md`;
  const r = await fetch(url, { headers: { Accept: "text/markdown" } }).catch(() => null);
  if (!r?.ok) return null;
  return r.text();
}

function diff3Merge(base, ours, theirs) {
  // Simple three-way merge using line-based diff3 algorithm
  // Returns { merged, conflicts: [{ line, base, ours, theirs }] }
  const baseLines = base.split("\n");
  const oursLines = ours.split("\n");
  const theirsLines = theirs.split("\n");

  // Find common prefix
  let prefix = 0;
  while (prefix < baseLines.length && prefix < oursLines.length && prefix < theirsLines.length &&
         baseLines[prefix] === oursLines[prefix] && baseLines[prefix] === theirsLines[prefix]) {
    prefix++;
  }

  // Find common suffix
  let suffix = 0;
  while (suffix < baseLines.length - prefix && suffix < oursLines.length - prefix && suffix < theirsLines.length - prefix &&
         baseLines[baseLines.length - 1 - suffix] === oursLines[oursLines.length - 1 - suffix] &&
         baseLines[baseLines.length - 1 - suffix] === theirsLines[theirsLines.length - 1 - suffix]) {
    suffix++;
  }

  const baseMiddle = baseLines.slice(prefix, baseLines.length - suffix);
  const oursMiddle = oursLines.slice(prefix, oursLines.length - suffix);
  const theirsMiddle = theirsLines.slice(prefix, theirsLines.length - suffix);

  const conflicts = [];
  let merged = [...baseLines.slice(0, prefix)];

  // If all three agree on the middle, use it
  if (JSON.stringify(baseMiddle) === JSON.stringify(oursMiddle) && JSON.stringify(oursMiddle) === JSON.stringify(theirsMiddle)) {
    merged.push(...baseMiddle);
  } else if (JSON.stringify(baseMiddle) === JSON.stringify(oursMiddle)) {
    // Only theirs changed
    merged.push(...theirsMiddle);
  } else if (JSON.stringify(baseMiddle) === JSON.stringify(theirsMiddle)) {
    // Only ours changed
    merged.push(...oursMiddle);
  } else if (JSON.stringify(oursMiddle) === JSON.stringify(theirsMiddle)) {
    // Both changed same way
    merged.push(...oursMiddle);
  } else {
    // Conflict: all three differ
    conflicts.push({ line: prefix + 1, base: baseMiddle.join("\n"), ours: oursMiddle.join("\n"), theirs: theirsMiddle.join("\n") });
    // Use ours as base, mark conflict
    merged.push(`<<<<<<< OURS`);
    merged.push(...oursMiddle);
    merged.push(`=======`);
    merged.push(...theirsMiddle);
    merged.push(`>>>>>>> THEIRS`);
  }

  merged.push(...baseLines.slice(baseLines.length - suffix));
  return { merged: merged.join("\n"), conflicts };
}

async function threeWayMergeSkills({ base, theirs, ours, packId, baseUrl, target }) {
  // Get the list of skills from the new version
  const detail = await fetchJson(`${baseUrl}/api/packs/${encodeURIComponent(packId)}`).catch(() => null);
  if (!detail?.manifest?.skills) return;

  for (const skill of detail.manifest.skills) {
    const skillName = skill.name;
    const skillDir = path.join(ours, skillName);
    const skillFile = path.join(skillDir, "SKILL.md");

    // Fetch base version (old pack)
    const baseContent = await fetchSkillVersion(baseUrl, packId, base, skillName);
    // Fetch theirs version (new pack)
    const theirsContent = await fetchSkillVersion(baseUrl, packId, theirs, skillName);
    // Read ours (local)
    let oursContent = "";
    try { oursContent = await readFile(skillFile, "utf8"); } catch { oursContent = ""; }

    if (!theirsContent) continue; // Skill removed in new version

    if (!baseContent) {
      // New skill in new version - just install it
      await mkdir(skillDir, { recursive: true });
      await writeFile(skillFile, theirsContent, "utf8");
      continue;
    }

    if (!oursContent) {
      // Local file missing - use theirs
      await mkdir(skillDir, { recursive: true });
      await writeFile(skillFile, theirsContent, "utf8");
      continue;
    }

    // Three-way merge
    const { merged, conflicts } = diff3Merge(baseContent, oursContent, theirsContent);
    if (conflicts.length > 0) {
      // Write merged with conflict markers and .rej file
      await writeFile(skillFile, merged, "utf8");
      const rejFile = skillFile + ".rej";
      const rejContent = conflicts.map(c =>
        `<<<<<<< BASE (v${base})\n${c.base}\n=======\n${c.ours}\n>>>>>>> OURS\n=======\n${c.theirs}\n>>>>>>> THEIRS (v${theirs})`
      ).join("\n\n");
      await writeFile(rejFile, rejContent, "utf8");
      console.log(tmsgT("  ⚠ 技能 {0} 有冲突，已生成 {1} 供人工处理", [skillName, path.basename(rejFile)]));
    } else {
      await writeFile(skillFile, merged, "utf8");
    }

    // Update ledger
    appliedLedger.record({
      harness: target, kind: "skills", path: skillDir, hash: appliedLedger.hashTree(skillDir),
      packId, version: String(theirs),
    });
  }
}

async function dryRunThreeWayMergeSkills({ base, theirs, ours, packId, baseUrl }) {
  const detail = await fetchJson(`${baseUrl}/api/packs/${encodeURIComponent(packId)}`).catch(() => null);
  if (!detail?.manifest?.skills) return { conflicts: [] };

  const conflicts = [];
  for (const skill of detail.manifest.skills) {
    const skillName = skill.name;
    const skillFile = path.join(ours, skillName, "SKILL.md");

    const baseContent = await fetchSkillVersion(baseUrl, packId, base, skillName);
    const theirsContent = await fetchSkillVersion(baseUrl, packId, theirs, skillName);
    let oursContent = "";
    try { oursContent = await readFile(skillFile, "utf8"); } catch { oursContent = ""; }

    if (!theirsContent) continue;
    if (!baseContent || !oursContent) continue; // New skill or missing local - no conflict

    const { conflicts: skillConflicts } = diff3Merge(baseContent, oursContent, theirsContent);
    for (const c of skillConflicts) {
      conflicts.push({ name: skillName, message: `第 ${c.line} 行附近：base/ours/theirs 三方均不相同` });
    }
  }
  return { conflicts };
}

async function threeWayMergeModules({ detail, harness, project, packId }) {
  const manifest = detail.manifest ?? {};
  for (const kind of FACET_MODULE_KINDS) {
    const entries = moduleEntries(manifest, kind);
    if (entries.length === 0) continue;
    const declared = moduleTarget(harness, kind);
    if (!declared) continue;
    const targetFile = resolveHomePath(declared, project);
    let currentContent = "";
    try { currentContent = await readFile(targetFile, "utf8"); } catch { currentContent = ""; }

    for (const entry of entries) {
      const marker = `facet:${packId}:${kind}:${entry.name ?? entry.title}`;
      const beginMarker = `<!-- ${marker}:begin -->`;
      const endMarker = `<!-- ${marker}:end -->`;

      // Find our block in current file
      const start = currentContent.indexOf(beginMarker);
      const end = currentContent.indexOf(endMarker);
      let oursBlock = "";
      if (start !== -1 && end !== -1 && end > start) {
        oursBlock = currentContent.slice(start, end + endMarker.length);
      }

      // Render the new block
      const { marker: newMarker, text: newBlock } = renderModuleEntry(kind, entry, { packId, harness });

      // For three-way merge, we need base (old version) block
      // Since we don't have easy access to old version, we'll use a simpler approach:
      // If the block exists and matches the new block, no change.
      // If the block exists but differs, it's a local modification - keep ours.
      // If the block doesn't exist, add the new block.

      if (oursBlock && oursBlock !== newBlock) {
        // Local modification detected - keep ours, but log warning
        console.log(tmsgT("  ⚠ 模块 {0}:{1} 有本地修改，保留本地版本（新版本变更未合并）", [kind, entry.name ?? entry.title]));
        // Don't overwrite - keep local version
      } else if (!oursBlock) {
        // No existing block - add new one
        await writeFile(targetFile, upsertModuleBlock(currentContent, newMarker, newBlock), "utf8");
        appliedLedger.record({
          harness, kind, path: targetFile, hash: appliedLedger.hashOf(newBlock.trimEnd()), marker: newMarker,
          packId, version: String(detail.version),
        });
      }
    }
  }
}

async function dryRunThreeWayMergeModules({ detail, harness, project, packId }) {
  const manifest = detail.manifest ?? {};
  const conflicts = [];
  for (const kind of FACET_MODULE_KINDS) {
    const entries = moduleEntries(manifest, kind);
    if (entries.length === 0) continue;
    const declared = moduleTarget(harness, kind);
    if (!declared) continue;
    const targetFile = resolveHomePath(declared, project);
    let currentContent = "";
    try { currentContent = await readFile(targetFile, "utf8"); } catch { currentContent = ""; }

    for (const entry of entries) {
      const marker = `facet:${packId}:${kind}:${entry.name ?? entry.title}`;
      const beginMarker = `<!-- ${marker}:begin -->`;
      if (currentContent.includes(beginMarker)) {
        // Check if content differs
        const { marker: newMarker, text: newBlock } = renderModuleEntry(kind, entry, { packId, harness });
        const newBegin = `<!-- ${newMarker}:begin -->`;
        const newEnd = `<!-- ${newMarker}:end -->`;
        const start = currentContent.indexOf(newBegin);
        const end = currentContent.indexOf(newEnd);
        if (start !== -1 && end !== -1 && end > start) {
          const existingBlock = currentContent.slice(start, end + newEnd.length);
          if (existingBlock !== newBlock) {
            conflicts.push({ kind, name: entry.name ?? entry.title, message: `本地修改与新版本不一致` });
          }
        }
      }
    }
  }
  return { conflicts };
}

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
  let failed = 0;
  for (const rec of targets) {
    const label = `${rec.name ?? rec.packId}（${rec.target}${rec.scope === "项目级" ? " · 项目级" : ""}）`;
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

    // Three-way merge for skills and modules
    if (opts.dryRun) {
      console.log(tmsgT("↻ {0} v{1} → v{2}（dry-run 三向合并预估）；{3}", [label, rec.version, detail.version, fromNote]));
      const skillDiffs = await dryRunThreeWayMergeSkills({ base: rec.version, theirs: detail.version, ours: dir, packId: rec.packId, baseUrl: base, target: rec.target });
      const moduleDiffs = await dryRunThreeWayMergeModules({ detail, harness: rec.target, project: rec.project, packId: rec.packId, oldVersion: rec.version });
      if (skillDiffs.conflicts.length > 0 || moduleDiffs.conflicts.length > 0) {
        console.log(tmsg("  冲突预估："));
        for (const c of skillDiffs.conflicts) console.log(`    技能 ${c.name}: ${c.message}`);
        for (const c of moduleDiffs.conflicts) console.log(`    模块 ${c.kind}:${c.name}: ${c.message}`);
      } else {
        console.log(tmsg("  无冲突，可自动合并"));
      }
      continue;
    }

    console.log(tmsgT("↻ {0} v{1} → v{2}（三向合并升级）；{3}", [label, rec.version, detail.version, fromNote]));
    await threeWayMergeSkills({ base: rec.version, theirs: detail.version, ours: dir, packId: rec.packId, baseUrl: base, target: rec.target });
    await threeWayMergeModules({ detail, harness: rec.target, project: rec.project, packId: rec.packId, oldVersion: rec.version });
    await recordInstall({
      ...rec,
      base,
      version: detail.version,
      installedAt: new Date().toISOString(),
      manifest: slimManifest(detail.manifest, { name: detail.name, version: detail.version }),
    });
    upgraded += 1;
  }
  if (failed > 0) {
    console.log(`${upgraded > 0 ? `完成：${upgraded} 笔更新` : tmsg("没有需要更新的安装")}；${failed} 笔失败（见上方 ✗）。`);
    process.exitCode = 1;
  } else {
    console.log(upgraded > 0 ? `完成：${upgraded} 笔更新（三向合并，无订阅副作用——快照模型）。` : tmsg("没有需要更新的安装。"));
  }
}

// ── permission: pack 权限查询与授权（tide-facet-pack-install-upgrade） ───────────
// 权限模型沿用现有 group/scope/metering。CLI 直连注册表 API。
async function permissionRun(opts) {
  const sub = opts.subcommand || "check";
  const registry = String(opts.registry || DEFAULT_REGISTRY).replace(/\/+$/, "");
  const base = String(opts.base || DEFAULT_BASE).replace(/\/+$/, "");

  if (sub === "check") {
    await permissionCheck(opts, registry, base);
  } else if (sub === "grant") {
    await permissionGrant(opts, registry);
  } else if (sub === "revoke") {
    await permissionRevoke(opts, registry);
  } else if (sub === "list") {
    await permissionList(opts, registry);
  } else {
    throw new Error(tmsgT("permission 的子命令只接受 check|grant|revoke|list（收到 {0}）", [sub]));
  }
}

async function permissionCheck(opts, registry, base) {
  const packRef = opts.packRef;
  if (!packRef) throw new Error(tmsg("permission check 需要 <packRef>"));
  const packId = extractPackId(packRef);
  const detail = await fetchJson(`${base}/api/packs/${encodeURIComponent(packId)}`).catch(() => null);
  if (!detail?.id) throw new Error(tmsgT("智能体未找到：{0}", [packId]));

  const manifest = detail.manifest ?? {};
  // 组需求有两处声明：manifest.requiredGroups，和每个 MCP 自己的 requiredGroup。
  // 只看前者会漏掉「工具面要进组」的包（实测柏讯 · 模拟交易工作台：组只在
  // mcpServers[].requiredGroup 上，manifest.requiredGroups 是空的），于是
  // permission check 会误报「不需要授权」，而 pack deps 又显示需要组 —— 两处必须同源。
  const mcpGroups = (manifest.mcpServers ?? []).map(m => m?.requiredGroup).filter(Boolean);
  const required = {
    group: [...new Set([
      ...(manifest.requiredGroups ?? []).map(g => typeof g === "string" ? g : g?.name).filter(Boolean),
      ...mcpGroups,
    ])],
    scope: (manifest.requiredScopes ?? []).map(s => typeof s === "string" ? s : s?.name).filter(Boolean),
    metering: (manifest.requiredMetering ?? []).map(m => typeof m === "string" ? m : m?.name).filter(Boolean),
  };

  // Fetch current grants from registry
  const stored = await loadCredentials();
  let grants = { group: [], scope: [], metering: [] };
  if (stored?.key) {
    try {
      const r = await fetch(`${registry}/api/permissions/grants`, {
        headers: { Authorization: `Bearer ${stored.key}`, Accept: "application/json" },
      });
      if (r.ok) {
        const data = await r.json().catch(() => ({}));
        grants = data?.grants ?? grants;
      }
    } catch { /* registry may not have permissions endpoint yet */ }
  }

  const now = Date.now();
  const checkCategory = (cat) => (required[cat] ?? []).map(name => {
    const grant = (grants[cat] ?? []).find(g => g.name === name);
    const satisfied = Boolean(grant);
    const expired = grant?.expiresAt && new Date(grant.expiresAt).getTime() <= now;
    return { name, satisfied: satisfied && !expired, expired: !!expired, expiresAt: grant?.expiresAt ?? null };
  });

  const result = {
    packId: detail.id,
    packName: detail.name,
    group: checkCategory("group"),
    scope: checkCategory("scope"),
    metering: checkCategory("metering"),
  };

  if (opts.json) {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    return;
  }

  console.log(tmsgT("权限检查 · {0}（{1}）", [detail.name, detail.id]));
  // 只渲染三类权限：result 里还有 packId / packName 两个字符串字段，直接
  // Object.entries 会把它们当数组迭代，打出「✗ undefined」。以前位置参数不通，
  // 这段从没被真正跑到过（0.5.9 修参数才暴露）。
  let printed = 0;
  for (const cat of ["group", "scope", "metering"]) {
    const items = result[cat] ?? [];
    if (items.length === 0) continue;
    printed += items.length;
    console.log(tmsgT("  {0}：", [cat]));
    for (const item of items) {
      const status = item.satisfied ? "✓" : (item.expired ? "✗ (过期)" : "✗");
      const exp = item.expiresAt ? ` 过期：${new Date(item.expiresAt).toLocaleString()}` : "";
      console.log(`    ${status} ${item.name}${exp}`);
    }
  }
  if (printed === 0) console.log(tmsg("  这个包不要求组/权限/计量——不需要额外授权。"));
}

async function permissionGrant(opts, registry) {
  const packRef = opts.packRef;
  const scope = opts.args?.[0] ?? opts.packRef; // scope is second positional
  if (!packRef || !scope) throw new Error(tmsg("permission grant 需要 <packRef> <scope>"));
  if (!["group", "scope", "metering"].includes(scope)) throw new Error(tmsg("scope 必须是 group、scope 或 metering 之一"));
  const group = opts.group ?? "current-user";
  const ttl = opts.ttl ? Number(opts.ttl) : 365;
  if (!Number.isInteger(ttl) || ttl <= 0) throw new Error(tmsg("--ttl 必须是正整数天数"));

  const stored = await loadCredentials();
  if (!stored?.key) throw new Error(tmsg("未存调用键——先运行 facet connect 铸取 wgk- 键"));

  const expiresAt = new Date(Date.now() + ttl * 24 * 60 * 60 * 1000).toISOString();
  const r = await fetch(`${registry}/api/permissions/grant`, {
    method: "POST",
    headers: { Authorization: `Bearer ${stored.key}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ packRef, scope, name: opts.name ?? "default", group, expiresAt }),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(tmsgT("授权失败（HTTP {0}）：{1}", [r.status, err.error ?? "未知错误"]));
  }
  const result = await r.json().catch(() => ({}));
  if (opts.json) {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  } else {
    console.log(tmsgT("✓ 已授予 {0} 权限给 {1}（过期：{2}）", [scope, group, expiresAt]));
  }
}

async function permissionRevoke(opts, registry) {
  const packRef = opts.packRef;
  const scope = opts.args?.[0] ?? opts.packRef;
  if (!packRef || !scope) throw new Error(tmsg("permission revoke 需要 <packRef> <scope>"));
  if (!["group", "scope", "metering"].includes(scope)) throw new Error(tmsg("scope 必须是 group、scope 或 metering 之一"));
  const group = opts.group ?? "current-user";

  const stored = await loadCredentials();
  if (!stored?.key) throw new Error(tmsg("未存调用键——先运行 facet connect 铸取 wgk- 键"));

  const r = await fetch(`${registry}/api/permissions/revoke`, {
    method: "POST",
    headers: { Authorization: `Bearer ${stored.key}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ packRef, scope, group }),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(tmsgT("撤销失败（HTTP {0}）：{1}", [r.status, err.error ?? "未知错误"]));
  }
  if (opts.json) {
    console.log(JSON.stringify({ ok: true }, null, 2));
  } else {
    console.log(tmsgT("✓ 已撤销 {0} 权限（{1}）", [scope, group]));
  }
}

async function permissionList(opts, registry) {
  const stored = await loadCredentials();
  if (!stored?.key) {
    if (opts.json) console.log(JSON.stringify({ ok: true, grants: { group: [], scope: [], metering: [] } }, null, 2));
    else console.log(tmsg("未存调用键——先运行 facet connect 铸取 wgk- 键"));
    return;
  }

  try {
    const r = await fetch(`${registry}/api/permissions/grants`, {
      headers: { Authorization: `Bearer ${stored.key}`, Accept: "application/json" },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json().catch(() => ({}));
    const grants = data?.grants ?? { group: [], scope: [], metering: [] };
    const now = Date.now();
    for (const cat of ["group", "scope", "metering"]) {
      grants[cat] = (grants[cat] ?? []).map(g => ({ ...g, expired: g.expiresAt && new Date(g.expiresAt).getTime() <= now }));
    }
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, grants }, null, 2));
    } else {
      console.log(tmsg("当前权限授权："));
      for (const [cat, items] of Object.entries(grants)) {
        if (items.length === 0) continue;
        console.log(tmsgT("  {0}：", [cat]));
        for (const item of items) {
          const status = item.expired ? "✗ (过期)" : "✓";
          const exp = item.expiresAt ? ` 过期：${new Date(item.expiresAt).toLocaleString()}` : "";
          console.log(`    ${status} ${item.name} (pack: ${item.packRef ?? "?"}, group: ${item.group ?? "?"})${exp}`);
        }
      }
    }
  } catch (e) {
    throw new Error(tmsgT("查询权限失败：{0}", [e.message]));
  }
}

// ── pack: pack 依赖图与元数据查询（tide-facet-pack-install-upgrade） ───────────
// 本地 pack 目录（读 manifest.json / pack.json）或直接给 manifest JSON 文件。
// 只做形状校验；字段合规仍由安装/市场校验负责，读依赖树这一步不拦。
async function readLocalPackDetail(ref) {
  const asPath = path.resolve(String(ref));
  const st = await stat(asPath).catch(() => null);
  if (!st) return null;
  let manifest = null;
  let baseDir = null;
  if (st.isDirectory()) {
    baseDir = asPath;
    for (const name of ["manifest.json", "pack.json"]) {
      try {
        const parsed = JSON.parse(await readFile(path.join(asPath, name), "utf8"));
        if (parsed && typeof parsed === "object") { manifest = parsed; break; }
      } catch { /* 没有这个文件或不是 JSON：试下一个 */ }
    }
    if (!manifest) return null;
  } else if (st.isFile()) {
    if (!/\.json$/i.test(asPath)) return null;
    try {
      manifest = JSON.parse(await readFile(asPath, "utf8"));
    } catch (e) {
      throw new Error(tmsgT("清单不是合法 JSON：{0}", [e.message]));
    }
    baseDir = path.dirname(asPath);
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  const id = manifest.id || path.basename(baseDir);
  return { id, name: manifest.name || id, version: manifest.version || "local", manifest };
}

async function packRun(opts) {
  const sub = opts.subcommand || "deps";
  if (sub !== "deps") throw new Error(tmsgT("pack 的子命令只接受 deps（收到 {0}）", [sub]));

  const packRef = opts.packRef;
  if (!packRef) throw new Error(tmsg("pack deps 需要 <packRef>"));

  // 本地目录/清单优先：自己正在做的包，装之前就该能看依赖，不该逼人先发到市场，
  // 也不该因为市场 5xx 就把「包不存在」错报到用户脸上。
  let detail = await readLocalPackDetail(packRef);
  const source = detail ? "local" : "market";
  if (!detail) {
    const base = String(opts.base || DEFAULT_BASE).replace(/\/+$/, "");
    let failure = null;
    detail = await fetchJson(`${base}/api/packs/${encodeURIComponent(extractPackId(packRef))}`)
      .catch((e) => { failure = e; return null; });
    if (!detail?.id) {
      const msg = String(failure?.message || "");
      if (/HTTP 5\d\d/.test(msg)) {
        throw new Error(tmsgT("市场暂时不可用（{0}）——这不代表包不存在；稍后重试，或直接指到本地目录/清单", [msg]));
      }
      throw new Error(tmsgT("智能体未找到：{0}", [packRef]));
    }
  }

  const report = buildDependencyReport(detail.manifest ?? {});
  const verdict = infraVerdict(report.infra);

  if (opts.json) {
    console.log(JSON.stringify({ ok: true, source, packId: detail.id, packName: detail.name, version: detail.version, verdict, ...report }, null, 2));
    return;
  }

  const fromStr = source === "local" ? tmsg("本地") : tmsg("市场");
  console.log(tmsgT("依赖树 · {0}（{1}）v{2} · {3}", [detail.name, detail.id, detail.version, fromStr]));
  console.log(tmsg("  技能："));
  for (const s of report.skills) {
    const depStr = s.dependencies?.length ? ` → ${s.dependencies.join(", ")}` : "";
    console.log(`    · ${s.name}${depStr}`);
  }
  console.log(tmsg("  MCP："));
  for (const m of report.mcpServers) {
    const toolStr = m.allowTools?.length ? `（工具：${m.allowTools.join(", ")}）` : "";
    const depStr = m.dependencies?.length ? ` → ${m.dependencies.join(", ")}` : "";
    const kindStr = m.resolvedKind ? ` [${m.resolvedKind}]` : "";
    console.log(`    · ${m.registryName}${kindStr}${toolStr}${depStr}`);
  }
  console.log(tmsg("  人设/岗位："));
  for (const a of report.agents) {
    const skills = a.resources?.skills ?? [];
    const mcp = a.resources?.mcpServers ?? [];
    console.log(`    · ${a.id} (${a.name ?? a.id}) 技能: ${skills.join(", ") || "（无）"} MCP: ${mcp.join(", ") || "（无）"}`);
  }
  if (report.cycles.length > 0) {
    console.log(tmsg("  ⚠ 检测到循环依赖："));
    for (const c of report.cycles) console.log(`    ${c.join(" → ")}`);
  }

  // 基座需求 —— 这一节就是「装之前要不要先起自己的基础设施」的答案。
  console.log(tmsg("\n  基座需求："));
  if (verdict === "pure-skills") {
    console.log(tmsg("    ○ 纯技能包：不需要任何基础设施，装完即用。"));
  } else {
    if (report.infra.remote.length > 0) {
      const names = report.infra.remote.map((m) => m.registryName).join("、");
      const ep = report.infra.remote.find((m) => m.resolvedEndpoint)?.resolvedEndpoint;
      console.log(tmsgT("    ● 远端工具面 {0} 个：{1}", [String(report.infra.remote.length), names]));
      if (ep) console.log(tmsgT("      由 {0} 提供——客户不用起服务，只需要调用键或进组。", [ep]));
    }
    if (report.infra.local.length > 0) {
      const names = report.infra.local.map((m) => m.registryName).join("、");
      console.log(tmsgT("    ● 平台内建服务 {0} 个：{1} —— 需要本地平台栈（PG + 平台服务）或跑在壹座里。", [String(report.infra.local.length), names]));
    }
    if (report.infra.unknown.length > 0) {
      const names = report.infra.unknown.map((m) => m.registryName).join("、");
      console.log(tmsgT("    ？ 解析不出来 {0} 个：{1} —— 待确认，别当成能直接用。", [String(report.infra.unknown.length), names]));
    }
    if (report.groups.length > 0) console.log(tmsgT("    · 需要组：{0}", [report.groups.join("、")]));
  }
}


// ── hosting: 一个能力，三种放法（ability-hosting/1） ──────────────────────────
//
// 用户判断（2027-01-02）：能力层要能放在三个地方——本机、客户自己的服务器、我们托管。
// 定义层（pack manifest）只写逻辑名，落地靠部署层 `~/.facet/ability-endpoints.json`
// （ACP 会话启动时由 platformMcpObligationRows 读）。本命令是那条链的人用入口：
// 选形态 → 写/删一条覆盖 → probe 真连一次。
function readAbilityDoc() {
  const file = abilityEndpointsPath({});
  try {
    const raw = readFileSync(file, "utf8");
    const doc = JSON.parse(raw);
    return { file, doc: doc && typeof doc === "object" ? doc : null, raw };
  } catch {
    return { file, doc: null, raw: null };
  }
}

function writeAbilityDoc(file, doc) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  // 端点条目里可能有令牌：文件必须只有本人可读（新文件由 mode 管，老文件补 chmod）。
  try {
    chmodSync(file, 0o600);
  } catch {
    /* 非 POSIX 或无权限时保持原样，不因此失败 */
  }
}

const PROBE_LABEL = {
  ok: "✓ 可用",
  empty: "○ 连上了但没有工具",
  auth: "✗ 需要认证（缺令牌或令牌无效）",
  unreachable: "✗ 连不上",
  "fake-handshake": "✗ 假握手：initialize 成功但工具面不认识这个能力",
  malformed: "✗ 响应形状不对",
};

async function hostingRun(opts) {
  const sub = opts.subcommand || "list";
  const { file, doc } = readAbilityDoc();
  const endpoints = doc?.endpoints && typeof doc.endpoints === "object" ? doc.endpoints : {};

  if (sub === "show") {
    if (!doc) {
      console.log(tmsgT("还没有部署层注册表：{0}（全部能力按同机默认装配）", [file]));
      return;
    }
    console.log(opts.json ? JSON.stringify(doc, null, 2) : `${file}\n${JSON.stringify(doc, null, 2)}`);
    return;
  }

  if (sub === "list") {
    const rows = describeAbilityRows({ endpoints, names: Object.keys(LOCAL_DEFAULTS) });
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, file, rows }, null, 2));
      return;
    }
    console.log(tmsgT("能力放哪 · {0}", [file]));
    for (const r of rows) {
      const where =
        r.source === "override"
          ? `${ABILITY_MODE_LABEL[r.mode] ?? r.mode} → ${r.url}`
          : r.source === "local-default"
            ? `本机默认 → ${r.url}`
            : "没有端点（装相关包会「技能在、工具不在」）";
      console.log(`  · ${r.name}：${where}${r.source === "override" && r.auth === "yes" ? "（带令牌）" : ""}`);
    }
    console.log(tmsg("\n换放法：facet hosting set <name> local|self|managed [--mcp-url <u>] [--token-env <ENV>]（细节见 facet help hosting）"));
    return;
  }

  if (sub === "set" || sub === "unset") {
    const name = opts.packRef;
    if (!name) throw new Error(tmsg("hosting set/unset 需要 <name>（例如 fd-memory）"));
    const mode = sub === "unset" ? "local" : String(opts.args?.[0] || "local").trim();
    const plan = planAbilitySet({
      name,
      mode,
      url: opts.mcpUrl,
      token: opts.key,
      tokenEnv: opts.tokenEnv,
    });
    if (!plan.ok) throw new Error(plan.error);
    for (const w of plan.warnings ?? []) console.log(tmsgT("  ！{0}", [w]));
    const next = applyAbilitySet(doc, plan);
    writeAbilityDoc(file, next);
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, mode: plan.mode, name, file, doc: next, note: plan.note }, null, 2));
      return;
    }
    console.log(tmsgT("✓ {0} → {1}", [plan.name, ABILITY_MODE_LABEL[plan.mode]]));
    if (plan.note) console.log(`  ${plan.note}`);
    console.log(tmsgT("  写入 {0}（0600）", [file]));
    console.log(tmsg("  下一步：facet hosting probe " + plan.name + " 真连一次——握手成功不代表工具面在。"));
    return;
  }

  if (sub === "probe") {
    const name = opts.packRef;
    if (!name) throw new Error(tmsg("hosting probe 需要 <name>"));
    let url = opts.mcpUrl ? String(opts.mcpUrl).trim() : "";
    const headers = {};
    if (!url) {
      const norm = normalizeAbilityEndpoint(endpoints[name], { env: process.env });
      if (norm.ok) {
        url = norm.endpoint.url;
        for (const h of norm.endpoint.headers) headers[h.name] = h.value;
      } else if (LOCAL_DEFAULTS[name]?.kind === "http") {
        url = LOCAL_DEFAULTS[name].value;
      }
    }
    if (!url) {
      throw new Error(tmsgT("{0} 没有 http 端点可探（本机形态下单据库走 stdio 脚本，不由 probe 探）。先用 --mcp-url 指定，或 hosting set <name> self/managed 落一条覆盖。", [name]));
    }
    if (opts.key) headers.Authorization = /^Bearer\s+/i.test(opts.key) ? opts.key : `Bearer ${opts.key}`;
    else if (opts.tokenEnv && process.env[opts.tokenEnv]) headers.Authorization = `Bearer ${process.env[opts.tokenEnv]}`;
    const res = await probeAbilityEndpoint({ url, headers });
    if (opts.json) {
      console.log(JSON.stringify({ ok: res.state === "ok", ability: name, url, ...res }, null, 2));
    } else {
      console.log(tmsgT("{0} · {1}", [name, url]));
      console.log(`  ${PROBE_LABEL[res.state] ?? res.state}${res.serverInfo?.name ? `（serverInfo: ${res.serverInfo.name}）` : ""}`);
      if (res.detail) console.log(`  ${res.detail}`);
      if (res.state === "fake-handshake") console.log(tmsg("  这不是你的配置问题：网关对未知 server 也会回 initialize。别把这一条当成能用。"));
    }
    if (res.state !== "ok") process.exitCode = 1;
    return;
  }

  throw new Error(tmsgT("hosting 的子命令只接受 list|set|unset|show|probe（收到 {0}）", [sub]));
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
//   wgk-  tool surface    — authorizes calling 千面 MCP/tool faces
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
    doc.security = { ...(doc.security ?? {}), auth: { ...(doc.security?.auth ?? {}), selectedType: "gemini-api-key" } };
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
    // interactive prompt — set it so an unattended run can reach the tools.
    doc.tools ??= {};
    doc.tools.approvalMode ??= "auto";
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
        name: "千面·万星词元",
        package: "aisdk:@ai-sdk/openai-compatible",
        settings: { baseURL: `${router}/v1`, apiKey: key },
        models: { [modelId]: { modelID: modelId, capabilities: { tools: true, input: ["text"], output: ["text"] } } },
      };
    } else {
      doc.provider ??= {};
      doc.provider.facet = {
        npm: "@ai-sdk/openai-compatible",
        name: "千面·万星词元",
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
    if (!/^\s*model_provider\s*=/m.test(text)) text = `model_provider = "facet"\n` + text;
    if (!/^\s*model\s*=/m.test(text)) text = `model = "${modelId}"\n` + text;
    const block = `\n[model_providers.facet]\nname = "千面·万星词元"\nbase_url = "${router}/v1"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\n`;
    if (!/\[model_providers\.facet\]/.test(text)) text = text.replace(/\s*$/, "\n") + block;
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
      displayName: "千面·万星词元",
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
  const tool = Boolean(await loadCredentials());
  const model = await llmKeyPresentForTarget(target);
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
    console.log(tmsg("  缺 · 工具面调用键（wgk-）：授权访问千面 MCP / 工具面。"));
    console.log(tmsgT("    补：facet connect --registry {0}   （登录后铸 wgk- 键，存本地 0600）", [String(base).replace(/\/+$/, "")]));
  }
  if (!model) {
    console.log(tmsg("  缺 · 模型调用键（sk-）：付你自己的 LLM 调用费（万星词元）。"));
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

  // 2. where state actually lands (facet-windows-local-compat 2.1). On Windows
  // the default is the C: drive — the exact directory a full-disk user has to
  // move — so doctor shows the RESOLVED path, not just whether the var is set.
  // Environment rows come BEFORE the tooling rows on purpose: on a box with no
  // room to write, "下一步" must be the disk, not a missing harness.
  const dataHome = describeDataHome();
  row(
    true,
    dataHome.set
      ? tmsgT("FACET_HOME={0} → 数据目录 {1}", [dataHome.base, dataHome.dir])
      : tmsgT("数据目录 {0}（默认；设 FACET_HOME 可指到非系统盘）", [dataHome.dir]),
  );
  // PLATFORM_DATA_DIR is the sibling switch. Unset, the repo-relative stores
  // (custom-skills) pin to the INSTALL directory — inside AppData\Roaming\npm on
  // a global Windows install, which is not where anyone looks for user state
  // (the 12-10 真机 doctor run hit exactly this). A warning, not a failure:
  // a dev checkout legitimately runs unpinned.
  if (dataHome.platformDataDir) row(true, tmsgT("PLATFORM_DATA_DIR={0}", [dataHome.platformDataDir]));
  else
    row(
      null,
      tmsg("PLATFORM_DATA_DIR 未设：custom-skills 等存储钉在 facet 安装目录（不是用户数据目录）"),
      tmsgT("把 FACET_HOME 指到非系统盘后重跑：{0}", [dataHome.dir]),
    );

  // 3. room to write (facet-windows-local-compat 1.1): the same measurement the
  // write commands gate on, surfaced up front. Low disk is the one ✗ that no
  // amount of configuration fixes, so doctor names the volume and the threshold.
  let lowDisk = null;
  const room = await readFreeBytes(dataHome.dir);
  const minBytes = diskGateMinBytes();
  if (room.ok) {
    const enough = room.freeBytes >= minBytes;
    if (!enough) lowDisk = { freeBytes: room.freeBytes, requiredBytes: minBytes, path: room.path };
    row(
      enough,
      tmsgT("磁盘：{0} 可用 {1} GB（写盘门槛 {2} GB）", [room.path, formatDiskBytes(room.freeBytes), formatDiskBytes(minBytes)]),
      enough ? null : tmsg("先释放磁盘（清理项就在上面），或把 FACET_HOME 指到别的盘"),
    );
  } else {
    // A probe that cannot read the volume must not turn doctor red: the write
    // commands fail open on the same result.
    row(true, tmsgT("磁盘：量不到 {0} 所在卷（{1}）——写盘命令会跳过磁盘门", [dataHome.dir, room.reason]));
  }

  // 4. harness detected
  const hits = detectInstalledHarnesses();
  if (hits.length) row(true, tmsgT("harness 已发现 {0} 个：{1}", [hits.length, hits.map((h) => h.target).join(", ")]));
  else row(false, tmsg("未发现已装的 AI harness"), tmsg("装一个（claude-code / cursor / codex / qwen…），或 --target 手动指定"));

  // 4b. tide entry (tide-portable-onboarding D3): the guides assume a `tide`
  // command; report which prefix actually works. Advisory when only the
  // equivalent entries are reachable — never red, never changes the exit code.
  const tideRow = doctorTideRow({ hasTide: commandOnPath("tide"), hasFacet: commandOnPath("facet") });
  row(tideRow.ok, tideRow.label, tideRow.next);

  // 4c. 平台默认连接（永忆 + 知库）：首次通知/默认启用/可取消的只读体检。
  // doctor 本身零写盘：undecided 只报状态，不在这里落 accepted。
  try {
    const platformHarness = platformHarnessForTarget(target);
    const platformStatus = loadPlatformConnections();
    if (platformStatus.reason === "disabled-by-env" || platformStatus.reason === "declined") {
      row(
        true,
        tmsgT("平台默认连接（永忆/知库）：已取消（{0}）", [platformStatus.reason === "disabled-by-env" ? "FACET_MCP_OBLIGATIONS=0" : "facet connect --platform off"]),
        tmsg("facet connect --platform on 可重新启用"),
      );
    } else {
      const resolved = resolvePlatformObligations({ harness: platformHarness });
      const creds = resolved.platform?.credentials ?? {};
      const wired = resolved.wired ?? [];
      if (creds.source === "none") {
        row(
          null,
          tmsgT("平台默认连接（永忆/知库）：{0}，但未找到永忆凭据", [platformStatus.firstRun ? "首次使用将默认启用" : "已启用"]),
          tmsg("yongyi connect claude-code --url http://127.0.0.1:49375 --as <你的身份>（或设 YONGYI_TOKEN_CLAUDE_CODE）；不想连接：facet connect --platform off"),
        );
      } else {
        const where = creds.source === "env" ? "环境变量" : `~/.yongyi 绑定 ${creds.binding ?? "(未知)"}`;
        const libOk = wired.includes("library");
        row(
          libOk ? true : null,
          tmsgT("平台默认连接（永忆/知库）：{0}，凭据 {1}（{2}）{3}", [
            platformStatus.firstRun ? "首次使用将默认启用" : "已启用",
            where,
            creds.url ?? "",
            libOk ? "，知库脚本已定位" : "，知库脚本未定位",
          ]),
          libOk ? null : tmsg("设 FACET_LIBRARY_MCP_SCRIPT，或从含 server/library-mcp.js 的仓库运行；不想连接：facet connect --platform off"),
        );
      }
    }
  } catch (e) {
    row(null, tmsgT("平台默认连接（永忆/知库）检查失败：{0}", [String(e?.message ?? e).slice(0, 160)]));
  }

  // 5. provider (BYOK / platform) for model calls
  let provider = null;
  try { provider = await resolveProvider({ flags: {} }); } catch { provider = null; }
  if (provider) {
    if (provider.custom) {
      // dsh 实际路由 = 注册的自定义 route；端点不一致（探测不出协议/端点不可达）
      // 时报红并给消歧命令，而不是等一个空回合。
      row(
        !provider.ambiguous,
        tmsgT("provider：自定义 {0}（{1}）· dsh route {2} · 端点 {3} · model {4}", [
          provider.providerType, provider.origin, provider.route, provider.endpoint, provider.model || DEFAULT_PROVIDER_MODEL,
        ]),
        provider.ambiguous
          ? tmsgT("端点协议探测不出——显式指定：FACET_PROVIDER_TYPE=anthropic-compatible|openai-compatible（或 facet provider --provider <type>），并确认端点可达")
          : null,
      );
    } else {
      row(true, tmsgT("provider：{0}（{1}）· model {2}", [provider.source, provider.origin, provider.model || DEFAULT_PROVIDER_MODEL]));
    }
  } else {
    row(false, tmsg("未配置 provider（模型调用没有凭证）"), tmsg("facet provider --base-url <url> --api-key <key>（或 facet key provision 用平台词元键）"));
  }

  // 6. two key domains
  const cred = await detectCredentials(target);
  if (cred.tool) row(true, tmsg("工具面调用键 wgk- 已存"));
  else row(false, tmsg("缺工具面调用键 wgk-（授权访问 MCP / 工具面）"), tmsgT("facet connect --registry {0}", [String(DEFAULT_REGISTRY).replace(/\/+$/, "")]));
  if (cred.model) row(true, tmsg("模型调用键 sk- 已存"));
  else row(false, tmsg("缺模型调用键 sk-（付你自己的 LLM 调用费）"), tmsgT("facet key provision --target {0}", [target]));

  // 7. installed packs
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

  // 8. tide ledger
  try {
    const dbFile = process.env.TIDE_DB || path.join(HOME(), ".facet", "tide.db");
    const has = existsSync(dbFile);
    row(has, has ? tmsgT("tide 台账：{0}", [dbFile]) : tmsg("tide 台账尚未建立（首次 dispatch 会自动创建）"));
  } catch { /* non-fatal */ }

  // print
  console.log(tmsgT("facet doctor · 环境体检（target={0}）", [target]));
  for (const r of rows) {
    // Three states: ✓ fine, ✗ broken (drives the next step), ! advisory — an
    // advisory never decides the exit code, it just names what to fix.
    const mark = r.ok === null ? "!" : r.ok ? "✓" : "✗";
    console.log(`  ${mark} ${r.label}`);
    if (r.ok !== true && r.next) console.log(`      → ${r.next}`);
  }
  if (lowDisk) {
    console.log("");
    for (const line of diskCleanupAdvice()) console.log(`  ${line}`);
    for (const line of offlineInstallHint()) console.log(`  ${line}`);
  }
  const firstMissing = rows.find((r) => r.ok === false && r.next);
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
  console.log(tmsgT("千面目录 · {0}{1}", [listing.base, opts.line ? tmsgT(" · {0}", [opts.line]) : ""]));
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
  console.log(tmsgT("千面搜索 · {0} · 「{1}」", [listing.base, query]));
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
  const writing = Boolean(opts.baseUrl || opts.apiKey || opts.model || opts.provider);
  if (!writing) {
    // Bare `facet provider` is the read face, same as `--show`.
    const stored = await loadProviderFile();
    console.log(tmsgT("provider 文件：{0}{1}", [file, stored ? "（0600）" : tmsg("（未配置）")]));
    if (stored) {
      console.log(`  baseUrl  ${stored.baseUrl}`);
      console.log(tmsgT("  apiKey   {0}（掩码回显，明文不打印）", [maskKey(stored.apiKey)]));
      console.log(tmsgT("  model    {0}", [stored.model ?? tmsgT("（未设，默认 {0}）", [DEFAULT_PROVIDER_MODEL])]));
      console.log(tmsgT("  provider {0}", [stored.provider ?? tmsgT("（未设，按端点路径/响应探测）")]));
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
    if (resolved.custom) {
      console.log(tmsgT("  dsh route {0}（provider={1}，端点 {2}）", [resolved.route, resolved.providerType, resolved.endpoint]));
    }
    return;
  }

  const stored = await loadProviderFile();
  const baseUrl = opts.baseUrl ?? stored?.baseUrl ?? null;
  const apiKey = opts.apiKey ?? stored?.apiKey ?? null;
  const model = opts.model ?? stored?.model ?? null;
  const providerType = normalizeProviderType(opts.provider ?? stored?.provider);
  if (!baseUrl || !apiKey) {
    throw new Error(tmsg("provider 需要 --base-url 与 --api-key——首次配置两者同给（之后可只改一项）"));
  }
  if (String(apiKey).startsWith("wgk-")) {
    throw new Error(tmsg("wgk- 是工具面调用键（facet connect 铸的），不能当模型凭证——请用你的 provider key"));
  }
  const doc = {
    baseUrl: validateProviderBaseUrl(baseUrl),
    apiKey: String(apiKey).trim(),
    model: model ? String(model).trim() : null,
    provider: providerType,
    updatedAt: new Date().toISOString(),
  };
  const wrote = await saveProviderFile(doc);
  console.log(tmsgT("✓ provider 已写入 {0}（0600，明文不进日志）", [wrote]));
  console.log(`  baseUrl  ${doc.baseUrl}`);
  console.log(`  apiKey   ${maskKey(doc.apiKey)}`);
  console.log(tmsgT("  model    {0}", [doc.model ?? tmsgT("（未设，默认 {0}）", [DEFAULT_PROVIDER_MODEL])]));
  console.log(tmsgT("  provider {0}", [doc.provider ?? tmsgT("（未设，按端点路径/响应探测）")]));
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
// 注入预算的缺省上限（字符），agent.prompt_budget_chars 可覆盖。
// 口径 = 真进 SYSTEM_PROMPT 的前缀（persona + 岗位 header + 技能目录）+ 技能正文，
// 见 packSkillBudget()。2026-12-21 实测 tide-reviewer 正文 22.7k + 前缀 1.9k = 24.6k：
// 旧口径（只数正文）24k 看似还剩 1.3k，实际已越线。上调到 32k 留出 ~23% 余量；
// Linux MAX_ARG_STRLEN = 128 KiB，32k 字符按 3 字节/字算 96 KiB，仍在单串上限内。
const PACK_PROMPT_SKILL_BUDGET = 32_000;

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

// The MCP wiring statement must match the rows `session/new` will actually carry
// (add-doubao-mcp-parity D4). "会真接入" is printed ONLY for a mode whose rows
// are really sent; every other mode names *why* not — never a claim the tool
// surface cannot back up.
function packMcpWiringStatement({ mcpMode, mcpUnresolved = 0, mcpReason = null, declared = 0 }) {
  if (mcpMode === "http") return "已接入本次 ACP 会话（http；见 session/new mcpServers）";
  if (mcpMode === "stdio") return "已接入本次 ACP 会话（stdio 桥：http-mcp-stdio-bridge；见 session/new mcpServers）";
  if (mcpMode === "none") {
    return `未接入：声明的 MCP 无可用端点（已跳过 ${mcpUnresolved || declared} 个，不猜 URL）`;
  }
  if (mcpMode === "unavailable") {
    return `未接入：${mcpReason || "no-bridge-command"}（改用 --harness claude 或安装桥）`;
  }
  // No plan (builtin dsh session): the materialized mcp.json is the record, the
  // local profile carries no MCP lines — the historical wording stays here only.
  return "ACP 会话里这些 MCP 会真接入（session/new mcpServers）";
}

// Always-on Facet Core entry for every pack session. The dashboard is a
// projection, not a prerequisite: an agent running any pack via a harness must
// still know the local CLI/MCP surface exists. Kept deliberately compact (the
// full manual is the facet-core skill); skipped when that skill is already in
// the pack so its full body is not duplicated.
export const FACET_CORE_BASE_PROMPT = [
  "## Facet Core 基础入口（不打开看板也能读写核心）",
  "本会话即使不打开 Facet 看板，也可以用本机 Facet Core 读写核心（work 卡、agent 消息、goal、narrative、attention、tide、协作记忆）：",
  "- 先自检：`facet core status`；PATH 里没有 `facet` 时试 `/opt/homebrew/bin/facet` 或 `~/.facet/bin/facet-runtime`。",
  "- 查工具与参数：`facet core tools`；调用：`facet core call <tool> --args '<json>'`，返回统一信封 `{schema:\"facet-core-tool-result/1\", ok, tool, data|error}`。",
  "- 当前会话已有 `facet_core_*` MCP 工具时可直接调用；没有就走上面的 Bash 通道。",
  "- 工具返回 `ok:false` 时如实报告，不伪造成功；不要要求用户打开看板。完整说明见 `facet-core` 技能。",
].join("\n");

/** 技能正文之前的固定前缀：persona + 岗位 header + 技能目录 + Facet Core 基础入口（注入与预算共用这一份拼法）。 */
function packPromptIntro({ pack, agent, persona, skills, root }) {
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
  } else {
    parts.push("\n\n## 包内技能\n（该岗位未声明技能）");
  }
  const hasFacetCoreSkill = skills.some((s) => s.name === "facet-core" && s.body);
  if (!hasFacetCoreSkill) parts.push(`\n\n${FACET_CORE_BASE_PROMPT}`);
  return parts.join("");
}

/**
 * 注入预算（openspec: skill-prompt-budget）：
 * - `agent.prompt_budget_chars` 优先，缺省 `PACK_PROMPT_SKILL_BUDGET`；
 * - 口径是「真进 SYSTEM_PROMPT 的字」= persona + 岗位 header + 技能目录 + 技能正文，
 *   不是只数正文——只数正文时 reviewer 正文 22.7k < 24k 看似没事，加上 persona/catalog
 *   实际 24.6k 已经越线（2026-12-21 实测）；
 * - 裁剪按技能边界（不切半个技能），放不下的进 excluded——由 buildPackSystemPrompt 写进
 *   提示词的 ⚠ 占位行、由 printPackBanner 打一行 `skill-prompt:`，不静默丢。
 */
export function packSkillBudget({ pack, agent, persona, skills, root }) {
  const declared = Number.isInteger(agent?.prompt_budget_chars) && agent.prompt_budget_chars > 0 ? agent.prompt_budget_chars : null;
  const budgetChars = declared ?? PACK_PROMPT_SKILL_BUDGET;
  const intro = packPromptIntro({ pack, agent, persona, skills, root });
  const withBody = skills.filter((s) => s.body);
  const result = budgetSkillPrompt({
    persona: intro,
    skills: withBody.map((s) => ({ name: s.name, chars: stripSkillFrontmatter(s.body).length })),
    budgetChars,
  });
  return { ...result, budgetChars, introChars: intro.length, declared: declared !== null };
}

/** The exact system prompt the turn will carry: persona, skills, MCP truth. */
export function buildPackSystemPrompt({ pack, agent, persona, skills, mcpTools, mcpServers, root, mcpMode = null, mcpUnresolved = 0, mcpReason = null, obligations = null, skillBudget = null, abilities = null }) {
  const parts = [packPromptIntro({ pack, agent, persona, skills, root })];

  if (skills.length > 0) {
    const budget = skillBudget ?? packSkillBudget({ pack, agent, persona, skills, root });
    const excluded = new Map((budget.excluded ?? []).map((e) => [e.name, e]));
    let used = budget.usedChars;
    const bodies = [];
    for (const skill of skills) {
      if (!skill.body) {
        bodies.push(`### 技能 ${skill.name}\n（正文不可得：${skill.bodySource}——不要假装读过它）`);
        continue;
      }
      const body = stripSkillFrontmatter(skill.body);
      const drop = excluded.get(skill.name);
      if (drop || budget.error) {
        const why = budget.error
          ? `注入预算配置有误（${budget.error}）`
          : `超出注入预算：正文 ${body.length} 字，预算 ${budget.budgetChars} 字（前缀+已注入 ${used}）`;
        bodies.push(`### 技能 ${skill.name}\n（⚠ ${why}，未注入——全文在 ${root}/skills/${safePackSegment(skill.name)}/SKILL.md，用前先 Read；不要假装读过它）`);
        continue;
      }
      used += body.length;
      bodies.push(`### 技能 ${skill.name}\n${body}`);
    }
    parts.push(`\n\n${bodies.join("\n\n")}`);
  }

  if (mcpServers.length > 0) {
    const rows = mcpServers.map((s) => {
      const tools = mcpTools?.[s.registryName];
      const narrowed = Array.isArray(tools) && tools.length > 0 ? `允许工具 ${tools.join("、")}` : "允许工具未收窄";
      return `- ${s.registryName}：${narrowed}`;
    });
    parts.push(
      `\n\n## 包声明的 MCP 连接\n${rows.join("\n")}\n` +
      `${packMcpWiringStatement({ mcpMode, mcpUnresolved, mcpReason, declared: mcpServers.length })}；若你的会话实际没有某个工具，不要假装调用，也不要伪造结果。`,
    );
  }
  // 平台义务 MCP（add-acp-obligation-mcp）：知库 + 永忆是固有挂载，不随岗位
  // 包声明走。只陈述真的进了 session/new rows 的名字（wired）——agent 的 persona
  // 里没有提过这些工具，没有这段它不会去查永忆/知库。abilities.allowTools 有
  // 岗位收窄时按实际允许工具陈述，不把全部工具写成可用。
  const obWired = Array.isArray(obligations?.wired) ? obligations.wired : [];
  if (obWired.length > 0) {
    const obAllow = obligations?.allowTools ?? {};
    const lines = [];
    if (obWired.includes("fd-memory")) {
      const narrowed = Array.isArray(obAllow["fd-memory"]) ? obAllow["fd-memory"].join(" / ") : null;
      lines.push(`- fd-memory（永忆·岗位记忆）：${narrowed || "memory_query / memory_read_page / memory_write_page / memory_handoff_begin / memory_handoff_accept / memory_overview / memory_recent / memory_by_domain / memory_handoff_list / memory_handoff_cancel"}——身份是本会话注入的岗位令牌。`);
    }
    if (obWired.includes("library")) {
      const narrowed = Array.isArray(obAllow["library"]) ? obAllow["library"].join(" / ") : null;
      lines.push(`- library（知库·平台文档库）：${narrowed || "list_library / search_library / read_document / fetch_document_file / read_page / write_page / verify_page / link_pages / search_feed / read_feed_page"}。`);
    }
    parts.push(
      `\n\n## 平台固有 MCP（义务挂载，不经岗位包声明）\n${lines.join("\n")}\n` +
      `${obligationSummary(obligations)}；若你的会话实际没有某个工具，不要假装调用，也不要伪造结果。`,
    );
  }
  if (abilities && typeof abilities === "object") {
    const exact = [];
    for (const srv of abilities.servers ?? []) {
      if (Array.isArray(srv.allowTools)) {
        exact.push(`- ${srv.name}（${srv.allowTools.join(" / ")}）`);
      } else if (srv.name !== "facet-core") {
        exact.push(`- ${srv.name}（全部工具）`);
      }
    }
    parts.push(
      `\n\n## 会话执行模式与 MCP ability\n模式：${abilities.mode}（请求 ${abilities.requestedMode ?? abilities.mode}）· ${formatAbilityMount(abilities)}` +
      (exact.length ? `\n${exact.join("\n")}` : "") +
      `\n未挂载的 MCP/工具不要假装可用；需要其他岗位能力时用 facet_core_role_dispatch 派发，或在 CLI 用 --mode solo / --agent 显式选择。`,
    );
  }
  return parts.join("");
}

/**
 * Coordinator-mode ("主理人") system prompt: this window talks to the user,
 * procures capability, and dispatches work — it is not a role. Keeps the main
 * context small (7 control Core tools: see / look / add / dispatch) and tells
 * the model to delegate concrete work to a solo role session instead of
 * role-playing it.
 */
export function coordinatorSystemPrompt({ pack = null, packRef = null } = {}) {
  const roles = pack ? packAgents(pack) : [];
  const roleLines = roles.length > 0
    ? roles.map((a) => `- ${a.id}${a.name ? `（${a.name}）` : ""}`).join("\n")
    : "（当前未指定岗位包，可通过 --pack <packRef> 指定，或直接询问用户要调用哪个包/岗位）";
  const packLine = packRef ? `\n当前默认 pack：${packRef}` : "";
  return [
    "# Facet 主理人（coordinator mode）",
    "你在这个窗口是用户的主理人：先听清他要做什么，再决定用什么能力、装哪个包、派给谁。本会话只挂 7 个控制面工具：facet_core_status、facet_core_packs_list、facet_core_pack_show、facet_core_market_list、facet_core_market_search、facet_core_pack_install、facet_core_role_dispatch。没有挂载岗位包技能、fd-memory、library 或任何岗位 MCP；未挂载的工具不要假装可用。",
    "选包/装包是你的活，顺序固定：① 先 packs_list / pack_show 看已经有什么，别重复装；② 不够用时用 market_search（或 market_list 按线）找候选，把「这包能做什么、要不要 wgk- 调用键或进组、装到哪个 harness」讲清楚；③ 用户点头后再 pack_install（confirm:true），一次只装一个，报写入路径与回执；④ 具体执行不在这个窗口扮演，用 role_dispatch 传 role + task 派给对应岗位的 solo 会话，再把结果整合给用户。",
    "「怎么用 Tide / 用哪个开发模式 / 要不要 Postgres」这类选择也归你：先问清目标是单机试用、多人协同还是持续调度，再给一条明确路径，不要把多个选项一起丢给用户让他自己选。",
    "任务只靠当前控制面工具就能回答时直接答；需要装包或派发时，先说清你的判断，再动手。",
    packLine,
    `可选岗位：\n${roleLines}`,
  ].join("\n");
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

export async function preparePackTurn({ packRef, pack: preResolved = null, agentId, work, base, flag = "--agent", mcpPlan = null }) {
  const pack = preResolved ?? await resolvePack(packRef, { base });
  const selection = selectPackAgent(pack, agentId, { flag });
  const agent = selection.agent;
  const persona = packPersonaOf(pack, agent);
  const report = roleSkillReport(pack.manifest ?? {}, agent);
  const skills = [];
  for (const skill of report.resolved) skills.push(await loadPackSkill(pack, skill));
  // Role-scoped MCP surface: only the servers this role keeps (resources.mcpServers
  // / toolkits) reach the prompt/materialized mcp.json — not the whole pack list.
  const declaredMcpServers = Array.isArray(pack.manifest?.mcpServers) ? pack.manifest.mcpServers : [];
  const keptNames = new Set(effectiveMcpSurface(pack.manifest ?? {}, agent).map((s) => s.registryName));
  const mcpServers = declaredMcpServers.filter((s) => keptNames.has(String(s?.registryName ?? "").trim()));
  const mcpTools = effectiveMcpTools(pack.manifest ?? {}, agent);
  // The root is deterministic, so the prompt can name exact skill files
  // before those files are written.
  const root = packMaterializeRoot(work, pack, agent);
  // 预算只算一遍：buildPackSystemPrompt 用同一份决定注入/⚠ 占位，banner 打同一份诊断。
  const skillBudget = packSkillBudget({ pack, agent, persona, skills, root });
  const systemPrompt = buildPackSystemPrompt({
    pack, agent, persona, skills, mcpTools, mcpServers, root,
    // The caller's single MCP plan (D3b) — the prompt states the same fact the
    // banner and `session/new` read, never its own inference.
    mcpMode: mcpPlan?.mode ?? null,
    mcpUnresolved: mcpPlan?.unresolved ?? 0,
    mcpReason: mcpPlan?.reason ?? null,
    obligations: mcpPlan?.obligations ?? null,
    abilities: mcpPlan?.abilities ?? null,
    skillBudget,
  });
  const materialized = await materializePackTurn({ work, pack, agent, persona, skills, mcpServers, mcpTools, report, systemPrompt });
  return { pack, agent, selection, persona, report, skills, mcpServers, mcpTools, root, systemPrompt, materialized, skillBudget };
}

function printPackBanner(capability, { command, identity = true, log = console.log, mcpMode = null, mcpUnresolved = 0, mcpReason = null, hideMcp = false }) {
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
  if (!hideMcp) {
    if (mcpServers.length > 0) {
      const rows = mcpServers.map((s) => {
        const tools = mcpTools?.[s.registryName];
        return `${s.registryName}${Array.isArray(tools) && tools.length ? `（${tools.length} 个工具）` : ""}`;
      });
      const where = mcpMode === "http"
        ? "——已接入本次 ACP 会话（http；session/new mcpServers）"
        : mcpMode === "stdio"
          ? "——已接入本次 ACP 会话（stdio 桥：http-mcp-stdio-bridge）"
          : mcpMode === "none"
            ? `——未接入：声明了 ${mcpServers.length} 个，无可解析端点（已跳过 ${mcpUnresolved || mcpServers.length} 个，不猜 URL）`
            : mcpMode === "unavailable"
              ? `——未接入：${mcpReason || "no-bridge-command"}（改用 --harness claude 或安装桥）`
              : "——声明已物化到 mcp.json，本次本地会话未接入（内建 dsh profile 无 MCP 行）";
      log(`  MCP   ${rows.join("、")}${where}`);
    } else {
      log("  MCP   该包未声明 mcpServers");
    }
  }
  log(`  注入   persona + ${withBody.length} 个技能正文 → SYSTEM_PROMPT（全文 ${root}/system-prompt.md）`);
  const budget = capability.skillBudget;
  if (budget) {
    log(`  预算   ${formatSkillPromptLine({ packId: pack.id, agentId: agent.id, result: budget })}`);
    if (budget.overflow) {
      if (budget.error) {
        log(`  ⚠ 注入预算配置有误：${budget.error}——技能正文全部未注入（全文仍在 ${root}/skills/，用前先 Read）`);
      } else {
        const names = (budget.excluded ?? []).map((e) => e.name).join("、");
        log(`  ⚠ 超预算：${names} 的正文没有进 SYSTEM_PROMPT——全文仍在 ${root}/skills/，用前先 Read`);
      }
    }
  }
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
  const materialized = materializeDshProfile({ home: dshHome, name: CHAT_DSH_PROFILE, modulesDir: prelude.modulesDir });
  const profile = materialized.profile;
  // Custom endpoint (facet-dsh-custom-provider): register it as its own dsh
  // route via an llm-pi-ai overlay — the minimal profile ignores
  // $DEEPSEEK_BASE_URL outside the product CLI, so env passthrough cannot
  // carry the endpoint. The route name replaces CHAT_DSH_ROUTE; the key
  // rides its own env var so it can never be confused with the platform one.
  let patchPaths = [];
  const route = resolved.custom ? resolved.route : CHAT_DSH_ROUTE;
  if (resolved.custom) {
    patchPaths = [await writeCustomProviderPatch(materialized.profileDir, {
      providerType: resolved.providerType,
      baseUrl: resolved.baseUrl,
      model: resolved.model,
    })];
  }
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
      provider: route,
      ...(patchPaths.length ? { patchPaths } : {}),
      model: resolved.model,
      // DSH_HOME is the user-root state; the rest of the env is the user's own
      // shell (the kernel merges DEEPSEEK_BASE_URL/DEEPSEEK_API_KEY in).
      // extraEnv rides LAST so a pack persona wins over an inherited
      // DSH_SYSTEM_PROMPT.
      env: {
        ...process.env,
        DSH_HOME: dshHome,
        ...(resolved.custom ? { [CUSTOM_PROVIDER_KEY_ENV]: resolved.apiKey } : {}),
        ...extraEnv,
      },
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
export function claudeAcpCredential(home = HOME()) {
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
async function resolveAcpAgent({ cwd, harness = "claude", model = null }) {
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
    spec = localAcpSpawnSpec(harness, { cwd, model: model || null });
    if (!spec && harness === "acp") {
      // the literal "acp" alias means "any local ACP agent" → try claude
      specHarness = "claude";
      spec = localAcpSpawnSpec("claude", { cwd, model: model || null });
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

// 平台内置（builtin-capabilities，platform-only + 有 server/*.js 实现）的 MCP
// 引用在没有 HTTP endpoint（resolvedKind=builtin-local 或本地 manifest 直跑）
// 时仍以原生 stdio 行挂载，否则 Pack 声明的本地工具集（例如 model-training）
// 只进市场声明、会话里永远 0 工具。只解析随平台树存在的 impl 脚本，不猜 URL，
// 不把 portable 服务偷偷本地化；找不到脚本返回空，由调用方计入 unresolved。
const BUILTIN_PACK_ENV_PASSTHROUGH = Object.freeze([
  "PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR",
  "PLATFORM_DATA_DIR", "PLATFORM_PG_URI", "PLATFORM_PG_URL", "PG_URL", "PG_DATABASE_URL", "FACET_PG_URI",
  "FACET_PLATFORM_ROOT", "PLATFORM_ROOT", "PYTHONPATH", "PYTHONUNBUFFERED",
  "BENCH_OBS_CLI", "BENCH_OBS_ROOT", "BENCH_OBS_DSN",
  "MODEL_TRAINING_CLI", "MODEL_TRAINING_PYTHON",
]);

function resolveBuiltinMcpScript(impl, { env = process.env, cwd = process.cwd(), cliDir = path.dirname(fileURLToPath(import.meta.url)), exists = existsSync } = {}) {
  if (typeof impl !== "string" || !impl || impl === "N/A") return null;
  const candidates = [];
  const explicitRoot = String(env?.FACET_PACK_MCP_ROOT ?? "").trim();
  if (explicitRoot) candidates.push(path.resolve(explicitRoot, impl));
  for (const root of [env?.FACET_PLATFORM_ROOT, env?.PLATFORM_ROOT]) {
    const value = String(root ?? "").trim();
    if (value) candidates.push(path.join(path.resolve(value), impl));
  }
  if (cliDir) {
    candidates.push(path.resolve(cliDir, "..", "..", impl));
    candidates.push(path.resolve(cliDir, "..", "..", "..", impl));
  }
  candidates.push(path.resolve(cwd, impl));
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate;
  }
  return null;
}

export function builtinPackStdioRows(refs, { env = process.env, cwd = process.cwd(), cliDir = undefined, nodePath = process.execPath, exists = existsSync } = {}) {
  const rows = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (!ref || referenceEndpoint(ref)) continue;
    const name = String(ref.registryName ?? ref.name ?? "").trim();
    if (!name) continue;
    const rec = builtinByAnyName(name);
    if (!rec || rec.hosting !== "platform-only" || !rec.impl || rec.impl === "N/A") continue;
    const script = resolveBuiltinMcpScript(rec.impl, { env, cwd, cliDir, exists });
    if (!script) continue;
    const envRows = [];
    for (const key of BUILTIN_PACK_ENV_PASSTHROUGH) {
      const value = typeof env?.[key] === "string" ? env[key] : "";
      if (value.trim()) envRows.push({ name: key, value });
    }
    const refTools = Array.isArray(ref.allowTools) ? ref.allowTools.map((t) => String(t ?? "").trim()).filter(Boolean) : [];
    const allowTools = refTools.length > 0
      ? refTools
      : (typeof env?.FACET_PACK_ALLOW_TOOLS === "string" ? env.FACET_PACK_ALLOW_TOOLS.split(",").map((t) => t.trim()).filter(Boolean) : []);
    if (allowTools.length > 0) envRows.push({ name: "FACET_PACK_ALLOW_TOOLS", value: [...new Set(allowTools)].join(",") });
    rows.push({ type: "stdio", name, command: nodePath, args: [script], env: envRows });
  }
  return rows;
}

// D2 (add-doubao-mcp-parity，2026-12-21 真机修正): the stdio bridge is OUR local
// script — `node <abs http-mcp-stdio-bridge.mjs> --url <url> --header …` — not
// `npx -y supergateway`: doubao 2.39.2's ACP stdio helper spawns children with
// EXACTLY the row's env (env:[] → no PATH → npx died in 28ms; adding PATH/HOME
// got past that but cold-downloaded supergateway and hit mcp_start_timeout).
// `probeMcpBridge` lives in acp-mcp-rows.mjs so `facet work` sessions and
// `facet chat` share the ONE bridge lookup (see that module for details).

// The ONE MCP plan per turn (D3b): `acpPackMcpServers` stays the only endpoint
// assembly (never a second resolver); the pure mapper only picks the wire shape
// those rows travel in. Banner, system prompt and `session/new` all read THIS
// result, so none of them can state a different truth than the wire carries.
// 平台义务 MCP（add-acp-obligation-mcp，2026-12-21）：知库 library 与永忆
// fd-memory 是平台 core 面，不是岗位包声明的 refs——市场对它们只会回
// builtin-local/无端点，旧路径 0 行。`platformMcpObligationRows` 在带岗位令牌
// 的 ACP 会话里追加义务行（http: fd-memory；原生 stdio: library），和包行一起
// 进同一个 plan、同一张 `session/new.mcpServers`。没有令牌/关闸时义务行为空，
// 与改动前字节等价。`obligations` 可显式传入（CDP 桥等不承载 mcpServers 的
// 通道由调用方传空集合并记 skipped 原因）。
// 平台义务 library 的原生 stdio 行支持 FACET_LIBRARY_ALLOW_TOOLS 进程内过滤
// （与 facet-core 的 FACET_CORE_ALLOW_TOOLS 对称），所以它的 allowlist 直接
// 交给 library-mcp，不再外面套一层 mcp-ability-gateway（每会话省 1 个 Node 进程）。
function libraryDirectAllowlistRow(row, allowTools) {
  const tools = [...new Set((Array.isArray(allowTools) ? allowTools : []).map((t) => String(t ?? "").trim()).filter(Boolean))];
  if (tools.length === 0) return null;
  const base = Array.isArray(row?.env) ? row.env.filter((e) => e && e.name !== "FACET_LIBRARY_ALLOW_TOOLS") : [];
  return { ...row, env: [...base, { name: "FACET_LIBRARY_ALLOW_TOOLS", value: tools.join(",") }] };
}

function packStdioAllowlistRow(row, allowTools) {
  const granted = [...new Set((Array.isArray(allowTools) ? allowTools : []).map((t) => String(t ?? "").trim()).filter(Boolean))];
  if (granted.length === 0) return null;
  const base = Array.isArray(row?.env) ? row.env.filter((e) => e && e.name !== "FACET_PACK_ALLOW_TOOLS") : [];
  const existing = (Array.isArray(row?.env) ? row.env : []).find((e) => e && e.name === "FACET_PACK_ALLOW_TOOLS");
  const declared = typeof existing?.value === "string" && existing.value.trim()
    ? existing.value.split(",").map((t) => t.trim()).filter(Boolean)
    : null;
  const effective = declared ? granted.filter((t) => declared.includes(t)) : granted;
  if (effective.length === 0) return null;
  return { ...row, env: [...base, { name: "FACET_PACK_ALLOW_TOOLS", value: effective.join(",") }] };
}

export function packMcpPlan({
  harness,
  mcpServers,
  key = null,
  bridge = undefined,
  obligations = undefined,
  env = process.env,
  cwd = process.cwd(),
  cliPath = fileURLToPath(import.meta.url),
  nodePath = process.execPath,
  envFile = null,
  abilityPlan = null,
  gateway = undefined,
}) {
  const refs = Array.isArray(mcpServers) ? mcpServers : [];
  const rawRows = [
    ...acpPackMcpServers(refs, key),
    ...builtinPackStdioRows(refs, { env, cwd, nodePath }),
  ];
  const obResolved = obligations ?? resolvePlatformObligations({ harness, env, cwd });
  const ob = {
    wired: [...(obResolved?.wired ?? [])],
    skipped: [...(obResolved?.skipped ?? [])],
    httpRows: [...(obResolved?.httpRows ?? [])],
    stdioRows: [...(obResolved?.stdioRows ?? [])],
    ...(obResolved?.platform ? { platform: obResolved.platform } : {}),
  };
  const grants = abilityPlan?.grants ?? null;
  const grantServers = grants?.servers ?? null;
  const coreGrant = grants?.core ?? null;
  const gatewayProbe = gateway ?? probeAbilityGateway(env);
  const gatewaySkipped = [];
  const abilityExcluded = [];
  const wrappedNames = new Set();

  const grantFor = (name) => {
    if (!grantServers) return { granted: true, allowTools: null, source: "legacy" };
    const hit = grantServers[name];
    if (!hit) return { granted: false, allowTools: null, source: null };
    return {
      granted: true,
      allowTools: Array.isArray(hit.allowTools) ? [...hit.allowTools] : null,
      source: hit.source ?? "plan",
    };
  };

  // Which names does the platform obligation face already own? Pack rows with
  // the same name yield to the obligation/core row (same rule as before).
  const coreName = "facet-core";
  const obNames = new Set(
    [...ob.httpRows, ...ob.stdioRows, { name: coreName }]
      .map((r) => String(r?.name ?? "").trim())
      .filter(Boolean),
  );
  const dedupedPackRows = rawRows.filter((r) => !obNames.has(String(r?.name ?? "").trim()));

  const packHttpRows = [];
  const packStdioRows = [];
  const nativeStdioRows = []; // wrapped rows + obligation stdio + core
  // 1) Pack-declared MCP rows (after the obligation-name dedupe).
  for (const row of dedupedPackRows) {
    const name = String(row?.name ?? "").trim();
    const grant = grantFor(name);
    if (!grant.granted) {
      abilityExcluded.push(name);
      continue;
    }
    if (row?.type === "stdio") {
      // Builtin stdio bridge servers honor FACET_PACK_ALLOW_TOOLS in-process,
      // so the ability grant narrows the env allowlist directly instead of
      // wrapping a second Node process through the HTTP ability gateway.
      if (grant.allowTools !== null && abilityPlan) {
        const narrowed = packStdioAllowlistRow(row, grant.allowTools);
        if (!narrowed) {
          gatewaySkipped.push({ name, reason: "empty-tool-grant" });
          continue;
        }
        packStdioRows.push(narrowed);
      } else {
        packStdioRows.push(row);
      }
      continue;
    }
    if (grant.allowTools !== null && abilityPlan) {
      const wrapped = abilityGatewayRow({ name, target: row, allowTools: grant.allowTools, gateway: gatewayProbe });
      if (!wrapped) {
        gatewaySkipped.push({ name, reason: "ability-gateway-unavailable" });
        continue;
      }
      nativeStdioRows.push(wrapped);
      wrappedNames.add(name);
    } else {
      packHttpRows.push(row);
    }
  }

  // 2) Platform obligations: HTTP rows + native stdio rows get the same ability
  //    filter/allowlist as pack rows. Rebuild wired truthfully.
  const obHttpRows = [];
  for (const row of ob.httpRows) {
    const name = String(row?.name ?? "").trim();
    const grant = grantFor(name);
    if (!grant.granted) {
      ob.wired = ob.wired.filter((w) => w !== name);
      ob.skipped.push({ name, reason: "not-in-role-ability-surface" });
      abilityExcluded.push(name);
      continue;
    }
    if (grant.allowTools !== null && abilityPlan) {
      const wrapped = abilityGatewayRow({ name, target: row, allowTools: grant.allowTools, gateway: gatewayProbe });
      if (!wrapped) {
        gatewaySkipped.push({ name, reason: "ability-gateway-unavailable" });
        ob.wired = ob.wired.filter((w) => w !== name);
        continue;
      }
      nativeStdioRows.push(wrapped);
      wrappedNames.add(name);
    } else {
      obHttpRows.push(row);
    }
  }
  const obStdioRows = [];
  for (const row of ob.stdioRows) {
    const name = String(row?.name ?? "").trim();
    const grant = grantFor(name);
    if (!grant.granted) {
      ob.wired = ob.wired.filter((w) => w !== name);
      ob.skipped.push({ name, reason: "not-in-role-ability-surface" });
      abilityExcluded.push(name);
      continue;
    }
    if (grant.allowTools !== null && abilityPlan) {
      if (name === "library") {
        const direct = libraryDirectAllowlistRow(row, grant.allowTools);
        if (direct) {
          obStdioRows.push(direct);
          continue;
        }
      }
      const wrapped = abilityGatewayRow({ name, target: row, allowTools: grant.allowTools, gateway: gatewayProbe });
      if (!wrapped) {
        gatewaySkipped.push({ name, reason: "ability-gateway-unavailable" });
        ob.wired = ob.wired.filter((w) => w !== name);
        continue;
      }
      nativeStdioRows.push(wrapped);
      wrappedNames.add(name);
    } else {
      obStdioRows.push(row);
    }
  }

  // 3) Local Facet Core MCP row (same single source as before; ability plan
  //    can narrow it via FACET_CORE_ALLOW_TOOLS env, enforced in core-mcp).
  const core = { wired: [], skipped: [] };
  const coreRows = [];
  const transport = harnessMcpTransport(harness);
  if (transport === "http" || transport === "stdio") {
    const cdpBridge = (ob.skipped ?? []).some((s) => s?.reason === "cdp-bridge-no-mcp");
    if (cdpBridge) {
      core.skipped.push({ name: coreName, reason: "cdp-bridge-no-mcp" });
    } else if (String(env?.FACET_CORE_MCP ?? "").trim() === "0") {
      core.skipped.push({ name: coreName, reason: "disabled-by-env" });
    } else if (abilityPlan && coreGrant === null) {
      core.skipped.push({ name: coreName, reason: "not-in-mode" });
    } else {
      const coreAllowTools = coreGrant && Array.isArray(coreGrant.allowTools) ? coreGrant.allowTools : null;
      const extraEnv = {};
      if (abilityPlan?.control?.pack) extraEnv.FACET_CORE_CONTROL_PACK = String(abilityPlan.control.pack);
      if (abilityPlan?.control?.harness) extraEnv.FACET_CORE_CONTROL_HARNESS = String(abilityPlan.control.harness);
      const row = coreAcpStdioRow({
        cliPath,
        env,
        nodePath,
        envFile: envFile || coreEnvFilePath({ env }),
        allowTools: coreAllowTools,
        extraEnv,
      });
      if (row) {
        coreRows.push(row);
        core.wired.push(row.name);
      } else {
        core.skipped.push({ name: coreName, reason: "cli-entry-not-absolute" });
      }
    }
  }
  nativeStdioRows.push(...packStdioRows, ...obStdioRows, ...coreRows);

  const allHttpRows = [...packHttpRows, ...obHttpRows];
  // Unresolved = pack refs the upstream assembler could not build rows for +
  // gateway wraps that failed; ability-filtered servers are intentional, not
  // "unresolved", and are reported in abilities.excluded instead.
  const rawNames = new Set(rawRows.map((r) => String(r?.name ?? "").trim()).filter(Boolean));
  const upstreamSkipped = refs.filter((ref) => {
    const name = String(ref?.registryName ?? ref?.name ?? "").trim();
    return name && !rawNames.has(name) && !obNames.has(name);
  }).length;
  const plan = mcpRowsForHarness({
    harness,
    rows: allHttpRows,
    stdioRows: nativeStdioRows,
    bridge: bridge ?? probeMcpBridge(),
    stdioEnv: stdioBaseEnv({ env }),
    declared: allHttpRows.length + upstreamSkipped + gatewaySkipped.length,
  });

  let abilities = null;
  if (abilityPlan) {
    const seen = new Set();
    const servers = [];
    const pushServer = (name, grant) => {
      if (!name || seen.has(name)) return;
      seen.add(name);
      servers.push({
        name,
        allowTools: grant && Array.isArray(grant.allowTools) ? [...grant.allowTools] : null,
        source: grant?.source ?? (name === coreName ? coreGrant?.source ?? "core" : "plan"),
        wrapped: wrappedNames.has(name),
      });
    };
    if (core.wired.length > 0) {
      pushServer(coreName, coreGrant ?? { allowTools: null, source: "core" });
    }
    for (const row of [...packHttpRows, ...packStdioRows, ...obHttpRows, ...obStdioRows]) {
      const name = String(row?.name ?? "").trim();
      pushServer(name, grantServers?.[name] ?? null);
    }
    for (const name of wrappedNames) {
      if (seen.has(name)) continue;
      pushServer(name, grantServers?.[name] ?? null);
    }
    const excluded = [...new Set([...(abilityPlan.excluded ?? []), ...abilityExcluded])];
    abilities = {
      schema: ABILITY_PLAN_SCHEMA,
      mode: abilityPlan.mode,
      requestedMode: abilityPlan.requestedMode ?? abilityPlan.mode,
      servers,
      excluded,
      ...(gatewaySkipped.length ? { skipped: gatewaySkipped } : {}),
    };
  }

  return {
    ...plan,
    declared: refs.length,
    obligations: {
      wired: ob.wired,
      skipped: ob.skipped,
      ...(abilityPlan ? { allowTools: Object.fromEntries(Object.entries(grantServers ?? {}).filter(([name]) => ob.wired.includes(name)).map(([name, g]) => [name, g?.allowTools ?? null])) } : {}),
    },
    core,
    abilities,
    // 平台默认连接（永忆+知库）的同意/凭据摘要（不含令牌）；显式传入
    // obligations 的调用方（CDP 桥/测试）为 null。
    platform: obResolved?.platform ?? null,
  };
}

// Which ACP harnesses actually honor `_meta.systemPrompt.append`? claude's
// adapter maps it (verified: claude answers as the pack persona). doubao's ACP
// implementation IGNORES it (verified 2026-12-10: doubao answered as itself, not
// the pack role). For a harness not on this list, the pack system prompt is
// prepended to the prompt TEXT instead — the one channel every ACP agent reads.
const ACP_HONORS_META_SYSTEM_PROMPT = new Set(["claude", "acp"]);
// Which ACP harnesses accept which MCP row shape lives in acp-mcp-rows.mjs
// (`HTTP_MCP_HARNESSES` / `STDIO_MCP_HARNESSES`): claude's adapter takes
// type:"http" rows (Claude Code >= 2.1.328; verified 2.1.337), doubao's ACP is
// stdio-only (rejects type:"http", verified 2026-12-10) and is bridged through
// supergateway → 本地 http-mcp-stdio-bridge script instead of being skipped (add-doubao-mcp-parity D1).
export function promptForHarness(prompt, systemPrompt, harness, { inject = true } = {}) {
  if (!inject || !systemPrompt || ACP_HONORS_META_SYSTEM_PROMPT.has(harness)) return prompt;
  return `${systemPrompt}\n\n---\n\n${prompt}`;
}

// One local ACP session: kernel createSession + the HOST's AcpHarnessAdapter
// registered under "acp". Mirrors verify-tide-real-runner's construction — the
// spawn transport lives here, nothing about the wire protocol does.

// facet chat session continuity: the ACP adapter reattaches a prior agent-side
// conversation when it sees the SAME sessionId under the SAME cwd (it does
// session/resume against ~/.claude/projects/<cwd>/<uuid>.jsonl). So we persist
// the sessionId we issued per workspace and, on `--resume [sid|last]`, hand it
// back so chat CONTINUES the conversation (ask a worker how it's doing) instead
// of starting fresh. `last` reads the persisted id for this workspace.
function facetChatSessionStore(work) {
  return path.join(work, ".facet-chat-session.json");
}
function resolveChatSessionId(work, resume) {
  const store = facetChatSessionStore(work);
  if (resume === "last" || resume === true) {
    try {
      const id = JSON.parse(readFileSync(store, "utf8")).sessionId;
      if (id) return id;
    } catch { /* no prior session → new */ }
    return null; // caller falls back to a fresh id
  }
  if (typeof resume === "string" && resume) return resume;
  return null;
}

// WHY a separate .facet-chat-session.json instead of flotilla store:
// - facet chat is a single-machine, single-user CLI tool (no tenant, no cell, no lease)
// - flotilla is the serving-layer session layer for multi-host ACP resume (tenant/cell/task-address keyed, lease-fenced)
// - conflating them would force a local chat to carry tenant/cell identity it doesn't have, and would leak serving-layer lease semantics into a purely local persistence shim
// - the two stores have different lifecycles: facet chat sessionId survives across CLI invocations in the same workspace; flotilla sessions are bound to tide task claims and expire with leases
// - decision (task 15.3): keep the bypass, document the rationale here

function persistChatSessionId(work, sessionId) {
  try {
    writeFileSync(facetChatSessionStore(work), JSON.stringify({ sessionId, at: new Date().toISOString() }));
  } catch { /* best-effort */ }
}

export async function openAcpSession({ work, credential, model: requestedModel = null, systemPrompt = null, mcpServers = [], sessionId = null, harness = "claude", agent: preResolvedAgent = null, sandbox = null }) {
  const agent = preResolvedAgent ?? await resolveAcpAgent({ cwd: work, harness, model: requestedModel });
  if (!agent) return null;
  // spec.model: credential's declared model > the requested one (config/explicit
  // --model). "" = let the kernel project the credential's own; an injected name
  // a gateway-backed account cannot resolve breaks session/new (harness/acp.js).
  const model = credential.model || requestedModel || "";
  // claude's ACP adapter otherwise spawns the CLI bundled inside the Agent SDK,
  // which fails to exec on some hosts (measured: spawn -88, session/new -32603).
  // The working native CLI is the documented override; an explicit one always
  // wins, and agents that are not claude-backed simply ignore the variable.
  const claudeExecutable = nonEmpty(process.env.CLAUDE_CODE_EXECUTABLE) ?? nonEmpty(agent.env.CLAUDE_CODE_EXECUTABLE) ?? findOnPath("claude");
  const usedSessionId = sessionId ?? `facet-acp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const explicitEnv = {
    ...agent.env,
    ...credential.env,
    ...(claudeExecutable ? { CLAUDE_CODE_EXECUTABLE: claudeExecutable } : {}),
    NO_COLOR: "1",
  };
  const sessionProvider = { api: "anthropic", baseUrl: credential.baseUrl, apiKey: credential.apiKey, model: model || "agent-default" };
  // The kernel merges providerEnv(sessionProvider) into spawnSpec.env AFTER
  // openAcpSession returns. On Windows srt seals the sandbox child's env and
  // our launcher payload is built here, so bind the same provider env vars
  // into the filtered env now; createSession then lays the same values on top.
  const providerBindings = providerEnv(sessionProvider);
  let spawnCommand = agent.command;
  let spawnArgs = agent.args;
  let spawnEnv = { ...process.env, ...explicitEnv };
  let sandboxEnforcement = null;
  // harden-acp-runtime-boundary D2: the interactive lane must not be the one
  // hole left in the boundary. When a caller passes no sandbox at all (facet
  // chat, and work cards without a capabilitySet), apply the same default
  // task-cwd-only boundary as `facet work` instead of running bare. Explicit
  // `sandbox: false` and FACET_SANDBOX_DEFAULT=off keep the old behaviour, and
  // FACET_SANDBOX_REQUIRE=1 turns an unenforceable host into SANDBOX_UNAVAILABLE.
  const defaultSandboxOn = process.env.FACET_SANDBOX_DEFAULT !== "off";
  const effectiveSandbox = (sandbox && typeof sandbox === "object")
    ? sandbox
    : (sandbox === false || !defaultSandboxOn
      ? null
      : {
        boundary: { workspaceWrites: "task-cwd-only", hostWrites: "forbidden", secrets: "by-reference", network: "declared-allowlist" },
        defaulted: true,
      });
  if (effectiveSandbox) {
    const rawBoundary = effectiveSandbox.boundary && typeof effectiveSandbox.boundary === "object" ? effectiveSandbox.boundary : effectiveSandbox;
    const boundary = {
      ...rawBoundary,
      ...(effectiveSandbox.workspaceRoot ? { workspaceRoot: effectiveSandbox.workspaceRoot } : {}),
    };
    const requireOsSandbox = effectiveSandbox.requireOsSandbox === true || process.env.FACET_SANDBOX_REQUIRE === "1";
    // srt's allowlist proxy needs every host the agent legitimately talks to:
    // the provider/credential base URL (work cards always carry one), base URLs
    // the harness puts in its own env, plus any explicit declaration. Agent-login
    // sessions have no URL (`baseUrl: "agent"` or empty) and call well-known
    // model providers directly, so seed those well-known hosts rather than
    // silently breaking interactive chat.
    const sandboxAllowedDomains = new Set();
    const addDomainSeed = (raw) => {
      if (raw === undefined || raw === null) return;
      const s = String(raw).trim();
      if (!s) return;
      const parsed = allowedDomainForUrl(s);
      if (parsed) sandboxAllowedDomains.add(parsed);
      else if (/^[a-z0-9.*_-]+:\d+$/i.test(s)) sandboxAllowedDomains.add(s.toLowerCase());
    };
    for (const d of Array.isArray(effectiveSandbox.allowedDomains) ? effectiveSandbox.allowedDomains : []) addDomainSeed(d);
    for (const d of Array.isArray(effectiveSandbox.networkAllowlist) ? effectiveSandbox.networkAllowlist : []) addDomainSeed(d);
    for (const d of allowedDomainsFromValue(credential?.baseUrl)) sandboxAllowedDomains.add(d);
    for (const [k, v] of Object.entries(explicitEnv)) {
      if (/(BASE_URL|BASE_URI|API_BASE|ENDPOINT|ENDPOINTS|_HOST)$/i.test(k)) {
        for (const d of allowedDomainsFromValue(v)) sandboxAllowedDomains.add(d);
      }
    }
    for (const raw of String(process.env.FACET_SANDBOX_ALLOWED_DOMAINS ?? "").split(",")) addDomainSeed(raw);
    // doubao 2.41.1 ACP session/new asks its own control plane
    // (https://www.doubao.com/samantha/skill/list) whether input-skill
    // permission modes are available. Under srt's allowlist proxy that call
    // was blocked, so `authorizationModeAvailability()` returned false and
    // every session/new failed with "所选权限模式不可用". Grant only the
    // doubao control-plane hosts for doubao CLI sessions, independent of the
    // model provider base URL.
    const doubaoAgent = /(^|[\\/])doubao(\.(exe|cmd))?$/i.test(String(agent.command ?? "").trim())
      || /doubao/i.test(String(agent.id ?? agent.name ?? ""))
      || harness === "doubao";
    if (doubaoAgent) {
      sandboxAllowedDomains.add("www.doubao.com:443");
      sandboxAllowedDomains.add("accounts.doubao.com:443");
    }
    // doubao 2.41.1's native AhaNet HTTP stack ignores HTTP(S)_PROXY and opens
    // direct TLS sockets, so on macOS the srt allowlist proxy cannot carry its
    // control-plane preflight or model calls. Keep srt filesystem/read/write
    // isolation, but drop only the network proxy restriction for doubao
    // sessions on darwin (measured 2027-01-01; see lib/srt-fs-only-launcher.mjs).
    const doubaoDirectNetwork = process.platform === "darwin"
      && (effectiveSandbox.platform ?? process.platform) === "darwin"
      && doubaoAgent;
    if (!allowedDomainForUrl(credential?.baseUrl)) {
      for (const d of [
        "api.anthropic.com:443",
        "console.anthropic.com:443",
        "api.openai.com:443",
        "auth.openai.com:443",
        "chatgpt.com:443",
        "generativelanguage.googleapis.com:443",
        "openrouter.ai:443",
        "ark.cn-beijing.volces.com:443",
        "api.deepseek.com:443",
        "api.moonshot.cn:443",
      ]) sandboxAllowedDomains.add(d);
    }
    const srtOptions = {
      ...(effectiveSandbox.srtCliPath ? { srtCliPath: effectiveSandbox.srtCliPath } : {}),
      ...(effectiveSandbox.srtNodePath ? { srtNodePath: effectiveSandbox.srtNodePath } : {}),
      ...((effectiveSandbox.enableWeakerNestedSandbox ?? process.env.FACET_SANDBOX_WEAKER_NESTED === "1")
        ? { enableWeakerNestedSandbox: true }
        : {}),
      allowedDomains: [...sandboxAllowedDomains],
      ...(doubaoDirectNetwork ? { directNetwork: true } : {}),
    };
    const policy = compileSandboxPolicy(boundary, {
      cwd: work,
      home: effectiveSandbox.home ?? homedir(),
      platform: effectiveSandbox.platform ?? process.platform,
      ...srtOptions,
      allowOsSandbox: effectiveSandbox.allowOsSandbox !== false,
      requireOsSandbox,
    });
    const filtered = filterSandboxEnv(process.env, {
      explicitEnv: { ...explicitEnv, ...providerBindings },
      policy,
    });
    const wrapped = buildSandboxSpawnSpec({
      command: agent.command,
      args: agent.args ?? [],
      env: filtered,
      cwd: work,
      boundary,
      home: effectiveSandbox.home ?? homedir(),
      platform: effectiveSandbox.platform ?? process.platform,
      ...srtOptions,
      allowOsSandbox: effectiveSandbox.allowOsSandbox !== false,
      requireOsSandbox,
    });
    spawnCommand = wrapped.command;
    spawnArgs = wrapped.args;
    spawnEnv = wrapped.env;
    sandboxEnforcement = wrapped.enforcement;
  }
  // ACP initialize 闸（lib/acp-init-gate.js）：画像里声明了 initGate 的 harness
  // （doubao limit=1）同一个时刻只放一个会话做「拉起子进程 + initialize 握手」。
  // 注意 createSession 是惰性的——握手发生在第一次 session.turn 里（adapter.start()），
  // 所以这个闸会随 spawnSpec 传进 AcpHarnessAdapter.start()，由它 acquire/release，
  // 不能在这里（openAcpSession 返回时）就放行。
  const initGateLimit = harnessInitGateLimit(harness);
  const session = createSession({
    harness: createHarnessRegistry({
      adapters: { [CHAT_ACP_HARNESS]: (options) => new AcpHarnessAdapter({ ...options, log: quietHarnessLog() }) },
    }),
    key: CHAT_ACP_HARNESS,
    spawnSpec: {
      command: spawnCommand,
      args: spawnArgs,
      cwd: work,
      // Claude's own env LAST on ANTHROPIC_*: the agent authenticates as Claude,
      // so a facet gateway credential must never overwrite it. With a runtime
      // sandbox boundary, the base env is already filtered (secrets by
      // reference only) before these explicit bindings are layered on.
      env: spawnEnv,
      provider: "anthropic",
      model,
      ...(initGateLimit ? { acpInitGate: { key: harnessProfileKey(harness), limit: initGateLimit } } : {}),
      // codex-acp 通过 argv `-c model=...` 在启动时已拿到模型；ACP set_config_option
      // 的 tuple 形（["anthropic", model]）会被它当字面模型名，反而弄坏请求。
      ...(harness === "codex" ? { acpModelAtBoot: true } : {}),
      ...(systemPrompt ? { acpSystemPrompt: systemPrompt } : {}),
      ...(Array.isArray(mcpServers) && mcpServers.length > 0 ? { acpMcpServers: mcpServers } : {}),
    },
    provider: sessionProvider,
    sessionId: usedSessionId,
  });
  return { session, agent, sessionId: usedSessionId, ...(sandboxEnforcement ? { sandboxEnforcement } : {}) };
}

// doubao 2.39.2 macOS 实测（2026-12-21）：acp serve 的 session/new 带任何 stdio
// MCP 行 → -32603 "MCP server startup failed"（data.reason=
// mcp_server_start_failed / servers[].errorCode=HELPER_UNAVAILABLE）；同一台机
// `doubao mcp register` 也回 START_FAILED。这是豆包侧 MCP helper 故障，不是行
// 形状。createSession 是惰性的，握手发生在第一次 session.turn 里，所以失败点
// 有两处（openAcpSession 之后 / turn 期间）——都用这一个翻译器吐人话 + 三条出路。
export function acpMcpStartFailureHint(err, { harness = "?", rows = [] } = {}) {
  const msg = String(err?.message ?? "");
  if (!/MCP server startup failed/i.test(msg)) return null;
  const names = (Array.isArray(rows) ? rows : []).map((r) => r?.name).filter(Boolean).join("、") || "(无)";
  const servers = Array.isArray(err?.data?.servers) ? err.data.servers : [];
  const codes = [...new Set(servers.map((s) => s?.errorCode).filter(Boolean))].join(",");
  return tmsgT(
    "ACP_MCP_START_FAILED: harness={0} 的 ACP agent 起不来随 session/new 附带的 MCP 服务器（{1}）——{2}{3}。请先看 errorCode 定位是哪条行（facet-core / fd-memory / library / 包 MCP）。隔离办法：FACET_CORE_MCP=0 跳过 facet-core 行，FACET_MCP_OBLIGATIONS=0 跳过平台义务行（永忆/知库），或换 --harness claude / codex 对照；同时检查对应 MCP 进程能否用绝对 node 路径启动、FACET_CORE_ENV_FILE 是否可读（0600）。豆包 ACP 的 MCP helper 已在 2026-12-27 真机验证可用，不再是默认怀疑对象。",
    [harness, names, msg, codes ? `（errorCode=${codes}）` : ""],
  );
}

// Structured failure envelope for `facet chat --json` (acp-turn-watchdog 2.1).
// A dispatcher (tide's runner shells out to `facet chat --json`) settles a card
// from this line, so the failure code has to survive as data: before this, a
// failed turn was an exception plus human prose and callers could only regex
// the text. `stalled` (the adapter's turn-watchdog verdict) rides along verbatim
// so `reason`/`silentMs`/`lastUpdate` reach the settle event without a second
// parse. Fallback code is TURN_FAILED (same spelling as facet/session-routes.js).
export function turnFailureEnvelope(err) {
  const e = err && typeof err === "object" ? err : {};
  const code = typeof e.code === "string" && e.code.trim() ? e.code.trim() : "TURN_FAILED";
  const error = { code, message: String(e.message ?? err ?? "turn failed") };
  if (typeof e.acpMethod === "string" && e.acpMethod) error.method = e.acpMethod;
  if (e.stalled && typeof e.stalled === "object") error.stalled = e.stalled;
  return { ok: false, error };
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

  // Which harnesses can actually be driven over ACP right now = whatever the
  // harness catalog says is an ACP adapter with an entrypoint installed on this
  // host (server/acp-local-harnesses.js derives that — no hand table). A
  // resolved name outside this set is not an ACP agent; it keeps the "install
  // it into that harness" guidance path, not a fake session.
  let acpHarnesses = new Set(["acp", "claude"]);
  try {
    const { availableLocalHarnesses } = await import("../../server/acp-local-harnesses.js");
    acpHarnesses = new Set(["acp", "claude", ...availableLocalHarnesses()]);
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
        resolved = await resolveProvider({ flags: { baseUrl: opts.baseUrl, apiKey: opts.apiKey, model: opts.model, provider: opts.provider } });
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
    resolved = await resolveProvider({ flags: { baseUrl: opts.baseUrl, apiKey: opts.apiKey, model: opts.model, provider: opts.provider } });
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
  //
  // The MCP plan is computed here — ONCE — and both the banner/prompt and
  // `session/new` read it (add-doubao-mcp-parity D3b). That is why the pack is
  // resolved before preparePackTurn: the plan needs its manifest MCP refs, and
  // the prompt has to state a mode that is already decided.
  const packForTurn = opts.pack
    ? (opts.preResolvedPack ?? await resolvePack(opts.pack, { base: opts.base }))
    : null;
  // Execution mode (ability mount policy): auto = pack session → solo, bare chat
  // → coordinator. It selects WHICH MCP tools/skills this window receives.
  const modeChoice = resolveChatMode({ mode: opts.mode ?? (acp ? "auto" : "solo"), hasPack: Boolean(packForTurn) });
  const effectiveMode = modeChoice.effective;
  if (effectiveMode === "coordinator" && !acp) {
    throw new Error(tmsg("--mode coordinator 需要 ACP harness（例如 --harness doubao）；内建 dsh 会话不承载 MCP rows"));
  }
  const storedKey = opts.pack && acp ? (await loadCredentials())?.key ?? null : null;
  // CDP 桥（scripts/acp-cdp-bridge.mjs）的 session/new 只记 cwd，session/prompt
  // 直转 `doubao sessions create …`——它不承载 ACP mcpServers，行会被静默丢弃。
  // 这条通道上义务 MCP 不装（宁可明说未挂载，也不发被丢的行）。
  const cdpBridgeAgent = /acp-cdp-bridge/i.test(path.basename(nonEmpty(process.env[CHAT_ACP_BIN_ENV]) ?? ""));
  if (acp && !cdpBridgeAgent) {
    try {
      await writeCoreEnvFile({ env: process.env, preserveMissing: true });
    } catch (err) {
      say.log(`  · Facet Core 环境快照写入失败（不影响会话启动）：${String(err?.message ?? err).slice(0, 160)}`);
    }
  }
  // Ability plan = which MCP tools this session may see. Built once; the MCP
  // plan below enforces it (core allowlist env / gateway for external rows).
  let abilityPlan = null;
  if (acp) {
    const soloAgent = packForTurn && effectiveMode === "solo"
      ? selectPackAgent(packForTurn, opts.agent, { flag: "--agent" }).agent
      : null;
    abilityPlan = buildChatAbilityPlan({
      mode: modeChoice.requested,
      hasPack: Boolean(packForTurn),
      manifest: packForTurn?.manifest ?? null,
      agent: soloAgent,
    });
    if (effectiveMode === "coordinator") {
      const controlPack = packForTurn
        ? (packForTurn.source?.kind === "local" ? packForTurn.source.path : opts.pack)
        : opts.pack ?? null;
      abilityPlan.control = { pack: controlPack, harness: acpHarness };
    }
  }
  const mcpPlan = acp
    ? packMcpPlan({
      harness: acpHarness,
      // coordinator mounts no pack MCP; solo passes the declared list and lets
      // the ability plan filter it to the role-scoped surface.
      mcpServers: effectiveMode === "coordinator" ? [] : (packForTurn?.manifest?.mcpServers ?? []),
      key: storedKey,
      abilityPlan,
      ...((cdpBridgeAgent || effectiveMode === "coordinator")
        ? {
          obligations: {
            httpRows: [],
            stdioRows: [],
            wired: [],
            skipped: [{ name: "obligations", reason: cdpBridgeAgent ? "cdp-bridge-no-mcp" : "mode-coordinator" }],
          },
        }
        : {}),
    })
    : null;
  const capability = packForTurn && effectiveMode === "solo"
    ? await preparePackTurn({ packRef: opts.pack, pack: packForTurn, agentId: opts.agent, work, base: opts.base, flag: "--agent", mcpPlan })
    : null;
  const sessionSystemPrompt = capability?.systemPrompt
    ?? (effectiveMode === "coordinator" ? coordinatorSystemPrompt({ pack: packForTurn, packRef: opts.pack ?? null }) : null);

  say.log(`${opts.label ?? "facet chat"} · 本地会话（内核会话运行层 createSession + turn；harness=${harness}${acp ? " 外部 ACP agent" : " 内建"}）`);
  say.log(`  ${hitsLine}`);
  if (acp) {
    say.log(`  provider ${acpCredential.source}（${acpCredential.origin}）${acpCredential.platform ? " —— 平台词元键，非 BYOK" : " —— ACP agent 用它自己的凭证，不触达平台"}`);
    say.log(`  ${acpCredential.baseUrl || "(agent 自带登录)"} · model ${acpCredential.model || "(agent 默认)"}${acpCredential.apiKey ? ` · key ${maskKey(acpCredential.apiKey)}` : ""}`);
    say.log(`  会话状态 ${stateRoot}（workspace 一个目录；与 provider.json 同级，全在本机）`);
  } else {
    say.log(`  provider ${resolved.source}（${resolved.origin}）${resolved.platform ? " —— 平台词元键，非 BYOK" : " —— BYOK，本地直连，不触达平台"}`);
    say.log(`  ${resolved.baseUrl} · model ${resolved.model} · key ${maskKey(resolved.apiKey)}`);
    if (resolved.custom) {
      say.log(`  dsh route ${resolved.route}（provider=${resolved.providerType}${resolved.probe ? `，协议按${resolved.probe === "path" ? "路径" : "响应"}探测` : "，显式指定"}）· 端点 ${resolved.endpoint}`);
      if (resolved.ambiguous) say.log("  端点未探测到协议，已默认 openai-compatible——若回合失败，显式 FACET_PROVIDER_TYPE=anthropic-compatible 重跑。");
    } else if (resolved.platform) {
      say.log("  注：dsh 内建路由要求 /v1/messages 兼容端点；平台网关不提供时本回合会失败——改用 facet provider 配 BYOK 最稳。");
    }
    say.log(`  会话状态 ${stateRoot}（dsh 家目录 + 工作区；与 provider.json 同级，全在本机）`);
  }
  if (capability) {
    printPackBanner(capability, {
      command: "chat",
      log: say.log,
      mcpMode: mcpPlan?.mode ?? null,
      mcpUnresolved: mcpPlan?.unresolved ?? 0,
      mcpReason: mcpPlan?.reason ?? null,
      hideMcp: Boolean(mcpPlan?.abilities),
    });
  }
  if (acp && mcpPlan?.abilities) {
    say.log(`  模式  ${formatAbilityMount(mcpPlan.abilities)}`);
    const narrowed = (mcpPlan.abilities.servers ?? []).filter((srv) => Array.isArray(srv.allowTools));
    if (narrowed.length > 0) {
      say.log(`  abilities  ${narrowed.map((srv) => `${srv.name}: ${srv.allowTools.join("、")}`).join(" · ")}`);
    }
    const skippedAbilities = mcpPlan.abilities.skipped ?? [];
    if (skippedAbilities.length > 0) {
      say.log(`  abilities·跳过  ${skippedAbilities.map((s) => `${s.name}（${s.reason}）`).join("、")}`);
    }
  }

  // 平台义务 MCP 的真话账本（add-acp-obligation-mcp）：有内容才打一行；
  // 首次使用另打一次平台默认连接通知（永忆+知库），随后落 accepted 同意状态。
  const obligation = mcpPlan?.obligations ?? null;
  if (acp && obligation) {
    const visibleSkip = obligation.skipped.filter((s) => s.name === "library" || s.reason === "cdp-bridge-no-mcp" || s.reason === "user-disabled");
    if (obligation.wired.length > 0) {
      say.log(`  MCP·义务  ${obligationSummary(obligation)}（平台固有行，见 session/new mcpServers）`);
    } else if (visibleSkip.length > 0) {
      say.log(`  MCP·义务  ${obligationSummary(obligation)}`);
    }
  }
  const coreWired = mcpPlan?.core?.wired ?? [];
  if (acp && coreWired.length > 0) {
    say.log(`  MCP·Core  已挂载 ${coreWired.join("、")}（本地 stdio 行，见 session/new mcpServers）`);
  }
  if (acp) {
    let platformConsent = mcpPlan?.platform ?? null;
    if (!platformConsent && cdpBridgeAgent) {
      // CDP 桥不承载 mcpServers： obligations 被调用方置空，但首次通知与
      // 同意状态仍要覆盖这条 harness 入口（如实说明本次未挂载）。
      const consent = loadPlatformConnections();
      const creds = resolveYongyiCredentials({ harness: acpHarness });
      platformConsent = {
        decision: consent.state.decision,
        enabled: consent.enabled,
        reason: consent.reason,
        firstRun: consent.firstRun,
        envDisabled: consent.envDisabled,
        statePath: consent.path,
        credentials: { source: creds.source, binding: creds.binding, identity: creds.identity, url: creds.url, credentialsPath: creds.credentialsPath },
        wired: [],
        skipped: [{ name: "obligations", reason: "cdp-bridge-no-mcp" }],
      };
    }
    if (platformConsent?.firstRun) {
      printPlatformConnectionsNotice({ platform: platformConsent, log: say.log, cdpBridge: cdpBridgeAgent });
      acknowledgePlatformConnections();
    }
  }

  // D3: rows that exist but cannot be carried are refused BEFORE `session/new`
  // — never a silent "no MCP" run that the prompt described as connected. The
  // banner already said 未接入 above. Nothing resolvable (`none`) and a missing
  // token are NOT failures: the session opens and 401s honestly.
  if (mcpPlan?.mode === "unavailable") {
    throw new Error(tmsgT(
      "ACP_STDIO_MCP_UNAVAILABLE: harness={0} declared={1} reason={2}——会话未起。建议：改用 --harness claude（同一批 MCP 走 http 行）；或确认 http-mcp-stdio-bridge.mjs 在 facet 包目录下（FACET_MCP_BRIDGE_SCRIPT 可指定绝对路径）后重试。",
      [acpHarness, String(mcpPlan.declared ?? 0), String(mcpPlan.reason ?? "unavailable")],
    ));
  }

  let session;
  let acpAgent = null;
  let acpSessionId = null; // the id usable for --resume (acp path only)
  let packMcpRows = []; // hoisted: the turn-time ACP_MCP_START_FAILED hint names these rows
  const wantSession = acp ? resolveChatSessionId(work, opts.resume) : null;
  // Harnesses that ignore `_meta.systemPrompt.append` receive the system prompt
  // in the prompt TEXT once — on the first turn of a NEW session only. A resumed
  // session already carries it in prior history; re-prepending on `--resume` /
  // "继续" would duplicate the coordinator/persona block on every follow-up.
  let systemPromptPending = Boolean(sessionSystemPrompt) && !wantSession;
  if (acp) {
    // Pack MCP rows come from the ONE plan computed above: verbatim
    // `acpPackMcpServers` rows for http harnesses, http-mcp-stdio-bridge rows
    // for doubao, [] when nothing resolved upstream (D3: never guess).
    packMcpRows = mcpPlan?.rows ?? [];
    if (mcpPlan && mcpPlan.mode !== "http" && mcpPlan.mode !== "stdio" && capability?.mcpServers?.length) {
      console.log(tmsgT("  · MCP 未接入（{0}）：声明的 {1} 个里没有可发送的行——persona/技能仍生效", [mcpPlan.mode === "none" ? `已跳过 ${mcpPlan.unresolved} 个无端点条目` : mcpPlan.reason ?? mcpPlan.mode, String(capability.mcpServers.length)]));
    }
    // ACP preference plane: explicit --model > config.models.<harness> > agent default.
    const { resolveHarnessModel } = await import("./harness-config.mjs");
    const acpModel = resolveHarnessModel({ name: acpHarness, explicit: opts.model ?? null, config: loadHarnessConfig() }).model;
    let opened;
    try {
      opened = await openAcpSession({ work, credential: acpCredential, model: acpModel, systemPrompt: sessionSystemPrompt, mcpServers: packMcpRows, sessionId: wantSession, harness: acpHarness });
    } catch (err) {
      const hint = acpMcpStartFailureHint(err, { harness: acpHarness, rows: packMcpRows });
      if (hint) throw Object.assign(new Error(hint), { code: "ACP_MCP_START_FAILED", cause: err });
      throw err;
    }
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

  // Spawn execution observation: every `facet chat` session is a real agent
  // spawn even without mounted abilities. Tide lanes run through this path, so
  // recording a zero-ability execution here (with TIDE_TASK_ID from the
  // dispatcher) gives spawn.outcome_prediction a continuous supply of
  // outcome-labelled executions joined to Tide task gate verdicts at export.
  // Only persist when the runtime has a configured data root/PG, so bare CLI
  // chats in arbitrary repos never create ./data/packs.db.
  let chatSpawnExecutionId = null;
  let chatTurns = 0;
  let chatOutcomeRecorded = false;
  let chatTokens = 0;
  const chatSpawnStartedAt = Date.now();
  // Task-plan capture: record the decision-time capability assembly for this
  // chat turn (pack surface -> capability-set -> task_plan_event/1). Best-effort
  // and opt-in on runtime configuration; chat never fails because of it.
  let chatTaskPlanStore = null;
  let chatTaskPlanSummary = null;
  let chatTaskPlanTaskId = null;
  let chatTaskPlanDomain = null;
  let chatTaskPlanOutcomeSummary = null;
  if (process.env.FACET_WORK_STORE_URL || process.env.FACET_ROOT) {
    try {
      chatTaskPlanStore = openChatWorkStore(process.env);
      if (!chatTaskPlanStore) chatTaskPlanSummary = { skipped: "no_work_store" };
    } catch (err) {
      chatTaskPlanSummary = { skipped: "store_open_failed", error: String(err?.message ?? err).slice(0, 200) };
    }
  } else {
    chatTaskPlanSummary = { skipped: "no_work_store" };
  }
  const captureSessionKey = acp ? (wantSession || acpSessionId || null) : null;
  const captureChatTaskPlan = (promptText) => {
    if (!chatTaskPlanStore || !String(promptText ?? "").trim()) return chatTaskPlanSummary;
    try {
      const taskId = process.env.TIDE_TASK_ID || `chat:${captureSessionKey || randomUUID()}`;
      const recorded = recordChatTaskPlanEvent({
        store: chatTaskPlanStore,
        taskId,
        prompt: String(promptText),
        pack: packForTurn,
        agentId: capability?.agent?.id ?? opts.agent ?? null,
        env: process.env,
        splitGroup: process.env.TIDE_TASK_ID ? null : `task:${taskId}`,
      });
      chatTaskPlanSummary = recorded.summary ?? { skipped: recorded.skipped ?? "unknown" };
      if (recorded.error) chatTaskPlanSummary.error = recorded.error;
      // Remember what the outcome envelope has to link back to (same event_id
      // + task_id + domain as the decision snapshot just persisted/deduped).
      if (chatTaskPlanSummary?.eventId) {
        chatTaskPlanTaskId = taskId;
        chatTaskPlanDomain = recorded.result?.record?.domain ?? null;
      }
    } catch (err) {
      chatTaskPlanSummary = { skipped: "record_failed", error: String(err?.message ?? err).slice(0, 200) };
    }
    return chatTaskPlanSummary;
  };
  const addChatTurnUsage = (result) => {
    const usage = (result?.usage && typeof result.usage === "object")
      ? result.usage
      : ((result?.turnUsage && typeof result.turnUsage === "object") ? result.turnUsage : null);
    if (!usage) return;
    const pick = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
    const total = pick(usage.totalTokens ?? usage.total_tokens ?? usage.total);
    const input = pick(usage.inputTokens ?? usage.input_tokens ?? usage.input);
    const output = pick(usage.outputTokens ?? usage.output_tokens ?? usage.output);
    chatTokens += total !== null ? total : ((input ?? 0) + (output ?? 0));
  };
  if (process.env.FACET_PG_URI || process.env.FACET_DATA_ROOT || process.env.DATA_ROOT || process.env.PLATFORM_DATA_DIR) {
    const recordedSpawn = recordAbilitySpawnExecution({
      mountId: NO_ABILITY_MOUNT_ID,
      agentId: capability?.agent?.id ?? opts.agent ?? null,
      taskId: process.env.TIDE_TASK_ID || null,
      sessionId: acp ? acpSessionId : null,
      harness: acp ? acpHarness : harness,
      model: info.provider?.model || null,
      mode: "spawn",
      runtime: {
        schema: "spawn-runtime/1",
        source: "facet.chat",
        harness: acp ? acpHarness : harness,
        model: info.provider?.model || null,
        abilityMount: "none",
        promptChars: String(opts.prompt ?? "").length,
        pack: capability
          ? {
            id: capability.pack?.id ?? null,
            name: capability.pack?.name ?? null,
            version: capability.pack?.version ?? null,
            role: capability.agent?.id ?? null,
          }
          : null,
        cwd: work,
        requestedHarness: harness,
        acpSessionId: acpSessionId ?? null,
      },
      task: {
        id: process.env.TIDE_TASK_ID || null,
        title: process.env.TIDE_TASK_TITLE || null,
        changeId: process.env.TIDE_CHANGE_ID || null,
        packRef: opts.pack ?? opts.packId ?? null,
        roleId: capability?.agent?.id ?? opts.agent ?? null,
      },
      env: process.env,
    });
    if (recordedSpawn.ok && recordedSpawn.execution?.executionId) {
      chatSpawnExecutionId = recordedSpawn.execution.executionId;
    }
  }
  const recordChatOutcome = (outcome, error = null) => {
    if (chatOutcomeRecorded) return;
    chatOutcomeRecorded = true;
    const durationMs = Math.max(0, Date.now() - chatSpawnStartedAt);
    const finishedAt = new Date().toISOString();
    if (chatSpawnExecutionId) {
      recordAbilityExecutionOutcome({
        executionId: chatSpawnExecutionId,
        outcome,
        durationMs,
        turnCount: chatTurns,
        finishedAt,
        error: error ? String(error?.message ?? error) : null,
        env: process.env,
      });
    }
    // Append the observed run outcome as a separate task_plan_outcome/1 row
    // linked to the decision event captured at turn start. Honest by
    // construction: verdict stays "unknown"/label_source "none".
    if (chatTaskPlanStore && chatTaskPlanTaskId && chatTaskPlanSummary?.eventId) {
      try {
        const recorded = recordChatTaskPlanOutcome({
          store: chatTaskPlanStore,
          eventId: chatTaskPlanSummary.eventId,
          taskId: chatTaskPlanTaskId,
          outcome,
          harness: acp ? acpHarness : harness,
          error,
          durationMs,
          tokens: chatTokens,
          domain: chatTaskPlanDomain,
        });
        chatTaskPlanOutcomeSummary = recorded.summary ?? { skipped: recorded.skipped ?? "unknown" };
      } catch (err) {
        chatTaskPlanOutcomeSummary = { skipped: "record_failed", error: String(err?.message ?? err).slice(0, 200) };
      }
    }
  };

  try {
    if (opts.prompt) {
      captureChatTaskPlan(opts.prompt);
      const started = Date.now();
      let result;
      try {
        result = await session.turn(acp ? promptForHarness(String(opts.prompt), sessionSystemPrompt, acpHarness, { inject: systemPromptPending }) : String(opts.prompt));
        chatTurns += 1;
        addChatTurnUsage(result);
        systemPromptPending = false;
      } catch (err) {
        // ACP handshake (session/new) is lazy — it happens inside the first
        // turn, so the doubao MCP-helper failure lands HERE, not in
        // openAcpSession. Translate before the envelope so --json carries
        // error.code=ACP_MCP_START_FAILED too.
        const acpHint = acp ? acpMcpStartFailureHint(err, { harness: acpHarness, rows: packMcpRows }) : null;
        const finalErr = acpHint ? Object.assign(new Error(acpHint), { code: "ACP_MCP_START_FAILED", cause: err }) : err;
        recordChatOutcome("failed", finalErr);
        // `--json` contract: still exactly one machine-readable line when the
        // turn fails, then the exception propagates unchanged so the exit code
        // stays non-zero. Success shape below is untouched.
        if (opts.json) console.log(JSON.stringify(turnFailureEnvelope(finalErr)));
        throw finalErr;
      }
      const elapsed = Date.now() - started;
      const packTag = capability ? ` · pack ${capability.pack.id}/${capability.agent.id}` : "";
      if (opts.json) {
        // Machine-readable turn result for a dispatcher (tide's runner shells
        // out to `facet chat --json` and reads exactly this line). The session
        // id rides along so the caller can --resume this worker later.
        // `jsonExtra` lets `facet cmd` add its own fields to the SAME shape.
        // Record the outcome BEFORE printing so the line carries its summary.
        recordChatOutcome("success");
        const out = {
          ok: true,
          text: result.text ?? "",
          stopReason: result.stopReason ?? "unknown",
          harness,
          model: info.provider.model || null,
          sessionId: acpSessionId ?? null,
          executionId: chatSpawnExecutionId,
          pack: capability ? { id: capability.pack.id, agent: capability.agent.id } : null,
          mode: mcpPlan?.abilities?.mode ?? effectiveMode,
          abilities: mcpPlan?.abilities ?? null,
          taskPlanEvent: chatTaskPlanSummary,
          taskPlanOutcome: chatTaskPlanOutcomeSummary,
          elapsedMs: elapsed,
          ...((result.usage && typeof result.usage === "object") ? { usage: result.usage } : ((result.turnUsage && typeof result.turnUsage === "object") ? { usage: result.turnUsage } : {})),
          ...(opts.jsonExtra ?? {}),
        };
        console.log(JSON.stringify(out));
        return out;
      }
      say.log("");
      say.log(result.text);
      say.log("");
      say.log(`[turn ok · harness ${harness} · model ${info.provider.model || "(agent 默认)"} · stop ${result.stopReason} · ${elapsed}ms${packTag}]`);
      recordChatOutcome("success");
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
        captureChatTaskPlan(line);
        let result;
        try {
          result = await session.turn(acp ? promptForHarness(line, sessionSystemPrompt, acpHarness, { inject: systemPromptPending }) : line);
          chatTurns += 1;
          addChatTurnUsage(result);
          systemPromptPending = false;
        } catch (err) {
          const acpHint = acp ? acpMcpStartFailureHint(err, { harness: acpHarness, rows: packMcpRows }) : null;
          throw acpHint ? Object.assign(new Error(acpHint), { code: "ACP_MCP_START_FAILED", cause: err }) : err;
        }
        say.log(`facet › ${result.text}\n`);
      }
    } finally {
      rl.close();
    }
    recordChatOutcome("success");
  } catch (err) {
    recordChatOutcome("failed", err);
    throw err;
  } finally {
    try { chatTaskPlanStore?.close?.(); } catch { /* best-effort close */ }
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
  if (resolved.custom) {
    console.log(tmsgT("  dsh route {0}（provider={1}）· 端点 {2}", [resolved.route, resolved.providerType, resolved.endpoint]));
    if (resolved.ambiguous) console.log(tmsg("  端点协议未探测到，已默认 openai-compatible——回合失败时显式 FACET_PROVIDER_TYPE=anthropic-compatible 重跑。"));
  }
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

// ── init subcommand (facet-init-pack-factory 1.x) ───────────────────────────
// `facet init` answers one question: what would a drafting crew stand on in
// this repository? It fetches the REMOTE main and reads the baseline tree —
// never the local working tree (design D2: a lagging clone invents gaps that
// do not exist upstream, and every later draft inherits them). Output is the
// baseline commit, the tracked file count AT that commit, and every openspec
// root in it; exit 0.
//
// It writes nothing. The blueprint draft + change drafts are 2.x: a
// 构造师/proposer session on the C1 kernel session layer, whose products only
// ship after `openspec validate --strict`. The session needs the 构造师 pack
// installed; asking for a factory while the pack is absent is a hard error,
// never a silent downgrade to "scan only" (tasks 2.3).
const INIT_USAGE = `用法：facet init [--repo <dir>] [--goal "..."] [--out <dir>] [--factory tide|default] [--force]`;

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

// ── init 2.x/3.x: 会话起草 → 校验链 → 草稿落盘 ──────────────────────────────
//
// 1.x（scanRemoteTree + initRun 的扫描段）只回答「远端 main 上有什么」。
// 2.x/3.x 回答「该立哪些 change、蓝图长什么样」，且只在两路校验都判绿之后写盘：
//
//   构造师会话（C1 createSession + turn）
//     → 一个 JSON 信封 {blueprint, changes[]}（parseInitDrafts 逐条验形状）
//     → change：临时 openspec 工程盖章 → `openspec validate <id> --strict --json`
//     → 蓝图：既有链 server/blueprint-validate.js（parseFleetTemplate →
//       validatePackManifest → 工具面）
//     → foldInitVerdicts：pass 才放行；unknown（CLI 缺失/超时/非 JSON）与 fail 同权
//     → writeInitDrafts：唯一写路径，两阶段，默认不覆盖
//
// 这条链上没有任何 market/approve/cast/publish 调用——CLI 只产草稿（spec
// 「init 不越权落地」），落地仍走 fleet-blueprint-studio 六段。
const INIT_WIP_CAP = 6;
const INIT_CHANGE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const INIT_SPEC_DELTA = /^specs\/[^/]+\/spec\.md$/;

function todayStamp() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * The prompt IS the session's whole world: it is the only place the crew learns
 * which commit counts (the remote one), what already exists (so it cannot
 * re-draft an archived change) and where the WIP cap is. Everything the session
 * is allowed to believe is named here — nothing is left to a system persona the
 * caller cannot audit.
 */
export function buildInitDraftPrompt({ goal, baseline = {}, scan = {}, factory = "default" } = {}) {
  const pack = FACTORY_PACKS[factory] ?? FACTORY_PACKS.default;
  const roots = Array.isArray(scan?.roots) ? scan.roots : [];
  const uniq = (key) => [...new Set(roots.flatMap((r) => (Array.isArray(r?.[key]) ? r[key] : [])))].sort();
  // A mature repo archives 1000+ changes; naming every one turns the prompt
  // into a transcript. The list is a hint, not the gate — `initNameCollisions`
  // refuses a duplicate by name after the session answers, so truncation costs
  // a retry at worst, while an unbounded list costs the whole context window.
  const list = (xs, cap = 120) => {
    if (xs.length === 0) return "（无）";
    if (xs.length <= cap) return xs.join("、");
    return `${xs.slice(0, cap).join("、")} …（共 ${xs.length} 个，其余未列出；重名由机器闸兜底）`;
  };
  const envelope = [
    "{",
    '  "blueprint": { "boundary": { "name": "…", "oneLine": "…", "outOfScope": "…" }, "dataSources": [], "board": [], "acceptance": [] },',
    '  "changes": [',
    '    { "name": "add-…", "files": { "proposal.md": "…", "tasks.md": "…", "specs/<capability>/spec.md": "…" } }',
    "  ]",
    "}",
  ].join("\n");
  const lines = [
    `你是蓝图构造师（${pack.name}）。目标仓的远端 main 是唯一真相，按下面的事实立草稿。`,
    "",
    "## 目标",
    String(goal ?? "").trim() || "（未给目标——不要起草）",
    "",
    "## 基线（远端 main，不是本地工作树）",
    `- 基线 ${baseline?.ref ?? INIT_REF} @ ${baseline?.sha ?? "（未知）"}${baseline?.committedAt ? `（${baseline.committedAt}）` : ""}`,
    `- 基线跟踪文件 ${Number(scan?.fileCount ?? 0)} 个`,
    `- openspec 根：${roots.length ? roots.map((r) => r.root).join("、") : "（无）"}`,
    `- 已有 changes：${list(uniq("changes"), 60)}`,
    `- 已归档：${list(uniq("archived"), 120)}`,
    `- 已有 specs：${list(uniq("specs"), 60)}`,
    "",
    "## 纪律",
    "- 远端 main 为真相：只按上面的基线立缺口；本地工作树可能落后，不得拿来判定。",
    `- WIP 闸：一次最多 ${INIT_WIP_CAP} 个 change——宁可少而可实施，不要多而空泛。`,
    "- 反重复：已有 changes 与已归档里的方向不得重立；同类缺口换一个真正不同的切口。",
    "- 每个 change 必须带可执行 Scenario（WHEN/THEN），并交 proposal.md、tasks.md、specs/<capability>/spec.md 三件。",
    "- 蓝图用既有 v2 方言：boundary / dataSources / board / acceptance 四段，字段名不得自造。",
    "- 只产草稿：不批准、不铸造、不发布、不实例化——落地走 fleet-blueprint-studio 的六段产线。",
    "- 产物会被 openspec validate --strict 与既有蓝图校验链逐条判；未过不交付，所以不留「待补」。",
    pack.discipline ? `- 本档纪律：${pack.discipline}。` : null,
    "",
    "## 产物（只回一个 JSON 信封，前后不要别的文本）",
    "```json",
    envelope,
    "```",
    '- 顶层键固定为 "blueprint" 与 "changes"；files 的键是 change 目录内的相对 posix 路径。',
    "- 每个 change 至少三件：proposal.md、tasks.md、specs/<capability>/spec.md（capability 用 kebab-case）。",
    "- change 名用 kebab-case（如 add-facet-init），不得与已有 changes / 已归档重名。",
  ].filter((line) => line !== null);
  return lines.join("\n");
}

/**
 * Pull ONE JSON object out of a model answer. Fenced, bare and prose-wrapped
 * envelopes all occur in practice; the balanced scan (string-aware, escape-aware)
 * is what keeps braces inside prose from ending the object early.
 */
function extractInitEnvelope(text) {
  const raw = String(text ?? "");
  if (!raw.trim()) throw new Error("起草会话没有返回文本（空回合）——未判定即不交付");
  const fenced = /```(?:json|JSON)?\s*\n([\s\S]*?)```/.exec(raw);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf("{");
  if (start < 0) throw new Error("会话的回答里没有 JSON 对象（找不到「{」）——信封必须是 {…}");
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) throw new Error("信封的括号不配对——JSON 对象没有闭合（回答可能被截断）");
  return body.slice(start, end + 1);
}

/**
 * A model-authored path may only land INSIDE the change directory: relative,
 * posix, no `.`/`..` segment, no absolute path (posix or Windows), no backslash.
 * The check runs before any bytes are written, so a `../evil.md` is refused by
 * name rather than sanitised into something the model did not ask for.
 */
function isWritableDraftPath(rel) {
  if (!rel || typeof rel !== "string") return false;
  if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel)) return false;
  if (rel.includes("\\")) return false;
  return !rel.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
}

/**
 * The envelope → drafts contract. Every refusal names the offender: a batch is
 * judged file by file, and a session that answers with junk gets a message a
 * human can act on, never a half-written pool.
 */
export function parseInitDrafts(text) {
  const json = extractInitEnvelope(text);
  let doc;
  try {
    doc = JSON.parse(json);
  } catch (e) {
    throw new Error(`信封不是合法 JSON：${firstLine(e.message)}`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("信封必须是 JSON 对象 {…}");
  if (!("blueprint" in doc)) throw new Error("信封缺 blueprint——蓝图草稿是必交件");
  if (!doc.blueprint || typeof doc.blueprint !== "object" || Array.isArray(doc.blueprint)) {
    throw new Error("信封的 blueprint 不是对象");
  }
  if (!("changes" in doc)) throw new Error("信封缺 changes——一次起草至少 1 个 change 草案");
  if (!Array.isArray(doc.changes)) throw new Error("信封的 changes 不是数组");
  if (doc.changes.length === 0) throw new Error("空批次：changes 是空数组——一次起草至少 1 个 change");

  const seen = new Set();
  const changes = doc.changes.map((change, index) => {
    const where = `changes[${index}]`;
    if (!change || typeof change !== "object" || Array.isArray(change)) throw new Error(`${where} 不是对象`);
    const name = String(change?.name ?? "");
    if (!INIT_CHANGE_ID.test(name)) {
      throw new Error(`${where}.name「${name}」不是 kebab-case（小写字母/数字/连字符，如 add-alpha）`);
    }
    if (seen.has(name)) throw new Error(`重名：${name}——同一批里两个 change 同名，草稿池只有一个位置`);
    seen.add(name);
    const rawFiles = change?.files;
    if (!rawFiles || typeof rawFiles !== "object" || Array.isArray(rawFiles) || Object.keys(rawFiles).length === 0) {
      throw new Error(`${name}.files 为空——每个 change 至少 proposal.md + tasks.md + specs/<capability>/spec.md`);
    }
    const files = [];
    for (const [rel, content] of Object.entries(rawFiles)) {
      const filePath = String(rel ?? "");
      if (!isWritableDraftPath(filePath)) {
        throw new Error(`${name}.files 不可写：${filePath}——只接受 change 目录内的相对 posix 路径（无 ..、无绝对路径、无反斜杠）`);
      }
      if (typeof content !== "string") throw new Error(`${name}.files["${filePath}"] 不是字符串（内容为空）`);
      if (!content.trim()) throw new Error(`${name}.files["${filePath}"] 内容为空——草稿是给人看的文字，不接受空文件`);
      // Verbatim, except that every text file ends with a newline: the bytes
      // judged by openspec are the bytes that land on disk.
      files.push({ path: filePath, content: content.endsWith("\n") ? content : `${content}\n` });
    }
    const paths = new Set(files.map((f) => f.path));
    if (!paths.has("proposal.md")) throw new Error(`${name} 缺 proposal.md`);
    if (!paths.has("tasks.md")) throw new Error(`${name} 缺 tasks.md——没有任务的 change 不可实施`);
    if (!files.some((f) => INIT_SPEC_DELTA.test(f.path))) {
      throw new Error(`${name} 缺 specs/<capability>/spec.md——没有 spec delta 的 change 过不了 --strict`);
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { name, files };
  });
  return { blueprint: doc.blueprint, changes };
}

/** Names that already exist at the remote baseline (live AND archived). */
export function initNameCollisions(changes, scan) {
  const taken = new Set();
  for (const root of scan?.roots ?? []) {
    for (const name of [...(root?.changes ?? []), ...(root?.archived ?? [])]) taken.add(String(name));
  }
  return (changes ?? []).map((c) => String(c?.name ?? "")).filter((name) => taken.has(name));
}

/**
 * Two verdict streams, one delivery decision. `unknown` is not green: a draft
 * nobody judged must not ship, or the gate would be satisfied by an absent CLI.
 */
export function foldInitVerdicts({ changeVerdicts = [], blueprintErrors = [] } = {}) {
  const blockers = [];
  for (const verdict of changeVerdicts ?? []) {
    if (verdict?.status === "pass") continue;
    if (verdict?.status === "fail") {
      blockers.push(`change ${verdict.name}：openspec --strict 未过——${verdict.reason ?? "（无原因）"}`);
    } else {
      blockers.push(`change ${verdict?.name}：openspec --strict 未判定（${verdict?.reason ?? "无输出"}）——未判定不算绿`);
    }
  }
  for (const finding of blueprintErrors ?? []) {
    blockers.push(`蓝图 ${finding?.entry ?? "?"}: ${finding?.error ?? "（无原因）"}`);
  }
  return { ok: blockers.length === 0, blockers };
}

/**
 * The bytes of a draft pool: `blueprint.json` plus one openspec-layout change
 * directory per draft. Pure — the writer below is the only thing that touches
 * the filesystem, so "what would land" can be asserted without landing it.
 */
export function initDraftFiles({ blueprint, changes, created = todayStamp() } = {}) {
  const stamp = String(created ?? "").trim() || todayStamp();
  const files = [{ path: "blueprint.json", content: `${JSON.stringify(blueprint ?? {}, null, 2)}\n` }];
  for (const change of changes ?? []) {
    const dir = `changes/${change.name}`;
    files.push({ path: `${dir}/.openspec.yaml`, content: `schema: spec-driven\ncreated: ${stamp}\n` });
    const authored = [...(change.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
    for (const file of authored) files.push({ path: `${dir}/${file.path}`, content: file.content });
  }
  return files;
}

/**
 * The ONLY write path of `init`. Two phases on purpose: the whole target set is
 * checked before the first byte, because a half-written pool is worse than none
 * (it looks like a complete proposal). An existing draft is someone's edit until
 * `--force` says otherwise.
 */
export async function writeInitDrafts({ out, blueprint, changes, created = todayStamp(), force = false } = {}) {
  if (!out) throw new Error("writeInitDrafts 需要 --out（草稿池目录）");
  const files = initDraftFiles({ blueprint, changes, created });
  const target = path.resolve(String(out));
  const clashes = files.map((f) => path.join(target, f.path)).filter((abs) => existsSync(abs));
  if (clashes.length > 0 && !force) {
    const named = clashes.slice(0, 3).map((abs) => path.relative(target, abs)).join("、");
    throw new Error(
      `草稿已存在（${clashes.length} 个文件：${named}${clashes.length > 3 ? " …" : ""}）——默认不覆盖，确认用 --force`,
    );
  }
  for (const file of files) {
    const abs = path.join(target, file.path);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, file.content);
  }
  return files.map((f) => f.path);
}

/**
 * A throwaway openspec project carrying the target repo's own `config.yaml` and
 * `specs/` — without them a MODIFIED delta would be judged against nothing, and
 * `--strict` would fail for a reason that has nothing to do with the draft.
 * Removed by the caller in a finally, so a red verdict leaves no residue.
 */
async function stageInitDrafts({ repoRoot, rootRel = "openspec", changes, created }) {
  const stage = await mkdtemp(path.join(tmpdir(), "facet-init-drafts-"));
  try {
    const openspecDir = path.join(stage, "openspec");
    await mkdir(path.join(openspecDir, "changes"), { recursive: true });
    const source = path.join(repoRoot, rootRel);
    for (const name of ["config.yaml", "project.yaml"]) {
      const from = path.join(source, name);
      if (existsSync(from)) await cp(from, path.join(openspecDir, name));
    }
    const specsFrom = path.join(source, "specs");
    if (existsSync(specsFrom)) await cp(specsFrom, path.join(openspecDir, "specs"), { recursive: true });
    for (const change of changes ?? []) {
      const dir = path.join(openspecDir, "changes", change.name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, ".openspec.yaml"), `schema: spec-driven\ncreated: ${created}\n`);
      for (const file of change.files) {
        const abs = path.join(dir, file.path);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, file.content);
      }
    }
    return { stage, openspecDir };
  } catch (e) {
    // A stage that failed to materialise must not survive: the caller only
    // cleans up stages it received, and a leftover tmp project is a false
    // record of a run that never happened.
    await rm(stage, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/**
 * `openspec validate <id> --strict --json --no-interactive` in the staged
 * project, judged by the gate's own parser (`openspecVerdict`: only a parsed
 * item's `valid` counts — an exit code proves nothing). An absent CLI is
 * `unknown`, never a pass.
 */
async function openspecValidateDefault({ root, changeId }) {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const verdictOf = typeof openspecVerdict === "function" ? openspecVerdict : null;
  let stdout = "";
  try {
    const run = await promisify(execFile)("openspec", ["validate", String(changeId), "--strict", "--json", "--no-interactive"], {
      cwd: root,
      timeout: 180_000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: "utf8",
    });
    stdout = run?.stdout ?? "";
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { status: "unknown", reason: "openspec CLI 不在 PATH（npm i -g @fission-ai/openspec 后重试）" };
    }
    if (err?.killed === true || err?.signal) return { status: "unknown", reason: "openspec validate 超时" };
    stdout = err?.stdout ?? "";
    if (!String(stdout).trim()) {
      return { status: "unknown", reason: `openspec validate 未能运行：${firstLine(err?.message)}` };
    }
  }
  if (!verdictOf) {
    return { status: "unknown", reason: "openspec 判决器不可用（server/tide-gate-probes.js 不在当前树/包内）" };
  }
  return verdictOf(stdout, String(changeId));
}

/**
 * The existing blueprint chain, loaded lazily. A package that ships without the
 * server tree fails HERE and the run refuses to deliver ("未判定即不交付") —
 * exactly the honest degradation documented in tasks 5.4. Putting the import
 * inside the function keeps esbuild from dragging better-sqlite3 into the
 * bundle through llm-providers → db.
 */
async function validateBlueprintDefault(blueprint) {
  const validateBlueprint = typeof validateBlueprintChain === "function" ? validateBlueprintChain : null;
  if (!validateBlueprint) return { ok: false, errors: [{ entry: "chain", error: "既有蓝图校验链不可用：server/blueprint-validate.js 无 validateBlueprint" }] };
  const result = validateBlueprint(blueprint ?? {}, {});
  return { ok: Boolean(result?.ok), errors: Array.isArray(result?.errors) ? result.errors : [] };
}

/**
 * 2.1: the drafting crew. Same C1 session layer as `facet run` — the 构造师 pack
 * supplies persona + skills, dsh is the built-in harness, and the workspace is a
 * private directory under ~/.facet so the session cannot read or write the
 * target repo (D2 by layout, not by good behaviour).
 */
async function draftWithFactory({ prompt, packId }) {
  const work = path.join(homedir(), ".facet", "init-workspace");
  await mkdir(work, { recursive: true });
  const resolved = await resolveProvider({ flags: {} });
  if (!resolved) throw new Error(providerMissingMessage());
  const prelude = chatDshRuntime();
  const dshHome = path.join(work, "dsh");
  await mkdir(dshHome, { recursive: true });
  // The factory gate already proved the pack is INSTALLED, so resolve it from
  // that install row (manifest snapshot, offline) instead of asking the market
  // for a second opinion — a market fetch here would make drafting fail on a
  // plane with no registry endpoint and drift the pack version mid-run.
  const pack = await resolvePackForCmd(packId);
  const capability = await preparePackTurn({ packRef: packId, pack, agentId: null, work, base: null, flag: "--agent" });
  const { session } = await openLocalSession({
    prelude,
    resolved,
    dshHome,
    work,
    extraEnv: { DSH_SYSTEM_PROMPT: capability.systemPrompt },
  });
  try {
    const result = await session.turn(prompt);
    return { text: result.text, stopReason: result.stopReason };
  } finally {
    await session.stop().catch(() => {});
  }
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

  // ── 2.x/3.x: a session only starts when the three inputs a draft needs exist ─
  // Without --goal there is nothing to aim at; without --out the products have
  // nowhere to land. Either way it stays a SCAN, and the report says which flag
  // it is waiting for — never a session that invents its own assignment.
  const missing = [];
  if (!goal) missing.push("--goal");
  if (!outDir) missing.push("--out");
  const drafting = Boolean(factory) && missing.length === 0;
  const say = opts.json ? () => {} : log;
  report.notes = drafting
    ? ["2.x/3.x：会话起草 → change 过 openspec --strict 且蓝图过既有链，双绿才写盘"]
    : factory
      ? [`2.x 起草未接入本次运行（缺 ${missing.join("、")}）——只出基线报告，零草稿`]
      : ["未给 --factory：只扫仓出基线报告（起草需 --factory tide|default + --goal + --out）"];

  if (drafting) {
    const prompt = buildInitDraftPrompt({ goal, baseline: report.baseline, scan, factory });
    const answer = await (deps.draft ?? draftWithFactory)({
      prompt,
      repo: root,
      factoryId: factory,
      packId: packState.pack.packId,
    });
    const text = String(answer?.text ?? "");
    if (!text.trim()) throw new Error("起草会话没有返回文本（空回合）——未判定即不交付");
    const parsed = parseInitDrafts(text);
    // The WIP cap is a machine gate: a crew that answers 7 changes has not
    // triaged, and validating seven drafts to throw them all away is waste.
    if (parsed.changes.length > INIT_WIP_CAP) {
      throw new Error(
        `超过 WIP 闸 ${INIT_WIP_CAP}：会话回了 ${parsed.changes.length} 个 change——一次最多 ${INIT_WIP_CAP} 个，先落地这批再起下一批`,
      );
    }
    const collisions = initNameCollisions(parsed.changes, scan);
    if (collisions.length > 0) {
      throw new Error(`重名：${collisions.join("、")}——这些 change 在远端 main 基线里已存在（含 archive），换方向或改名`);
    }
    say(`  起草      ${parsed.changes.length} 个 change + 1 份蓝图（工厂 ${factory} → ${packState.pack.name}）`);

    const blueprintCheck = await (deps.validateBlueprint ?? validateBlueprintDefault)(parsed.blueprint);
    const created = todayStamp();
    const rootRel = scan.roots[0]?.root ?? "openspec";
    const validateOne = deps.openspecValidate ?? openspecValidateDefault;
    const changeVerdicts = [];
    const staged = await stageInitDrafts({ repoRoot: root, rootRel, changes: parsed.changes, created });
    try {
      for (const change of parsed.changes) {
        changeVerdicts.push({ name: change.name, ...(await validateOne({ root: staged.stage, changeId: change.name })) });
      }
    } finally {
      await rm(staged.stage, { recursive: true, force: true });
    }

    const verdict = foldInitVerdicts({
      changeVerdicts,
      blueprintErrors: blueprintCheck?.ok ? [] : (blueprintCheck?.errors ?? [{ entry: "chain", error: "蓝图校验链未返回判决" }]),
    });
    if (!verdict.ok) {
      throw new Error(
        [`草稿未过校验链（${verdict.blockers.length} 项）——整批不落盘：`, ...verdict.blockers.map((b) => `  · ${b}`)].join("\n"),
      );
    }
    report.drafted = await writeInitDrafts({
      out: outDir,
      blueprint: parsed.blueprint,
      changes: parsed.changes,
      created,
      force: opts.force === true,
    });
    report.drafts = {
      blueprint: { ok: true, assertions: Array.isArray(parsed.blueprint?.acceptance) ? parsed.blueprint.acceptance.length : 0 },
      changes: parsed.changes.map((c) => ({ name: c.name, valid: true, strict: true })),
      // 3.2: this command never approves, casts, publishes or instantiates.
      landed: false,
    };
    report.notes.push(
      `只写草稿：${outDir}（blueprint.json + changes/<id>/…）；批准/铸造/上架/试跑走 fleet-blueprint-studio 六段，本命令不越权落地`,
    );
  }

  if (opts.json) {
    log(JSON.stringify(report, null, 2));
    return report;
  }

  log("facet init · 扫仓基线（对远端 main，不信本地树）");
  log("");
  log(`  仓        ${root}`);
  log(`  基线      ${report.baseline.ref} @ ${sha.slice(0, 10)}${subject.trim() ? `（${committedAt.trim().slice(0, 10)} · ${subject.trim()}）` : ""}`);
  log(`  文件      ${scan.fileCount}（该基线的跟踪文件；本地未提交/未推送的改动不计入）`);
  log(`  目标      ${goal ? `「${goal}」` : "（未给——2.x 起草时必填）"}`);
  log(`  输出      ${outDir ? `${outDir}${drafting ? "（草稿已写这里）" : "（草稿将写这里；本次不写盘）"}` : "（未给——2.x 起草前需 --out）"}`);
  if (scan.roots.length === 0) {
    log("  openspec  （基线里没有 openspec 根）");
  } else {
    log(`  openspec  ${scan.roots.length} 个根`);
    for (const r of scan.roots) {
      log(`            ${r.root}  changes ${r.changes.length}${r.archived.length ? ` · archive ${r.archived.length}` : ""} · specs ${r.specs.length}`);
    }
  }
  if (factory) {
    log(`  工厂      ${factory} → ${packState.pack.name}（${packState.pack.packId}）已装 ✓${drafting ? "" : "；本次只扫不草"}`);
  } else {
    log("  工厂      （未给——1.x 只扫不草；2.x 起草用 --factory tide|default）");
  }
  log("");
  if (report.drafts) {
    log(`草稿 ${report.drafted.length} 个文件 → ${outDir}`);
    for (const draftFile of report.drafted) log(`  · ${draftFile}`);
    log("");
    log("只写草稿：本命令不批准/铸造/上架/实例化（落地走 fleet-blueprint-studio 六段）。");
  } else {
    log(`本次零草稿产出。${report.notes[0]}`);
    log("起草（蓝图草稿 + change 草案）需 C1 内核会话层起构造师/提案岗会话；");
    log("产物过 openspec validate --strict 与既有蓝图校验链才交付；本命令不批准/铸造/上架/实例化（落地走 fleet-blueprint-studio 六段）。");
  }
  return report;
}

// ── facet harness: layered harness selection (harness-default-resolution) ────
// set-default <name> | set --pack <id> [--agent <id>] <name> | unset [--pack <id> [--agent <id>] | --default] | list
async function harnessRun(opts) {
  const sub = opts.subcommand || "list";
  const cfg = loadHarnessConfig();
  // Known names = catalog ids you can drive + the builtin. Reject typos so a
  // config that can never resolve is never written.
  let ids = [];
  try {
    const { installHarnessIds, executeHarnessIds } = await import("../../lib/harness-catalog.js");
    ids = [...new Set([...installHarnessIds(), ...executeHarnessIds()])];
  } catch { /* bundle without catalog: validate against builtin+local only */ }
  try {
    const { availableLocalHarnesses } = await import("../../server/acp-local-harnesses.js");
    ids = [...new Set([...ids, ...availableLocalHarnesses()])];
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

  if (sub === "matrix") {
    const { matrixRows, renderMatrixText } = await import("../../lib/harness-compat.mjs");
    // parseArgs defaults `target` to claude-code for install/doctor; matrix with
    // no explicit --target means the full 13-target table, never one row.
    const target = opts.targetExplicit ? opts.target : null;
    if (opts.json) {
      const rows = matrixRows({ target });
      console.log(JSON.stringify({ ok: true, count: rows.length, rows }, null, 2));
      return;
    }
    console.log(renderMatrixText({ target }));
    return;
  }

  if (sub === "list") {
    const eff = resolveHarness({ config: cfg });
    if (opts.json) {
      const doc = {
        ok: true,
        path: harnessConfigPath(),
        default: cfg.default,
        packs: cfg.packs ?? {},
        agents: cfg.agents ?? {},
        models: cfg.models ?? {},
        priority: cfg.priority ?? [],
        limits: cfg.limits ?? {},
        subagents: cfg.subagents,
        effective: { name: eff.name, origin: eff.origin },
      };
      console.log(JSON.stringify(doc, null, 2));
      return doc;
    }
    console.log(tmsgT("harness 配置（{0}）", [harnessConfigPath()]));
    console.log(tmsgT("  default   {0}", [cfg.default ?? tmsg("（未设，回落内建 dsh）")]));
    for (const [p, v] of Object.entries(cfg.packs ?? {})) console.log(`  pack ${p}   ${v}`);
    for (const [p, m] of Object.entries(cfg.agents ?? {})) for (const [a, v] of Object.entries(m ?? {})) console.log(`  agent ${p}/${a}   ${v}`);
    // ACP preference plane
    if (cfg.priority.length) console.log(`  priority  ${cfg.priority.join(" > ")}`);
    for (const [h, m] of Object.entries(cfg.models ?? {})) console.log(`  model ${h}   ${m}`);
    const lim = cfg.limits ?? {};
    if (lim.total != null) console.log(`  limit total   ${lim.total}`);
    for (const [h, n] of Object.entries(lim.perHarness ?? {})) console.log(`  limit ${h}   ${n}`);
    console.log(`  subagents ${cfg.subagents}`);
    console.log(tmsgT("  生效（无 pack 上下文）  {0}（来源 {1}）", [eff.name, eff.origin]));
    return;
  }
  // ── ACP preference plane (user 2026-12-10) ───────────────────────────────
  // `model <name> <model>` — per-harness model
  // `priority a,b,c`      — preference order when no layer picked a harness
  // `limits [--total N] [--per name=N,...]` — concurrency ceilings
  if (sub === "model") {
    const name = checkName(positional[0]);
    const model = String(positional[1] ?? opts.modelName ?? "").trim();
    if (!model) throw new Error(tmsg("harness model 需要 <harness> <model>（如 doubao deepseek-v4.1-flash）"));
    cfg.models = { ...(cfg.models ?? {}), [name]: model };
    saveHarnessConfig(cfg);
    console.log(`model ${name} = ${model}`);
    return;
  }
  if (sub === "priority") {
    const names = String(opts.priorityList ?? opts.packRef ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!names.length) { cfg.priority = []; saveHarnessConfig(cfg); console.log(tmsg("已清除 priority")); return; }
    for (const n of names) checkName(n);
    cfg.priority = names;
    saveHarnessConfig(cfg);
    console.log(`priority = ${names.join(" > ")}`);
    return;
  }
  if (sub === "limits") {
    const lim = { ...(cfg.limits ?? {}) };
    if (opts.total != null) {
      const n = Number(opts.total);
      if (!Number.isFinite(n) || n <= 0) throw new Error(tmsg("--total 需要正整数"));
      lim.total = n;
    }
    if (opts.per != null) {
      const per = { ...(lim.perHarness ?? {}) };
      for (const pair of String(opts.per).split(",")) {
        const [k, v] = pair.split("=").map((x) => x.trim());
        if (!k || !v) throw new Error(tmsg("--per 形如 doubao=7,claude=5"));
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) throw new Error(tmsgT("--per {0} 需要正整数", [pair]));
        per[k] = n;
      }
      lim.perHarness = per;
    }
    cfg.limits = lim;
    saveHarnessConfig(cfg);
    console.log(`limits total=${lim.total ?? "∞"} perHarness=${JSON.stringify(lim.perHarness ?? {})}`);
    return;
  }
  if (sub === "subagents") {
    const level = String(positional[0] ?? "").trim();
    if (!["max", "prefer", "off"].includes(level)) throw new Error(tmsg("harness subagents 需要 max | prefer | off"));
    cfg.subagents = level;
    saveHarnessConfig(cfg);
    console.log(`subagents = ${level}`);
    return;
  }
  if (sub === "set-default") {
    const name = checkName(positional[0] ?? opts.harness);
    cfg.default = name;
    saveHarnessConfig(cfg);
    console.log(tmsgT("全局默认 harness = {0}", [name]));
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
  throw new Error(tmsgT("未知 harness 子命令「{0}」——用 set-default|set|unset|list|model|priority|limits|subagents|matrix", [sub]));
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
 * Where the SPA shell lives for this entry — an explicit `FACET_WEB_DIST`,
 * `dist/board/web/` (published bundle) or the repo's built FACET SPA
 * (`facet/web/dist`, falling back to the platform `web/dist`). `null` means the
 * shell is not built: the API still serves, the PAGE 404s, and this command
 * says exactly that instead of opening a blank tab (task 5.3's honest prerequisite).
 *
 * OSS users build the shell themselves in a clone (docs/local-dashboard-self-build.md);
 * both ways out — build it in place, or point FACET_WEB_DIST at any prebuilt
 * dist — land here, so the CLI never reports "missing" for a shell it will serve.
 */
export function boardWebDist({ entry, exists = existsSync, env = process.env } = {}) {
  if (!entry) return null;
  const explicit = String(env?.FACET_WEB_DIST ?? "").trim();
  if (explicit) return exists(path.join(explicit, "index.html")) ? explicit : null;
  const entryDir = path.dirname(entry);
  const candidates = [
    path.join(entryDir, "web"), // dist/board/web/ (bundle layout — only dist assets)
    // facet/web/dist when entry is <repo>/facet/index.js. Checked BEFORE the
    // platform `web/dist` below: a plain `npm install` at the repo root builds
    // web/dist too (postinstall), and the FACET SPA is the shell the facet
    // service actually serves (FACET_WEB_DIST=facet/web/dist in every release,
    // and what e2e/facet-shell-server.mjs mounts). Preferring web/dist here
    // would silently serve the other product's UI.
    path.join(entryDir, "web", "dist"),
    path.join(entryDir, "..", "web", "dist"), // platform SPA (fallback when facet/web was not built)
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

// ── 插件清单（openspec: facet-plugin-host，ADR-0007）──────────────────────────
//
// CLI 只改**插件仓**（注册表 + 内容），一个插件都不激活：热生效发生在跑着的那台
// facet 里——它按注册表 mtime 在下一次请求时同步（facet/plugin-host.js 头注）。
// 所以同一条命令对两种本地形态都成立：没起服务 → 下次启动带上；已经在跑 → 下一
// 次请求就生效。CLI 侧绝不 import 插件代码（那等于在命令行里跑别人的插件）。
const PLUGIN_SUBCOMMANDS = Object.freeze(["list", "add", "remove", "enable", "disable", "events"]);

/** 插件仓位置必须与 facet/index.js 的算法一致，否则命令写的地方服务不读。 */
function pluginRootDir() {
  const explicit = (process.env.FACET_PLUGIN_ROOT || "").trim();
  if (explicit) return path.resolve(explicit);
  const dataRoot = process.env.FACET_DATA_ROOT || process.env.DATA_ROOT || path.resolve("data");
  return path.join(dataRoot, "plugins");
}

function isDirectory(abs) {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

/** `<目录>` 或仓内 `packs/<id>`。两条都不是就说清该给什么，别猜。 */
function resolvePluginSource(ref) {
  const direct = path.resolve(ref);
  if (isDirectory(direct)) return direct;
  const packsRoot = firstPartyPacksRoot();
  if (packsRoot) {
    const candidate = path.join(packsRoot, ref);
    if (existsSync(path.join(candidate, "manifest.json"))) return candidate;
  }
  throw new Error(
    tmsgT(
      "找不到插件包：{0}\n  · 传一个目录（目录里的 manifest.json 要有 facetPlugin 段），或\n  · 传仓内 packs/ 下的 pack id（当前 packs 根：{1}）",
      [ref, packsRoot ?? "（不在仓内运行，找不到 packs/）"],
    ),
  );
}

async function pluginRun(opts) {
  const sub = opts.subcommand || "list";
  if (!PLUGIN_SUBCOMMANDS.includes(sub)) {
    throw new Error(tmsgT("plugin 的子命令只接受 {0}（收到 {1}）", [PLUGIN_SUBCOMMANDS.join("|"), sub]));
  }
  const root = pluginRootDir();
  // harness 不给：CLI 不激活任何东西，也就没有适配器要注册。
  const host = createPluginHost({ root, harness: null, operator: process.env.FACET_OPERATOR || null });
  // CLI 报的是**盘上事实**：active/error 是跑着那个进程的运行时状态，这里读不到，
  // 就不装作读到了（诚实的一种）。
  const diskOnly = ({ active, error, ...rest }) => rest;

  if (sub === "list") {
    const plugins = (await Promise.resolve(host.list())).map(diskOnly);
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, root, core: host.coreVersion, plugins }, null, 2));
      return;
    }
    if (plugins.length === 0) {
      console.log(tmsgT("插件仓 {0}：没有已装插件（核心 {1}）。", [root, host.coreVersion ?? "unknown"]));
      console.log(tmsg("  facet plugin add <目录|packId> 装一个——manifest 的 facetPlugin 段就是全部声明。"));
      return;
    }
    console.log(tmsgT("插件仓 {0}（核心 {1}）", [root, host.coreVersion ?? "unknown"]));
    for (const plugin of plugins) {
      const faces = [
        ...plugin.routes,
        ...plugin.surfaces.map((surface) => `surface:${surface}`),
        ...plugin.exec.map((kind) => `exec:${kind}`),
      ];
      console.log(
        `  ${plugin.state === "enabled" ? "✓" : "·"} ${plugin.id}  ${plugin.state}  ${faces.join(" ") || "-"}  ${plugin.declarationHash.slice(0, 12)}`,
      );
    }
    return;
  }

  if (sub === "events") {
    const events = host.events();
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, root, events }, null, 2));
      return;
    }
    if (events.length === 0) {
      console.log(tmsgT("插件仓 {0}：还没有任何装/卸/启停事件。", [root]));
      return;
    }
    for (const event of events) {
      console.log(
        `  ${event.time}  ${event.action.padEnd(8)}  ${event.pluginId.padEnd(20)}  ${event.operator}  ${String(event.declarationHash ?? "").slice(0, 12)}`,
      );
    }
    return;
  }

  const ref = opts.packRef;
  if (!ref) throw new Error(tmsgT("plugin {0} 需要一个插件 id（或 add 的目录/packId）", [sub]));

  if (sub === "add") {
    const source = resolvePluginSource(ref);
    const record = host.install({ source, replace: Boolean(opts.force) });
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, root, plugin: record }, null, 2));
      return;
    }
    console.log(tmsgT("✓ 装了插件 {0}（{1}，声明 {2}）", [record.id, record.state, record.declarationHash.slice(0, 12)]));
    console.log(tmsgT("  内容 {0}", [path.join(root, record.dir)]));
    console.log(tmsg("  跑着的 facet 下一次请求就会生效（按注册表 mtime 同步）；没在跑则下次启动带上。"));
    return;
  }

  if (sub === "remove") {
    const record = host.remove(ref, { force: Boolean(opts.force) });
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, root, removed: record.id, declarationHash: record.declarationHash }, null, 2));
      return;
    }
    console.log(tmsgT("✓ 卸了插件 {0}（资产、注册表记录、面都已撤）", [record.id]));
    return;
  }

  // enable / disable
  const record = sub === "enable" ? host.enable(ref) : host.disable(ref);
  if (opts.json) {
    console.log(JSON.stringify({ ok: true, root, plugin: record }, null, 2));
    return;
  }
  console.log(
    tmsgT(sub === "enable" ? "✓ 已启用 {0}（下一次请求挂回它的面）" : "✓ 已停用 {0}（它的路径现在是 404，不掉进 SPA）", [record.id]),
  );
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
    // write faces) is usable over HTTP; only the SPA shell is missing. The
    // published package ships without the shell, so spell out the open-source
    // way out (build it in a clone — no login to any FindData service) instead
    // of a bare command that only makes sense inside the repo.
    console.log(tmsg("  页面壳    缺失——SPA 未构建。API 可用，打开页面会 404。"));
    console.log(tmsg("             自己构建（仓库根目录，免登录）：npm --prefix facet/web install && npm --prefix facet/web run build"));
    console.log(tmsg("             或指定已有构建产物：FACET_WEB_DIST=<含 index.html 的 dist 目录>"));
    console.log(tmsg("             完整步骤：docs/local-dashboard-self-build.md（开源仓）"));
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

  let exiting = false;
  const stop = (code) => {
    if (exiting) return;
    exiting = true;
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

// Early subcommands print JSON/markdown straight to stdout. process.exit()
// right after a large write truncates at the 64KiB pipe buffer (measured on
// `facet tide status --json`), which silently breaks every harness/MCP caller
// that reads the child's stdout through a pipe. Drain stdout before exiting.
async function exitAfterFlush(code = 0) {
  try {
    await new Promise((resolve) => process.stdout.write("", resolve));
  } catch { /* broken pipe: fall through to exit */ }
  process.exit(code);
}

if (isMain) {
  try {
    // `facet tide <args…>` forwards to the tide CLI (a coding solution built ON
    // facet: same ledger, facet chat for turns). Intercepted BEFORE parseArgs so
    // tide's own flags/flags aren't eaten by facet's parser. `tide` stays its own
    // bin too; this is the "as part of facet" entry, so users need neither a
    // hardcoded wrapper nor a separate install.
    const rawArgs = process.argv.slice(2);
    // Default to the 0600 core-env snapshot as env defaults for the canonical
    // root. Shells / fleet-spawned chat processes often carry only a subset of
    // env vars; without this, work-book commands silently fall back to the
    // empty ~/.facet/work/work.sqlite. Explicit env/--root/--store still win;
    // `facet core` keeps its own load/install semantics.
    await loadCliCoreEnvDefaults({ env: process.env, argv: rawArgs });
    // `facet core <status|tools|call|mcp|install>` — harness-agnostic Facet Core
    // surface (CLI fallback + local stdio MCP bridge). Intercepted before
    // parseArgs so tool args are never eaten by the legacy flag parser.
    if (rawArgs[0] === "core") {
      const { coreMain } = await import("./core-commands.mjs");
      const code = await coreMain(rawArgs.slice(1), {
        cliPath: fileURLToPath(import.meta.url),
        version: VERSION,
      });
      if (code === null) {
        // stdio MCP server took over: wait for the transport to close, then
        // exit cleanly — never fall through to parseArgs below.
        await new Promise((resolve) => {
          process.stdin.once("end", resolve);
          process.stdin.once("close", resolve);
        });
        process.exit(0);
      }
      await exitAfterFlush(code);
    }
    if (rawArgs[0] === "tide") {
      const { main: tideMain } = await import("../../scripts/tide.mjs");
      const code = await tideMain(rawArgs.slice(1));
      await exitAfterFlush(code || 0);
    }
    // `facet work <declare|list|show|ledger|pause|resume|run-now|cancel|tick|up>`
    // — 千面本地任务执行面（openspec: facet-work-runtime 1.2）。实现在
    // work-commands.mjs，复用 kernel work route（createWorkEngine/createWorkStore）
    // 与 ACP 会话运行时；与 task/metrics 一样的早期拦截，不进 parseArgs。
    if (rawArgs[0] === "work") {
      const { workMain } = await import("./work-commands.mjs");
      // Hand the ACP helpers over directly: facet.js is still mid-evaluation
      // (this top-level await), so work-session cannot import back into it.
      const code = await workMain(rawArgs.slice(1), {
        // pack helpers ride along too: a duty card opens its ACP session with the
        // pack persona + mcpServers, and work-session must NOT import facet.js
        // back while this module is mid-evaluation (it would deadlock). Passing
        // resolvePack/preparePackTurn/packMcpPlan/loadCredentials here is what
        // makes `facet work` speak the same pack context `facet chat` speaks.
        acp: {
          openAcpSession,
          claudeAcpCredential,
          resolveProvider,
          resolvePack,
          preparePackTurn,
          packMcpPlan,
          loadCredentials,
        },
      });
      await exitAfterFlush(code);
    }
    // `facet cred <ls|get|resolve|ssh|set|rotate|rm|audit>` — 运维凭据的唯一读面
    // （openspec: establish-credential-ability）。密文库在 ~/.facet/credentials/，
    // 裁决走 lib/rbac-decision.js（credential.read|write）。同 work/capability 一样
    // 的早期拦截，不进 parseArgs。
    if (rawArgs[0] === "cred") {
      const { credMain } = await import("./cred-commands.mjs");
      const code = await credMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet capability <catalog|resolve>` — 能力集装配的用户面（capability-set/1）：
    // 从 pack 的能力清单按目标+角色+权限+预算装配最小充分集并给出带摘要的快照。
    // 同 work 一样的早期拦截，不进 parseArgs。
    if (rawArgs[0] === "capability") {
      const { capabilityMain } = await import("./capability-commands.mjs");
      const code = await capabilityMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet ability <validate|publish|list|show>` — 本地 ability registry 运维面：
    // HTTP `/api/abilities` 仍受 creators/platform/admin RBAC 约束；本命令持有本地 PG
    // 凭据时走同一不可变 store 发布/查询，不开匿名 HTTP 写路径。
    if (rawArgs[0] === "ability") {
      const { abilityMain } = await import("./ability-commands.mjs");
      const code = await abilityMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet distribute <packDir|manifest.json> [--out <dir>] [--public-url <url>]`
    // — pack.distribute 的统一分发入口：只读 manifest，生成静态分发页、各 harness
    // 安装/人工步骤、分享文案与二维码；不调用平台私有接口、不写核心数据。
    if (rawArgs[0] === "distribute") {
      const { distributeMain } = await import("./distribute-commands.mjs");
      const code = await distributeMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet adm <dataset build|mode>` — ADM (Ability Decision Model) 命令面：
    // 从 work 台账的 adm-decision/1 记录构建带质检门的 adm-dataset/1 数据集，
    // 并查看 FACET_ADM 模式。早期拦截，不进 parseArgs。
    if (rawArgs[0] === "adm") {
      const { admMain } = await import("./adm-commands.mjs");
      const code = await admMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet fleet <init|doctor|status|up|node>` — 跨机器 Goal Loop 部署入口。
    // 与 goal/work 共用同一套 ACP helper 交接，fleet up/node 内部调用的正是
    // goalMain/workMain，不复制调度状态机。
    if (rawArgs[0] === "fleet") {
      const { fleetMain } = await import("./fleet-commands.mjs");
      const code = await fleetMain(rawArgs.slice(1), {
        acp: {
          openAcpSession,
          claudeAcpCredential,
          resolveProvider,
          resolvePack,
          preparePackTurn,
          packMcpPlan,
          loadCredentials,
        },
      });
      await exitAfterFlush(code);
    }
    // `facet goal <declare|add-candidate|list|show|status|tick|event|pause|resume>`
    // — 千面目标驱动自迭代控制面（goal-loop/1）。早期拦截，不进 parseArgs。
    if (rawArgs[0] === "goal") {
      const { goalMain } = await import("./goal-commands.mjs");
      // Same ACP helper handover as `facet work`: goal drive --harness may open
      // a real ACP session while facet.js is still mid-evaluation, so
      // work-session must not import back into this module (deadlock).
      const code = await goalMain(rawArgs.slice(1), {
        acp: {
          openAcpSession,
          claudeAcpCredential,
          resolveProvider,
          resolvePack,
          preparePackTurn,
          packMcpPlan,
          loadCredentials,
        },
      });
      await exitAfterFlush(code);
    }
    // `facet plan <propose|list|show|validate|apply|status>` — AI 执行计划
    // （execution-plan/1）：AI 统筹产出的可调度执行计划。早期拦截，不进 parseArgs。
    if (rawArgs[0] === "plan") {
      const { planMain } = await import("./plan-commands.mjs");
      const code = await planMain(rawArgs.slice(1));
      process.exit(code);
    }
    // `facet surface <validate|submit|list|show|act|search|ask|budget>` — 人的信息面
    // （human-brief/1）：AI→人的统一投递信封、校验、处理回写与检索。早期拦截。
    if (rawArgs[0] === "surface") {
      const { surfaceMain } = await import("./surface-commands.mjs");
      const code = await surfaceMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet mode <list|show|validate|use>` — 开发模式插件（tide-development-mode/1）。
    if (rawArgs[0] === "mode") {
      const { modeMain } = await import("./mode-commands.mjs");
      const code = await modeMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet object-template <init|validate|publish|list|show|diff|replace>` —
    // 对象模板作者面（object-template/1）：与 HTTP 读面、模式文档 pin 共用同一对象库。
    if (rawArgs[0] === "object-template") {
      const { objectTemplateMain } = await import("./object-template-commands.mjs");
      const code = await objectTemplateMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet slots <show|leases>` — 本机槽位总量（千面拥有）与各 workstream
    // 已派额度。总量归平台，Tide 的 workstream 只是领额度的消费者。
    if (rawArgs[0] === "slots") {
      const { slotMain } = await import("./slot-commands.mjs");
      const code = await slotMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet sprint <plan|list|show|run|loop|status|recover|integrate>` — Fast Sprint
    // （facet-sprint/1）：实时缺口 → 独立工作包 → 每包一个 worktree + ACP 会话。
    if (rawArgs[0] === "workstream") {
      const { workstreamMain } = await import("./workstream-commands.mjs");
      const code = await workstreamMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    if (rawArgs[0] === "sprint") {
      const { sprintMain } = await import("./sprint-commands.mjs");
      const code = await sprintMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet artifact <register|list|show|review|publish|archive|stats>` —
    // 人侧产出物账本（work-artifact/1）。早期拦截，不进 parseArgs。
    if (rawArgs[0] === "artifact") {
      const { artifactMain } = await import("./artifact-commands.mjs");
      const code = await artifactMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet narrative <list|show|sync|read|digest|export>` — 持续工作叙事
    // （work-narrative/1）：权威台账投影、摘要、未读与导出。早期拦截。
    if (rawArgs[0] === "narrative") {
      const { narrativeMain } = await import("./narrative-commands.mjs");
      const code = await narrativeMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet standards <list|show|refresh|revisions|propose|approve|reject>` —
    // 长期标准目录与修订审批（collab-standards/1）。早期拦截。
    if (rawArgs[0] === "standards") {
      const { standardsMain } = await import("./collab-standards-commands.mjs");
      const code = await standardsMain(rawArgs.slice(1));
      process.exit(code);
    }
    // `facet attention <list|scan|metrics|create|approve|reject|assign>` —
    // 统一审批/拍板队列与决策闭环（collab-attention/1）。早期拦截。
    if (rawArgs[0] === "attention") {
      const { attentionMain } = await import("./collab-attention-commands.mjs");
      const code = await attentionMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet governance <modes|show|actions|validate|decide|request-approval|consume-approval>` —
    // 动作权限 + 模式化流程 + 人工审批（action-governance/1）。早期拦截。
    if (rawArgs[0] === "governance") {
      const { governanceMain } = await import("./governance-commands.mjs");
      const code = await governanceMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet profiles <list|show|resolve|validate|save|diff|audit|digest>` —
    // 企业/角色交互 profile 与可审计差异（collab-profile/1）。早期拦截。
    if (rawArgs[0] === "profiles") {
      const { profilesMain } = await import("./collab-profiles-commands.mjs");
      const code = await profilesMain(rawArgs.slice(1));
      process.exit(code);
    }
    // `facet collab-memory <writeback|retry|search|list|retrievals|stats>` —
    // 长期记忆/知识回写与检索（collab-memory/1）。早期拦截。
    if (rawArgs[0] === "collab-memory") {
      const { collabMemoryMain } = await import("./collab-memory-commands.mjs");
      const code = await collabMemoryMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet spec <contract|capability|memory|perspective|interaction>` —
    // Spec-Driven Harness layer（契约审计 / 能力账本 / 跨 harness 记忆契约 /
    // 多视角账本与结构化智能体交互）。早期拦截。
    if (rawArgs[0] === "spec") {
      const { specMain } = await import("./spec-commands.mjs");
      const code = await specMain(rawArgs.slice(1));
      await exitAfterFlush(code);
    }
    // `facet collab-metrics <snapshot|cohorts|compare|catalog|show>` —
    // 长期协作指标快照与世代/profile 对比（collab-metrics/1）。早期拦截。
    if (rawArgs[0] === "collab-metrics") {
      const { collabMetricsMain } = await import("./collab-metrics-commands.mjs");
      const code = await collabMetricsMain(rawArgs.slice(1));
      process.exit(code);
    }
    // `facet collab-notifications <list|emit|ack|feedback|deliver-due>` —
    // 通知中心、回执与反馈（collab-notification/1）。早期拦截。
    if (rawArgs[0] === "collab-notifications") {
      const { collabNotificationsMain } = await import("./collab-notifications-commands.mjs");
      const code = await collabNotificationsMain(rawArgs.slice(1));
      process.exit(code);
    }
    // `facet task <list|show|ask|cancel>` — 与看板同源的台账命令族
    // （openspec: facet-task-dashboard-interaction 1.2）。实现在
    // task-commands.mjs，四动词与看板同一台账读面；这里的拦截只做参数整形，
    // 不复制任何台账逻辑（cancel 复用 tide 的取消路径）。
    if (rawArgs[0] === "task") {
      const { taskList, taskShow, taskAsk, taskCancel } = await import("./task-commands.mjs");
      const sub = rawArgs[1] ?? "list";
      const flag = (n) => rawArgs.includes(`--${n}`);
      const val = (n) => {
        const i = rawArgs.indexOf(`--${n}`);
        return i >= 0 ? rawArgs[i + 1] : null;
      };
      const positional = rawArgs.slice(2).filter((a, i, arr) => !a.startsWith("--") && !(arr[i - 1] ?? "").startsWith("--"));
      const common = { json: flag("json"), all: flag("all"), dbPath: val("db") };
      if (sub === "list") await taskList({ ...common, waveId: val("wave") });
      else if (sub === "show") await taskShow({ ...common, taskId: positional[0] });
      else if (sub === "ask") await taskAsk({ ...common, taskId: positional[0], text: positional.slice(1).join(" "), harness: val("harness") ?? "acp", model: val("model"), cwd: val("cwd") });
      else if (sub === "cancel") await taskCancel({ ...common, taskId: positional[0] });
      else {
        console.error(tmsgT("task 的子命令只接受 list/show/ask/cancel（收到 {0}）", [sub]));
        process.exit(2);
      }
      process.exit(0);
    }
    if (rawArgs[0] === "metrics") {
      const { metricsMain } = await import("./metrics-commands.mjs");
      process.exit(await metricsMain(rawArgs.slice(1)));
    }
    // `facet expose <machine|service|grant|revoke|list|status|auth|node>` —
    // 跨机对外入口（openspec: cross-machine-expose）：控制面 CLI + 节点代理前台运行。
    if (rawArgs[0] === "expose") {
      const { exposeMain } = await import("./expose-commands.mjs");
      process.exit(await exposeMain(rawArgs.slice(1)));
    }
    if (rawArgs[0] === "verify") {
      const { verifyMain } = await import("./verify-commands.mjs");
      process.exit(await verifyMain(rawArgs.slice(1)));
    }
    // `facet msg <send|inbox|list|ack|reply|resolve|scan>` — Facet agent
    // communication surface（openspec: facet-agent-comm 1.3）。早期拦截，
    // 与 tide/metrics 同一条；实现在 scripts/agent-msg.mjs。
    if (rawArgs[0] === "msg") {
      const { msgMain } = await import("../../scripts/agent-msg.mjs");
      await exitAfterFlush((await msgMain(rawArgs.slice(1))) || 0);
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
    else if (opts.command === "skills") await skillsRun(opts);
    else if (opts.command === "permission") await permissionRun(opts);
    else if (opts.command === "pack") await packRun(opts);
    else if (opts.command === "hosting") await hostingRun(opts);
    else if (opts.command === "plugin") await pluginRun(opts);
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