# 验收证据 — 2026-11-20/21

## Change B: fix-cold-open-stuck-skeleton

**CI 实跑（公开仓 run 44760264627, shard 6）**
```
✔ B1 a sessions broadcast during a pending switch does not steal the view
✔ B1 a sessions broadcast during a pending NEW session does not steal the view
✔ B1 the cold deep-link frame order that used to strand the skeleton
✔ B1 an unrelated session_loaded cannot outrank the switch target
✔ B1 with no switch settling, a sessions broadcast still updates the view
✔ B1 a sessions frame without a current leaves the view alone
6/6 pass
```

**红证**（撤守卫后）：3 条守卫用例转红（`列表帧后 cur=Y → X`），3 条对照用例仍绿。
判据有区分度。

**真机复现**（运行中的服务，扣住 `session_loaded` 制造确定的 pending 窗口）

```
t=1233ms  骨架屏=1，pending 窗口确定存在
          注入列表帧（current=other-live）
          → 骨架屏仍=1，视图未被偷
          放行被扣住的 session_loaded
最终      骨架屏=0，顶栏 = 目标会话标题   ✓
```

### 收益的如实修正（2026-11-21 调查后）

这条修复**不是**「冷开卡死」的充分原因。真实帧序里服务端在 `session_loaded` 之后
补发一条 `session_changed`（`server/ws.js:1304`），它无条件把 `currentSessionId`
设回目标 id —— 那条兜底会纠正视图。

所以正确表述是：列表帧在 pending 窗口内偷视图这个缺陷是真的（store 层红证可证），
但它被 `session_changed` 兜住；此前把「十次里撞一到两次骨架屏」归因到这条路径，
**证据不足**——那两次失败没有抓到当时的帧序。

这条修复仍然有价值：它让「切换落定与否」由该切换自己的终局事件决定，不再依赖
一条来回复位的补帧。

### 曾怀疑、调查后判定不是缺陷的一条（撤回）

「切换落定之后，后续列表帧仍会把视图改回服务端的 live session」——
store 层测起来确实如此，但那是因为测试**伪造**了 `current: "X"`。

真实路径：`current` 在所有 WS 发送点都来自 `ws.viewedSession`（本连接视角），
仅在本连接尚未认领会话时才回落到全局 live session（`server/ws.js:367/449/1139`、
`server/context.js:432`）。有 auth 的多用户部署里各连接拿到的是自己的会话。
cron 回合不改 live session（它用自己的 child session 直接 prompt，
`currentSessionId()` 只在 `switch_session` 与 prompt 派发两处被写）。
**故该路径在真实环境下不存在，不修。**

## Change A: slim-session-list-feed

**真库量化（data/app.db，只读，2026-11-21 复核）**
```
chat_sessions 总计    6,867 行
  自动化会话          6,824 行
  人工对话               43 行
```

**真机实测（运行中的 localhost:3000，跑的是新代码）**
```
GET /api/chat-history/sessions  →  44 行，自动化会话 0 条   ✓
WS sessions 帧                  →  11,735 字节（此前 1.65 MB）
```

**帧体积推算（按真库行形状序列化）**
```
全量帧 2.00 MB  →  过滤后 12.9 KB   （158x）
```

**CI 实跑（run 44760264627, shard 3）**
```
✔ 5.5 repeated refreshes do not grow with the number of automation rows
8/8 pass（含 5.5 修 id 撞车后）
```

## 已知不在本改动范围内的红（main 基线自带）

1. `test-ship-readiness.mjs` negative control 缺 pull_request 豁免 —— 该闸本意是
   拒绝从分支出片，其测试却要求分支必须绿，任何 PR 都过不了。
   失败原因在基线更新前后变了（`无法解析 gitee/main` → `HEAD 与 gitee/main 分叉`），
   变化本身证明 `334b679c9` 的修复生效。
2. 6 条 lint 欠账：`test-claim-cross-process-kill` / `test-zhiyu-attachments` /
   `test-zhiyu-guest-voice` / `test-fleet-templates`，来自 `a8e87ab97 feat(zhiyu)`。
   证据：在 `gitee/main` 上直接跑 biome 同样报 2+2+2 条。
3. 26 条既有单测失败，跨 8 分片，已与 main 的同类 run 逐分片比对，逐条对应。

## 上产路径

改动通过 `feat/plaza-admission-by-visibility` 并入 `gitee/main`
（`5c4c0d251` / `1b34baf8d` / `25d1d6ef6`），并已同步到公开仓
（`git cat-file -e` 逐文件核验 + 运行中服务实测）。
