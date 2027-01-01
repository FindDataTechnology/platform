# bench / analysis-workbench / ability-kits

> 由领域范式构造器创建（pattern analysis-workbench@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（bench-eval-query@1.0.0）

- 平台 Ability：`abilities/bench-eval-query/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 宿主注入当前用户/租户上下文与 zhiyantai 评测台账访问（pipeline_list 查询参数：domain、contract_type、limit 等）；output = 评测批次列表，逐条含 contract_type、rubric_name、score、n_passed、n_criteria、domain 等字段；boundary = 只读查询评测批次；不创建或修改评测批次，不替代 zhiyantai 评测执行与裁决；缺失字段如实返回，不编造分数或通过率。
- 语义引用：`packs/bench/manifest.json` 通过 `abilityRefs: [{ "id": "bench-eval-query", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
