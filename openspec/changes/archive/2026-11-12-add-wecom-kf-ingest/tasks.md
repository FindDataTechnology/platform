# Tasks — add-wecom-kf-ingest

## 1. 基础设施（纯函数，零依赖）

- [x] 1.1 `window.js` 的滞后阈值参数化（`warnDays` / `hardLimitDays`），存档通道行为不变
- [x] 1.2 `server/archive/kf/parse.js`：19 类 msgtype → `{msgType, text, mediaId, mediaType}`
- [x] 1.3 `server/archive/kf/origin.js`：`origin` 3/4/5 → `peer`/`self`/`system`，其余 `unknown`

## 2. API 客户端

- [x] 2.1 `server/archive/kf/api.js`：`gettoken` + 内存缓存 + 提前 5 分钟失效
- [x] 2.2 令牌失效（42001/40014/41001）刷新一次并重试一次，不叠加重试
- [x] 2.3 凭据错误（40001/40013/40056）判定配置错误，不重试
- [x] 2.4 `syncMsg`：`cursor` / `limit`（≤1000）/ `open_kfid`，不传持久化 token
- [x] 2.5 `getCustomers`：`kf/customer/batchget` 批量补全
- [x] 2.6 `listAccounts`：`kf/account/list`
- [x] 2.7 错误信息不含 `access_token` 与 `secret`

## 3. 存储

- [x] 3.1 `server/archive/kf/store.js`：`ensureKfSchema` 幂等建四表
- [x] 3.2 `kf_cursor` 读写（文字游标 + 检查水位 + 数据水位 + 历史起点）
- [x] 3.3 `kf_message` 幂等写入（主键 `<conv>:<msgid>`）
- [x] 3.4 `kf_conversation` 会话统计刷新
- [x] 3.5 `kf_customer` 资料状态机（pending / done / failed）

## 4. 摄取循环

- [x] 4.1 `runKfPullCycle`：拉取 → 解析 → 入库 → 推进游标（顺序固定）
- [x] 4.2 游标不前进守卫：`has_more && next_cursor === cursor` → 报错并终止
- [x] 4.3 落库失败时不写游标
- [x] 4.4 首轮同步记录历史起点 `now - 3d`
- [x] 4.5 客户资料补全独立一轮，失败不影响消息
- [x] 4.6 agent 输入过滤复用 `filterForAgentInput`

## 5. 诊断与入口

- [x] 5.1 `runKfDoctor`：未配置 / 接口不可用 / 就绪零数据 三态
- [x] 5.2 覆盖口径：最早可得时间、游标位置、`has_more` 截断次数、`claimsFullCoverage: false`
- [x] 5.3 容量口径：未认证 100 客户 / 10 客服号，认证后 2000 / 5000
- [x] 5.4 `server/archive/kf/cli.mjs`：`doctor` / `sync` / `convs` / `search`，配置全走环境变量
- [x] 5.5 ~~`open_kfid` 降为可选~~ **已撤回**：官方文档 94670 标明 `open_kfid` 必填，改回必填并用 `resolveOpenKfId` 自动解析（唯一账号自动采用、多个/零个明确报错）
- [x] 5.5b ~~撤回「可信 IP 是 kf 阻塞项」的判断~~ **再一次撤回**：2026-11-12 真机实测，有效凭据从非白名单出口调用 `kf/account/list` 返回 `errcode=60020 not allow to access from your ip`。`gettoken` 不受限，所以「取到票」不代表「能调接口」。规格已改为「调用 IP 必须落在企业可信 IP 内」，并新增「取票成功不等于接口可用」场景。
- [x] 5.6 `server/archive/kf/reply.js`：48 小时窗口（只认客户消息）+ 发送
- [x] 5.7 发送成功后用服务端 `msgid` 先落库，后续拉取同一条被幂等吃掉
- [x] 5.8 空正文 / 超 2048 字节在本地拒绝，不发请求
- [x] 5.9 CLI `reply` 默认演练，真发需 `--confirm`（无任何自动回复路径）
- [x] 5.10 `server/archive/kf/inbox.js`：待回复队列按截止时间排序，已错过单列
- [x] 5.11 系统事件不计入「本方已回复」；只有事件的会话不算商机
- [x] 5.12 `server/archive/kf/media.js`：附件补取（先写后标完成、attempts 与 state 分离）
- [x] 5.13 媒体接口返回 JSON 时判失败——否则会写出一张几百字节的"假图片"且状态 done
- [x] 5.14 HTTP 端到端补媒体：含 0x00 的二进制完整落盘，未知 id 不产文件
- [x] 5.15 媒体完成率空库返回 null（不显示 100%）
- [x] 5.16 `server/archive/kf/db.js`：独立 `data/kf.db` 单例，懒打开（不调就不建库）
- [x] 5.17 `server/archive/kf/routes.js`：`/api/archive/kf` 只读六面（coverage/inbox/conversations/messages/search/media）
- [x] 5.18 挂载进 `server.js`（`createKfRoutes(app, ctx)`）——只写模块不挂载等于死代码

## 6. 定时拉取

- [x] 6.1 `server/archive/kf/scheduler.js`：串联定时器（慢周期不叠加）、并发互斥
- [x] 6.2 每周期重建客户端，凭据轮换无需重启
- [x] 6.3 「一条没拉到且有错误」计为失败周期，连续失败计数可查
- [x] 6.4 未启用/未配置静默停用，不打错误日志
- [x] 6.5 挂载进 `server.js`（`maybeStartKfSyncJob`），默认关闭，`KF_SYNC_ENABLED=1` 才启动
- [x] 6.6 `GET /api/archive/kf/sync-status` 暴露状态；未接线时明确说明

## 7. 测试

- [x] 7.1 `scripts/test-kf-parse-origin.mjs`：msgtype 与 origin 映射（15 条）
- [x] 7.2 `scripts/test-kf-api.mjs`：缓存命中、过期刷新一次、凭据错误不重试、错误信息不泄漏（13 条）
- [x] 7.3 `scripts/test-kf-ingest.mjs`：幂等、游标不前进、落库失败不推进、首轮历史起点（19 条）
- [x] 7.4 `scripts/test-kf-doctor.mjs`：三态判定与覆盖口径（13 条，含 CLI 冒烟）
- [x] 7.5 `scripts/test-kf-e2e-http.mjs`：本地 qyapi 桩 + CLI 子进程真 HTTP 全链（6 条）
- [x] 7.6 `scripts/test-kf-reply.mjs`：48 小时窗口 / 防重 / 本地校验（11 条）
- [x] 7.7 `scripts/test-kf-inbox.mjs`：待回复 / 已错过 / 事件不计回复（9 条）
- [x] 7.8 `scripts/test-kf-media.mjs`：附件二进制、JSON 陷阱、重试（11 条）
- [x] 7.9 `scripts/test-kf-routes.mjs`：真 express + 真 fetch 打挂载面（12 条）
- [x] 7.10 `scripts/test-kf-scheduler.mjs`：串联/互斥/失败周期/凭据轮换（11 条）
- [x] 7.11 反向验证三处：游标守卫、系统事件算回复、拉取整体失败记健康
- [x] 7.12 无回归：存档通道 95 条断言在 `evaluateLag` 参数化后仍全绿
- [x] 7.13 累计 215 条断言全绿（kf 120 + 存档 95）

## 8. 真账号验收（需用户配合）

- [x] 8.1 用到的是既有的自建应用「智语」（`corpid=ww3a6ce5d3c100bf94`，AgentId 1000002），未新建应用；Secret 已取得
- [x] 8.2 「可调用接口的应用」已选为智语；客服账号那行显示「正通过自建应用管理此账号」——以页面状态为判据，不以「设置成功」toast 为判据（toast 绿了但没保存到过一次）
- [x] 8.3 `KF_CORPID` / `KF_SECRET` 已注入部署环境（`/opt/kf-sidecar/env`，`chmod 600 root`）。**偏离记录**：Secret 由用户在对话中直接粘贴过一次，因此它已存在于会话记录里；后续如用于正式交付，应重置该应用的 Secret 并只走环境注入
- [x] 8.4 `doctor` 实测 `verdict=ready_empty`、`ok=true`、零 blockers（配置/取票/接口/kfid 四项全真）
- [x] 8.5 从微信侧给客服号发一条消息，3 天内 `sync` 拉到并入库 —— 2026-11-12 真机完成：用户用个人微信发来 4 条（文本「你好」/图片/两个文件），`sync` 拉回 `pulled=5 inserted=5`（1 条系统事件 `enter_session` + 4 条客户消息），游标 `4gw7MepFLfgF2VC5noq → 4gw7MepFLfgF2VC5nov`，零错误。`external_userid=wmqmGucgAATt44bysrXes8Z205XuLdLA`
- [x] 8.6 形状核对器 `server/archive/kf/verify-shape.js` + `scripts/kf-verify-real.mjs`：对真实响应逐字段核对（send_time 秒级 / origin 数字 / msg_list 存在 / msgtype 已知集），验证=四类漂移各自变红
- [x] 8.6b 真凭据跑 `kf-verify-real`：10 项中 9 项通过，**结构无漂移**；唯一未过的是「窗口内有消息可核对」（即 8.5）。顺带抓出两个真问题：后台数字 ID 不是 `open_kfid`（传了返 `95000`）、`60020` 出口 IP 未被信任
- [x] 8.7 验证 origin 映射与 agent 输入过滤在真实数据上正确 —— 真机逐项核对：① origin 映射对（`enter_session` 事件落 `system`，文本/图片/文件落 `peer`，`unknownOrigin=0`）；② `kfAgentInput` 只留 `peer`——客户会话 4 条全留、0 丢弃，纯系统事件会话 0 留、1 条以 `reason: "not_peer"` 丢弃；③ 48 小时窗口对（`inbox` 1 条待回复、剩 47.6h、0 条已错过；回复演练 `window.open=true`、`--confirm` 未加故未发送）。**并抓出一个静默丢数据的真 bug**：附件同名覆盖（194KB 被 7.5KB 覆盖，两条都标 done），已在 `3424b9d7e` 修正并补「done 但文件没了」自愈
- [x] 8.8 周期推进已证实，但形态是**独立 sidecar**而非平台内：cheap3 上容器 `kf-sidecar`（`--network host`，出口 `103.236.94.60`=后台可信 IP）按 300s 间隔实跑，日志见 `[kf-sync] pulled=0 errors=0`。平台的 `/api/archive/kf/sync-status` 因出口 IP 不在白名单而未启用


## 9. 待定（不阻塞本变更）

- [x] 9.1 （2026-11-19 实测：openspec/specs/wecom-kf/spec.md 已存在且 --strict 绿）归档时把 `wecom-kf` 并入主规格
- [ ] 9.2 kf 消息是否被「会话存档」覆盖 —— 官方未说明，需实测后再决定是否需要去重

归档豁免：2026-11-19 9.2 是「kf 消息是否被会话存档覆盖」的实测问题，官方未说明；9.1 已实测并入主规格。这一项要先有生产数据才能判，不影响已交付的去重设计。
