# 底座内核面 vs 壹座适配面 · 边界标注（P1）

> 对应 change `facet-substrate-kernel`，spec 为 `openspec/specs/substrate-kernel`。
> 本文只做**归属标注与依赖方向核对**，不搬代码、不改行为（P1 纪律：壹座行为零变化）。
> 目的：把「FACET 是底座」从口径推进到「哪些文件属于内核面、哪些属于宿主适配面」的可核对清单，
> 让 P2 的第三方宿主链有明确落点。

## 0. 分类原则

- **内核面**：harness 无关的契约与可移植实现。放进内核面必须能在没有任何宿主时被描述与加载。
- **宿主适配面**：把一个具体宿主（dsh / Claude Code / ACP）的私有概念映射到内核契约。
  私有概念（进程模型、会话 id 语义、home 布局、preset 停放）只允许出现在这里。
- **判据**：一段代码若要求调用方具备某宿主的私有概念，它属于宿主适配面，不属于内核面。

## 1. 四路由 × 代码落点（现状）

```
内核面（harness 无关）                          宿主适配面（壹座/第三方）
+--------------------------------------+   +-------------------------------------+
| harness 契约: agent-runner/harness/   |   | dsh:  dsh-bridge.js / dsh-profile.js |
|   adapter.js (契约 + capabilities)    |   |       agent-runner/harness/dsh.js    |
|   registry.js (选/注册)               |   | ACP:  agent-runner/harness/acp*.js   |
+--------------------------------------+   +-------------------------------------+
| 能力路由: facet/cli/facet.js           |   | 各编辑器 target 的原生配置写法         |
|   (install/connect, 已支持 Claude Code |   |   (Claude Code/Cursor/ZCode/Codex/   |
|    /Cursor/ZCode/Codex/Gemini/WorkBuddy)|   |    Gemini/WorkBuddy 原生 MCP config)  |
+--------------------------------------+   +-------------------------------------+
| 记忆路由: @finddatatechnology/        |   | dsh 侧注入形态 / 各 harness 导入适配   |
|   yongyi-client + server/memory-refs  |   |   (需 P2 实证中立性)                  |
|   lib/pack-memory.js (声明 schema)     |   |                                      |
+--------------------------------------+   +-------------------------------------+
| 经济路由: sub2api/词元 接口 +          |   | dsh-profile 的 llm-pi-ai provider     |
|   dsh-profile.js 的 provider 声明生成  |   |   物化 (dsh 专用)                     |
+--------------------------------------+   +-------------------------------------+
```

## 2. 逐路由标注

### 2.1 harness 路由

| 文件 | 归属 | 理由 |
|---|---|---|
| `agent-runner/harness/adapter.js` | **内核面** | 已是 agent 级、harness 无关契约；capabilities 缺省即未知（开放降级） |
| `agent-runner/harness/registry.js` | **内核面** | 选/注册适配器，无宿主私有概念 |
| `agent-runner/harness/dsh.js` | 宿主适配面 | dsh 专用运行时驱动 |
| `agent-runner/harness/acp.js` / `acp-config-dir.js` | 宿主适配面 | ACP 专用 |
| `dsh-bridge.js` / `dsh-profile.js`（壹座 local 侧） | 宿主适配面 | dsh 进程/会话/home 物化，**不得进内核面** |

**结论**：harness 契约已经是内核面的雏形（adapter.js 头部注释明确「density/preset/RPC 不得进接口」）。
P1 只需把它正名为内核面归属，P2 补「本地侧也消费同一契约」。

### 2.2 能力路由（pack）

| 文件 | 归属 | 理由 |
|---|---|---|
| `facet/cli/facet.js` | **内核面** | 版本快照安装 + connect，marketplace 匿名读，已支持第三方编辑器 |
| 各编辑器 target 的原生 MCP config 写法 | 宿主适配面 | 每宿主形态各异 |

**结论**：能力路由最成熟，且 `facet.js` 已经**在第三方宿主上装 pack**（Claude Code 等）。
P2 的第三方宿主链有现成起点，验收重点是「装完能跑回合 + 记忆 + 经济路由」。

### 2.3 记忆路由

| 文件 | 归属 | 理由 |
|---|---|---|
| `@finddatatechnology/yongyi-client`（外部包） | **内核面** | 用户根记忆客户端，记忆跟人走 |
| `server/memory-refs.js` | **内核面** | paas 侧唯一出站写口，degrade-open |
| `lib/pack-memory.js` | **内核面** | pack 只带记忆声明 schema，不带内容 |
| dsh 侧记忆注入形态 / 各 harness 导入适配 | 宿主适配面 | 需 P2 证中立性 |

**结论**：记忆的「声明 schema + 用户根客户端」是内核面；**注入/导入的每 harness 适配**是宿主侧。
格式是否真中立未证，P2 task 3.1 必须先做 Claude Code ↔ dsh 双向读写实证。

### 2.4 经济路由

| 文件 | 归属 | 理由 |
|---|---|---|
| sub2api / 词元 的 provider 接口 | 内核面（接口） | 选择模型×订阅供给，可插自有 provider |
| `dsh-profile.js` 的 `llm-pi-ai` provider 物化 | 宿主适配面 | dsh 专用写入器 |
| 词元托管供给实现 | 收费服务 | 不是内核必需，自托管可绕开 |

**结论**：经济路由接口应内核面化（provider 可插），词元是托管默认供给。

## 3. 必须留在宿主侧的 dsh 私有概念（负例清单）

以下概念一旦出现在内核面，即违反 spec「内核接口与宿主无关」/「宿主消费内核」：

- dsh 进程模型与 32 端口/agent 的 runner 布局；
- dsh 会话 id 命名空间、`DSH_HOME` / profile 目录物化；
- dsh preset 停放（per-session preset parking）、cordis patch 叠加；
- `llm-pi-ai` 这种 dsh 专用 provider 写法；
- dsh 的 live-control JSON-RPC（user questions / plugin supply bridge）。

这些是 `harness/dsh.js` + `dsh-bridge.js` + `dsh-profile.js` 的内部，不是内核契约。

## 4. 依赖方向核对表（task 2.4）

依赖 SHALL 为「宿主依赖内核」，内核不反向依赖任一宿主。

| 依赖边 | 方向 | 当前是否成立 | 依据 |
|---|---|---|---|
| 壹座 → harness 契约（adapter.js） | 宿主→内核 | 是（agent-runner 侧） | 内核契约无 dsh 概念 |
| 壹座 local → harness 契约 | 宿主→内核 | **部分**：local 仍直连 dsh-bridge/dsh-profile | P2 补显式消费 |
| 万星 serving → harness 契约 | 宿主→内核 | 是 | `harness-adapter` spec + registry |
| 第三方 harness → 能力路由（facet.js） | 宿主→内核 | 是 | facet.js 已装进 Claude Code 等 |
| 内核 → 任一宿主 | 内核→宿主 | 否（不得存在） | 负例清单守护 |
| 内核本地回合 → 词元在线 | 内核→收费服务 | **否（达标）**：自托管可绕词元 | open-core 分界 |

**待补**：壹座 local 侧仍绕过契约直连 dsh 内部（第 2 行「部分」）。这是 P2 及后续要显式化的点，
不在 P1 强行改，避免改变行为。

## 5. 与 P2 的衔接

- 第三方宿主首证 = Claude Code：`facet/cli/facet.js` 已支持其 target，P2 补「装完跑回合 + 记忆 + 经济路由」的验收链。
- 记忆中立性先证（task 3.1）再进 P2 其余任务。
- 依赖方向第 2 行「壹座 local 直连 dsh」作为已知偏差登记，不阻塞 P1 出口。
