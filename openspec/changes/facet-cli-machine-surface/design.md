# Design

## Context（2026-12-09 实测，paas-tide @ integrate/tide）

- `facet/cli/facet.js` 215KB；分发在文末 if-else 链（~4330 行，19 命令）；`parseArgs` 手写（~210-430 行）；USAGE 是一整块模板字符串（~100-210 行）。
- 安装：`install(opts)`（~1729）→ `writeSkillSnapshot` + `writeModuleSnapshot`；模块只写进 harness 目录（`lib/harness-modules.js::moduleFilePath/renderModuleEntry`），**不落 facet 侧**。`installed.json`（`facet.js:738`）行字段 `packId/name/target/scope/project/version/base/installedAt`。
- 执行底座：`facet chat --pack`（`chatRun` ~3940）→ `resolvePack`（本地 manifest 路径或 `GET /api/packs/:id`）→ `createSession`；`--json` 输出 `{ok,text,stopReason,harness,model,sessionId,pack,elapsedMs}`（行 3953）。
- `lib/harness-modules.js`：`moduleEntry` 形状 `commands:[{name,description,prompt}]`（`lib/pack-manifest.js:592 COMMAND_KEYS`）。
- tide：`scripts/tide.mjs`（6.6KB，case 分发，`help` 落 default → exit 2）；`scripts/tide-run-backlog.mjs:219` 硬编码 `facet/cli/facet.js` + `--harness acp`。
- 全仓 `fleet-packs/**/manifest.json` 0 个声明 `commands`。
- 相关既有 specs：`facet-editor-cli`（安装语义，9 条 Requirement）、`facet-cli-local-host` change（chat 已在主线上）。

## Goals / Non-Goals

**Goals:** ①pack 装完 facet 可离线读（packs）可跑（cmd）；②install `--json`；③help 单一真源 + `help --json` + `<cmd> --help`；④tide help/`--json`/facet 调用可配置。

**Non-Goals:** 不新造执行器（cmd 复用 chat --pack 底座）；不改 install 的写入语义（仍写 harness 目录）；不给 pack commands 加新字段；不做 `facet tide` 大统一（tide 保持独立脚本，只对齐 CLI 形态与可配置）；不动市场/服务端 API。

## Decisions

### D1. manifest 缓存放 `installed.json` 行内，不新增状态文件。

`~/.facet/applied.json` 管"写了哪些字节"（撤回用），`installed.json` 管"装了什么包"。在行上加 `manifest` 字段即可回答"这个包装了什么"。旧行无 manifest 时 `facet packs` 回落：本地 manifest 路径不可知 → 按行的 `base` 再取市场 detail（在线），结果行标 `manifestSource:"registry"`；离线不可得则标 `manifestSource:null` 并如实列缺。

### D2. `facet cmd` 复用 `chat --pack` 执行路径。

实现上是把 command 的 `prompt` 作为会话首轮输入、`--pack` 走既有能力解析：
```
facet cmd <packRef> <commandName> [--prompt "追加文本"] [--agent <id>] [--json]
  → resolvePack(packRef) → 找 manifest.commands[] 的 {name==commandName}
  → 拼 prompt = command.prompt (+ 可选追加)
  → 与 chatRun 相同的 createSession 路径（--work cwd、provider 解析、--harness）
  → 输出人读摘要；--json 输出 chat 的 JSON + {command, packId}
```
`--agent` 指定哪个岗位跑（多岗包）；缺省单岗自选、多岗列出来要求指名（与 chat 的选岗逻辑一致）。命令不存在 → 报「该 pack 没有命令 X，现有：a、b」并列出。

### D3. help 单一真源 = COMMANDS 元数据表。

```
const COMMANDS = [
  { name:"install", summary:"…", usage:"facet install <packRef> […]",
    flags:[…], subcommands:[], exitCodes:{0:"…",1:"…",2:"…"} },
  …
];
```
- `USAGE` 字符串改为 `renderUsage()`：由 COMMANDS 渲染命令段 + 尾部 `GLOBAL_NOTES`（既有长文案原样搬进常量，不改一字）。
- `facet help` → `renderUsage()`；`facet --json`（顶层）或 `facet help --json` → `JSON.stringify(COMMANDS)`；`facet <cmd> --help` → 单命令节渲染（人读）+ 同结构可配 `--json`。
- 判据：所有 19 命令在表内齐全，渲染出的命令段与现行 USAGE 的对应行逐字一致（落地时用 diff 验证，漂移即红）。

### D4. tide CLI 对齐不新造。

- `tide help` → 打印用法 + exit 0；`tide --json <read-cmd>`：`status/list/show/events` 输出 JSON。
- `tide dispatch`：`FACET_BIN`（默认 `facet`，本地开发可指 `node facet/cli/facet.js`）＋ `--harness <h>`（默认 acp，透传给 facet chat）＋ `--model <m>`。`--runner facet|acp` 语义保留，`acp` 分支不变。
- tide 独立发布（npm bin）不在本 change；只保证 `node scripts/tide.mjs` 的形态与可配置。

### D5. install --json 的形状沿用 chat 的约定。

```json
{ "ok": true, "packId": "…", "name": "…", "version": "3", "target": "claude-code",
  "scope": "用户级", "written": ["/abs/path/…", …], "skippedKinds": ["subagents"],
  "mcp": [{ "registryName": "fd-memory", "endpoint": "…", "written": "/abs/path", "status": "written|printed|needs-key|needs-group" }] }
```
失败/部分失败：`ok:false` + `error`，退出码 1。prose 模式不变（`--json` 存在时抑制 prose）。

## Risks / Trade-offs

- installed.json 增字段：旧读者的宽容读（`JSON.parse` 后缺字段不崩）；写侧 additive。实测 `installed.json` 现 2.9KB，69 个装包 × manifest 几 KB ≈ 数百 KB，可接受；若某包 manifest > 200KB 截断为按需回取（记 `manifestTruncated:true`）。
- `facet cmd` 依赖网络/凭证的边界：命令的 prompt 可能需要 MCP 工具 → 会话里 MCP 未连接时如实提示，不冒充。落地验收用一个真 pack 真跑一轮。
- help 表替换手写 USAGE 是「重构+内容不动」——必须做逐字 diff 闸，否则会静默丢文案。
- tide 改动只在参数透传层，`--runner facet` 的调用序列不变（回归靠既有 tide 单测 + 真跑一次 dispatch --dry-run）。

## 迁移

- installed.json：无迁移（additive；旧行回落在线取）。
- 无库/无服务端变更；CLI 版本号 bump 由发布流程处理（`facet/cli/package.json`）。
