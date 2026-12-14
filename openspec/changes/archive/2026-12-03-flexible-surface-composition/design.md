# Design

## Context

参见 proposal.md「Why」。当前状态与约束：

- `lib/capability-layer.js` 给能力三轴 `origin / visibility / scope`，`deriveCapabilities(manifest, {scope})` 在 pack/team/agent 三作用域返同一形状（`{kind,name,origin,visibility,scope,lineage,detail}`）。
- `evaluateCapabilityWrite()` 硬边界：`write.origin === "pack"` ⇒ 一律拒；`scope !== "local" && mode==="agent-decides"` ⇒ 拒。这是**全局一刀**，没有逐条目可变性。
- `lib/pack-pillars.js::deriveDashboard` 从 `manifest.console` 派生 `{state, headline, blocks[{block,params,surfaces}]}`；`lib/console-blocks-spec.js` 是块注册表闭集（team/stream/kpi/decisions/spend/orchestration）+ 参数白名单，零依赖、网关可 import。
- `manifest.console` 声明即「暴露」不「配置」：禁 URL/endpoint/query/credential（`FORBIDDEN_DECLARATION_KEYS`，逐层查）。
- 已上产两条「AI 提议、人终审」链：`server/persona-evolution-mcp.js`（`persona_amend` 只落候选）、`server/skill-evolution-routes.js`（`skill_propose` → eval queue → owner promote）。两者工具面都够不到 accept。
- `lib/capability-layer.js::projectForAudience()` 已把不可见条目变 `{opaque:true, note:"由提供方维护"}`。
- `object-lens-foundation`（在途）建立可寻址对象注册表（`fleet|run|turn|decision|report|...`），并在其 proposal 明留「用户可编排看板 / View Spec / 块类型」给下一刀。

## Goals / Non-Goals

**Goals:**
- 让「AI 构建管理、人消费签字」成为一种**框架原语**，而非某个 pack 的巧合。
- surface 与 item 的关系可表达、可校验、可审计，且缺省行为逐字节不变。
- 复用已上产的候选-终审与 opaque 投影，不造第二套闸。

**Non-Goals:**
- item 级定价与成交账（`market-revenue-share` 不动；只留 `price` 键位 seam）。
- 前端可视化编排器（拖拽布局编辑器）——本版只立 spec + 读面，渲染沿用既有。
- 跨租户 surface 共享审批流（先同租户 + AI grant）。
- 重定义 item 的稳定地址：item_refs 用 federated id 或 `object-lens` 的注册表 id，本变更不另造地址空间。

## Decisions

**D1 — surface 是派生结果之上的独立对象，不是 manifest 的新根段。**

manifest `console` 继续走 `deriveDashboard`，但其输出被解释为「该 pack 附带的默认 surface spec」。surface 对象本身住在候选/覆盖层存储（与 skill/persona 候选同层），引用 `{packId, version}` 作为来源、`{surfaces changes}` 作为覆盖。

- 备选：给 manifest 加新根段 `surfaces[]`。否决——会破「缺省逐字节不变」，且 manifest 是发布时不可变物，装不下「AI 持续编排」这个时间维度。
- 备选：surface 直接是 pack 的一个版本类型。否决——surface 要能跨 pack 引用 item（一个团队看板引用来自别的 pack 的工具面和块），版本类型表达不了。

**D2 — `mutability` 是与三轴正交的第四轴。**

`MUTABILITY = ["locked","forkable","editable","owner-only"]`，加在 `capability-layer.js` 顶点与 `ORIGIN/VISIBILITY/SCOPE` 并列。默认 `locked`：pack 来源的条目不变时不可写，与今天 `origin==="pack"` 拒绝的行为一致。

- 备选：把 mutability 塞进 `scope`。否决——scope 已经是 shared/pinned/local，语义是「在哪生效」而非「谁能改」，混用就是替使用者做决定（capability-layer 文件头原话）。

**D3 — `evaluateCapabilityWrite` 改判 mutability，签名不变。**

```js
// before: if (write.origin === "pack") return reject;
// after:
const m = write.mutability ?? defaultMutabilityFor(write.origin);
if (m === "locked")     return reject("locked: fork to change");
if (m === "forkable")   return acceptAsFork({lineage});   // 落 scope=local
if (m === "owner-only" && actor === "agent") return {needsApproval:true};
if (m === "editable")   return accept;
```

`origin==="pack"` 默认 `locked` —— 保住今天的拒绝语义，向后兼容；但一个 pack 可以把某条 skill/dashboard 声明为 `editable`，于是 AI 能原地迭代它。

- 备选：新开 `evaluateSurfaceWrite()`。否决——会变成两个判据，`capability-layer` 的「三种作用域同一形状」纪律会说谎。

**D4 — AI 编排 surface 只走候选。**

`server/surface-mcp.js` 暴露唯一工具 `surface_compose`：入参会话/团队引用 + proposed surface spec + evidence，落**候选**（版本化、可审计）。accept/lock/fork 是 `server/surface-routes.js` 的 owner 手势，MCP 工具面够不到（路由级窄化）。完全复刻 `persona_amend`：工具只 propose。

- 备选：给 AI 直写权（mutability=editable 时直接生效）。否决——「人消费、AI 管理」的关键是**人仍是签名者**；直写会丢掉 owner-only 这档的价值。editable 仍需 owner 设过即可，但 AI 的默认入口是 propose。

**D5 — AI-to-AI share 是 grant 对象，投影复用 projectForAudience。**

`lib/share-grant.js`：grant = `{grantId, surfaceSpec, itemRefs[], audience, expiresAt}`。消费方 cell 凭 grant 读 surface，投影走 `projectForAudience(result,{audience})`——不可见 item 变 opaque，不泄漏存在性。grant 带 expiry，过期即惰性失效。

- 备选：复用市场订阅。否决——市场订阅是人为计费单位；AI-to-AI 分享是免计费的能力出境，两者边界不同（与 `market-revenue-share` 的「分成边界只到被买走」一致）。

## Risks / Trade-offs

- **风险：`console` 语义重解释撞上市场投影。** 若有地方把 `manifest.console` 当唯一真源读（而非经 `deriveDashboard`），改语义会静默断。→ 缓解：apply 第一步 grep 所有 `console` 读点，确认全部经 `derivePillars.deriveDashboard`；凡直读的，改为经派生。
- **风险：mutability 逐条目判削弱了「pack 不可越权」。** → 缓解：默认仍是 `locked`，只有显式声明才放开；`origin==="pack" && mutability` 不是 pack 的 target 时仍拒（沿用现有 lineage 规则）。
- **风险：surface 与 object-lens 的 item 地址重复。** → 缓解：item_refs 统一取 object-lens 注册表 id 或 federated id，surface-spec 不定义自己的 id 空间。
- **权衡：本版不做编排 UI，前端无法可视化改布局。** 接受——先把契约与闸立稳，UI 下一刀；读面先服务 AI 与人读，不服务拖拽写。

## Migration Plan

1. 加 `MUTABILITY` 枚举 + 改 `evaluateCapabilityWrite`（向后兼容，默认 locked）。
2. 加 `lib/surface-spec.js`（零依赖校验器）+ 单测；`deriveDashboard` 追加把结果标为默认 surface spec（形状不变）。
3. 加候选存储 + `server/surface-routes.js` + `server/surface-mcp.js`（照既有链）。
4. 加 `lib/share-grant.js` + 投影测试。
5. 市场投影读点核一遍（看 D1 风险），确保无直读 `console`。
6. 回滚：删新增模块、`evaluateCapabilityWrite` 恢复 `origin==="pack"` 判定即可；无数据迁移。

## Open Questions

- item 级定价的具体形状（价格向量放 surface spec 还是 item 自身）留到市场变更定；本版只占 `price` 键位，值恒空。
- surface 的跨租户共享是否需要审批流，取决于首例真实跨租户需求出现。
