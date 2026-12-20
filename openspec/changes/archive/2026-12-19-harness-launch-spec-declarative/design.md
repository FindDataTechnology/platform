# Design: harness-launch-spec-declarative

## 背景（2026-12-19 基线实测）

`server/acp-local-harnesses.js`（111 行）声称「从 catalog 派生」，实际还挂着 4 处按家写死的东西：

| 位置 | 现状 | 问题 |
|---|---|---|
| `INSTALL_PATHS` | `{ doubao: "~/.local/share/doubao-native/node_modules/.bin/doubao" }` | 不在 PATH 的入口写死在代码 |
| `DOUBAO_MODEL_ALIASES` | `deepseek-v4.1-flash` / `deepseek-flash` / `person-deepseek-…` → `DeepSeek V4.1 Flash` | 模型别名表写死 |
| `CATALOG_ALIASES` | `claude` / `acp` → `claude-code` | 别名表写死（`claude-code.aliases` 基线只有 `acp-claude-code`，缺 `claude`、`acp`） |
| `row.id === "doubao"` | `-C cwd` / `-y`(bypass) / `--model` / `--effort`（默认 `DeepSeek V4.1 Flash` / `max`） | argv 模板写死 |
| `row.id === "codex"` | `-c model=<JSON>`（仅当传了 model） | argv 模板写死 |

Orca 的对应物是每家的 `AcpLaunchSpec`（`src/main/acp/launch/acp-launch-registry.ts` 注册 22 家）：
声明 `command` / `args(opts)` / `env` / `dialect` / 账号 / 模型发现 / 权限映射等；共享同一条 ACP transport，差异只写声明。本 change 只借「**声明层**」这一半，把 Tide 本地 ACP 的启动规格收进 catalog 同一行记录里；Orca 的 dialect 大类型、账号绑定、模型发现、pty 兜底不借。

## 决策

### D1 — 声明段放 `execute.launch`，不新开表

`lib/harness-catalog.json` 是单源（spec: harness-catalog "One canonical catalog"）。新增字段挂 `execute.launch`（只对 `adapter === "acp"` 记录生效），不新建独立文件/第二张表。

```jsonc
// doubao 行
"execute": {
  "adapter": "acp",
  "names": ["doubao"],
  "acpArgs": ["acp", "serve", "-y"],
  "launch": {
    "bins": ["~/.local/share/doubao-native/node_modules/.bin/doubao"],
    "modelAliases": {
      "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
      "deepseek-flash": "DeepSeek V4.1 Flash",
      "person-deepseek-v4-1-flash-261017": "DeepSeek V4.1 Flash"
    },
    "defaultModel": "DeepSeek V4.1 Flash",
    "defaultEffort": "max",
    "argTemplates": {
      "cwd": ["-C", "{cwd}"],
      "model": ["--model", "{model}"],
      "effort": ["--effort", "{effort}"]
    }
  }
}

// codex 行（无 defaultModel / defaultEffort：不传 model 就不加 -c）
"launch": {
  "argTemplates": { "model": ["-c", "model={modelJson}"] }
}
```

> 注：doubao 的 `acpArgs` 已含 `-y`，故**不声明** `permissionBypass` 模板（否则会重复追加 `-y`，破坏逐字节对拍）。`permissionBypass` 仍进封闭词表，供后续 harness 使用。

### D2 — 占位符与展开顺序（固定）

- 词表：`argTemplates` 只接受 `cwd` | `permissionBypass` | `model` | `effort`（未知键校验期报错）。
- 占位符：`{cwd}`、`{model}`、`{modelJson}`（`JSON.stringify(String(resolvedModel))`）、`{effort}`。
- 展开顺序固定：`acpArgs` → `cwd` → `permissionBypass` → `model` → `effort`。逐字节对齐旧 doubao 输出：`["acp","serve","-y","-C",cwd,"--model",m,"--effort",e]`。
- 语义值解析：
  - `resolvedModel = model ? (launch.modelAliases?.[model] ?? model) : launch.defaultModel`
  - `resolvedEffort = effort || launch.defaultEffort`
  - 模板命中条件：`cwd` 需 `cwd` 真值；`permissionBypass` 需 `permissionMode === "bypass"`；`model` 需 `resolvedModel` 非空；`effort` 需 `resolvedEffort` 非空。任一不满足 → 跳过该模板（旧行为：codex 不传 model 时 `args: []`）。
- 未声明 `launch` 的旧记录：`args = [...acpArgs]`，无任何追加，行为与改造前一致。

### D3 — 入口解析顺序

`resolveEntrypoint(row)`：先按序试 `launch.bins`（`~/` 展开为 `os.homedir()`，核心用 `existsSync`），再按序走 `execute.names` 的 PATH 探测；全空 → `null`（`availableLocalHarnesses()` 不列它，`localAcpSpawnSpec()` 返回 null，与旧一致）。

### D4 — 别名只来自 catalog `aliases`

`catalogRowFor(harness)`：`HARNESSES.find(h => h.id === harness || (h.aliases ?? []).includes(harness))`。`claude-code.aliases` 终态须含 `claude` 与 `acp`（基线 HEAD 只有 `["acp-claude-code"]`，缺少的 `claude` / `acp` 一并补上；`acp` 全 catalog 无冲突 —— 已实测 `validateHarnessCatalog` name 所有权检查）。

### D5 — `validateHarnessCatalog` 新校验（`lib/harness-catalog.js`）

- `launch` 必须是 plain object，且仅允许出现在 `execute.adapter === "acp"` 记录上；
- 封闭键：`bins` / `modelAliases` / `defaultModel` / `defaultEffort` / `argTemplates`，其余报错；
- `bins`：非空字符串数组，每项 `/^(\/|~\/)/`；`modelAliases`：plain object，值全为非空字符串；`defaultModel` / `defaultEffort`：非空字符串；
- `argTemplates`：对象，键 ∈ 词表；值为非空字符串数组；必需占位符：`cwd` 含 `{cwd}`、`model` 含 `{model}` 或 `{modelJson}`、`effort` 含 `{effort}`（不强制 `permissionBypass`）；
- 报错信息以 `'<id>'` 点名（与既有校验风格一致）。

### D6 — 基线快照（2026-12-19 实测，写死进单测）

| harness | 入参 | 期望 args |
|---|---|---|
| doubao | `{cwd:"/tmp/ws", model:"deepseek-flash", effort:null, permissionMode:"bypass"}` | `["acp","serve","-y","-C","/tmp/ws","--model","DeepSeek V4.1 Flash","--effort","max"]` |
| doubao | `{cwd:null, model:"custom-model-x", effort:"high", permissionMode:"read"}` | `["acp","serve","-y","--model","custom-model-x","--effort","high"]` |
| doubao | `{cwd:"/tmp/ws", model:"person-deepseek-v4-1-flash-261017", effort:"low"}` | `["acp","serve","-y","-C","/tmp/ws","--model","DeepSeek V4.1 Flash","--effort","low"]` |
| doubao | `{cwd:"/tmp/ws"}` | `["acp","serve","-y","-C","/tmp/ws","--model","DeepSeek V4.1 Flash","--effort","max"]` |
| codex | `{cwd:"/tmp/ws", model:"deepseek-v4.1-flash"}` | `["-c","model=\"deepseek-v4.1-flash\""]` |
| codex | `{cwd:"/tmp/ws", model:null}` | `[]` |

（`command` 按 D3 解析；env 恒为 `{...process.env, NO_COLOR:"1", ...acpEnv}` 不变。）

### D7 — 测试计划

- `test/harness-launch-spec.test.mjs`（新建）：
  - **按名分支闸**（ac-hls-1）：读 `server/acp-local-harnesses.js` 源码，断言不含 `row.id ===` / `harness === "…"` 字面量分支，也不含 `INSTALL_PATHS` / `DOUBAO_MODEL_ALIASES` / `CATALOG_ALIASES`（负例基线：改造前命中 ≥2）。
  - **快照对拍**（ac-hls-2）：上表 6 组（本机装了二进制时比对 args；二元目录在 CI 不可得时按 `spec === null ? skip`，与 `test/acp-model-alias.test.mjs` 同规）；坏声明坏例直接喂 `validateHarnessCatalog`（不依赖本机二进制）。
  - **合成声明零代码接入**（ac-hls-3）：把 fixture 行 push 进导出的 `HARNESSES`（用例结束 pop），`launch.bins` 指向临时 stub 文件；断言 `availableLocalHarnesses()` 含 `fixture-acp`、`localAcpSpawnSpec("fixture-acp", {cwd, model:"alias-x", permissionMode:"bypass", effort:"e"})` 按模板拼出 argv；再删掉 `modelAliases` 重调 → 模型值变为 raw / 删掉 `argTemplates.model` 重调 → `--model` flag 消失。
- `lib/harness-catalog.test.js`（追加）：坏 `launch` 各形态被拒；既有记录加 `launch` 后 `validateHarnessCatalog()` 仍全绿。
- `test/acp-model-alias.test.mjs`：不改断言，应保持全绿（别名行为由 catalog 声明承载）。

### D8 — 兼容与回滚

- 纯加法：旧记录无 `launch` 走原逻辑的退化路径；`localAcpSpawnSpec` / `availableLocalHarnesses` / `catalogRowFor` 签名与导出不变；4 个消费方零改动。
- 回滚 = revert 一个 change（catalog 两段声明 + 一个文件重写 + 测试）。
- 与在途 `acp-harness-execute-rollout` 的未提交改动（catalog acpArgs 校验等）正交：本 change 不改那些行，只加 `launch` 段与 `aliases` 补 `acp`。

## 非目标

- 不接新 harness、不推覆盖数（归后续 change，对账口径与证据门见蓝图 `us-facet-harness-coverage`）。
- 不改 `agent-runner/harness/acp.js` 的 ACP 协议通道与 `compose-acp.js` 物化。
- 不做通用 CLI headless 兜底、不做 pty。不改 tide 调度/台账。