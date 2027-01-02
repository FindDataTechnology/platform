# facet-mobile-dispatch Specification

## Purpose
手机经 FACET 把任务派给壹座执行的控制面契约：一个手机可调的派活入口、一条把执行实况送回手机的流、待你拍板的回流、以及完成/待批时的推送通知——同时钉死"手机不直连执行体"的边界。

## Requirements

### Requirement: 手机经 FACET 派活，不直连执行体

手机派活 SHALL 只调 FACET 的 dispatch 面（控制面），由 FACET 驱动壹座执行；手机 MUST NOT 直接向 cell/fleet 发起执行写操作。派活请求 SHALL 携带账号身份（复用 device-pairing 的 app token）与目标团队/pack；FACET SHALL 以 run-bridge 的既有语义（`castFromTemplate` 幂等 by owner+pack，再 `start`）驱动执行。

#### Scenario: 派活走控制面
- **WHEN** 手机对一个已安装的 pack 派一项任务
- **THEN** 请求落到 FACET dispatch，FACET 据 owner+pack 建/取舰队并开跑，手机全程不直接调执行端点

#### Scenario: 幂等不重复铸
- **WHEN** 手机对同一 (owner, pack) 重复派活
- **THEN** FACET 返回同一舰队（run domain 的 `/from-template` 去重），不重复铸造

### Requirement: 执行实况回到手机

派活后手机 SHALL 能订阅该次执行的实时流（经 FACET 转发的 AG-UI SSE 或等价通道），按序渲染执行事件；断线 SHALL 可重连并按序号回补，MUST NOT 因断线丢失已呈现内容或重复。

#### Scenario: 实时看到执行
- **WHEN** 手机派活后订阅执行流
- **THEN** 任务的回合/工具/状态事件按序到达手机并渲染

#### Scenario: 断线回补
- **WHEN** 手机在流中途断线后重连
- **THEN** 它按 run domain 的 seq 回补缺口，不漏不重

### Requirement: 待批项回流并可拍板

需要主人裁定的事项 SHALL 能被手机列出并拍板；拍板 SHALL 走既有 `answerDecision` 端点（approve/reject/reopen/amend）；列出的计数 SHALL 采用 owner-only 口径（与 web/desktop 的角标同一口径，MUST NOT 取含 deputy 的全量）。

#### Scenario: 手机上拍板
- **WHEN** 一次派活产生待主人裁定的事项
- **THEN** 手机可列出该事项（含批准后果文本）并拍板，结果写回该车道既有端点

#### Scenario: 口径一致
- **WHEN** 手机读取待批计数
- **THEN** 该计数等于 web/desktop 角标（route=owner 的 open），不是含 deputy 的全量

### Requirement: 完成与待批经自建长连接送达手机（不依赖外部推送云）

一次派活完成、或产生需要拍板的事项时，FACET SHALL 经手机与 FACET 之间**已有的长连接（SSE/WS）**把事件送到在线手机；MUST NOT 依赖任何外部推送云（Expo Push / FCM / ntfy / 聚合服务）。App 离线或进程被系统杀掉时，SHALL 诚实降级为"下次打开轮询收件面"（`GET /api/facet/mobile/inbox`），MUST NOT 假装已推送。iOS 的系统级后台推送若启用 SHALL 走 APNs（不经 FCM），且其在 Apple 账号具备前如实标注未启用。

#### Scenario: 在线即达
- **WHEN** 一次派活结束时手机处于在线（长连存活）
- **THEN** 完成事件经既有长连接即时到达手机，不经过任何外部推送服务

#### Scenario: 离线诚实降级
- **WHEN** App 离线或进程被系统杀掉
- **THEN** 事件不伪造成"已推送"；用户下次打开时从收件面轮询到结果

#### Scenario: 不假装外部推送已配
- **WHEN** 未配置任何外部推送通道
- **THEN** 系统不声称具备"杀进程后台推送"能力，只提供在线即时 + 离线轮询两条真实路径

### Requirement: 派活不可用如实说明

当目标 pack 未安装、fleet 无法铸造、或身份缺失时，dispatch SHALL 如实返回 `not-deployed`/`pack_missing`/`unauthorized` 等可读状态，MUST NOT 返回"已派活"的假成功。

#### Scenario: pack 缺失不假装
- **WHEN** 手机对一个未安装的 pack 派活
- **THEN** FACET 返回 `not-deployed`（附原因），手机如实呈现，不显示为已在执行
