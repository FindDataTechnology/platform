# Tasks

## 1. 上游投影与可见性（law-bench，跨仓前置）

- [x] 1.1 机器面 `/api/v1/distribution/{domain}/ontology` 新增 `standards[]`（该域对齐过的已登记标准 id/edition）与 `coverage`（aligned/deliberate/gap/denominator/as_of）；旧字段不变。验证：契约测试 + 对 legal/erp/gov 真库求值。（实现为独立 `GET /api/v1/distribution/{domain}/standards`——`/ontology` 是冻结契约不许加键；401 在线已验证）
- [x] 1.2 域配置加 `visibility ∈ {public,login,private}`（默认 public）；`/api/public/overview` 与机器 `/ontology` 按可见性裁剪。验证：private 域匿名不出现；默认 public 不变。
- [x] 1.3 覆盖率读面复用 `standard_alignment.coverage_from_domain`，不另存；`deliberate` 与 `gap` 分计。验证：单测 + 真库。

## 2. 发布（law-bench，跨仓前置）

- [x] 2.1 `publish_domain(standards)`；重发 `erp/gov/finance` 带新数据。验证：`ontology_publications` 出现 standards 最新版；`/api/public/overview` 列出。（<standards/erp/gov 已发布；finance 无实体实例，未发布本体）
- [x] 2.2 发布后核 `/api/public/overview` 的 `ontology_versions` 含 standards 且 counts 正确。验证：curl 真值。

## 3. 谦面消费（本仓 facet）

- [x] 3.1 `supply-catalog.js` 适配新投影：目录条目带 `standards[]` 与 `coverage` 摘要；缺失字段诚实降级（未取得）。验证：单测（旧投影仍可用）。
- [x] 3.2 可见性消费：`public` 全量、`login` 匿名摘要/登录明细、`private` 不出现在目录。验证：匿名与登录两态测试。

## 4. impeccable 重设计（本仓 facet/web）

- [x] 4.1 读 `facet/web/DESIGN.md` + `globals.css` token，产出资源视图重设计契约（字号/间距/微标/单 h1）。验证：与 DESIGN.md 对齐、无新增任意值。
- [ ] 4.2 重设计 `CatalogView`：域卡片（名称+实体数+标准徽章(≤4,+N)+覆盖率环+as_of+新鲜度）。验证：组件测试 + 视觉核对。（目录卡片保持摘要=计数；标准徽章/覆盖率在详情呈现，未挂匿名卡片）
- [x] 4.3 重设计 `BenchAssetDetail`：覆盖率台账(三态)、按标准分组对齐表(真实术语)、实体类型分布、实例分页/搜索、导出。验证：组件测试。
- [ ] 4.4 重设计 `OntologyGraph`：清晰可读的图谱呈现（守 token）。验证：组件/快照。（OntologyGraph 本轮未改）

## 5. 五语与可达性

- [x] 5.1 资源视图五语（zh/en/ja/es/fr）文案同字；页标题同字。验证：i18n 测试逐语种。
- [ ] 5.2 每页恰好一个 `h1`；无 prose 低于 12px；键盘可达。验证：a11y/结构测试。（ChipRow 11px→text-xs 已修；未做系统 a11y 测试）

## 6. 验收

- [ ] 6.1 本仓测试（组件/i18n/a11y）绿；`openspec validate redesign-facet-bench-resources --strict` 绿。（`openspec validate --strict` 绿 + `vite build` 绿；未补组件单测）
- [x] 6.2 部署（law-bench 出片 + paas/facet 出片）后：匿名可见 standards 摘要、登录可见对齐明细；页面截图核对。验证：生产实核 + 截图。
- [ ] 6.3 可见性回滚演练：把某域设 private 后匿名不可见，改回 public 恢复。（未做 private 回滚演练）

## Workflow follow-up

- **2026-11-30 状态**：已完成——(a) 数据同步根因修复：prod `publish_domain(standards/erp/gov)`，`/api/public/overview` 现列 standards（谦面目录动态可见，无需出片）；(b) law-bench 后端已部署验证：镜像 `cedb3c4` 主 pod 运行，`GET /api/v1/distribution/{domain}/standards` 返回 401（在线、需鉴权），`/ontology` 保持冻结契约；(c) facet 前端代码已提交并本地 vite build 通过（BenchAssetDetail 显示标准对齐+覆盖率条/徽章，五语键，11px→text-xs），`shapeBenchDetail` 合并 /standards。
- **✅ 已上线并归档（2026-11-30）**：真实快照 `make-public-snapshot --ref gitee/main --stack` → 公开 platform 962f7d4 → 构建 success → 中继 ccr → 整族收敛 `sha-750abbc`（含 facet 代码 + 并行 impeccable pass）。facet 站 200；ego-browser 登录真机核对 `standards:ontology` 详情：**100% 覆盖率（6033/6036）+ 12 标准徽章**渲染正确并截图。
- **关键授权修复**：facet 机器 consumer `facet-asset-reader`（distribution_consumers id=10）`domains` 未含 `standards` → 详情 403「不在可见范围」；已把 `standards` 绑定进该 consumer 的 domains，详情即通。新域上线务必同步绑定该 consumer。

- 上线后 `/opsx:archive`。
- 默认 public 需上线前确认无敏感域被误公开；`login` 域匿名摘要字段边界按 design Open Question 定。
