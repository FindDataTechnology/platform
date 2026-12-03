# Proposal

## Why

Dashboard 和 toolkit 的消费者是人，但它们的**构建者正在变成 AI**——而今天的模型把两者都写死成 pack manifest 里发布时定死的字段（`console.blocks[]`、`mcpServers[]`），人只能在发布前手写、发布后只读。能力层（`lib/capability-layer.js`）已经给了三条正交轴（origin / visibility / scope），却缺第四条**可变性**轴，`evaluateCapabilityWrite()` 又对任何 `origin === "pack"` 的写入一刀切拒绝。结果：想要「AI 持续编排、人只签字消费」的看板与工具面，框架层根本表达不出来。

对象层（`object-lens-foundation`）已把看板/流程要引用的对象变成**可寻址、有稳定 id、有邻接边**的一等对象，并在其 proposal 里把这层「用户可编排看板 / View Spec / 块类型」明确留给下一刀——本变更就是那一刀。

## What Changes

- **surface 升为一等对象**：`{ id, audience, items[], layout[], mutability, authored_by, version }`。dashboard 与 toolkit 不再是 pack 的发布时属性，而是**对这些 item 的视图**。`manifest.console` 被重新解释为该 pack 附带的**默认 surface spec**；缺省时派生结果与今天逐字节一致（沿用 `deriveDashboard` 既有行为）。
- **`mutability` 第四轴**：`locked | forkable | editable | owner-only`，与既有 origin/visibility/scope 正交、不互相推导（沿用 capability-layer 的纪律）。默认 `locked`（pack 来源即不可变）。
- **`evaluateCapabilityWrite()` 改为逐条目判可变性**：从「`origin === "pack"` 一律拒」改为「看该条目自己的 `mutability`」。函数签名不变，`owner-only` 复用双钥匙语义（AI 提议，owner 签）。
- **AI 编排走已上产的候选-终审链**：新增唯一 MCP 工具 `surface_compose`（照 `persona-evolution-mcp` / `skill-evolution` 的形状），只落候选；accept / lock / fork 是 owner 的 REST 手势，工具面够不到。人只消费，AI 只创作管理——这句落成一条结构性权限边界。
- **AI-to-AI 分享是一个 grant 对象**：`{ surface_spec, item_refs, audience, expiry }`，对方 cell/agent 免人工安装即可消费；投影复用 `projectForAudience()`（不可见条目变 opaque 占位）。它比 `pack-bench.share` envelope 宽（任意 item class），但在同一条出境边界上。
- **市场计费不动**：本版**不做** item 级定价与成交账改动；surface spec 只预留 `price` 键位（值恒空/免费）与 federated id 作为 seam。

## Capabilities

### New Capabilities

- `surface-composition`: surface 作为一等可组合对象——spec 形状、`mutability` 语义与变更控制、AI 编排的候选-终审链、AI-to-AI share grant 的投影。承载「item 空间 → 受众面」这一段系统行为。

### Modified Capabilities

- `capability-layer`: 新增 `mutability` 第四轴（与三轴正交）；`evaluateCapabilityWrite` 的可写判定由「按 origin 一刀切」改为「按条目 mutability 逐条判定」。
- `pack-console`: manifest `console` 段被重新定义为该 pack 附带的**默认 surface spec**；缺省仍逐字节不变，但其语义从「唯一看板声明」变为「可被 surface 覆盖的默认视图」。

## Impact

- **代码/仓**（`paas`）：
  - `lib/capability-layer.js` — 加 `MUTABILITY` 枚举；`evaluateCapabilityWrite` 改逐条目判。
  - `lib/pack-pillars.js` — `deriveDashboard` 输出改为「默认 surface spec」，形状不破（缺省仍逐字节一致）。
  - `lib/surface-spec.js`（新增，零依赖，网关可 import）— surface 校验器，与 `console-blocks-spec.js` / `board-spec.js` 同姿态。
  - `server/surface-routes.js`（新增）— 候选 / accept / lock / fork REST，照 `skill-evolution-routes.js` 形状。
  - `server/surface-mcp.js`（新增）— 唯一 `surface_compose` 工具，照 `persona-evolution-mcp.js`。
  - `lib/share-grant.js`（新增）— grant 校验与 `projectForAudience` 投影。
  - `lib/console-blocks-spec.js` — 不变（块注册表仍是闭集，surface 只引用块 id）。
- **数据**：surface 候选/覆盖层落既有审计与候选存储模式，不新增第二真相；无破坏性迁移。
- **安全**：`surface_compose` 只能落候选，accept/lock/fork 是 owner 手势；AI-to-AI grant 带 audience + expiry，投影走 opaque 占位，不泄漏不可见条目。
- **依赖**：无新增 npm 依赖。
- **依赖变更**：建立在 `object-lens-foundation` 的对象注册表之上（item 的稳定地址来自该层）；若其尚未落地，本变更的 `item_refs` 先以 federated id 表达。
