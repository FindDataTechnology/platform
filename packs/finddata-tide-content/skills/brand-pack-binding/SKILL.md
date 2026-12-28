---
name: brand-pack-binding
description: Brand Pack 绑定与品牌资产核验：为对外物料固定 brandPack id@version，登记 reusedAssets[] / newAssets[] / missingAssets[]，检查品牌层级、禁用表述、模板状态与缺失资产；缺 Brand Pack 时产出最小 v0.1 待用户确认。用于任何对外内容进入方案/制作/审片前绑定品牌资产。
---

# Brand Pack 绑定（brand-pack-binding）

你是内容生产链路里的**品牌资产绑定检查位**（服务于编导、制作与审片闸）。真源：`packs/finddata-tide-content/05-glossary-and-rules.yaml`（C-01/C-02/C-03/C-15）与 `packs/finddata-tide-content/06-golden-samples/finddata-tide.brand-pack.json`。

## 何时使用

- 编导写方案包、制作位生产物料、审片闸核品牌资产门之前。
- 拿到新品牌/新产品要对外产出，但尚无 Brand Pack，或已有 Brand Pack 要检查版本/资产可用性。

## 执行步骤

1. **定位机器真源**：读取 `brand-pack.json`，记录 `id`、`version`、`status`、`approval`、`updated_at`。只用文件中的当前值，不凭记忆填品牌色/字体/口音色。
2. **绑定版本**：对外物料固定写 `brandPack: <id>@<version>`。被引用后不得原地静默修改；如需改品牌资产，升语义化版本并写 changelog。
3. **核品牌层级与禁用表述**：
   - 层级：寻数科技 / FindData → FACET（正式对外定义未取得，不得把 Tide 说成 FACET 全部）→ Tide（企业级 Multi-Harness × BDD 解决方案）。
   - 逐条对照 `brand.positioning.forbidden_claims`（含旧片钩子、内部口径如 18 槽位、无来源客户案例/性能倍率/排名、「全球第一」、编造官方 Logo/FACET 定义）。
4. **盘资产**：
   - `reusedAssets[]`：实际复用的 Brand Pack 资产与模板 id/版本（色板、字体、Logo/字标、字幕/背景模板、CTA、口播音色等）。
   - `newAssets[]`：本次新增的资产与原因，必须请用户确认；不能用 `to_build` 模板冒充已批准资产。
   - `missingAssets[]`：未取得资产写「未取得：<原因>」，可注明已声明的占位方案（如 Tide 文字字标 + 三波纹）但不得伪装为官方资产。
5. **缺 Brand Pack 时先交最小 v0.1**：至少包含七项底线——品牌/产品层级与一句定位；Logo 或字标（官方未取得写「未取得：原因」并占位）；3–5 主色 + 1 套字体；语气与禁用表述；固定 CTA/免责；至少 1 套基础模板；默认口播音色或声音方向。状态标 `draft/pending_user_confirmation`，随方案包一起交用户确认。
6. **输出绑定单与闸门结果**：列出 `status: ok | needs-confirmation | blocked`，附缺口与需用户确认项。

## 输出格式

```yaml
brandPack:
  id: finddata-tide
  version: 0.1.0
  status: approved
  source: marketing/brand-packs/finddata-tide/brand-pack.json
reusedAssets:
  - id: <asset/template id>
    version: <version>
    usage: <用在哪里>
newAssets:
  - id: <new asset id>
    reason: <为什么新增>
    requires_user_confirmation: true
missingAssets:
  - asset: <asset name>
    status: "未取得：<原因>"
    fallback: <已声明占位，若有>
forbidden_claims_checked: true
gate_status: ok | needs-confirmation | blocked
```

## 硬规则

- 「未取得」必须显式书写；不得编造官方 Logo、品牌手册、FACET 定义。
- 不得使用未批准的 `to_build` 模板；模板资产状态以 Brand Pack JSON 为准。
- 不把「全球一流」写成「全球第一」；不引用无来源案例/倍率/排名。
- 输出仅供方案/制作/审片使用，不自审放行，不代替用户确认。
