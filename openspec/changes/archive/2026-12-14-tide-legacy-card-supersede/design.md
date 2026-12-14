# Design: tide-legacy-card-supersede

## D1 为什么不删行

台账是审计面：`cancelled` + `task.legacy_card_superseded` 事件保留了「这张卡存在过、
被谁替代」的事实；deleteTask 会把轨迹一起抹掉，而正是轨迹让下一轮排查不必再
考古（本夜三小时就耗在这类考古上）。

## D2 判据取「兄弟行存在」而不是「plan 文件存在」

plan 文件声明的卡还没注册时（first-dispatch 未跑），分卡体系尚未建立——此刻
supersede 会让 change 在导入期意外失去唯一卡。兄弟行在台账出现才是「分卡已生效」
的证据。

## D3 inspect 与 drive 双轨（同 stale-offered 先例）

inspect 治存量（一次清理 15 张），drive 侧过滤防新增窗口期的拉起浪费。
同一判据函数两处复用，测试对真台账复跑。
