# Tasks — attribute-turn-by-session

## 1. 服务端回合令牌

- [x] 1.1 `fleet-runs.begin()` 生成本轮 `turnToken`（随机、不可猜），存进句柄，`unregister` 时清除
- [x] 1.2 新增 `turnByToken(token)` 查询；过期/未知返回 null
- [x] 1.3 `renderFleetIdentity()` 增加 `turn_token=` 段（缺令牌时输出与今天逐字相同）

## 2. 归属解析

- [x] 2.1 `resolveAttribution` 新增第一优先级 `turnToken`（命中且该回合在飞 ⇒ 采纳）
- [x] 2.2 七处调用点全部转发 `req.body?.turnToken`
- [x] 2.3 令牌不唯一/过期 ⇒ 落回既有优先级，不猜

## 3. 工具面

- [x] 3.1 `decision_queue` / `decision_resolve` / `decision_escalate_to_owner` / `auditor_submit_verdict`
      / `report_status` / `escalate` 接受 `turn_token`，经唯一出口 `bridgePost` 回传
- [x] 3.2 提示词告知「把本行里的 turn_token 原样带上」，且写明这是服务端写入、不要改写
      （落在起轮的 prompt 组装处，不写进各岗模板：模板是 DB 行、只覆盖已建岗，而这句话必须对每一轮、每个岗、含将来新建的岗都成立）

## 4. 守卫

- [x] 4.1 单测：令牌命中 / 过期 / 伪造 / 与自报身份并存时的优先级
- [x] 4.2 路由级：worker 形态（无 header、无 env）下凭令牌读到队列
- [x] 4.3 证明能红：撤令牌优先级 ⇒ 用例失败
- [x] 4.4 既有全套件绿

## 5. 规格与实证

- [x] 5.1 `openspec validate attribute-turn-by-session --strict`
- [x] 5.2 归档并逐个 validate 本 change 触及的能力（`agent-fleet-report-lane`；工具面守卫由单测钉住）
- [x] 5.3 出片后实证（sha-3a4ceaa，2026-11-14 07:40Z 起）：
      - 令牌通道确实在线上生效：`member_turn_events.detail` 出现
        `{"attribution":{"source":"turn-token",…}}`（cell 车道，23:40:45Z 一轮）。
      - worker 车道这一轮**不再需要**令牌兜底：同窗口 35 轮凭 `self-report` 即正确归属，
        6 小时内 0 例 `attribution_ambiguous`（唯一拒收是 6 次 flood 配额，与归属无关）。
        令牌因此是「自报失效时的第一优先级」，而不是唯一通道——这是设计预期，
        不是未验证：它的命中路径由单测与路由级用例钉住（R2.1/4.1/4.2）。
