# Design

## Context

`buildConsoleViewModel({ section, surface, db, fleet, tasks, model, now, memberView })` 在 `server/console-blocks/index.js`，返回 `{v, fleet, surface, headline, blocks, sampledAt}`。`serveConsole`（`server/routes/fleets.js:2072`）已经有取来源包 manifest 的完整路径：

```js
const templatePackId = fleet.sourceTemplate?.packId ?? null;
const installed = templatePackId ? dbModule.getInstalledPack(templatePackId) : null;
const section = installed?.manifest?.console ?? null;
```

同一处 `installed.manifest` 就带着 `acceptance[]` 与 `monitoring`。加一个字段不需要新的取数路径、不需要新端点。

前端 `ConsoleBody` 只消费 `view.blocks`，且它同时被壹座的舰队页与谦面的 `/t/<slug>` 分享页使用（`facet/web/src/FleetsView.tsx` 注释写明「同一份 view model、同一份渲染实现」）。

详情页那边（overhaul-pack-detail-presentation，已上产）已有 `AcceptanceSection` / `MonitoringSection` 两个渲染器，在 `web/src/components/packs/AgentSpecSheet.tsx` 内部（未导出）。

## Goals / Non-Goals

**Goals**

- owner 在控制台页能读到「这队自己声明的正常标准」，不必回市场翻。
- 两个控制台宿主同形；与详情页同一套词汇同一套顺序。
- 未声明的队不出现空壳。

**Non-Goals**

- 不做「这条断言现在过没过」的运行时判定。acceptance 的判定需要 trial 车道（`server/blueprint-trial.js`），那是建队前的验证，不是运行期读数；把未判定的断言渲染成「通过/未通过」会是编造。
- 不进 console 块闭集（理由见 proposal）。
- 不改六个 builder 与它们的参数闭集。

## Decisions

### D1 — `contract` 与 `blocks` 并列，不混入

响应形状：

```js
{
  v: 1, fleet, surface, headline,
  blocks: [...],          // 读数（不变）
  contract: {             // 新增；未声明时整个键不存在
    acceptance: [{ id, kind, target, expect }],
    monitoring: { anomaly_criteria, escalate: { threshold, severity_default } }
  },
  sampledAt
}
```

**为什么不混进去**：`blocks` 的每一项都对应一个 builder，builder 的契约是「读运行时状态并投影」。acceptance/monitoring 不需要读任何运行时状态——它们是 manifest 的静态部分。混入会让 `CONSOLE_BLOCK_BUILDERS` 里出现一个不读 db 的 builder，破坏「每个 builder 都是同一份成员快照的投影」这条不变量（`ConsoleBody` 头注明确写着块内数据来自同一 snapshot）。

**为什么不是 `blocks` 之外的第七块 id**：那要改三方共用的闭集（validator/builder/renderer），而收益只是省一个字段名。契约根本不是「块」。

### D2 — 复用详情页的两个渲染器，而不是复制一份

`AgentSpecSheet.tsx` 里的 `AcceptanceSection` / `MonitoringSection` 抽成独立文件（`web/src/components/packs/ContractSections.tsx`），两个宿主与详情页三方共用。

**理由**：同一份 `acceptance[]` 在两个页面若用两套渲染，词汇（`post-materialized` 的中文名）、顺序、缺省文案都会漂。上述 spec 有一条「同形」要求，只有共用实现能保证。

**代价**：`AgentSpecSheet.tsx` 会变小，需要跑一遍它的测试确认 testid 未变（`pack-acceptance` / `pack-monitoring` 是 e2e 锚点，必须保留）。

### D3 — share 面裁剪在服务端，复用既有纪律

`SHARE_STRIPPED_MEMBER_FIELDS` 是块级字段裁剪的既有机制。`contract` 的裁剪不沿用那份清单（它砍的是成员字段），而是在组装 `contract` 时按 surface 决定带什么：

```js
contract.monitoring = {
  anomaly_criteria,                       // 两个面都带
  escalate: { threshold, severity_default },
  ...(surface === "platform" ? { notify } : {}),   // 只 platform
};
// acceptance[].rubric 本来就不在投影里（deriveAcceptance 只投 id/kind/target/expect）
```

**为什么不放在前端**：proposal 已写「服务端裁剪，客户端不可能渲染出响应里没有的东西」——这是 `pack-console` 既有要求的同一句话。

## Risks / Trade-offs

- **[详情页的 testid 因抽文件而变]** → 抽取时保持 `pack-acceptance` / `pack-monitoring` 及内部锚点不变；先跑 `e2e/packs.spec.js` 再提交。
- **[控制台页变长]** → 契约区放在 blocks 之下、时间戳之上，且只在声明时出现（实测 89/100 台没有，绝大多数控制台页零变化）。
- **[owner 误以为契约是实时状态]** → 区标题用「本队声明的契约」而不是「监控」，并在区首一句说明「这是安装时声明的标准，不是实时读数」。这句话是必需的不是装饰：一个叫「监控」的区块会让人以为它在监控。

## Migration Plan

单次 PR。响应加一个可选键（老客户端忽略），前端只在有 `contract` 时渲染。回滚 = revert；服务端字段是纯增量，旧前端不受影响。

## Open Questions

- 契约区是否要链接到「市场详情页对应段落」——暂时不做：两个宿主里谦面分享页没有到市场的稳定回链。若之后 owner 要求，再单开。
