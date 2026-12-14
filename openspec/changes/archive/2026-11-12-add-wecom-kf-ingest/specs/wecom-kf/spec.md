## ADDED Requirements

### Requirement: access_token 生命周期

系统 SHALL 通过企业 `corpid` 与自建应用 `secret` 获取 `access_token`，并在进程内缓存。
`access_token` MUST NOT 写入数据库、日志或错误信息。

缓存 SHALL 在官方有效期前 5 分钟失效；当接口返回 `42001` / `40014` / `41001` 时，
系统 SHALL 强制刷新一次并重试一次，MUST NOT 叠加额外重试层。

#### Scenario: 缓存命中不重复取票

- **WHEN** 连续两次调用 kf 接口，间隔小于有效期
- **THEN** 只发生一次 `gettoken` 请求

#### Scenario: 令牌过期自动刷新一次

- **WHEN** 接口返回 `errcode=42001`
- **THEN** 系统刷新 `access_token` 并重试该请求恰好一次
- **AND** 重试仍失败时把 `errcode` 原样上报，不再重试

#### Scenario: 凭据错误不重试

- **WHEN** `gettoken` 返回 `40001` 或 `40013`
- **THEN** 系统判定为配置错误并立即失败，不进入刷新/重试循环

### Requirement: 双游标语义

系统 SHALL 持久化 `next_cursor` 作为数据游标，且只在本次批次的消息成功落库之后写入。
事件令牌 `token` MUST NOT 被持久化，轮询模式下 SHALL 传空值。

#### Scenario: 令牌不落库

- **WHEN** 任意一次拉取完成
- **THEN** 持久化的游标状态中不含 `token` 字段

#### Scenario: 落库失败不推进游标

- **WHEN** 本批次消息写入抛出异常
- **THEN** 持久化游标保持调用前的值
- **AND** 下一轮重新从该位置拉取

### Requirement: 游标不前进必须报错

系统 SHALL 在 `has_more` 为真且返回的 `next_cursor` 与请求 `cursor` 相同时，
记录一条 `cursor` 阶段错误并终止本轮回环。

#### Scenario: 服务端空转

- **WHEN** 接口返回 `has_more=1`、`next_cursor` 等于请求游标且消息列表非空
- **THEN** 本轮以 `cursor` 阶段错误结束，循环不继续

#### Scenario: 没有新消息不算错误

- **WHEN** 接口返回 `has_more=0` 且消息列表为空
- **THEN** 本轮正常结束，不产生错误记录

### Requirement: 3 天窗口与滞后记账

系统 SHALL 按 kf 官方 3 天保留窗口判定滞后：超过 2 天为 `warn`，超过 3 天为 `lost`。
滞后 SHALL 以最后一条消息时间为水位计算，MUST NOT 使用最后检查时间。

首次同步（游标为空）时，系统 SHALL 记录本通道的历史起点为「首次同步时间减 3 天」，
并在巡检面声明更早的消息不可得。

#### Scenario: 首轮同步自曝历史缺口

- **WHEN** 在空游标上完成第一次同步
- **THEN** 游标状态包含历史起点，且巡检面不宣称覆盖该起点之前的消息

#### Scenario: 断流三天后判为不可补偿

- **WHEN** 最后一条消息距今超过 3 天
- **THEN** 滞后判定为 `lost`，且后续拉取成功不得把它改回 `ok`

### Requirement: origin 映射与 agent 输入过滤

系统 SHALL 按官方 `origin` 字段映射来源：`3` 为客户（`peer`）、`5` 为接待人员（`self`）、
`4` 为系统事件（`system`）。未识别的 `origin` MUST 记为 `unknown`，不得猜测。

系统 SHALL 在把消息交给 agent 作为输入前，丢弃 `self`、`system` 与 `unknown` 三类消息。

#### Scenario: 系统事件不进入 agent 输入

- **WHEN** 一批消息中包含 `origin=4` 的会话事件
- **THEN** 该消息入库并标记为 `system`
- **AND** 过滤后不进入 agent 输入

#### Scenario: 未识别来源不猜测

- **WHEN** 消息缺少 `origin` 或取值不在 3/4/5 之内
- **THEN** 入库 origin 为 `unknown`，且默认不作为 agent 输入

### Requirement: 幂等写入

系统 SHALL 以 `<会话ID>:<msgid>` 为主键幂等写入消息，重复拉取同一批消息 MUST NOT 产生重复行。

#### Scenario: 重放同一批不增产

- **WHEN** 同一批消息被连续拉取两次
- **THEN** 消息表行数不变

### Requirement: 客户资料补全不阻塞消息

系统 SHALL 把 `external_userid` 原样随消息入库，客户昵称等资料由独立一轮批量补全。
补全失败 MUST NOT 回滚或阻塞消息入库，SHALL 记录为待重试状态。

#### Scenario: 客户接口失败时消息仍在

- **WHEN** `kf/customer/batchget` 返回错误
- **THEN** 消息已入库且可查询
- **AND** 客户资料状态记为待重试

### Requirement: 就绪诊断必须区分三种情形

系统 SHALL 提供就绪判定，区分「未配置」「配置了但接口不可用」「就绪但尚无数据」三种情形。

必填配置为 `corpid`、`secret` 与客服账号标识。`open_kfid` 在官方接口中是**必填**参数
（只能按客服账号拉取，文档未定义省略行为），因此系统 MUST NOT 假定「不填即拉取全部」。
未显式配置时，系统 SHALL 通过客服账号列表自动解析：仅有一个账号时直接采用，
多个或没有时 MUST 明确报错并列出原因，MUST NOT 猜测。

#### Scenario: 配置缺失

- **WHEN** `corpid` 或 `secret` 为空
- **THEN** 诊断返回未配置并列出缺失项

#### Scenario: 未指定客服账号且只有一个账号

- **WHEN** 未配置 `open_kfid`，而本企业只有一个客服账号
- **THEN** 系统自动采用该账号继续拉取
- **AND** 报告中记录实际使用的账号标识

#### Scenario: 多个客服账号且未指定

- **WHEN** 未配置 `open_kfid`，而本企业有多个客服账号
- **THEN** 系统不发起拉取，返回配置错误并列出候选标识

#### Scenario: 调用 IP 必须落在企业可信 IP 内

- **WHEN** 用有效凭据从不在「企业可信IP」列表中的出口地址调用 kf 接口
- **THEN** `gettoken` 仍然成功，但业务接口返回 `errcode=60020 not allow to access from your ip`
- **AND** 系统 MUST 把 60020 判定为「调用方 IP 未被信任」并点名该出口 IP，MUST NOT 归因为 secret/corpid 错误

#### Scenario: 取票成功不等于接口可用

- **WHEN** 诊断只看到 `gettoken` 成功
- **THEN** 系统 MUST NOT 据此判定通道就绪
- **AND** 就绪判定 SHALL 依赖至少一次真实业务接口（客服账号列表或拉取）的返回

#### Scenario: 拉取缺少客服账号标识

- **WHEN** 调用拉取接口时没有可用的客服账号标识
- **THEN** 系统在本地拒绝该调用，MUST NOT 发送请求

#### Scenario: 指定的客服账号不存在

- **WHEN** 配置了 `open_kfid`，但它不在本企业客服账号列表中
- **THEN** 诊断判为接口不可用，并单独点名该 id 与现有账号数量

#### Scenario: 就绪但零数据

- **WHEN** 接口可达但 3 天窗口内没有任何消息
- **THEN** 诊断返回就绪，同时明确说明暂无数据，而不是报告故障

### Requirement: 回复受 48 小时窗口约束，且必须显式触发

系统 SHALL 在回复前按「客户最后一条消息」判定 48 小时会话窗口。窗口外 MUST NOT 发起任何发送请求。
窗口判定 MUST NOT 使用会话中最后一条消息（含本方），否则每回复一次即可延长窗口，形成自证式假绿。

系统 MUST NOT 存在自动回复路径：发送只在调用方显式给出客户标识、客服账号与正文时发生。
命令行入口 SHALL 默认演练，真实发送需要额外的显式确认参数。

#### Scenario: 窗口外拒绝

- **WHEN** 客户最后一条消息距今超过 48 小时
- **THEN** 发送被拒绝，且不产生任何对外请求
- **AND** 返回理由中包含已过去的小时数与窗口长度

#### Scenario: 本方回复不能延长窗口

- **WHEN** 客户 60 小时前发言，本方 1 小时前回复过
- **THEN** 窗口仍判定为关闭

#### Scenario: 发送后不产生重复消息

- **WHEN** 一条回复发送成功，随后拉取又取回同一条消息
- **THEN** 本地只保留一行，主键相同，内容不重复

#### Scenario: 正文非法在本地拒绝

- **WHEN** 正文为空或超过官方 2048 字节上限
- **THEN** 不发起请求，直接返回失败与原因

#### Scenario: 默认演练

- **WHEN** 未给出显式确认参数
- **THEN** 只打印将要发送的目标、正文与窗口状态，不发起请求

### Requirement: 待回复队列按截止时间排序，错过的单列

系统 SHALL 提供待回复视图：会话中客户最后一条消息晚于本方最后一条回复时，该会话进入待回复队列。
系统事件 MUST NOT 被计入「本方已回复」。窗口已关闭的会话 MUST 单列为「已错过」，MUST NOT 混入待回复，
也 MUST NOT 被静默丢弃。

待回复队列 SHALL 按回复窗口的截止时间升序排列；列表截断 MUST NOT 改变总数统计。

#### Scenario: 客户最后一条之后没有回复

- **WHEN** 客户 2 小时前发言，此后本方无任何发言
- **THEN** 该会话进入待回复，附带已等待时长与剩余窗口小时数

#### Scenario: 系统事件不算回复

- **WHEN** 客户发言后只有一条 `session_status_change` 系统事件
- **THEN** 该会话仍留在待回复队列中

#### Scenario: 窗口关闭

- **WHEN** 客户最后一条消息距今超过 48 小时且未回复
- **THEN** 会话进入「已错过」列表，剩余窗口为 0
- **AND** 汇总中单独计数

#### Scenario: 只有事件的会话不算商机

- **WHEN** 某会话只有系统事件、没有任何客户发言
- **THEN** 它不进入待回复也不进入已错过，只计入空闲数

### Requirement: 附件补取不阻塞正文

系统 SHALL 在消息入库时把带 `media_id` 的消息登记为待取附件，并在独立一轮中下载。
附件下载失败 MUST NOT 回滚或阻塞消息入库；失败次数与状态 SHALL 分开记录，
未达上限时保留为待取，达上限才判定失败。

系统 SHALL 在文件写入成功之后才把附件标为完成。媒体接口返回 JSON 时 MUST 判定为失败，
MUST NOT 把响应体当作文件写入。

#### Scenario: 附件下载成功

- **WHEN** 客户发来一张图片，且媒体接口返回二进制
- **THEN** 文件落盘，附件状态为完成并记录字节数与路径
- **AND** 二进制中的 `0x00` 字节不得导致截断

#### Scenario: 接口返回 JSON 错误

- **WHEN** 媒体接口以 HTTP 200 返回 `errcode` 非 0 的 JSON
- **THEN** 该附件记为待重试并保留错误信息
- **AND** 不产生任何文件

#### Scenario: 落盘失败

- **WHEN** 写入文件抛出异常（例如磁盘满）
- **THEN** 附件 MUST NOT 被标记为完成

#### Scenario: 附件完成率

- **WHEN** 没有任何附件记录时查询完成率
- **THEN** 返回 `null` 而不是 1

### Requirement: 只读 HTTP 面，不承载对外动作

系统 SHALL 提供挂载在 `/api/archive/kf` 的只读查询面，至少覆盖：覆盖口径、待回复队列、
会话列表（含回复窗口）、按会话取消息、检索、附件完成率。

该面 SHALL 只接受 GET。拉取与回复 MUST NOT 通过该面触发：拉取会发起对外请求，
回复会真实发送给客户，两者都必须由显式入口驱动。

该面 MUST NOT 在请求路径中发起任何外部网络调用。

#### Scenario: 非 GET 不实现

- **WHEN** 以 POST / DELETE / PUT 访问该面的任一地址
- **THEN** 返回 404，不存在隐式写入入口

#### Scenario: 缺会话标识

- **WHEN** 请求消息列表但未提供 `conversationId`
- **THEN** 返回 400，而不是 200 带一个空列表

#### Scenario: 检索默认口径

- **WHEN** 未指定来源过滤
- **THEN** 检索只返回客户发言
- **AND** 显式指定来源后才包含本方回复

#### Scenario: 空库

- **WHEN** 通道尚未拉到任何消息
- **THEN** 各接口返回 0 与 `claimsFullCoverage: false`，而不是错误

#### Scenario: 数量上限

- **WHEN** 请求参数给出极大的 `limit`
- **THEN** 返回值被夹在接口上限之内

### Requirement: 定时拉取不得叠加，状态必须可读

系统 SHALL 提供周期拉取：默认间隔 5 分钟，首次延迟 20 秒。调度 SHALL 串联：
下一轮只在一轮结束之后排定，MUST NOT 使用会在慢周期上叠加的固定间隔定时器。

同一时刻 SHALL 最多有一个拉取周期在执行；并发触发 SHALL 返回「进行中」而不排队堆积。

每个周期 SHALL 重建 API 客户端，使轮换后的 `secret` 无需重启即可生效。

「一条消息都没拉到且存在错误」SHALL 计为失败周期并累加连续失败计数；
拉到过消息但仍有错误 SHALL 计为部分成功，但错误必须留档。

未启用或配置不全时，系统 SHALL 静默停用并给出原因，MUST NOT 反复输出错误日志。
调度状态 SHALL 通过只读接口可查。

#### Scenario: 慢周期不叠加

- **WHEN** 一次拉取耗时超过调度间隔
- **THEN** 下一轮在该轮结束之后才被排定
- **AND** 不会出现两个周期同时推进同一段游标

#### Scenario: 并发触发

- **WHEN** 定时器触发时外部同时手动触发一轮
- **THEN** 第二次返回「进行中」，不产生第二次拉取

#### Scenario: 整体失败

- **WHEN** 一轮既未拉到任何消息，又记录了错误
- **THEN** 连续失败计数累加，错误摘要进入调度状态

#### Scenario: 部分成功

- **WHEN** 一轮拉到过消息，但后续批次出错
- **THEN** 不计为失败周期，错误仍保留在报告里

#### Scenario: 未配置

- **WHEN** 未启用或缺少 `corpid` / `secret`
- **THEN** 调度器不启动，状态给出原因，且不输出错误日志

#### Scenario: 状态可查

- **WHEN** 查询调度状态
- **THEN** 返回是否运行、上次开始与结束时间、周期数、连续失败次数与上次错误
- **AND** 未接线调度器时明确说明，而不是返回一个看似健康的对象

### Requirement: 覆盖口径如实声明

系统 MUST NOT 宣称获取了全部历史消息。巡检与查询面 SHALL 同时给出：
本通道最早的可得消息时间、当前游标位置、`has_more` 截断次数。

#### Scenario: 不宣称全量

- **WHEN** 任意时刻查询覆盖情况
- **THEN** 返回体中 `claimsFullCoverage` 为 `false`
- **AND** 附带最早可得时间与 3 天窗口说明

### Requirement: 未认证企业的规模上限如实呈现

系统 SHALL 在文档与巡检面注明：未认证企业可接待客户 100 人、客服账号 10 个；
认证后为 2000 / 5000。该上限由企业认证状态决定，系统 MUST NOT 尝试绕过。

#### Scenario: 上限写进口径

- **WHEN** 运维查看 kf 通道的容量说明
- **THEN** 能看到当前认证状态对应的客户与客服号上限
