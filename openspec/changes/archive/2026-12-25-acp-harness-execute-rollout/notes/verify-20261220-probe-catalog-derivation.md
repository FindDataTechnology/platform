# 实施岗records · 2026-12-20 · 握手探针撤掉第二落位表

change: `acp-harness-execute-rollout` · 波次 `backlog-1797752156829-kgya7v` · 分支 `drive/acp-harness-ex`
基线 `5b77988495d59d3a25d869d831b6ca3174444b81` · 本机工作树 `/Users/chengsishi/finddata/paas-tide`

## verdict

实施岗本轮交付 1 个真实代码改动（4.1 的 evidence 生产者去第二真源），测试红绿对照齐；**5.3 仍 BLOCKED(needs-environment)**，CI 与归档本机不可验，故保持未勾。本轮不提交（Tide 侧收编）。

## ① 发现的真缺陷（不是流程叙述）

`scripts/probe-acp-handshake.mjs`（4.1 的握手 evidence 生产者）自带手写 `ENTRIES` 表：

```
["gemini-cli", "gemini", ["--acp"]] … ["qwen", "qwen", ["--acp"]] … ["opencode", "opencode", ["acp"]]
```

而 catalog 的同一事实在 `execute.names[0]` + `execute.acpArgs`（runner 侧 spawn 读同一对字段，
`validateHarnessCatalog()` 也拿这一对拒绝「通用 CLI 忘子命令」）。两表各自演化，实测漂移 2 条：

```
$ node /tmp/drift-of-old-probe.mjs        # 把 HEAD 版 ENTRIES 回放进新 acpProbeDrift()
old table rows: 10
 - 'openclaw' is probed but declares no execute.adapter=acp record
 - 'doubao' declares an ACP execute facet but is never probed
```

后果不是「少一行日志」：`doubao`（已 `execute=full`，argv `acp serve -y`）长期不在探针覆盖面内，
而 `openclaw` 被探的是一条 catalog 明确拒绝登记的通道（gateway bridge 丢 `session/new` 的
`mcpServers`）——探针绿了也不能代表 runner 能起。这正是 criterion-must-fire-on-real-data 要的
「真实数据上会红」的负例，本轮以真实 catalog 回放取证。

## ② 改动（白名单内，2 个文件）

| 文件 | 改动 |
|---|---|
| `scripts/probe-acp-handshake.mjs` | 手写 `ENTRIES` 删除；新增导出纯函数 `resolveAcpProbeEntries(catalog, bridges)`（catalog → 每 ACP 记录一条，`names[0]`+`acpArgs`）与 `acpProbeDrift(catalog, entries, bridges)`（不一致即具名报错）；`PROBE_BRIDGES` 只留三条必须解释的例外（claude-code 取 allowlist 二进制、codex/pi 走 npm 包名）；未注册候选走 `--candidate id=cmd[:arg...]` 命令行临时输入；加 main 守卫使文件可被测试 import。 |
| `scripts/test-harness-adapter.mjs` | 新增 4 条用例：全 ACP 记录覆盖（`doubao` 在、`openclaw`/`zcode` 不在）、argv 逐家与 catalog 对拍、漂移红例（手写表被点名）、npx 桥接必须落在 catalog 适配器名上。 |

`openspec/changes/acp-harness-execute-rollout/tasks.md` 4.1 下补 2026-12-20 证据行（不新增勾选）。

## ③ 真跑（单文件，未跑全量）

```
$ node --test scripts/test-harness-adapter.mjs
ℹ tests 27  ℹ pass 27  ℹ fail 0   (基线 23/23 → 27/27，新增 4 条全绿)

$ node --test scripts/test-unit-shard-coverage.mjs
ℹ tests 8   ℹ pass 8   ℹ fail 0   (未新增测试文件，车道判定不变)

$ node --test lib/harness-catalog.test.js
ℹ tests 15  ℹ pass 15  ℹ fail 0

$ node --test scripts/test-harness-hosted-here.mjs
ℹ tests 18  ℹ pass 18  ℹ fail 0

$ node --test scripts/test-harness-materialize.mjs
ℹ tests 19  ℹ pass 19  ℹ fail 0

$ node scripts/test-harness-verification-pin.mjs
ℹ tests 2   ℹ pass 2   ℹ fail 0

$ openspec validate acp-harness-execute-rollout --strict
Change 'acp-harness-execute-rollout' is valid   (rc=0)

$ node scripts/probe-acp-handshake.mjs nope
no entry for 'nope' (known: claude-code, codex, gemini-cli, qwen, opencode, qoder, pi, hermes, kimi, doubao; …)  (rc=2)

$ node scripts/probe-acp-handshake.mjs --candidate foo=/bin/echo:hi
{"id":"foo","ok":false,…,"error":"timeout initialize"}   (candidate 路径可走，不进漂移判定)
```

派生结果（catalog 为准，10 条）：

```
claude-code  claude-code-acp  []                    allowlist-binary
codex        npx              ["-y","@agentclientprotocol/codex-acp"]  npx
gemini-cli   gemini           ["--acp"]             catalog
qwen         qwen             ["--acp"]             catalog
opencode     opencode         ["acp"]               catalog
qoder        qoder            ["--acp"]             catalog
pi           npx              ["-y","pi-acp"]       npx
hermes       hermes           ["acp"]               catalog
kimi         kimi             ["acp"]               catalog
doubao       doubao           ["acp","serve","-y"]  catalog
drift: []
```

## ④ 未做 / BLOCKED（如实）

- **5.3 BLOCKED(needs-environment)**：①CI 绿需该 tip 在 GitHub CI 真跑（本机 8GB 禁全量）；
  ②`openspec archive` 等主理人合并后执行。`validate --strict` 本机已过（输出见 ③），但归档不越权。
- **4.1 的真 turn 未复跑**：需各家二进制 + 模型凭据（`FACET_MODEL_KEY`/萬星池），本机只做了
  argv 派生的静态对拍，真 turn 归 `verify-harness-matrix.mjs --run`（5.1/5.2 环境门）。
- **未碰白名单外文件**：`lib/harness-catalog.json` 与 `lib/harness-catalog.js` 在工作树里带着
  并行会话在途的 `acpArgs` 规则改动（`git diff --stat lib/harness-catalog.js` = +33 行，
  HEAD 版无该规则、数据与规则自洽），不认领、不暂存、不回退。
