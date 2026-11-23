# Design

## Context

生产上推理流量走萬星词元（`LLM_BASE_URL=http://127.0.0.1:32080` → `sub2api` Service，
80 天前就在跑），但代码、规格、CLAUDE.md 三处都以 `volces`（火山引擎）命名，
且 `dsh-profile.js` 的兜底默认值是 `https://ark.cn-beijing.volces.com/api/coding/v3`。

实测爆炸半径（`grep -rn "volces|Volces|VOLCES"`，排除 node_modules / 测试）：

| 位置 | 处数 | 性质 |
|---|---|---|
| `dsh-profile.js` | 6 | 含**死地址兜底**、`VOLCES_MODELS`、`effectiveVolcesRoute` |
| `llm-providers.js` | 5 | `RESERVED_IDS`、`getVolcesOverride` / `setVolcesOverride` |
| `server/routes/llm.js` | 3 | 暴露给前端的 `id: "volces"` |
| `server/llm-guard.js` | 2 | `providerId === "volces"` 分支 |
| `agent-runner/manager.js` | 2 | 同上 |
| `server/effort-gate.js`、`server/llm-lane.js`、`dsh-bridge.js`、`electron/main.js`、`server/trace.js`、`bootstrap/first-run.js` | 各 1-2 | 注释与文档串 |
| 前端 `ProviderCard.tsx` / `ModelsPage.tsx` | 0 | **已用 `provider.reserved` 布尔** |
| `CLAUDE.md` | 5 | 声称存在 `VOLCES_API_KEY`/`VOLCES_BASE_URL`（代码零命中） |

## Goals / Non-Goals

**Goals**
- 消除「缺 env 就把客户流量+平台 key 发往第三方」这一安全边界缺口。
- 让代码、规格、文档对 provider 的称呼与实况一致，使后来者读到的就是实际发生的。
- 改名不打断任何在线 cell。

**Non-Goals**
- 不改模型名单内容、计费口径、重试策略。
- 不改 `ciyuan-account` 逐用户覆盖链（那条本身正确，`dsh-profile.js:717-738`）。
- 不引入 per-user 自定义 URL/Key（那是后续 change 的事）。

## Decisions

### D1：删除死地址兜底，改为「未配置即不起路」

```js
// 之前
llmBaseUrl = process.env.LLM_BASE_URL || "https://ark.cn-beijing.volces.com/api/coding/v3"
// 之后
const llmBaseUrl = process.env.LLM_BASE_URL || null;
if (!llmBaseUrl) return { providers: {}, models: [] };  // 明确的未配置态
```

理由：`||` 兜底把「配置缺失」翻译成「用某个第三方」，而消费该配置的是携带
`LLM_API_KEY` 的请求。生产今天没出事只是 env 恰好配了。这一条优先级高于全部改名。

**代价**：dev 环境不配 `LLM_BASE_URL` 时聊天不可用（原本会连字节云）。这是对的——
dev 该显式配置，而不是静默打到第三方。

### D2：provider id 改名带双向别名

```js
const PROVIDER_ALIASES = { volces: "ciyuan" };
export function canonicalProviderId(id) { return PROVIDER_ALIASES[id] ?? id; }
```

- **读**：所有读 provider id 的地方过 `canonicalProviderId`（settings 解析、
  `llm-default.json`、`llm-guard`、`agent-runner`）。
- **写**：只写 `ciyuan`。
- **回滚安全**：回滚时旧代码只认 `volces`，而新代码已写出 `ciyuan` 的 cell 会读不到。
  因此**回滚步骤必须包含**「把 `ciyuan` 反向映射为 `volces`」，写在 tasks 里作为显式验收项。

别名层是**过渡设施**，不是永久设计：当存量 cell 自然淘汰后（或一次批量迁移后）删除。
tasks 里给它一个移除条件，避免它变成第二个真相。

### D3：保留路由判据从字面量改为语义

实测前端已用 `provider.reserved` 布尔（`ProviderCard.tsx:48`）。后端 5 处仍是
`id === "volces"`，改为读 `reserved` 语义（或在单一处 `canonicalProviderId` 比较）。

理由：字面量比较会把一次改名变成跨前后端的同步改动；语义判据让 id 成为内部细节。

### D4：文档按实况改写，不保留「历史说法」

`CLAUDE.md` 的 `VOLCES_API_KEY`/`VOLCES_BASE_URL` 条目与「烘焙 fallback key」说法
直接删除/改写为 `LLM_API_KEY`/`LLM_BASE_URL`。**不写"曾叫 VOLCES"**——这份文件是给
当下工作用的，不是变更日志；历史在 git 里。

## Risks / Trade-offs

| 风险 | 处置 |
|---|---|
| 别名层长期留存变成第二真相 | tasks 给移除条件；别名只在一个模块里定义 |
| 回滚后新写出的 `ciyuan` 读不到 | tasks 显式验证「回滚路径」一项 |
| dev 环境因缺 `LLM_BASE_URL` 而聊天不可用 | 在 `.env.example` / README 写明必须配置；这是有意的行为变化 |
| 92 处引用漏改 | 用 `grep -c` 作为验收：改完 `volces` 命中数应为「仅别名层 + 迁移测试」 |

## Migration

无数据迁移。存量 cell 的 `settings.yaml` / `llm-default.json` 靠读侧别名继续工作。
