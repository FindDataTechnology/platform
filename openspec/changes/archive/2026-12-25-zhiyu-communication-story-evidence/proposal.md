---
stories:
  - us-zc-one-table
  - us-zc-no-duplicate
---

# zhiyu-communication 故事证据：2 条 ready 故事 · 3 场景

## Stories

- us-zc-one-table
- us-zc-no-duplicate

## Why

zhiyu-communication 蓝图里 `us-zc-one-table`（站内/IM/网站同一个在场）与
`us-zc-no-duplicate`（消息重放不重复处理）已是 ready，但没有挂任何 change，
也没有可执行的场景证据生产者——蓝图无法把它们判成 verified。

现有实现在代码里已经有对应机制（同一 room 时间线 + IM 群桥入站/反输面、
`bridge_unreachable` retryable 503 + `im_delivery_failed` 房间事件、
`claimBotEvent` 重放去重），缺的是把它们写成可复跑的判据并走完 Tide 证据链。

## What Changes

1. `scripts/test-zhiyu-comm-stories.mjs`：3 条场景判据（真实 HTTP 路由 + 真实
   SQLite store + 真实 cell bridge / bot-events 路由，不用静态 grep 冒充行为）。
2. `acceptance.yaml`：3 条 dotted 场景声明。
3. 蓝图 `product-blueprints/zhiyu-communication.yaml` 两条 ready 故事双侧登记
   （`links.changes` 挂本 change，v5）。

## 判据口径

- `us-zc-one-table.A1`：同一用户经站内空间与 IM 群桥分别在**同一个 room**说话，
  两条消息落在同一份时间线/成员在场集合；agent 回答是同一批 room 行，站内
  `/messages` 与 IM 反输 `/events` 读到同一批 seq，IM 原话不回响。
- `us-zc-one-table.A2`：桥断连时入站抛 `bridge_unreachable`/retryable 并由
  bot-events 答 503（绝不落到站内/legacy 回合冒充成功）；出站 3 次失败后经
  真实 gateway 在房间落 shared 系统事件，明说「第 N 条回答没能送到 IM 群」，
  不伪造 agent 回复。
- `us-zc-no-duplicate.A1`：同 binding + 同 platformMessageId 经真实
  bot-events → cell bridge → gateway 重投两次，第二次只答 duplicate，只产生
  1 条人类消息、1 次路由、1 条回复、1 个 IM guest 席。

## 待办

- [x] 探针 3 场景真实锚（`node scripts/test-zhiyu-comm-stories.mjs --all`）
- [x] 蓝图双侧登记