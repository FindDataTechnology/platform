# Design

## Context

九大领域已有分散的 fleet 模板：ERP、投研、识律、跨境、电商、教育、行业监测、潮汐研发、晨报等；其中不少通过 facet 市场发布，但大多只证明「可安装」，不能证明「持续值守」。现有 morning-brief-fleet 提供四判据探针和 chain-probe 登记样板；真实舰队实例化走 `POST /api/fleets/from-template`，读面在 wire-build / decisions，定时读者走 k8s CronJob 或 CI。facet/cheap-8 近期不稳定，因此所有判据必须区分 EXIT=1（真不达）与 EXIT=2（基础设施判不出）。

## Goals / Non-Goals

**Goals:**
- 让「多支团队持续工作」变成跨九域、可枚举、可机检的运行面。
- 复用市场包、四判据探针、chain-probes 机制，不另起第二套协议。
- 先做到每域一支真点火舰队，再逐步扩到更多场景。

**Non-Goals:**
- 不把 163 个能力包全部变成舰队；能力包本身不等于持续工作。
- 不改 ArgoCD / 平台调度内核；本 change 只消费已有 `from-template`、wire-build、decisions、chain-probes 能力。
- 不在本 change 中完成全部九域生产 24×7 值守 SLA；目标是每域真点火一轮 + 定时读者就位。

## Decisions

- **每域先选一支代表舰队**：从已有 market fleet pack 中选，缺则新铸；选择标准是已有角色/KPI/persona 最接近该域值守闭环。这样最小改动就能证明「九域都能持续工作」。
- **复用 morning-brief 四判据**：报数 / 草稿产物 / 汇总页数字 / decisions；领域差异只映射槽位与产物标题，不改判据结构。
- **真实例化为准**：`probe_only` 是合法中间态，`electrified` 必须有定时读者且成功一轮；模板存在不计覆盖。
- **跨领域覆盖矩阵作为单一读面**：列出 domain / packId / fleetId / cron / KPI / probe / 最近 verdict，便于人读和闸机检。

## Risks / Trade-offs

- [已有模板 persona 未必产出 wire-build 约定的标题/槽位] → 先跑一轮真点火，按真实输出收敛 persona / KPI 映射；不硬套晨报文案。
- [facet / cheap 集群不稳定] → 探针 EXIT=2 明确判不出，不误报 pass；重试走真 API 状态。
- [定时读者成本] → 每域一支、低频率 cron；试点阶段可用 CI workflow 读者。
- [九域语义不齐] → 每域只选一支代表舰队，不要求该域所有场景都持续值守。

## Migration Plan

1. 盘点九域候选 fleet pack，确定 packId 和缺口。
2. 缺模板的域先 cast/validate/发布；已有模板只补 KPI / decisions 契约。
3. 在测试 cell 真实例化、手动点火一轮，跑探针得到真判据。
4. 装读者并跑通一轮，只有此时把 chain-probes 条目标 `electrified`。
5. 回滚：暂停读者、把 state 退回 `probe_only`、归档实例；不删除已发布 pack。

## Open Questions

- 九域代表舰队的候选清单需在实施阶段以 facet 市场实时清单为准（本地模板可能漂移）。
- 哪些域可复用既有 CronJob 读者、哪些需要新增 CI reader，取决于生产 cell 的现有调度清单。
