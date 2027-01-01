# video-creation / execution-tooling / ability-kits

> 由领域范式构造器创建（pattern execution-tooling@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（video-production@1.0.0）

- 平台 Ability：`abilities/video-production/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 创意/脚本、目标车道与模板、逐镜出图/图生视频或渲染参数、旁白文本与音色；output = 逐镜图像、视频成片或可核产物、旁白音轨与交付清单；boundary = 使用 VAAS 可用车道；车道不可用时如实降级并标记；不伪造渲染结果、产物或可核凭证；不绕过内容合规与资产授权。
- 语义引用：`packs/constellation-video-creation/manifest.json` 通过 `abilityRefs: [{ "id": "video-production", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
