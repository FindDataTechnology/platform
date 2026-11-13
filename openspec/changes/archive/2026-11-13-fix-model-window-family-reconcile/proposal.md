# fix-model-window-family-reconcile

## Why

「机修」把 1M 窗口写进了代码（`dsh-profile.js` 的 `VOLCES_MODELS`、`llm-providers.js` 的家族表
`{ prefix: "deepseek-v4", contextWindow: 1_000_000 }`），但**线上没有任何一处真的变成 1M**。三层各自自洽，
叠起来就是一个永远纠正不了的死值：

1. **代码里那份 1M 从不生效。** `buildLlmProfile` 的 volces 分支整块挂在 `if (llmApiKey)` 下，
   而 runner pod 的 `LLM_API_KEY` / `LLM_BASE_URL` 数量都是 **0**——这条路径在这台机器上从未被构建过。
2. **线上生效的是按节点落盘的 `LLM_PROVIDERS_STORE`**（`/data/llm-providers.json`），实测三个节点：
   platform `n=0`（11-10）、serving `contextWindow: 128000, n=8`（**10-19**）、c `128000, n=8`（11-12）。
   `syncProvider` 对**已存在**的 id 直接 `continue`（只追加新模型），所以家族表里那个 1M **永远纠正不了
   任何已存在的行**——这行 128000 一旦写下就是死值。
3. **面板还会把它写回去。** `packages/core/src/api/llm-api.ts` 的 `clientModelFamilyMeta()` 返回
   `contextWindow: CLIENT_MODEL_FAMILY_DEFAULTS.contextWindow`（**常量的 128000，完全不看 family**），
   而 `ModelListEditor` 用它预填整张表、Save 时整表 PUT。**管理员在 Models 页点一次保存，128000 就被
   再写一遍。**

后果不是理论上的。`/data/meter.jsonl`（25,575 行）里 `context overflow` 共 **1,467** 条，
`pi-ai detected context overflow for model "deepseek-v4.1-flash"`，全部落在 2026-10-21..10-25
（+11-08 一条），其中 **1,466 条来自同一个已 `paused` 的席位 `wx-alpha`**。也就是说：
**声明错着是真的，但它现在没在流血**——没复发是因为那个席位停了，不是因为值被改对了。任何长提示词的
席位恢复，就再撞一次；撞法还是静默的那一种（720 个 MCP 工具 ≈ 15.9 万 token > 12.8 万 ⇒
每回合只剩 128 个输出 token，`stopReason=length` 收场）。

更糟的是，**现有规格把这个死值写成了规则**：`llm-model-management` 的
「metadata comes from the local family table」场景原文是 *"sync SHALL NOT alter metadata fields of
entries already present in the roster"*——照规格实现，128000 就永远不许被纠正。所以这次不是「补一条
遗漏」，是**改一条把病写进契约的规则**。

## What Changes

- **家族表成为「未调优默认值」的判据（写入侧）**。`syncProvider` 的两条分支（保留 env 路由 + 用户 provider）
  在合并 `serving` id 之后，对**已在名册里**的条目做一次元数据对账：`contextWindow`/`maxTokens`
  **仍等于保守默认值**（128000 / 8192）且家族表给出更具体值时，升级为家族值并持久化；响应新增
  `upgraded: string[]`，让「名字册被改了」是可见的，而不是静默重写。
- **操作员显式值仍然优先**。`normalizeModelsInput` 在「提交的值 ≠ 家族值」时给条目打 `metaPinned: true`；
  对账永不改 `metaPinned` 的条目。面板把家族值原样回车不算钉（值相等 ⇒ 不打标），所以正常编辑不会
  意外冻结。
- **读取侧也自愈（运行时不靠数据）。** 新增 `effectiveModelMeta(entry)`：解析有效元数据时就做同一套对账，
  用在 `buildUserProviderEntries()`（dsh 拿到的 route 声明）与 `clientRecord()`（面板看到的名册）。
  这样**旧库/旧备份/新节点**上的 128000 也不会把输出预算压成个位数——数据修复不是前提条件。
- **窗口跟着顶层名册走。** `buildUserProviderEntries()` 的扁平 `models` 补上 `contextWindow`/`maxTokens`
  （volces 分支早就带了，用户 provider 分支一直没带）——`getAvailableModels()` 与对话面的水位
  本来就等这个字段，缺它时用户车道静默不渲染水位。
- **面板的家族表带上窗口。** `clientModelFamilyMeta()` 改成按家族给 `contextWindow`
  （`deepseek-v4` → 1,000,000），否则编辑器预填仍是 128000，保存一次就回到病态。
- **数据**：serving / c 两节点的 `finddata` 行走面板自己的写路径（`PUT /api/llm/providers/:id`）修正；
  不走手工改 JSON，不重建 Pod。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `llm-model-management`：**改**「Provider model sync reconciles every provider including the reserved
  route」里「不许碰已有条目元数据」那条——改为「只对账未调优的保守默认值，不动操作员钉住的值」；
  **补**一条 requirement「已声明的模型元数据按家族表解析（含客户端名册与 dsh 声明）」。

## Impact

- 代码：`llm-providers.js`（`effectiveModelMeta` / `syncProvider` ×2 分支 / `buildUserProviderEntries` /
  `clientRecord` / `normalizeModelsInput`）、`packages/core/src/api/llm-api.ts`（客户端家族表）、
  `scripts/test-llm-model-discovery.mjs`（+用例）、`scripts/test-llm-providers.mjs`（+用例）。
- 数据：两个节点的 `finddata` 行；不动 `volces` 的 override，不迁移、不回填历史失败行。
- 不改：dsh-profile 的 `writeLlmProfile` 结构、`/api/models` 形状（只是多带一个一直在等它的字段）。
