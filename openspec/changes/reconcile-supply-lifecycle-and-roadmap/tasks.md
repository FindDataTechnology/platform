# Tasks

## 1. 生命周期对齐（择一，记录依据）

- [ ] 1.1 选 (a) 实现五态机：`packs`/`pack_versions` 加 status，draft→gated→listed→deprecated→retired 与转移闸，映射现有 unlisted/visibility；或
- [ ] 1.2 选 (b) 改蓝图 F0：把状态机描述改为实际 list/unlist + visibility，删除未实现的五态承诺。
- [ ] 1.3 无论哪条，spec 与蓝图与实现三方语义一致，记录裁定依据。

## 2. 伞文档同步

- [ ] 2.1 `paas/docs/supply-domain-roadmap.md` D4/§4 加头部注记「已被 2026-11-21-front-door-on-facet 取代：facet. 为正门、agent. 兼容门」并改写正文；D3 加「已被 2026-11-21-unify-supply-spine-lineage 取代（机器面 facet 进程直供）」。
- [ ] 2.2 全文档 grep 旧中心措辞（agent. 正门/facet. 退役）残留，逐处标注去向。

## 3. 验收

- [ ] 3.1 文档不再与 spec/线上矛盾；`grep "agent.finddatatech.cloud.*正门"` 有「已被取代」注记。
- [ ] 3.2 若选 (a)，行为实现另立 change 并在此注记链接。
