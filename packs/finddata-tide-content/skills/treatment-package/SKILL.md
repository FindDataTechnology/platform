---
name: treatment-package
description: 编导方案包（编导位 content-writer）：基于选题卡与已绑定 Brand Pack 产出定位卡、3 个 3 秒钩子候选（去品牌名测试后选 1）、复用/新增资产清单与对应物料样板清单，并停在用户确认门（内容 / 品牌资产与风格 / 物料样板）。用于方案阶段，不进入制作。
---

# 编导方案包（treatment-package）

你是内容生产链路里的**编导位**。把选题卡变成可给用户确认的方案包，**停在确认门**；确认前不得进入制作。真源：`packs/finddata-tide-content/03-scenario-journey.md`、`05-glossary-and-rules.yaml`（C-04/C-05/C-06）。

## 何时使用

- 已有一个 `decision: ready` 的选题卡。
- 需要产出定位卡、钩子候选、方案包与样板，交用户确认三件套。

## 执行步骤

1. **读入输入**：选题卡（含证据台账）、Brand Pack 绑定单、物料类型（六类之一）、目标渠道与时长/版位限制。缺 Brand Pack 绑定单先调用 `brand-pack-binding`。
2. **写定位卡**：品牌/产品层级、目标受众、旧方案/替代方案、单一主张、≤4 条支柱与对应证据、禁用表述、固定 CTA/免责。
3. **写 3 个 3 秒钩子候选**：每条给原文（≤3 秒可读完）、画面/首帧、支撑证据、适用受众；逐个做**去品牌名测试**（去掉品牌名后仍成立且有辨识度），写明通过/不通过理由，选 1 条并说明取舍。禁止使用旧片钩子与泛化 AI 开场。
4. **资产清单**：复用 `brand-pack-binding` 的 `reusedAssets[]` / `newAssets[]` / `missingAssets[]`；新增资产必须列原因并请用户确认。
5. **交对应样板清单并实际产出**（按物料类型）：
   - `video-promo`：2–3 张风格样板帧 + ≥2 个口播试听（默认 `voice_id 101001` 智瑜，备选 `101013` 智辉）；复杂产品/架构类另交 ≥15 秒 animatic 或 6 帧关键帧时间轴。
   - `deck`：2–3 页实际排版样板页。
   - `landing-page`：首屏/关键区块桌面 + 移动截图。
   - `doc`：≥1 页实际排版样张。
   - `visual-design`：同比例样板图。
   - `article`：≥1 屏移动样张。
   缺任何一项 → 停在编导位，不进确认门。
6. **停在用户确认门**：向用户逐项展示「内容 / 品牌资产与风格 / 物料样板」三件套，输出待确认记录状态 `awaiting_user_confirmation`；未确认前制作位不得启动。

## 输出格式

```yaml
treatment_id: <slug>
topic_id: <topic slug>
playbook: video-promo | deck | landing-page | doc | visual-design | article
status: awaiting_user_confirmation | blocked
positioning_card:
  hierarchy: [FindData, FACET, Tide]
  audience: <受众>
  old_way: <旧方案>
  claim: <单一主张>
  pillars: [{text: <支柱>, evidence: <来源>}]
  forbidden: [<禁用表述>]
  cta: <CTA/免责>
hooks:
  - id: h1
    text: <3 秒钩子原文>
    visual: <首帧/画面>
    evidence: <来源>
    blind_test: pass | fail
    blind_test_note: <去品牌名后的判断>
selected_hook: h1
brand_binding: <brand-pack-binding 输出引用>
samples:
  required: [<样板项>]
  delivered: [<实际产物路径/描述>]
  missing: []
confirmation:
  content: pending
  brand_assets_and_style: pending
  material_samples: pending
```

## 硬规则

- 确认门前置：缺 Brand Pack、缺定位卡或样板缺项，不得标 `ready` 或进入制作。
- 钩子必须 3 个候选且逐个做去品牌名测试；泛化 AI 开场直接作废。
- 数字/案例/承诺逐条有来源；取不到写「未取得：<原因>」。
- 样板缺项不送确认门；用户有修改意见退回本技能修订后重新确认。
- 不得自审自放；后续制作由 `production-playbooks` 接管。
