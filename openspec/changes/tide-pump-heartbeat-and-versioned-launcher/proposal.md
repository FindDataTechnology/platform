# Proposal: tide-pump-heartbeat-and-versioned-launcher

## Why（2026-12-19 01:44 实测，泵停摆 82 分钟无人发现）

派发泵（`~/.facet/dispatch/launcher.sh`，launchd `cloud.finddata.tide-dispatch`）在
00:35 后完全停摆，取证三条：

1. `pull-plan.json` 82 分钟未更新、`tide-drive.log` 69 分钟未动，62 张 ready 卡
   （含 `fix-ci-ci-20261218--1.1`，CI 唯一红的修复卡）无人派发；
2. launcher 进程仍活着（launchd `state = running`）——**KeepAlive 只管崩溃，不管
   挂起**；主循环卡在 `launcher.sh:134` 的无超时 `git fetch gitee main`（TICK%50
   的 ff-only 同步），网络抖动时 fetch 可永久挂起，整泵冻死；
3. 没有任何探针读「泵还在拍吗」——面板、reader、夜间协调者全靠撞见日志陈旧才发现。

更深一层：`launcher.sh` 只在 `~/.facet/dispatch/`，**无版本控制、无 diff 审查、
无部署记录**。今晚它被手工打了两次补丁（timeout 60 包住无界 git 调用），而这两次
修改只存在于本机这一份文件里——换机、重装、并行会话都看不到。

## What Changes

1. **launcher.sh 入仓**：真源移入 `scripts/tide-launch.sh`（paas-tide 仓），
   `~/.facet/dispatch/launcher.sh` 退化为一行 `exec bash <repo>/scripts/tide-launch.sh`
   （或 launchd plist 直接指向仓内路径）。机器面与 git 面一致，改泵要走 change。
2. **心跳文件 + 探针**：launcher 每拍写 `~/.facet/dispatch/pump.heartbeat`
   （epoch ms）；新增 `scripts/probe-pump-heartbeat.mjs`（四态：alive/stale/dead/
   unreadable，stale 阈值 = 3 拍），挂 launchd 每 5 分钟一次，红则经既有告警
   通道（delivery.channel）发通知并落 `~/.finddata/hygiene-reds.log`。
3. **所有网络侧 git 调用带超时**（本夜已手工补的 `timeout 60` 进仓内版本）：
   fetch/push 一律有界；超时算「这一拍失败」不算「泵死了」。
4. **drive 轮次自带 watchdog**（可选二档）：`timeout $DRIVE_CAP` 已保护 drive
   单轮（420s），但 launcher 主循环本身无看门狗——心跳探针（2）就是它的读者。

## 判据

- 负例自证：`kill -STOP` 一个 launcher 后 5 分钟内探针必须红并产出具名告警行；
  恢复后下一轮转绿。
- 仓内 `scripts/tide-launch.sh` 与机器面 diff 为空（部署判据）；plist 指向仓内路径。
- 人为注入一次 `git fetch` 挂起（如 iptables DROP 远端）→ 主循环下一拍照常推进
  （timeout 生效），心跳不断。

## Impact

- `scripts/`（新增 launch 脚本与探针）、`~/.facet/dispatch/`（心跳文件）、
  launchd plist（指向变更）、`fd-infra-deploy` 不动（本机自管面）。
- 不引入新依赖；心跳探针复用 `scripts/lib/` 的退出码约定与 hygiene 红日志格式。

## Stories

story: none

story_exempt_reason: "纯工具/测试基建：派发泵的活性探针与入仓——机制面，不承载产品故事。"
