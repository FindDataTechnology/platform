# Design

## Context

见 proposal.md — Why。实现形状由事实决定：

- `notifications` 表与读面（`/api/notifications`、inbox 的 `readNotifications`）完整；**零读面改动是硬指标**（spec 已写）。
- 通知存储的既有入口是 `createNotificationStore`（`lib/broadcast-store.js:161`）——接收 `{db, now, newId}`，写入行。tide 通知复用它，不新造 store。
- 调用点：dispatcher 的 settle 后（`server/tide-dispatch.js` 已有 gate verdict 与 task 对象在手）、cancel 路径（tide-task-cancel 事件处）。
- recipient：local=`owner@local`（board-dispatch 的 `LOCAL_OWNER_EMAIL` 常量已有）；hosted 从注入的 fleet owner 解析。

## Goals / Non-Goals

**Goals:**
- 三终态一行通知，inbox 零改动自动透出
- 台账权威、通知尽力、失败 warn 可见
- recipient 注入式
- 不碰 broadcast 拉取与表结构

**Non-Goals:**
- 不做外发通道（邮件/IM/Webhook）——inbox 行先行，推送另议
- 不做频率/聚合（只发终态，天生低噪）
- 不做已读同步（复用既有 read 端点）
- 不做 wave 级汇总通知（二期）

## Decisions

### D1 复用 createNotificationStore，不新写 INSERT

**选择**：`lib/tide-notify.js` 的写函数内部 `createNotificationStore({db})`，调用其既有 create 路径。

**理由**：表的写入约定（id 生成、state 默认、字段校验）只有一份；新写 INSERT 是第二份真源。

**备选**：直接 INSERT——被否（绕过既有 store 的校验与默认值）。

### D2 通知在台账事务之外，失败不回滚

**选择**：任务结算事务提交后，调用方再发通知；notifier 内部 try/catch，失败 warn。

**理由**：spec 的「台账权威」；同一事务内写通知会让「通知表坏了」变成「任务结算失败」。

**备选**：同事务——被否（耦合错误域）。

### D3 纯函数 + 薄写函数

**选择**：`buildTideTerminalNotice(task, event, owner)` 纯函数（返回行形状，可单测）；`notifyTideTerminal({db, task, event, owner})` 薄写 + try/catch。

**理由**：形状与触发判定全在纯函数里可测；写侧只有 I/O。

### D4 三终态的判定用事件而非状态比较

**选择**：触发点挂在「结算动作」上（dispatcher 已经知道 verdict；cancel 已经知道原因），不靠扫描 status 变化。

**理由**：扫描会漏（比如 reconcile 回写的 done 不该发通知——它不是「刚完成」）；动作点精确。

**备选**：ledger 钩子——被否（lib 层不该 import 通知模块，layering 反了）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| recipient 判定在 hosted 复杂（fleet owner vs 操作人） | 参数注入；hosted 路径先取 fleet.owner，无则 401 缺省不写并 warn |
| 通知行膨胀（每个 terminal 一行） | 只发终态；inbox 有既有保留期/已读语义 |
| reconcile 回写的 done 误发 | D4 用动作点：reconcile 不调 notifier |
| 既有 broadcast 测试受影响 | 零读面/零表改动；测试只加不改 |

## Migration Plan

1. `lib/tide-notify.js` + `tide-notify.test.js`（形状/三态/中间态不发/失败 warn）。
2. dispatcher 接线（blocked、done-with-pass 两处）。
3. cancel 接线（依赖 tide-task-cancel；没落地时先接两态）。
4. 集成测试：真结算一次 → inbox 出现行。
5. 归档；主 specs 增 `tide-terminal-notify`。

## Open Questions

- hosted 的 recipient 取 fleet owner 还是触发操作人——默认 fleet owner（团队级通知），如需要「操作人级」另议。不阻塞实施。
