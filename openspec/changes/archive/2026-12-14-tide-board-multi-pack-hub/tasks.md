# 任务：tide-board-multi-pack-hub

> 依据：蓝图 `product-blueprints/tide-dashboard.yaml` us-many-pack-dashboards（ac-mpd-1..3）。

## 1. 实施

- [x] 1.1 看板总览 `#/fleets?view=boards`：按 pack 分组列出带看板的已装 pack；与 tide 人工看板分块标来源；装卸跟随

  验证：`node --test facet/web/src/board-hub-model.test.mjs` → 6/6 pass（ac-mpd-1 三 pack 三组、无 dashboard 排除、来源分块、两 pack 负例不串组不冒充、装卸跟随、空安装）。

## 2. 审核

- [ ] 2.1 审核

## 3. 验证

- [ ] 3.1 验证：3 pack → 3 组、边界、生命周期
