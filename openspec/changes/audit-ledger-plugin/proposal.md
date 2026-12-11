---
stories:
  - us-plugin-add-only-diff
---

# Proposal

## Stories

- `us-plugin-add-only-diff`

## Why

蓝图的 ac-pad-1/ac-pad-2 判据（`product-blueprints/facet-core.yaml`）规定验收夹具就是「装一个 audit-ledger 插件包 → `/audit/events` 200 → 卸 → 404 → 核心 git status 仍空」。facet-plugin-host 落地时这两条判据只用**测试夹具**证明（29/29 里的假 app），真插件包不存在——判据的**执行对象**缺位。

同时这是 ADR-0007 D4（fd-mcp-registry 退役）的第一个真实插件：registry fork 的 `registry/audit/` 承载调用审计，退役路线要求每项能力有插件等价物。audit-ledger 是最小、最独立、判据已写好的那一个——先落它，验证「线上插件」形态本身。

## What Changes

- **插件包 `packs/audit-ledger/`**：manifest 带 `facetPlugin: { id: "audit-ledger", provides: { routes: ["/audit/*"], surfaces: ["audit-events"] }, contributes: ["service"], requires: { core: ">=0.5" } }` + 插件 entry（`facet-plugin/index.mjs`）——`GET /audit/events` 读插件自己的落盘台账（JSONL，路径由插件的 state dir 决定），`POST /audit/events` 由宿主审计事件桥接追加（装/卸/启停自动记一条）。
- **宿主桥接**：`facet/plugin-host.js` 已有审计事件（add/remove/enable/disable）；该插件订阅同一事件源把宿主事件落自己的 JSONL——**核心零改动**（ac-pad 的 git status 空判据的对象是核心包）。
- **ac-pad 判据转真执行**：`test/audit-ledger-plugin.test.mjs`——用真 pack 目录（packs/audit-ledger）+ 真 plugin-host 装载 → 200 + 事件行 → 卸载 → 404 + 核心文件哈希不变。
- **chain-probe 登记**：装/卸/404 三态探针按四态契约登记（若 `fd-infra-deploy` 侧可写；否则 notes 记欠账，与零依赖探针同款处理）。

## Capabilities

### New Capabilities

- `audit-ledger-plugin`: 首个真实线上插件的完整契约——包格式实例、宿主审计事件桥接、endpooint 行为、以及 ac-pad-1/2 从测试夹具升级为真实对象。

### Modified Capabilities

（无——`facet-plugin-host` 的宿主契约不动；本 change 只消费它。）

## Impact

- 代码：`packs/audit-ledger/`（manifest + entry + 小测试）；`test/audit-ledger-plugin.test.mjs`；插件 entry 若有需要 `lib/plugin-contribution-spec.js` 的 surface 白名单补一个词（`audit-events`）。
- 测试：全在 paas-tide 仓内，无跨仓。
- 与 retrofit 的关系：`decouple-local-from-registry` 的「本地目录源」在 pack 安装后会列出该 pack——顺带验证目录面。
- **Non-goals**：不做审计查询 UI；不迁移 registry 的历史审计数据；不做插件计费。
- 风险：插件 entry 的执行安全（首版允许任意 JS，宿主已有白名单/containment/审计三重门——与 facet-plugin-host D2 同款接受）。
