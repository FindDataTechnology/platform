---
name: facet-install
description: 装一个谦面（facet）市场功能集（pack）到当前 harness——技能、persona、MCP 引用落进 harness 的技能目录。当用户说装功能集/套件/pack、facet install、install a facet pack 时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.13.0"
---

# 装一个谦面功能集（facet-install）

一个 **pack** = 内联技能 + persona 角色 + registry MCP 引用。装它就把这些落进你当前 harness 的技能目录，之后的会话就能用。

## 第一站：先体检

```bash
facet doctor          # 只读：node / 已装 harness / provider / 两把键 / tide 台账
```

`--target` 省略时 install 会自动发现本机 harness；doctor 报的是同一份发现结果，先跑它能避免「装完才发现没落对目录」。

## 先找 id（不知道装哪个时）

```bash
facet list --line <line>      # 列市场目录（--line 按产品线过滤；省略看全部）
facet search <关键词>          # 按关键词搜
```

## 装

```bash
facet install <packRef> --target <harness>
```

- `<harness>` ∈ `claude-code|cursor|codex|qwen|opencode|gemini-cli|zcode|workbuddy|qoder|pi|openclaw|hermes|trae`
- `--target` 省略时自动发现本机已装 harness：命中一个就用它，多个列出来让你选（不猜），一个都没有时回落到 `claude-code`。
- `--json` 出结构化结果（`{ok, packId, version, target, written[], skippedKinds[], mcp[], coreMcp, harnessCompat, mitigations}`）。
- 装完会自动把本地 `facet-core` stdio MCP 写进支持的目标（`claude-code|cursor|gemini-cli|qwen|codex`；`--no-core` 跳过）；不需要 wgk- 调用键。目标是豆包等无本地 MCP 配置入口的 harness 时，`coreMcp.supported=false`，packs 技能走 Bash 降级 `facet core call`。

## 装之前：这个 pack 支不支持我的 harness

矩阵与兼容声明先看，别装完才发现落错地方：

```bash
facet harness matrix --target <harness>   # 该 harness 的配置文件/键写入/MCP/坑/自检
facet doctor --target <harness>           # 按该 target 真读本机：配置、sk- 键、MCP、审批门
```

pack manifest 可声明 `harnessCompat`：

```json
{"harnessCompat": {"supported": ["claude-code", "qwen"], "unsupported": ["cursor"]}}
```

- target 在 `unsupported` → **拒绝安装**，并打印兼容目标列表（不写任何字节）；
- 不在 `supported` 且 `unsupported` 为空 → 警告但允许（声明是可选承诺，不是白名单）；
- 声明缺省 = 全支持，旧 pack 不受影响；未知 target / 同一 target 两边都写 → 清单不合法，拒绝。

## 装完：两个坑会自动处理一半

- **qwen**：`install` 会把 `tools.approvalMode=auto` 写进 `~/.qwen/settings.json`（缺省才写，你显式设的值优先），并提示 `qwen mcp approve <server-name>`——审批门在 qwen 自己的存储里，文件侧改不了，这条命令仍要你执行，否则 MCP 工具静默不可见。
- **codex / gemini-cli**：`facet key provision --target <t>` 会写 `model_provider="facet"`（不回退内置 openai provider）与 `security.auth.selectedType=gemini-api-key`（不弹登录）。
- **opencode + Windows**：`opencode run` 可能崩，改用 `opencode serve --port 4096`。

## 装完能做什么

- 技能进 harness 的技能列表、persona 进角色选择器；
- 本地 `facet-core` MCP 自动接入（支持的目标）：不打开看板也能用 `facet_core_*`；新会话先跑 `facet_core_status` / `facet core status` 自检，缺失时用 `facet core install --target <harness>` 补写，或无 MCP 时 `facet core call <tool> --args '<json>'`；
- `facet packs` 看本机装了哪些（离线，读台账）；
- `facet update` 升级、`facet uninstall` 卸载（只撤台账记过的字节，MCP 配置不动）。

## 纪律

- 装是**版本快照**，不产生订阅、不推更新。
- 不在协作分支上盲装后 commit；装只落 harness 技能目录，不进代码仓。
- 要 MCP 真连接，还需 `facet connect`（见 facet-connect）。

## Input

- **参数缺省**：`<packRef>` 必给；`--target` 未提供时自动发现本机 harness（命中一个就用，多个列出让用户选，一个都没有回落 `claude-code`）。
- **歧义**：用户说「装那个数据套件」没给 packRef——先 `facet list` / `facet search` 列候选让用户点名，多个候选不猜；装哪一版以市场 manifest 为准。

## Handle states

- **If doctor 报两把键没配好**：先 `facet provider` / `facet key provision` 备模型凭证、`facet connect` 铸工具面键，再装。
- **If target 在 manifest `unsupported`**：拒绝安装且不写任何字节——把兼容目标列表报给用户，不硬绕。
- **If 装完 MCP 工具静默不可见（qwen）**：审批门在 qwen 自己的存储——执行 `qwen mcp approve <server-name>`，文件侧改不了。
- **If 装完 registry MCP 仍连不上**：铸键与写配置是两步——`facet connect` 铸键、`--write-mcp` 写配置，缺哪步补哪步；本地 `facet-core` 不需要键，只查 `coreMcp` / 跑 `facet core status`，未写则 `facet core install --target <harness>`。

## Output

- **完成后报告**：`facet install --json` 结构化结果要点（packId / version / target / written[] / skippedKinds[] / mcp[] / coreMcp），并给 `facet packs` 与 `facet core status` 核对命令。
- **失败时**：报拒绝或落位失败原因，给 `facet harness matrix` / `facet doctor --target` 的下一条命令。

## Entry types

- **Vague / 模糊进入**：用户说「给我装个 facet 包」没点名——`facet list --line` / `facet search` 列候选，等用户点名再装。
- **Explicit / 明确点名**：用户说了 packRef 或「facet install <packRef>」——先 matrix / doctor 验兼容再执行。

## 必要集与按需发现（装完 FACET 本体之后）

装完 FACET 本体不是「就都能用了」，也不是「一次把所有 pack 都装上」。默认只装两个：

- `facet-guide`（本包）：安装、连通、排错的自解释入口。
- **团队主理人**（官方种子 pack，市场 id `r6jfwR2ZXcgSLPoYqDhuKg`，`agent`）：之后装什么、建什么、怎么用 Tide，由它和你（用户）对话决定。

其余 pack **一个都不预装**。用户要做新领域的事时，按「发现 → 只装那一个」走：

1. `facet search <关键词>` 看货架（返回 id、版本、类别、`Install:` 命令）。
2. `facet pack deps <packRef>` 先看这个包要什么：`pure-skills` 装完即用；`needs-local-base` 要本地平台栈（PG + 平台服务）；`remote-only` 只要 `wgk-` 调用键或进组；`verify-unknown` 如实标「待确认」，不许当能直接用。
3. `facet install <packRef> --target <harness>` 只装这一个。

**共享基座（知识库、永忆）不随 FACET 一律装**：第一个真正需要它的 pack 出现时，按 `pack deps` 的 `resolvedKind` 把基座起来，而不是先给所有人压一套存储。存储很重，不白给。

### `pack deps` 的输入形态（重要）

- CLI ≥ 0.5.11：`<packRef>` 先按**本地目录**（`manifest.json` / `pack.json`）或 manifest JSON 文件解析，结果标 `source=local`；只有本地不存在才请求市场，市场 5xx 明确报「市场暂时不可用」而不是「智能体未找到」。
- CLI 0.5.10 及更早：`<packRef>` 只吃**市场 id/URL**，指本地目录会报「智能体未找到」。本地做包的人先升级：`npx --registry=https://registry.npmjs.org @finddatatechnology/facet@latest pack deps ./我的包`。
