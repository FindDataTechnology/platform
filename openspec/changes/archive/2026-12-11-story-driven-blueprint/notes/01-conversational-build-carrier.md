# 1.1 前置验证：conversational-build 的草稿载体能否承载蓝图字段集

**结论：可以承载，改动面 < 50 行，本 change 直接复用，不另造采用门。**

## 事实（读代码得到，不靠印象）

| 位置 | 现在的样子 | 是否硬编码字段集 |
|---|---|---|
| `web/src/lib/studio-draft-thread.ts:11-13` | `draftThreadBody(state, instruction, kind)` — `kind` 是任意字符串，body 只有 `{kind, prompt}` | 否 |
| `web/src/lib/studio-draft-thread.ts:28` | `withDraftTurn(state, instruction, draft: Record<string, unknown>)` — 草稿是任意对象 | 否 |
| `web/src/lib/studio-draft-thread.ts:34-41` | `condenseDraft()` 折叠上一版草稿时只留 `["name","description","persona","mcpServers","skills","fleet"]` | **是**（键列表写死） |
| `web/src/lib/draft-fields.ts:5` | `DraftField.key` 是联合类型 `"name" \| "description" \| "persona" \| "mcpServers" \| "skills" \| "fleet"` | **是**（类型写死） |
| `web/src/lib/draft-fields.ts:12-50` | `draftFields(draft)` 逐字段 `typeof draft.x === "string" ? {...}`，`adoptedKeys` 依赖它 | **是**（派生逻辑写死） |

所以：**传输层（`{kind, prompt}` 桥、多轮 thread、每轮草稿、采用门）已经与字段集无关**；
硬编码只集中在「字段集派生」与「压缩保留键」两处，都是纯函数、无 React 依赖。

## 最小 diff 方案（若要在 conversational-build 侧共享，非本 change 必须）

1. `draft-fields.ts`：把 `DraftField.key` 放宽为 `string`；`draftFields(draft, spec: DraftFieldSpec[] = WORKSPACE_SPEC)`，
   `DraftFieldSpec = { key, labelKey, kind: "text" | "list" }`。workspace 的 6 个字段变成 `WORKSPACE_SPEC` 常量，行为不变。
2. `studio-draft-thread.ts:36`：`condenseDraft(draft, keys: string[] = WORKSPACE_KEYS)`，调用方传自己的键集。
3. 新调用方（蓝图共创）：传 8 字段 spec —— `vision / problem / outcomes / roles / out_of_scope / user_stories / uses / version`。

改动量：两个文件、约 35 行（其中 20 行是把现有 if 链改写成 spec 表）、零新依赖、零协议变更。
旧的 workspace 对话行为由默认参数保持，已存在的 `draft-fields` 测试无需改断言。

## 本 change 的取舍

- 本 change **不改** `web/src/lib/draft-fields.ts` / `studio-draft-thread.ts`（不在文件白名单，且改它属于
  conversational-build 的能力面）。1.1 要求的是「判断能否参数化 + 给最小 diff 评估」，两件都已给出。
- 蓝图共创通道因此定义为：**复用同一套「多轮 + 每轮结构化草稿 + 逐字段采用」语法**，草稿的字段集是
  蓝图自己的 8 字段（`product-blueprints/README.md` 的「三条进入通道」），落盘仍走人确认门
  （采用前文件不变）。这条纪律写进了 spec delta 的 `blueprint-coauthoring`，不依赖 UI 改动。
- 判据可复核：`grep -n "for (const key of \[" web/src/lib/studio-draft-thread.ts` 命中第 36 行；
  `grep -n '"name" | "description"' web/src/lib/draft-fields.ts` 命中第 5 行 —— 两处就是全部硬编码点。
