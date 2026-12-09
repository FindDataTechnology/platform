# Tasks

> 现状已核（2026-12-09）：无参 `tide` 已 exit 0；`facet chat` 已有 `--json`/`--resume`/`--work`。以下标「复用/增量」的是在既有之上接线，不重造。

## 1. facet help 目录（只重构 help 生成，不动 dispatch 链）

- [x] 1.1 `facet/cli/facet.js`：建 `COMMANDS` 元数据表，覆盖现行 19 命令（install/connect/provider/chat/run/auth/prefs/router/key/bind/bridge/update/uninstall/list/search/publish/init/self-test/help/version），字段 `name/summary/usage/flags/subcommands/exitCodes`。usage 行从现行 USAGE 逐字搬。
- [x] 1.2 `renderUsage()` 由表渲染人读 USAGE；既有长文案原样保留为 `GLOBAL_NOTES` 常量尾部拼接。**逐字 diff 闸**：`node facet/cli/facet.js help` 与改动前对齐（命令段逐行同、尾部同）。**不改文末 if-else dispatch 与 parseArgs**。
- [x] 1.3 `facet help --json` → `JSON.stringify(COMMANDS)`；`facet <cmd> --help` → 单命令节（人读）+ `--json` 结构化；未知命令指向 help。
- [x] 1.4 测试：`scripts/test-facet-cli-help.mjs`——表完整性、`help --json` 命令集合 == dispatch 接受集合、`<cmd> --help` 只含单命令、`--json` 可解析。

## 2. install --json + 精简 manifest 入台账

- [x] 2.1 `install(opts)` 在 `opts.json` 时抑制 prose、末尾输出 `{ok,packId,name,version,target,scope,written[],skippedKinds[],mcp[]}`；`mcp[]` 每项 `{registryName,status}`（written/printed/needs-key/needs-group/needs-oauth）。失败 `ok:false`+`error` 退 1。复用既有 `recordInstall`（facet.js:1760），在行上补 `manifest` 精简投影。
- [x] 2.2 精简投影只取离线读所需（name/version/skills 名与描述/agents id+name+persona/commands name+description+prompt/mcpServers registryName+allowTools）；不塞 history/i18n 全量。旧行无字段不改写（新装/更新时加）。
- [x] 2.3 测试：`--json` 形状、部分降级 `ok:true`+skippedKinds 如实、安装行带精简 manifest（不超体积阈值）。

## 3. facet packs（离线读已装）

- [x] 3.1 `facet packs [--json]`：读 `installed.json`，输每 pack 的 agents/commands/mcpServers 与命令总览；旧行无 manifest 按 `base` 在线回取（标 `manifestSource:"registry"`），离线不可得标 `null` 如实缺。
- [x] 3.2 `facet packs <packId> [--json]`：单包详情 + 磁盘落点（从 applied.json 取该 packId 写入路径）。
- [x] 3.3 并入 `COMMANDS` 表；测试：离线（mock 无网络）已装 pack 仍列出；旧行回落不崩。

## 4. facet cmd（pack 命令经 facet 跑，会话首轮 prompt，不执行 runtime）

- [x] 4.1 `facet cmd <packRef> <command> [--prompt "…"] [--agent <id>] [--json]`：`resolvePack`（台账精简 manifest 优先离线，未装喂市场 id）→ 找 `manifest.commands[]` 的 name；prompt = command.prompt（+可选追加）；复用 `chatRun` 的 createSession 路径（`--work`/provider/`--harness`）。**command 是声明式文本，作会话首轮输入，不 shell/node 执行**（与 executable-modules ADR 边界划清）。
- [x] 4.2 命令不存在 → 报错列出既有命令名；多岗未指定 `--agent` → 同 chat 选岗逻辑（列出要求指名）。
- [x] 4.3 `--json` = chat 的 JSON + `{packId, command}`；MCP 未连接如实提示。
- [x] 4.4 并入 `COMMANDS` 表；**真机验收**：造含 `commands` 的本地 pack（manifest.json），`facet cmd <dir> <cmd> --json` 真跑一轮返回 ok 与文本；命令名错时点名拒。

## 5. tide CLI 增量对齐（不重写既有命令面）

- [x] 5.1 `scripts/tide.mjs`：`help`/`--help`/未知子命令从 default-exit2 改为「help 退 0 / 未知报错退非零指向 help」。**无参 `tide` 已退 0，勿动**。
- [x] 5.2 `status/list/show/events` 加 `--json`（复用既有 ledger 查询，输出结构化）。
- [x] 5.3 `tide.mjs:120` 与 `tide-run-backlog.mjs:219` 的硬编码 `facet/cli/facet.js` 改 `FACET_BIN`（默认 `facet`）+ `--harness`（现硬编码 acp）+`--model` 透传；`--runner acp` 分支保持。
- [x] 5.4 冒烟：`tide help` 退 0、裸 `tide` 退 0；`tide status --json` 可解析；`tide dispatch --dry-run` 在 `FACET_BIN=facet` 下参数装配不依赖仓内路径。

## 6. 验收

- [x] 6.1 `facet help` 与改动前逐字对齐；`facet help --json` 命令集合 == dispatch 集合。
- [x] 6.2 测试 HOME 下真装一个已上架 pack（`--json`），JSON 含 written/mcp；随后断网 `facet packs --json` 列得出该包。输出贴 change notes。
- [x] 6.3 `facet cmd` 真跑（§4.4）；`tide help` 退 0；`tide status --json` 结构。
- [x] 6.4 `openspec validate facet-cli-machine-surface --strict` 通过。
- [x] 6.5 既有 CLI 测试全绿（`scripts/test-facet-cli-modules.mjs`），install 写入语义未变（回归）。
