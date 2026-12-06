# Design: surface-shared-workspace-across-entries

## Context

动机见 `proposal.md`。地基（已存在，不重复）：
- `shared-agent-workspace` 能力（已合 main）：`fd-workspace`（本地 CLI/文件认领）/`fd-workspace-service`（多租户 HTTP + HMAC token + 租户隔离）**同一份 core**；`fd-workspace-gateway` 共享模型口；萬星借用契约 env `WORKSPACE_SERVICE_URL`/`_TOKEN`（第六边界）。
- 壹座 `/machines`（`fleet-machine-console` spec）：配对（六位绑码）、名册、健康派生、期望态收敛（云端存→机器拉→本地收敛环）、`cell_detail` 上报、历史、解绑。**原则：平台不建到机器的实时控制通道**。
- 壹座运行时实体是 **cell**（`always`/`on_demand`/`ephemeral` 居住策略，五态）。

## Goals / Non-Goals

**Goals**
- 三个入口（壹座/谦面/萬星）用**同一数据模型**接入共享工作区，不各自造轮子。
- 用户只需**指定盘地址**，不为"架构形态"做选择。
- 守住壹座三条硬原则：无实时控制通道、上报零内容、本地优先。

**Non-Goals**
- 不做跨工作区的实时协同编辑（CRDT/OT）——认领是"谁写"，不是"同时写"。
- 不改既有单 agent/cell 的非工作区路径。
- 不在本变更里实现三入口全部 UI（先壹座，其余复用协议）。

## Decisions

### D1. 盘 = 用户指定的地址；系统按地址类型路由，不给用户架构选项

用户填 `root`：`/local/path` | `user-host:port` | `ws://<platform>/<id>`。系统据地址决定认领打到哪台宿主、谁付费、离不离线。三者是**同一份 core**，区别仅是 `WORKSPACE_SERVICE_URL`（或本地 CLI）指向哪个宿主。理由：用户要的是"协同"，不是"选部署形态"；把架构复杂度留在系统侧。
- 备选：三套独立产品面（否，重复实现、易分叉）。

### D2. 壹座接入点 = 期望态一个 `workspace` 字段 + 上报一个 `workspace_claims` 数组

不新建"工作区服务"，挂接既有收敛环：
```
云端期望表  workspace: { root, type, members:[cellId] }
   │ 机器拉取（既有节拍，慢，配置）
   v
机器本地收敛环 → 把成员 cell 的 cwd 落到 root
   │ 本地 fd-workspace claim（快，原子，离线可用）
   v
上报 cell_detail 附带 workspace_claims:[{unit,holder,state,age}]  ──► 云端只读展示
```
理由：完全复用既有"云端存配置→机器拉→本地收敛→上报"模式；新增面仅两字段 + 一个 UI 子区。

### D3. 认领权威在盘所在宿主，云端只做观测镜像（混合 = 本地权威 + 异步上报）

**这是"两层打通 + 混合"的正确落地**：云端从不下令认领（守原则①）；steward 盘离线仍可认领（守原则③）；云端看到的"谁在认领"是延迟快照（同 `cell_detail`，样龄过期标陈旧）。不双写、不冲突——认领真值永远在宿主本地原子结果，镜像迟到无妨。

### D4. 上报是纯元数据（守原则②）

`workspace_claims` 只有 `{unit, holder, state, age}`。**绝不**含文件内容/prompt/会话/工具结果。理由：壹座机器段契约明令"本能力 SHALL NOT 上行任何内容类字段"。

### D5. cell 生命周期 ↔ 认领释放矩阵（防锁泄漏）

| cell 迁移 | 对认领的动作 |
|---|---|
| running/always 续期 | renew 心跳 |
| → suspended | release（主动） |
| ephemeral 到期销毁 | release（硬要求，否则死锁） |
| → unbound | release |
| on_demand 静默沉睡 | 不主动 release，靠 TTL 过期兜底 |
| 重新绑定 | 重新 claim（不假定旧锁在） |

释放只撤锁不动数据。理由：cell 会的那几条迁移若无释放，会让单元被"死 cell"永久持有——这是共享盘最危险的失败模式。

### D6. 谦面 / 萬星 复用协议，不重复实现

- 谦面 fleet：`orchestration` 声明里加"本工作区用盘 X + 成员"（已有 `shared-agent-workspace` delta 的 fleet 部分）；
- 萬星：部署时选托管盘（平台卷 + 计量），认领打到平台 `fd-workspace-service`，走既有萬星借用契约。
理由：认领引擎只有一个（`fd-workspace-service`），入口只决定"盘在哪"。

## Risks / Trade-offs

- **跨机共享依赖宿主在线**：盘在 A 机，A 掉线则其他机器的 cell 无法认领 → 设计取舍（本地优先的代价）；用户可选托管盘规避。缓解：认领带 TTL，A 恢复后自然续。
- **cell 释放遗漏 = 锁泄漏** → D5 矩阵 + 红证：每条 cell 终态测试断言认领被释放/可夺。
- **上报快照陈旧被误用** → 样龄标注 + 过期标陈旧（D4 场景）。
- **三入口分叉** → 同一数据模型 `{root, members}` + 同一 service，契约测试钉住 env 名（已在萬星边界做）。
- **与 `shared-agent-workspace` 归档次序耦合**：本变更建在它之上；若它先归档，本变更的 delta 合并要跟上。

## Migration Plan

1. 壹座：期望态加 `workspace` 字段 + 机器详情子区（控制面）；`cell_detail` 加 `workspace_claims`（观测面）。
2. cell 生命周期挂认领释放（D5），带红证。
3. 谦面 fleet 声明复用（已有 delta）；萬星托管盘接入（借用契约）。
回滚：不声明 `workspace` 的机器逐字节等价（红证），回滚即删字段与子区。

## Open Questions

- 工作区成员的"邀 agent"是从机器的 cell 名册选，还是从账号级 agent 目录选（跨机器）？（影响"跨机共享"的 UX，实现前定；不影响本契约行为）
- 平台托管盘的计量口径（按 GB·月 + 认领次数？）——借萬星既有计费，细节归萬星 change。