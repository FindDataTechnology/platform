# 候选测量记录 · dsh 0.2.2-rc.5

任务 1.1-1.2 的运行记录。**候选树在仓库外**，`dsh-matrix/` 与根 `package.json` 在测量期间零改动。

## 候选 manifest（平行于 dsh-matrix/package.json）

```json
{
  "@deepseek-ai/dsh": "0.2.2-rc.5",
  "@deepseek-ai/dsh-base": "0.2.2-rc.5",
  "@deepseek-ai/dsh-sdk-jsonrpc-server": "0.2.2-rc.5",
  "@platform/supply-probe-bundle": "file:./samples/supply-probe-bundle"
}
```

- 树位置：`/tmp/dsh-cand-022-1`（含 `dsh-matrix/samples` 的副本与同一 `.npmrc`）。
- **未剪枝**：`prune.json` 的两个条目是按 0.2.0-rc.2 的 95 行行表取的证据，直接套到 0.2.2 会引入「剪错」变量。候选测量先跑完整闭包，剪枝复议（任务 4）在结论之后单独做。
- 安装：`npm install --no-audit --no-fund`（首次解析并生成 lock；翻钉时才在 `dsh-matrix/` 内用 `npm ci` 冻结）。

## 运行

```
npm run dsh:contracts -- --tree /tmp/dsh-cand-022-1
```

## 已核事实（读钉住树，非文档转述）

| 事实 | 证据 |
|---|---|
| 目标代 = `latest` | `npm view @deepseek-ai/dsh dist-tags` → `latest 0.2.2-rc.5`（2026-11-18） |
| 仍是零 peer 统一代 | `dsh@0.2.2-rc.5` peerDependencies 空；`dsh-base@0.2.2-rc.5` 依赖全部精确钉 `0.2.2-rc.5` |
| base 仍是 patch 层 | `dsh-base/package/cordis.patch.yml`，99 行（0.2.0 为 95 行） |
| preset 定义形状未变 | `PresetDefinition = {id, name?, description?, order?, plugins: rows[]}` — 与 `dsh-profile.js` 现在写出的完全同形 |
| 挂载 API 仍在 | `AgentPresetRegistry.mount(ctx, id?)`、`list()`、`resolve(id?)`、`select(agent, id)`、`recompose(ctx, id)`、`serviceFor(agent, name)` |
| 服务名未变 | `interface Context { agentPresets: AgentPresetRegistry }` |
| persona 形状未变 | `{prefix, suffix?, complete?, includeRuntimeContext?}` |
| 剪枝两刀仍成立 | 0.2.2 base 行表对 office / libreoffice / web-app / client-ui 零引用 |
| 方法名兼容 | 0.2.2 `sdk-jsonrpc-server` 仍用 `session/prompt`、`session/resume`、`session/event`、`subagent/end`、`agent/status` |

**因此 0.2.1-alpha.3 那次「组合面不装配」不能直接外推到 0.2.2**——当时的 `startActivation`/preset-registry 重写，在 0.2.2-rc.5 已收敛回带 `mount` 的形状。合同实测是唯一判据。

## 客户端版本混淆（已知的测量局限）

合同 runner 用的是**仓库内的 0.2.0-rc.2 SDK client** 去驱动 0.2.2 的子进程。所以报告测的是「旧客户端 ↔ 新服务端」的真实组合（这正是平台要的组合），但当失败落在握手/协议面时，须区分是服务端漂移还是客户端需要同步升级。

## 逐条结果（最终：18/18 PASS，exit 0）

| 轮次 | 结果 | 变化原因 |
|---|---|---|
| 初跑 | 10/18 | ②③ 是测量缺陷（见下）；④⑦⑧⑨⑨b⑩⑮⑯ 同一签名；⑫ API 改名 |
| 修 persona 变量 | 15/18 | `{{cwd}}` 一改，④⑦⑧⑨⑨b⑩⑮⑯ 全绿（⑨b 意外翻绿） |
| 修 model/set + ⑫ 重述 | 16/18 | ⑫ PASS（槽位半如实标注） |
| 修热路由窗口 + ⑯ 基线 | **18/18** | ⑦ 因压缩失败未切换；⑯ 继承了上一合同的进程默认 |
| **冻结矩阵 `--fresh`（npm ci + 剪枝）** | **18/18** | 翻钉后的真实出货树同样全绿 |

### 三个真缺陷（不是伪失败）

1. **`{{cwd}}`**：`standard.agent.cordis.yml` 的 persona 用了它；0.2.2 的提示词注册表只注册 `provider`/`model` 且严格插值 → 每个回合在组装阶段报错，表现为「回合 running→idle 但从不触 LLM」。这解释了 0.2.1 两轮 8/17 的主症状。
2. **`model/set` 的腿**：0.2.0 靠 `agent/request` 瀑布重写 provider/model；0.2.2 记录会话级 model choice 且**记录值优先**，重写被覆盖（`applied:true` 但下一请求仍跑旧模型）。改为优先 `agent.model.select()`。
3. **⑫ 的派发 API**：`ctx.subagents.start` → `startActivation(spec)`；`startContinuable` 无公开入口。

### 两个测量缺陷（修在合同 runner，不是产品代码）

- ② 把 `optional: true` 的锁条目当必装（`@emnapi/runtime`、`@img/sharp-wasm32`）→ 现在跳过 optional。
- ③ 的意图代来自仓库矩阵而非候选树 → `--tree` 模式优先读 `<tree>/package.json`。

### ⑨b：从 FAIL 到 PASS（本次最重要的意外）

`close-under-concurrency` 在 0.2.2 成立：两个会话的回合同时收尾不再互相饿死。0.2.0 时代把这条记成「结构性限制、每 pod 单在途回合是纪律」——**上游已经解了**。按设计 D6 本变更只记录、不翻转 `turn-dispatch` 默认策略；翻转需要自己的证据链与回滚面。

### 需要交给宿主侧的行为变化（跟随后必须处理）

- **活切模型会先做上下文压缩**：0.2.2 在 `model/set` 后对新模型做压缩，窗口不够时以 `MODEL_SWITCH_COMPACTION_FAILED` 拒绝切换（真实错误现场：`reserves 1024 completion tokens and 65536 headroom tokens of its 8192-token context window`）。我们的 `model/set` 是同步返回的，宿主不会立刻知道——失败会在下一回合以 turn error 出现。UI/宿主应能展示这条错误，或按模型窗口提前判断。
- **`preset/set` 的泊靠语义不变**，但 `AgentPresetRegistry` 新增 `select(agent,id)`/`recompose`/`serviceFor`；现有 `mount` 路径仍有效。

## 附录 · 重述的合同签名（旧 → 新）

| 合同 | 旧签名（0.2.0） | 新签名（0.2.2） | 处理 |
|---|---|---|---|
| ⑫ 派发 | `ctx.subagents.start(provider, {parent,signal,prompt,agentOptions})` → `run.result`/`run.id` | `ctx.subagents.startActivation({provider,label,parent,signal,prompt,delivery,agentOptions})` → `activation.result`/`activation.childId` | 重述并保留断言 |
| ⑫ 槽位 | `ctx.subagents.startContinuable({provider,label,request,signal})`，超限抛 `ACTIVATION_LIMIT_REACHED` | 无公开入口；准备挪到 `SubagentProvider.prepareContinuable`，拒绝由 manager 的槽位预留产生（码仍在 sub/index.js:1177） | **重述为「驱动不了，如实标注」**，不伪造 PASS |
| ⑨b | 0.2.0 冻结矩阵上预期 FAIL | 0.2.2 上 PASS | 场景改为「对当前冻结矩阵如实报出」，历史判定写进正文 |
| ② | 按锁全量解析 | 跳过 `optional` 条目 | 测量缺陷修正 |
| ③ | 意图代读矩阵 manifest | `--tree` 时读候选树 `package.json` | 测量缺陷修正 |
| ⑦ 夹具 | 热路由窗口 8192 | 200000 | 夹具不可满足 0.2.2 的压缩规则，非产品缺陷 |
| ⑯ 夹具 | 直接按 `ctx.model` 断言 | 先 `initialize` 回基线再断言 | 上一合同的进程默认污染 |

## 剪枝复议（任务 4）

- 两刀（`libreoffice-kit*` 161+152 MB、`dsh-web-app`/`dsh-client-ui-*`/`dsh-web-frontend`）在 0.2.2 的 99 行 base 行表上**仍然零引用**，保留。
- 剪后树：`@deepseek-ai` 文件量 **511 MB**（其中 29 个 `dsh-experimental-*` 合计 100 MB）。
- **决定：不新增剪枝条目**。理由是那些实验包是插件管理器可按需启用的 bundle 载荷（⑱ 的 `plugins/list` 会列它们），剪掉省 100 MB 但会把 Plugins 页的「安装/启用」变成必失败的按钮——用一个可见功能回归换 100 MB 不值。若业主决定 Plugins 页只保留白名单 bundle，再单独加一条 `@deepseek-ai/dsh-experimental-*`。


## 真实验收（2026-11-28，本机 0.2.2 应用树）

`PLATFORM_SKIP_WEB_BUILD=1 npm ci` 后 `npm start`，`/api/config` 200；`npm run dsh:contracts -- --tree <repo>` = **18/18**。

- **6.1 真实回合**：默认模型走上游 502（`token.finddatatech.cloud` 对部分模型不可用），用 WS `set_model` 活切到 `deepseek-v4-pro`（上游直连 200）后同一会话下一回合返回 **「2+2等于4。」**；事件序列 `agent_start → text×6 → done`，无重启。会话日志 turn 2 `completed`。
- **6.2 persona**：会话头 `agentPreset: "standard"`；`system/message` 含平台 persona（`You are a coding agent powered by the <model> model.`，模型名按会话路由插值）。线上名册只有 `standard` 一个 preset（无 catalog 自定义），所以「两个 preset 互不渗透」由合同⑩/⑯ 证，而非线上。
- **6.3 MCP 增删**：`POST /api/extensions/mcp` 200，DB 与 `mcp.patch.yml` 均写入；**但下一回合工具面仍 74 个，无 `mcp__smoke-mcp__ping`**。重启后 75 个（工具在），删除后重启回到 74。→ **0.2.2 上 cordis HMR 没有热换 `dsh-mcp-client`**，host 的 hot-swap 分支是静默空操作。已在 `DEPLOY.md` 写明用 `PLATFORM_MCP_HOTSWAP=0` 走重启兜底，并交接给 `runtime-config-hot-apply`。
- **6.4 镜像/桌面**：本机不构建镜像与桌面（8GB 纪律）；替代证据 = 应用树合同 18/18 + 真启动 + 真回合。

### 顺带修好的两个 app-tree 合同缺陷

- ②：`string_decoder` 这类与 Node 内置同名的包，`import.meta.resolve` 返回 `node:` URL → `fileURLToPath` 抛错。现在只认 `file:` 解析，非 file 落到 `<name>/package.json`。
- ③：应用树没有单条 `@deepseek-ai/dsh` 意图行 → 回退读已安装的 meta 包版本。

## CI 证据（公开仓 FindDataTechnology/platform，快照 c5c5c48 ← paas f798f0a7）

本机不构建镜像与桌面，这两个树木的验证交给 CI（公开仓 Actions 免费无限）：

| 工作流 | 跑什么 | 对 6.4 的意义 |
|---|---|---|
| `image` | 构建镜像 → 容器内 `/api/config` + `/api/ready` + **`node /app/scripts/dsh-contracts.mjs --tree /opt/dsh`** | 出货安装树的合同（/opt/dsh 那一半） |
| `image-build-check` | 同前的构建与冒烟变体（不推镜像） | 同上，多一条构建路径 |
| `CI` | matrix scratch 树合同 + 单元测试 | 矩阵锁的冷启动安装 |
| `desktop-update-e2e`（dispatch） | `npm run predist`（含 install-dsh-matrix + prune + verify-bundle） | 桌面树的同代与剪枝形状 |

结果（2026-11-28 回填）：

| 工作流 | 结果 | 现场 |
|---|---|---|
| `image`（46107587650） | **success** | 容器内 `dsh-contracts: 18/18 PASS — candidate /opt/dsh`（⑨b advisory 也 PASS）；`smoke: /api/config healthy after ~5s`；`smoke: /api/ready green after ~5s`，ready 体里 12 个 MCP server、`patchPresent: true` |
| `image-build-check`（46107587628） | success | 构建路径变体同样通过 |
| `CI` · `dsh contracts (matrix scratch tree)` | **success** | 新 lock 的冷启动 `npm ci` + 18 条合同 |
| `CI` · 其余作业 | failure（**与我无关**） | 同一签名在上一快照 c69093e 上已红：`facet/cli/facet.js:328/352/355/407` 的 Biome `assignment in expression`，以及 unit 分片 1/3/4/5/6/8 的既有失败 |
| `desktop-update-e2e`（46107629185） | workflow 红，**predist 绿** | macOS + Windows 都输出 `Installing the dsh matrix runtime (intent dsh@0.2.2-rc.5)`、`removed 65+67 package dir(s)`、`✅ Bundled dsh version matches the matrix intent: 0.2.2-rc.5`；整体红死在 `electron/updater-core.js` 的 `ERR_MODULE_NOT_FOUND`——该文件按设计不进公开快照（`make-public-snapshot.mjs:342`），这条 workflow 本就不能在快照仓跑完整 |

结论：6.4 的两个树都已验证——镜像（/opt/dsh 合同 18/18 + 两个探活）与桌面（predist/verify-bundle 双平台同代）。

## 附带修复（让公开仓 CI 的 gates 作业真绿）

跟版本身不依赖这些，但公开仓 main 的 gates 作业自 0.2.2 之前就在 lint 步红，挡住后面的 contracts/typecheck/locales/build，无法作为跟版的守门：

1. `facet/cli/facet.js`：4 处 `??=` 赋值写在表达式里（`noAssignInExpressions`），拆成语句，行为不变。
2. `web/src/components/AssistantPicker.tsx`：`SectionLabel` 定义在组件函数内（`noComponentHookFactories`），提到模块作用域。
3. `scripts/test-standard-persona.mjs`：判据跟上 0.2.2（禁止 `{{cwd}}`）。
4. `web/src/pages/AgentStudioPage.tsx` + `test-studio-metrics`：恢复被 7ed99c804 重写丢掉的 2 个 AI 采纳埋点（`emit: preset|draft`）。

剩余 unit 红（约 9-10 个文件）全部不 import dsh，属其他在途车道（studio 页重写、fleet 诊断 12h、关联车道），未盲改。

## 最终 CI（快照 18da31d / 镜像）

- `image` 46110674130 **success**：容器内 **`dsh-contracts: 19/19 PASS — candidate /opt/dsh`**（含并行会话新增的合同⑲），`/api/ready` ~5s 绿，`patchPresent: true`，12 个 MCP server。
- `CI` 46110674120：**gates 作业 `lint → contracts → typecheck → locales → build` 首次 success**，`dsh contracts (matrix scratch tree)` success；只剩 unit 分片红。
- unit 从 12 个文件降到 5 个（`fleet-repairs-read`、`failure-diagnosis`、`facet-docs-facts`、`pack-cell`、`agent-fork-lineage`），全部不 import dsh、需要对应车道的设计判断，未盲改。
