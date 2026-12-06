# Tasks

## 决策

- **生命周期**：选 **(b) 蓝图对齐实际模型**（`unlisted` + `visibility`），删除未实现的五态机承诺。**不在本 change 内实现五态机**——那是行为变更（新列 + 转移闸 + 订阅者跟新语义），超本文档对齐范围。若产品确需五态机，**须另立行为 change 裁定**（已 surface）。
- **伞文档**：加「已被取代」注记并改写正文，方向和现行 spec / 线上一致。

## 1. 生命周期对齐（择一，记录依据）

- [x] 1.1 选 (b)：`docs/supply-domain-roadmap.md` F0 生命周期行改为实际模型 `list/unlist + visibility`，并注明五态机「未实现，暂缓；行为实现另立 change」。（不实现五态机，见上「决策」。）
- [x] 1.2（原 1.2 即 (b)）——同上，已改写 F0。
- [x] 1.3 spec 与蓝图与实现三方语义一致：`openspec/specs/supply-catalog/spec.md` 无生命周期状态机 requirement（无冲突）；蓝图 F0 现描述 = `gateway/packs.js` 实际的 `unlisted`+`visibility`。

## 2. 伞文档同步

- [x] 2.1 D4/§4 加头部注记「已被 `2026-11-21-front-door-on-facet` 取代并反向：`facet.` 为正门、`agent.` 兼容门 301」并改写正文；§4 信息架构与 W3 波次的域名方向同步；D3 加「已被 `2026-11-21-unify-supply-spine-lineage` 取代（机器面 facet 进程直供）」。
- [x] 2.2 全文档 grep 旧措辞（`agent.` 正门 / `facet.` 退役 / 静态 CDN 直出）逐处标注或改写：§4 IA 图、W3 波次表、§8 风险「agent. 兼容门」均已更正。

## 3. 验收

- [x] 3.1 文档不再与 spec/线上矛盾：`grep -E "agent\..*(正门|升格为)|facet\..*(退役|重定向)"` 仅余「不要改回 agent.」的注记与「agent. 兼容门」的正确表述。
- [x] 3.2 五态机未实现，已在此注记「行为实现另立 change」，surface 给产品裁定。
