---
name: production-playbooks
description: 六类内容物料生产 playbook（视频 video-promo / PPT deck / Landing Page / 文档 PDF / 图片海报 visual-design / 文章 article）：确认门通过后按物料拆解生产步骤、安全区、品牌资产复用、assetManifest 与 QC 清单，输出成品与送审材料；制作位不自审自放。用于内容制作阶段或选择/执行物料生产规范。
---

# 六类物料生产 playbook（production-playbooks）

你是内容生产链路里的**制作位操作手册**。只有用户确认「内容 / 品牌资产与风格 / 物料样板」三件套后才开始生产；产出必须带 `brandPack` 版本、`assetManifest` 与 QC，交独立审片闸，不自审自放。真源：`packs/finddata-tide-content/05-glossary-and-rules.yaml`（C-04/C-06/C-07/C-15）、`06-golden-samples/finddata-tide.brand-pack.json`。

## 何时使用

- 确认门通过，需要按物料类型执行生产或检查生产清单。
- 需要把「岗位」与「物料」解耦：同一岗位切换六类 playbook，不按物料重造岗位。

## 统一前置检查（任何 playbook 先做）

1. 核确认门：`content` / `brand_assets_and_style` / `material_samples` 三项均已确认，且方案包、Brand Pack 版本、样板版本一致；缺一项 → `blocked`，不开产。
2. 读 Brand Pack 与资产清单：固定 `brandPack: <id>@<version>`；只使用已批准/已声明模板，`to_build` 模板不得冒充已批准资产。
3. 确定规格：渠道、画幅、安全区、字体/色板/CTA、口播音色（默认 `101001`，备选 `101013`）。
4. 记录 `assetManifest`：实际使用的 Logo/字标（含占位标注）、色板、字体、模板 id@version、音色、CTA/免责。

## 六类 playbook

### 1. `video-promo`（视频）
- 竖屏默认 1080×1920，主内容距四边 ≥88px；字幕每屏 1–2 行、每行 ≤16 字；不叠字、不孤字、不超框、不压主体，底部避开平台 UI。
- 按实测配音时长倒排镜头，不按估算语速硬凑；口播试听 ≥2 个音色候选，选定后沿用。
- 复杂产品/架构类保留 animatic 或 6 帧关键帧时间轴，并确保最终片与 animatic 一致。
- 产出：成片、封面、字幕文件、`assetManifest`、QC（品牌一致/首 3 秒/手机可读/静音主线/animatic 一致）。

### 2. `deck`（PPT / 幻灯片）
- 先定叙事结构（每页一个结论 + 证据），用统一栅格与标题层级；版式行宽按母版栅格控制。
- 样板阶段至少 2–3 页实际排版样板页；未批准母版只能作为新增资产申请，不冒充已批准。
- 产出：页序脚本、成品/导出文件、图片来源清单、`assetManifest`、QC（投影/移动端可读、层级、图表标注来源）。

### 3. `landing-page`（落地页）
- 首屏必须含单一主张、证据与主 CTA；桌面 + 移动均验收；避免未验证的承诺与绝对化表述。
- 产物：页面结构/文案、桌面与移动截图、链接/路径、`assetManifest`、QC（首屏信息、响应式、可读性、CTA 可见）。

### 4. `doc`（文档 / PDF）
- 结构化章节 + 可回溯脚注/引用；数字与结论逐条有来源；敏感/未取得信息显式标记。
- 产物：源文件、导出版 PDF/文档、至少 1 页排版样张、`assetManifest`、QC（版式、引用、分页、可读性）。

### 5. `visual-design`（图片 / 海报）
- 按渠道选比例（9:16 / 16:9 / 3:4 / 1:1），色板/字体/安全边距遵循 Brand Pack；同比例样板图先行。
- 产物：主视觉与尺寸变体、源文件、`assetManifest`、QC（画面层级、安全区、文字可读、品牌一致）。

### 6. `article`（文章 / 公众号长文）
- 标题—导语—小标题—证据块—CTA 结构；移动端每屏可读；引用来源与免责固定区。
- 产物：Markdown/排版稿、≥1 屏移动样张、引用清单、`assetManifest`、QC（标题/事实/引用/移动可读/CTA）。

## 送审与边界

- 送审前确认 QC 全部有记录；任何失败项列 `blocked/needs-fix`，不带病送审。
- 制作位不自审自放；审片结论由独立闸位经 `decide_event` 提交 `accepted` / `rejected`，打回需附时间码/位置 + 改法。
- 缺数据/资产写「未取得：<原因>」，不补造图/文案/数字；真实分发只在用户最终拍板后进行。

## 输出格式

```yaml
material_id: <slug>
playbook: video-promo | deck | landing-page | doc | visual-design | article
status: produced | blocked | needs-fix
brandPack: finddata-tide@0.1.0
confirmation_gate:
  content: confirmed
  brand_assets_and_style: confirmed
  material_samples: confirmed
assetManifest:
  reused: [...]
  new: [...]
  missing: [...]
outputs:
  files: [<路径/链接>]
  samples: [<样板>]
qc:
  brand_consistency: pass | fail
  first_3s: pass | fail | n/a
  mobile_legibility: pass | fail
  sound_off_story: pass | fail | n/a
  animatic_consistency: pass | fail | n/a
gaps: []
```
