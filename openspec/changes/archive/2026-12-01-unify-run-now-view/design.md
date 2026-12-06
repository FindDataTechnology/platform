# Design

## Context

既有读取面：
- `GET /api/fleets` → `fleets[].openDecisions`、`state`、`memberCount`（Siderbar 已用其汇总）。
- 待办 `InboxPage`：等你/在途 + 批量处理 + lane 错误 + receipts（已是"什么需要你"）。
- 房间「运行」：`RunRow` 的结构化汇报 + `isAbnormalReport`（异常判定已有单一定义）。
- 舰队详情 `health`：onDuty/paused/vacant/failing/budgetPressure。

## Goals / Non-Goals

**Goals:** 一屏给出 在跑/等我/卡住 三类；复用既有读面；每源独立降级；可点进对应面。

**Non-Goals:** 不做实时推送/WebSocket 新通道；不重写各面；不做历史分析（只看「此刻」）；不新增重型后端聚合（除非探查证明必要且单独评审）。

## Decisions

- **D1 落点在待办顶部一个「此刻」区块。** inbox 已是"什么需要你"的 hub；在它顶部加一块聚合，避免再造一个导航面。理由：信息架构一致、成本低。替代：独立 Now 面（更显眼但多一个面，先不做）。
- **D2 三桶：在跑 / 等我 / 卡住。** 每桶取既有源：
  - 在跑：fleets `state==active` 计数 + 房间运行中行（若可轻取）；
  - 等我：inbox 等你 count + fleets openDecisions 合计；
  - 卡住：fleets `health.failing>0` / `budgetPressure` / inbox lane errors。
- **D3 每桶可点进。** 点「等我」进 inbox/舰队决策；点「卡住」进对应失败面。只做导航，不在此面直接操作（避免重复动作面）。
- **D4 独立降级。** 任一源请求失败只置该桶为「未知/缺席」，其余照常；整块在全部源皆空时显示解释性空态。

## Risks / Trade-offs

- **口径新鲜度不一**（inbox vs fleets 刷新节奏不同）→ 显示"截至 HH:MM"，不假装实时。
- **聚合带来额外请求** → 复用面板式短缓存（~30-60s），进入 inbox 才拉。
- **数据是否够**未证实 → 见 Open Questions，先 spike。

## Open Questions

- 是否存在**统一聚合**的现成读取（gateway 的 ops 面 / ready 探针）？若无，inbox 顶部各自拉 3 个源是否可接受？→ 实现前先探（spike task）。
- 房间「运行中行」能否轻取（不拉整房间历史）？→ spike 确认。
