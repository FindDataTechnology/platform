# Tasks

## 1. help 单一真源（先做，后续命令都进表）

- [ ] 1.1 `facet/cli/facet.js`：建 `COMMANDS` 元数据表，覆盖现行全部 19 命令（install/connect/provider/chat/run/auth/prefs/router/key/bind/bridge/update/uninstall/list/search/publish/init/self-test/help/version），字段 `name/summary/usage/flags/subcommands/exitCodes`。usage 行从现行 USAGE 逐字搬。
- [ ] 1.2 `renderUsage()` 由表渲染人读 USAGE；既有长文案（MCP/专业说明段）原样保留为 `GLOBAL_NOTES` 常量并在尾部拼接。**逐字 diff 验证**：`node facet/cli/facet.js help` 与改动前输出对齐（命令段逐行同、尾部同）。
- [ ] 1.3 `facet help --json` 输出 `JSON.stringify(COMMANDS)`；`facet <cmd> --help` 输出单命令节（人读），`--json` 给结构化。分发器对未知命令报错指向 help。表与分发器一致性：测试断言 `help --json` 的命令集合 == 分发链接受的集合。
- [ ] 1.4 单测：`scripts/test-facet-cli-help.mjs`（或进现有 cli 测试池）——表完整性、help 退 0、`<cmd> --help` 只含单命令、`--json` 可解析。

## 2. install --json（机器可读安装结果）

- [ ] 2.1 `install(opts)` 在 `opts.json` 时抑制 prose、末尾输出结构化结果 `{ok,packId,name,version,target,scope,written[],skippedKinds[],mcp[]}`；`mcp[]` 每项 `{registryName,status}`（written/printed/needs-key/needs-group/needs-oauth）。失败 `ok:false`+`error`，退出码 1。
- [ ] 2.2 「非 TTY 多 harness 必须 --target」保留；`--write-mcp` 免交互保留。
- [ ] 2.3 在 `installed.json` 安装行加 `manifest`（additive；> 200KB 截断记 `manifestTruncated:true`）。旧行无字段不改写（只在新装/更新时加）。
- [ ] 2.4 单测：`--json` 输出形状（含 written/skippedKinds）、部分降级时 `ok:true` 且 skippedKinds 如实、安装行带 manifest。

## 3. facet packs（离线读已装）

- [ ] 3.1 `facet packs [--json]`：读 `installed.json`，输每 pack 的 agents/commands/mcpServers 与命令总览；行内无 manifest 的旧行按 `base` 在线回取（标明 `manifestSource:"registry"`），离线不可得标 `null` 如实缺。
- [ ] 3.2 `facet packs <packId> [--json]`：单包详情 + 磁盘落点（从 applied.json 台账取该 packId 的写入路径）。
- [ ] 3.3 并入 `COMMANDS` 表；单测：离线（mock 无网络）时已装 pack 仍列出；旧行回落路径不崩。

## 4. facet cmd（pack 命令经 facet 跑）

- [ ] 4.1 `facet cmd <packRef> <command> [--prompt "…"] [--agent <id>] [--json]`：`resolvePack`（台账 manifest 优先离线，未装喂市场 id）→ 找 `manifest.commands[]` 的 name；拼 prompt = command.prompt（+可选追加）；复用 `chatRun` 的 createSession 路径与 `--work`/provider/`--harness`。
- [ ] 4.2 命令不存在 → 报错并列出既有命令名；多岗未指定 `--agent` → 一致于 chat 的选岗逻辑（列出要求指名）。
- [ ] 4.3 `--json` 输出 = chat 的 JSON + `{packId, command}`。MCP 未连接时如实提示（不把缺工具回合当正常完成）。
- [ ] 4.4 并入 `COMMANDS` 表；**真机验收**：造一个含 `commands` 的本地 pack（manifest.json），`facet cmd <dir> <cmd> --json` 真跑一轮、返回 ok 与文本；命令名错时点名拒。

## 5. tide CLI 对齐

- [ ] 5.1 `scripts/tide.mjs`：`help`/`--help`/无参 → 打印用法 exit 0；未知子命令 → 非零并指向 help。
- [ ] 5.2 `status/list/show/events` 支持 `--json`（结构化：波次/任务/事件原样）。
- [ ] 5.3 `scripts/tide-run-backlog.mjs`：facet 入口改 `FACET_BIN`（默认 `facet`）+ `--harness`（默认 acp）+`--model` 透传；`--runner acp` 分支保持。`tide.mjs` dispatch 透传这三个。
- [ ] 5.4 单测/冒烟：`node scripts/tide.mjs help` 退 0；`tide status --json` 可解析；`tide dispatch --dry-run` 用 `FACET_BIN=facet` 不依赖仓内路径（dry-run 下仅校验参数装配）。

## 6. 验收

- [ ] 6.1 `facet help` 与改动前逐字对齐（命令段+尾部 GLOBAL_NOTES）；`facet help --json` 命令集合 == 分发集合。
- [ ] 6.2 `facet install <id> --target <t> --write-mcp --json` 在测试 HOME 下真装一个已上架 pack，JSON 含 written 与 mcp 状态；随后断网 `facet packs --json` 能列出该包。输出贴 change notes。
- [ ] 6.3 `facet cmd` 真跑（§4.4 的本地 pack）；`tide help` 退 0；`tide status --json` 结构。
- [ ] 6.4 `openspec validate facet-cli-machine-surface --strict` 通过。
- [ ] 6.5 既有 CLI 测试全绿（`scripts/test-facet-cli-modules.mjs` 等），install 写入语义未变（回归）。
