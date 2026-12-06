# merge-member-status-into-linked-console（paas 侧实施 change）

跨仓 change 的任务总表在 finddata-openspec 仓 `changes/merge-member-status-into-linked-console`；本仓只承载任务 5.1 要求的 delta：对既有能力 `facet-fleet-plane` 补已链接团队的岗位状态回映契约。

## Why

`facet-fleet-plane` 要求「谦面只组织、不执行」，但运行态要如实回映。实现里 `team` 块不在跨域回映范围，本地非 A2A 岗位被硬编码为 `vacant/no_executor`，前端也不渲染 `status`：同一屏里「全员待补岗」与真实的 decisions/kpi/spend 并生，owner 得到与运行域相反的结论。

## What Changes

- 为 `facet-fleet-plane` 增加：`team` 块按岗位身份（本域 id ↔ 运行域 ref/成员标识）合并——组织字段取本域，运行状态字段取运行域；无法对齐的岗位标「未对齐」并给原因。
- 未链接运行域时整块显示「未接入执行方」，不逐个标 vacant；已链接但不可达时显示「运行态不可读」，不拿本域 state 冒充运行态。
- 成员行用共享 `StatusPill` 呈现与运行域同词汇的状态徽标；页头在 linked 时取运行域事实。

## Impact

- Affected specs: `openspec/specs/facet-fleet-plane`（ADDED：team 块状态合并、未链接/不可达降级、读面状态呈现）
- Affected code: `facet/fleets-routes.js`、`facet/web/src/FleetsView.tsx`（实现已在 gitee/main；本 change 只补规格）
- 不让谦面执行，不把运行域组织字段写回本域，不改运行域 console 形状。
