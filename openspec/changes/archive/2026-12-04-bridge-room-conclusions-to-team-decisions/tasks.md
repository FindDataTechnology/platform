# Tasks

## 1. 基线

- [x] 1.1 在基于 `gitee/main` 的 worktree 动手。验证：HEAD 等于当前 `gitee/main`。
- [x] 1.2 复现断点：房间决策端点只 resume AG-UI；`promoteRoomConclusion` 只写知识草稿；`zy_rooms` 无 fleet 绑定。写进 `evidence.md`。

## 2. 房间→团队绑定

- [x] 2.1 `gateway/zhiyu/store.js`：`zy_rooms` 增可空 `fleet_id` 迁移；读写面暴露绑定。
- [x] 2.2 绑定入口（团队账户创建房间时带入，或房间设置里显式选择）。验证：未绑定房间不显示晋升动作。

## 3. 晋升端点

- [x] 3.1 新增「房间结论 → 舰队决策项」端点，复用 `promoteRoomConclusion` 的幂等/溯源形状：来源键 `zhiyu:<roomId>/<seq>`。
- [x] 3.2 写入走 `server/fleet-decisions.js` 的唯一写面，决策项 metadata 带 `{source, roomId, seq, participants}`；**pending，不自动执行**。
- [x] 3.3 房间侧记录 `promotedDecisionId`；重复晋升幂等。
- [x] 3.4 授权：房间所有者或该队主人；未绑定/跨队拒绝。

## 4. 前端

- [x] 4.1 房间结论卡加「提交给团队决策」动作（仅绑定房间）；成功后显示已提交的决策 id/状态。
- [x] 4.2 五语文案。

## 5. 测试与验收

- [x] 5.1 端到端：晋升 → 决策项出现 → 主人 approve 流转。
- [x] 5.2 幂等：重复晋升不增项。
- [x] 5.3 负例：未绑定/跨队/非授权被拒。
- [x] 5.4 本机只跑受影响单文件；全量交 CI；等公开 CI 绿后再归档。
