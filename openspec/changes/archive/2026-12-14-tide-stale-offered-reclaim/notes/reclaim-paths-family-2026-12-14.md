# 回收路径家族总账（2026-12-14 通夜实证，finddata-90/39 双向核证）

## 四条抽屉（runner 都碰既有行）——卡快照刷新必须全盖

1. **register**（首派）——新行，无冻结面
2. **reclaimAndRegister 的 reclaim**（delete+重注册）——refresh 在入口（7a6fc3215）
3. **skip 保留**（skip_ci_pending / skip_blocked）——refresh 在入口同样覆盖
4. **needs 链 offer**（offerQueuedCards 直接 offer+claim）——refresh 挂接在后（2026-12-14 第三漏面）

前三个入口都过 reclaimAndRegister 头部，第四个不走它——所以 refresh 挂了两处：
入口（第 2/3 面）+ offer 前（第 4 面）。任何**新**的「直接碰既有行」的路径必须
同步挂 refresh，否则行内 card 与 tasks.yaml 会漂移，gate 判旧判据。

## 判据/刷新家族同夜五例（同一形态：判词、状态、快照、回收四者脱节）

1. blocked 同因重跑 → guard skip_blocked
2. ci-only ready 卡 → skip_ci_pending（四状态面）
3. ci-only blocked 卡 → ciWaitGateOf
4. CASCADE 删判词 → dual-read（事件 ∪ evidence_ref）
5. 行内 card 快照冻结 → refreshTaskCard（四路径覆盖）

## 设计边界：refresh 只在「碰行」时发生

卡快照对齐发生在 runner 触碰台账行的四拍（register/reclaim/skip/needs-offer）。
**组合门（ci+acceptance 双缺）的 blocked 卡不落任何 skip 面**——它的碰行时机
只剩两处：rework 腿的 45min staleBlockedImplement（force-redo→入口 refresh），
或操作员 requeue（立即触发入口 refresh）。这是设计边界不是缺陷，但值班时要
知道：这类卡的 yaml 改动生效最慢要等 45 分钟，急就别等。

## 第六家族：plan 来源漂移（2026-12-14 08:20，通夜最深一层）

lane worktree 落后 main 若干提交时，runner 从 **lane worktree** 读 tasks.yaml——
refresh 四路径全部忠实执行，但刷的是旧判据（1.2 判一个主树已删的
no-idle-spin-rounds，四路径全覆盖后仍复现）。修：planPath 优先**脚本所在树**
（orchestrator 主树），worktree 只当 cargo（cwd/代码面）。教训：**「修复不生效」
的第六类原因是修复的输入面来自另一个（旧的）树**——与三时间戳同族，但维度是树
不是时间。

## 复盘头条：「修了没用」排查法 = 时间面 × 数据面

1. **时间面（三时间戳）**：修复 commit 时间 / lane 启动时间 / 快照基座含不含修复。
   2026-12-14 通夜 5 次竞态（28s/59s/2min 级）+ 1 次快照基座全部由此解释。
2. **数据面（源权威性）**：判据/刷新消费的源本身是否权威。plan 来源漂移
   （第六家族：lane worktree 的旧 tasks.yaml）由此解释。

两层都过还红，才是真复发。此即「修了没用先算三时间戳」的完整版。

## 对偶结构：四抽屉（正向：刷新面）× 四守卫面（反向：跳过面）

- 四抽屉 = register / reclaim / skip / needs-offer——每条碰既有行的路径都挂
  refresh（行内 card 对齐 yaml）。
- 四守卫面 = pool / skip / needs-offer / rework——每条会派 lane 的路径都先过
  「树未变 ∧ 目标 blocked/等待」的跳过判据（rework 面 2026-12-14 补齐：
  implementIds 排除 cancelled + 空 redo skip，20 拍 19 次零工作 lane 实证）。
- 新增任何「碰行」或「派 lane」路径时，两面对称补齐，缺一即漏。

## 守卫校准律（2026-12-14 自我纠错一例）

守卫作用面要按「该面派发的命令是否绕过下层守卫」逐面校准：rework 面派发带
`--force-redo`，按设计**绕过** runner 的树未变 skip——所以 rework 的 no-op 判据
只该拦「redo 集为空」（没有任何可派目标），不该拦「redo 全 blocked」（那正是
force-redo 存在的理由：acceptance 永不过的 blocked implement 卡需要重跑）。
over-broad 版本把 add-collector-repo-gates--1.1 饿 5.7 小时。**守卫收得太宽 =
新的饿死源**。

## 责任钢要（写测试时背）

- 任何「等待/跳过」类判据：问清 **MUST NOT 跳过的条件**（真红不得当等待）。
- 任何「碰既有行」的路径：问清 **行内快照与 yaml 对齐在哪一拍**。
- 任何「修了没用」：先算三个时间戳（修复 commit / lane 启动 / 快照基座）。
- 任何 slug/判据输入：用 API 的 workflow 字段，不用 check-run 显示名。

## 附：browser-steps 的 loopback 语义边界（2026-12-14 实测）

cards.yaml 写 `goto: http://127.0.0.1:3210/...` 的验收卡要求**浏览器与被测服务同机**。
steel 迁往集群（cheap-8）后其 loopback 是 pod 自己的——127.0.0.1 目标永远
ERR_CONNECTION_REFUSED（实测 board-usable 3.1 预验）。而把本地板子绑 0.0.0.0
暴露到 mesh 时 local board 面是禁用的（bind_not_loopback_unset），「我的团队」
不渲染——所以 loopback 卡的正确执行面就是**本地 steel**（重启后 /private/tmp
被清，需重建）。

云端面等价验收走公网 URL（cloud-facet-assert-1797208373203 已实证）。
写明**判据形态选择规则**：验收目标在公网 → 任何 steel；目标在本机 loopback →
只有同机 steel。

## 终稿：与 finddata-39 共建的判据类型学（2026-12-14 通夜，双面入账）

纵切（缺陷家族）：①blocked 同因重跑 ②ci-only 四态 ③CASCADE 判词蒸发
④存量坏投影 ⑤legacy 幽灵卡 ⑥plan 来源漂移 ⑦判词不落状态 ⑧卡面三要素冻结
⑨pre_existing_dirt 误拒本卡产出（空壳上产）⑩merge 状态双面残留（blocked/queued）
⑪崩溃型静默（finddata-39 12-14 实证：删了定义留了使用 → NameError，pod 每 15
分钟 Error、CronJob history 有证据、无人读 history——执行面在跑、证据在写、读者
缺席；与 ⑥/「有闸无读者」正交：那两族是判定没送达，这族是崩溃本身没送达）
⑫上层失明（12-14 我实证：runner 支持 legacy 派发且有 placeholders 全链，ignition
清单只扫 tasks.yaml —— 14 个 md-only 在途 change 对四轮全不可见。判据：下层已支持
的能力，上层清单/索引面是否能看到它；同类：维护根的 entries 扫描、board 的 lane
自报。修法在清单层补齐，且补了「全 env-gated 不点火」的守卫面——否则修完即
spawn-and-exit 循环（1643 崩溃族同形）。

横切律：
1. **静默失效律**：任何判不出必须产生可见错误态（not_configured / probe red /
   渲染「无判词记录(灰)」），MUST NOT 落成空白。错的时候看着像「没数据」而不是
   「坏了」是本工作区缺陷的最高频形态。
2. **等待/跳过判据的反例律**：每个 skip 类判据都要回答「什么条件下它 MUST NOT
   跳过」——真红不得当等待（ci status=fail ≠ unknown）。
3. **修了没用 = 时间面 × 数据面**：三时间戳（修复 commit / lane 启动 / 快照基座）
   × 源权威性（消费的源是否权威——plan 来源漂移）。两层都过才是真复发。
4. **保护必须是名单而不是文档**：注释里的「不要删 X」不算防线
   （check-run 名、CASCADE 判词、snap-wt 三次实证）。名单 + 自愈双保险。
5. **基线判据按 scope 分，不按时间一刀切**：本写者的未提交产出不是「别人的脏」。
6. **slug 类判据的输入用 API 字段**：workflow 字段，不用 check-run 显示名。
7. **清扫不得把基础设施当残留**：worktree 卫生的 SAFE 形状与泵锚点重叠——
   防御机制把自己的工作部件当垃圾（与空壳上产同族）。

## 判据的环境输入（2026-12-14 深夜，与 finddata-39 双方确认）

**测试变红先算输入**：时钟 / 时区 / 顺序 / 端口 / 并发都是判据的输入，和「数据源是否权威」并列。
实证：shard4 的 boot-selfheals 在两快照间**实现零 diff** 却一绿一红——fixture 用固定 cron
「30 9 * * 1-5」UTC；08:24Z 跑（窗口在未来，载入改写 interrupted ✔）、09:51Z 跑（窗口已过，
driver 首拍 catch-up 把 fixture 跑成 done）。「修了没用先算时间戳」的另一面：**判据红了先算
环境输入**。修法模式：fixture 的时间锚必须恒在未来（年度窗口）或显式注入时钟，不得依赖跑测时刻。

## 判据域对称律（2026-12-14 深夜，与 finddata-39 对账后的补记）

判据域可以错在两个方向，且两种都表现为「闸在跑、闸是绿的」：

- **域过宽**：快照绿判据读 commit 上全部 check-run（含 schedule 面）→ nightly 红冻结
  52 张无关卡。修：域收窄到 push/workflow_dispatch（filterSnapshotRuns）。
- **域过窄**：蓝图发现闸只读 `domains.json` 注册表（16 条手维护记录），而
  `site-plaza/capability-domains.json` 另有 12 个产品面与它零交集——那 12 个面
  既无蓝图也永远不报缺口。gap=0 不是「全覆盖」而是「只看得见一半系统」。
  这是「闸的取样面窄化」的教科书案例，与状态型静默（坏数据长得像没数据）互补。

**检查法**：给任何闸问一句「它的输入清单是谁维护的、有没有第二个权威清单」。
输入是手工注册表的闸，必须同时量「注册表外还有什么」（capability map、仓内目录、
入口清单），否则假绿无法与真绿区分。

## 测试时钟锚定的复核要求（2026-12-14，finddata-39 机理确认）

「fixture 的 cron 锚到恒未来窗口」还不够——必须复核被测代码的**载入期副作用**：
`PLATFORM_CRON_CATCHUP=0` 只关 make-up 策略，不禁 `importAnchorMs` 在载入时把
nextAt 锚到 lastRun 之后的首个窗口；窗已过则 driver 首拍按普通到期跑掉 fixture。
锚定形状也不是一刀切：`test-fleet-runs` 的 outside-tolerance 用例依赖 2×period
的日频语义，年度窗会破坏它——负例自证驱动形状选择（改为「当前+12h」的日频锚）。
