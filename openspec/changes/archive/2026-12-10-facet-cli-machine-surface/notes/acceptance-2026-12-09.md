# 验收记录 — facet-cli-machine-surface（2026-12-09，tide-board-work @ 1712d5f7ee）

本机环境：macOS，node v26.13.0，8GB（不构建，CI 是裁判）。所有命令在仓库根执行。

## 6.1 help 逐字对齐 + 表 == dispatch

改动前基线（git show HEAD:facet/cli/facet.js 跑 `help`）落 `/tmp/facet-help-before.txt`（125 行）；改动后
`help` 与之 diff 只有新增 4 行（`packs` 2 行 + `cmd` 2 行），34 条旧命令行与尾部整段逐字节一致。

```
$ node facet/cli/facet.js help --json | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(d.length, d.map(c=>c.name).join(","))'
22 install,update,uninstall,list,search,auth,connect,provider,chat,run,prefs,router,key,publish,init,self-test,packs,cmd,help,version,bind,bridge
```

表 ↔ 分发器一致性由 `scripts/test-facet-cli-help.mjs` 断言（读源码 `opts.command === "..."` 集合），11/11 绿。

## 6.2 真装一个已上架 pack（--json），随后离线 packs

```
$ FACET_HOME=/tmp/fh2 FACET_APPLIED_PATH=/tmp/fh2/.facet/applied.json \
  node facet/cli/facet.js install Ut_bJMuW5KxAD83KImPmlg --target claude-code --json
{"ok":true,"packId":"Ut_bJMuW5KxAD83KImPmlg","name":"寻数分身","version":10,"target":"claude-code",
 "scope":"用户级","written":["/tmp/fh2/.claude/skills/corpus-company/SKILL.md",
 "/tmp/fh2/.claude/skills/corpus-projects/SKILL.md","/tmp/fh2/.claude/skills/corpus-capabilities/SKILL.md"],
 "skippedKinds":[],"mcp":[]}
```

台账行带精简 manifest：`installed.json` 2776 B，其中 `manifest` 954 B，键 `name/version/skills/agents/commands/mcpServers`
（agents=1 [reception]，commands=0——该包上游没声明命令）。history/i18n 未入账。

「断网」用等价手法：把该行 `base` 改成死端口 `http://127.0.0.1:1` 再读：

```
$ node facet/cli/facet.js packs --json
Ut_bJMuW5KxAD83KImPmlg | 寻数分身 | v10 | source=installed | agents=1 | cmd=0 | paths=3 | err=-
```

零网络请求另有单测用 `state.hits` 计数钉住（见 `test-facet-cli-modules.mjs` "facet packs --json lists an installed
pack offline, with no network call"）。本机真实旧台账（10 行，含 3 行无 manifest 无 base）也跑过：
`packs --json` 3.8s 退出 0，7 行回落 registry 取到 manifest，3 行标 `manifestSource:null` + 各自的 `manifestError`
（「旧台账行没有 manifest，也没有记录来源 base」），不丢行、不伪造。

## 6.3 facet cmd 真跑（§4.4）

造 `/tmp/localpack/manifest.json`（1 个 `instructions` 合成的 default 岗 + 1 条命令 `greet`，prompt 40 字），
用本机平台词元键（`~/.facet/llm-key.json`，`router.finddatatech.cloud`）：

```
$ node facet/cli/facet.js cmd /tmp/localpack greet --model auto --json --work /tmp/cmdwork
{"ok":true,"text":"你好，机器面。","stopReason":"end_turn","harness":"dsh","model":"auto",
 "sessionId":"…","pack":{"id":"local-demo","name":"本地演示包","version":"1"},
 "elapsedMs":…,"packId":"local-demo","command":"greet","packSource":"local:/tmp/localpack/manifest.json","mcp":null}
exit=0，耗时 ~15s
```

命令名错时点名拒（exit 1，stderr「pack「local-demo」没有命令「nope」——现有：greet」），多岗未 `--agent` 亦拒。

**环境侧记录（非本 change 缺陷）**：本机 dsh 子进程直连 router 的 `/v1/messages` 多次稳定失败
（`facet: turn ended without any assistant output`，同刻手动 POST 该端点 200）；把同一请求字节经本机透传
（上游只带 `content-type` + `x-api-key`）即 200 并出文本。另 `deepseek-v4-pro` / `Doubao-Seed-2.1-Turbo`
当时上游 503/502，`auto` 正常。上面这次真跑走的是透传路径；`--model auto` 为绕过上游 503 的必要选择。
provider 传输问题属 facet 之外，留给后续排；机器面本身（台账/命令解析/会话装配/JSON 形状）已闭环。

## 5.4 / 6.3 tide 冒烟

```
$ node scripts/tide.mjs help          → exit 0，13 行用法
$ node scripts/tide.mjs               → exit 0（无参不动）
$ node scripts/tide.mjs nonsense      → exit 2，stderr「tide: 未知子命令「nonsense」——tide help 看用法」
$ node scripts/tide.mjs status --db /tmp/tide-smoke.db --json
{"db":"/tmp/tide-smoke.db","waves":[]}     exit 0
$ node scripts/tide-run-backlog.mjs --changes facet-cli-machine-surface --repo . --cwd . \
    --db /tmp/tide-dry.db --dry-run
[tide-run-backlog] wave=backlog-… db=/tmp/tide-dry.db … harness=doubao
[tide-run-backlog] --dry-run: 1 offer(s) ready, nothing dispatched.     exit 0
```

`facetChatArgs` 单测钉住 `FACET_BIN` 两种形态（PATH 可执行 → 原样；`.js` → `process.execPath` + 脚本前缀）
与 `--harness/--work/--model/--prompt` 装配顺序。

## 与 spec 的一处诚实偏离（记以备复核）

`tide-run-backlog` 的 `--harness doubao|claude` 决定的是 tide 侧 runner 名，而 `facet chat --harness` 只接受
`dsh|acp`（其它值 facet 会抛错）。故 `--harness claude` 映射为 `acp` 送 facet，另开 `--facet-harness dsh|acp`
真正选 facet 侧 harness。`tide-cli-surface` 场景里「harness 透传」在 facet 调用层因此不是逐字透传。

## 6.4 / 6.5

```
$ openspec validate facet-cli-machine-surface --strict
Change 'facet-cli-machine-surface' is valid        exit 0
```

测试矩阵（全部 `node --test`，本机实跑）：

| 脚本 | tests | pass | fail |
|---|---|---|---|
| test-facet-cli-help.mjs | 11 | 11 | 0 |
| test-facet-cli-modules.mjs | 15 | 15 | 0 |
| test-facet-docs-facts.mjs | 17 | 17 | 0 |
| test-facet-shell-labels.mjs | 11 | 11 | 0 |
| test-facet-cli-pack.mjs | 7 | 7 | 0 |
| test-facet-cli-update.mjs | 4 | 4 | 0 |
| test-facet-cli-mcp.mjs | 14 | 14 | 0 |
| test-facet-cli-connect.mjs | 14 | 14 | 0 |
| test-facet-cli-publish.mjs | 3 | 3 | 0 |
| test-facet-cli-chat.mjs | 5 | 5 | 0 |
| test-facet-cli-provider.mjs | 8 | 8 | 0 |
| test-facet-cli-discovery.mjs | 5 | 5 | 0 |
| test-tide-acceptance-probe.mjs | 8 | 8 | 0 |
| test-skill-router.mjs | 11 | 11 | 0 |

`test-facet-cli-packaging.mjs` 3/3 红，原因是本机 `node_modules/esbuild` 缺席、`npm pack` 的 prepack
（`build-facet-cli.mjs`）无法运行——属本机 dev tree 不完整，不是本 change 改动面（未触打包脚本）。
