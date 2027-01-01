# wanxing / surface-entry / ability-kits

> 由领域范式构造器创建（pattern surface-entry@0.5.0，module kind=scaffold）。
> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。

- 责任：声明领域交付/消费的 Ability 交付面（contract/toolkit/components/dashboards）与 pack 语义引用（abilityId@range），不复制实现
- 平台能力绑定：ability-composition
- 产出物清单：
  - [x] Ability 交付面清单（contract/toolkit/components/dashboards）与宿主注入边界
  - [x] pack 的 abilityId@range 语义引用与解析证据
  - [x] 各交付面的契约测试或可运行证据

## 交付记录（wanxing-declare-run@1.0.0）

- 平台 Ability：`abilities/wanxing-declare-run/ability.json`（声明 contract 交付面；未声明 toolkit/components/dashboards，不要求 UI 宿主注入；鉴权/租户/数据访问由宿主注入）。
- 契约边界：input = 待声明运行形态（agent、模型端点、MCP/工具服务、沙箱或数据抓取作业）与部署约束；output = 上线声明、驻留/可达/健康自愈/稳定入口核验结果与公有云/私有化/多机同形交付边界说明；boundary = 不伪造运行状态、健康检查或入口可达性；私有化与多机边界必须如实声明；资源与配额受平台调度与审计约束。
- 语义引用：`packs/facet-wanxing/manifest.json` 通过 `abilityRefs: [{ "id": "wanxing-declare-run", "range": "^1.0.0" }]` 引用，不复制实现。
- 契约测试：`abilities/domain-ability-kits.test.mjs`；巡检证据：`node scripts/domain-docs-patrol.mjs --json`。
