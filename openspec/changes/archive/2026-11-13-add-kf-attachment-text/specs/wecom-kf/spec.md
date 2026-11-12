## MODIFIED Requirements

### Requirement: 附件补取不阻塞正文

系统 SHALL 在消息入库时把带 `media_id` 的消息登记为待取附件，并在独立一轮中下载。
附件下载失败 MUST NOT 回滚或阻塞消息入库；失败次数与状态 SHALL 分开记录，
未达上限时保留为待取，达上限才判定失败。

系统 SHALL 在文件写入成功之后才把附件标为完成。媒体接口返回 JSON 时 MUST 判定为失败，
MUST NOT 把响应体当作文件写入。

文件写入成功后，系统 SHALL 在同一轮内尝试把该附件抽取为纯文本。抽取的成败 MUST NOT
改变附件的下载状态：抽取失败时附件仍为完成、文件仍在盘上，失败原因记在抽取自己的状态里。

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

#### Scenario: 落盘后立即抽取

- **WHEN** 一份 Excel 附件写入成功
- **THEN** 同一轮内产生一条附件文本记录，记录字符数与文件类型
- **AND** 该文本可被检索按附件正文命中

#### Scenario: 抽取失败不动下载状态

- **WHEN** 附件已落盘，但抽取抛错或超出时限
- **THEN** 附件仍为完成、文件仍在盘上
- **AND** 抽取状态记为失败并保留原因
- **AND** 下一轮 MUST NOT 重新下载同一附件

### Requirement: origin 映射与 agent 输入过滤

系统 SHALL 按官方 `origin` 字段映射来源：`3` 为客户（`peer`）、`5` 为接待人员（`self`）、
`4` 为系统事件（`system`）。未识别的 `origin` MUST 记为 `unknown`，不得猜测。

系统 SHALL 在把消息交给 agent 作为输入前，丢弃 `self`、`system` 与 `unknown` 三类消息。

客户来源的附件消息 MUST NOT 以空消息进入 agent 输入：其附件已抽出文本时，系统 SHALL
在消息上带上该文本及其类型、字符数、是否截断。带上的文本 MUST NOT 超过本条消息的字符上限；
超出部分按截断标记说明，MUST NOT 静默丢弃而不告知。

#### Scenario: 系统事件不进入 agent 输入

- **WHEN** 一批消息中包含 `origin=4` 的会话事件
- **THEN** 该消息入库并标记为 `system`
- **AND** 过滤后不进入 agent 输入

#### Scenario: 未识别来源不猜测

- **WHEN** 消息缺少 `origin` 或取值不在 3/4/5 之内
- **THEN** 入库 origin 为 `unknown`，且默认不作为 agent 输入

#### Scenario: 客户发来的表格进入 agent 输入

- **WHEN** 客户发来一份 Excel，且该附件已抽出文本
- **THEN** 这条 `peer` 消息进入 agent 输入时带上附件文本
- **AND** 带上类型（如 `xlsx`）与字符数

#### Scenario: 附件文本按上限截断

- **WHEN** 附件抽出的文本超过单条上限
- **THEN** 进入 agent 输入的文本被截到上限
- **AND** 结果标出已截断，而不是当作完整文本

#### Scenario: 附件尚未抽出文本

- **WHEN** 客户发来的附件仍在待取、或抽取失败
- **THEN** 该消息仍进入 agent 输入
- **AND** 带上"附件未抽取"这一事实，而不是伪装成空正文

### Requirement: 只读 HTTP 面，不承载对外动作

系统 SHALL 提供挂载在 `/api/archive/kf` 的只读查询面，至少覆盖：覆盖口径、待回复队列、
会话列表（含回复窗口）、按会话取消息、检索、附件完成率、按消息取附件正文。

该面 SHALL 只接受 GET。拉取与回复 MUST NOT 通过该面触发：拉取会发起对外请求，
回复会真实发送给客户，两者都必须由显式入口驱动。

该面 MUST NOT 在请求路径中发起任何外部网络调用。

按消息取附件正文 MUST 只读已落库的抽取结果：不得因为该请求去下载附件、也不得在读路径上现场解析文件。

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

#### Scenario: 取不存在的附件正文

- **WHEN** 按一条没有附件文本的消息取附件正文
- **THEN** 返回明确说明（未登记 / 未抽取 / 抽取失败），而不是 200 带空串

#### Scenario: 读路径不下载

- **WHEN** 请求某条消息的附件正文，而该附件只有 `media_id` 从未落盘
- **THEN** 不发起任何下载请求，返回"未抽取"

## ADDED Requirements

### Requirement: 附件类型判定不依赖文件名

系统 MUST NOT 依赖文件名判定附件类型：微信客服的 `file` 消息只带 `media_id`，
落盘时没有可信的原始文件名，也没有可信的扩展名。

系统 SHALL 按内容判定类型，判定依据按优先级：
① 头部魔数（PDF/CFB/ZIP/文本）；② ZIP 容器内的条目名区分 xlsx/docx/pptx；
③ 扩展名只作为**提示**，与内容不符时以内容为准。

判定不出类型时 MUST 记为未识别并说明原因，MUST NOT 猜一个类型去解析。

#### Scenario: 无文件名的 xlsx

- **WHEN** 附件没有文件名、落盘为 `.bin`，但 ZIP 内存在 `xl/workbook.xml`
- **THEN** 判定类型为 `xlsx` 并抽取出单元格文本

#### Scenario: 无文件名的 docx 与 pptx

- **WHEN** ZIP 内存在 `word/document.xml` 或 `ppt/presentation.xml`
- **THEN** 分别判定为 `docx` / `pptx`

#### Scenario: 后缀与内容不符以内容为准

- **WHEN** 文件名提示 `xlsx`，但内容头部不是 ZIP
- **THEN** 以内容为准判定，MUST NOT 按 xlsx 解析

#### Scenario: 判不出的类型不猜

- **WHEN** 附件既不是 PDF/CFB/ZIP，也不像文本（含二进制 `0x00`）
- **THEN** 抽取状态记为未识别并附原因
- **AND** 不尝试任何解析器

### Requirement: 附件抽取的上限、超时与降级

抽取 MUST 有输入上限、输出上限与墙钟超时，三者都不得由调用方绕过：
输入超过 20MB 的文件 MUST NOT 进入解析器；输出按字符截断并标明已截断；
单次抽取超过时限 MUST 判定为失败并留下原因。

抽取依赖（办公文档解析器）在精简部署形态下可能不存在。依赖缺失时系统 MUST
记录为"无可用解析器"并继续工作：MUST NOT 抛出未捕获异常、MUST NOT 影响拉取轮次、
MUST NOT 影响其他附件的抽取。

#### Scenario: 超大文件不进解析器

- **WHEN** 附件超过输入上限
- **THEN** 直接记为失败并说明体积，不读取进解析器

#### Scenario: 输出截断

- **WHEN** 抽取结果超过输出字符上限
- **THEN** 落库文本被截到上限并标记已截断
- **AND** 记录的字符数是截断前的真实字符数

#### Scenario: 超时不挂住拉取

- **WHEN** 某次抽取超过时限
- **THEN** 该附件记为抽取失败
- **AND** 同一轮的其余附件与消息入库照常完成

#### Scenario: 依赖缺失时降级

- **WHEN** 运行环境没有办公文档解析器
- **THEN** 抽取状态记为"无可用解析器"
- **AND** 进程不崩、附件与消息照常入库

### Requirement: 存量附件可回填抽取

系统 SHALL 提供显式回填入口，把"文件已在盘上、但还没有抽取记录"的附件补抽文本。
该入口 MUST 幂等：重复执行 MUST NOT 重复抽取已成功的记录，MUST NOT 重新下载任何附件。

#### Scenario: 升级后补抽存量

- **WHEN** 升级前已下载、升级后尚未抽取的附件执行回填
- **THEN** 这些附件产生文本记录，且不发起任何下载

#### Scenario: 重复回填不重复抽取

- **WHEN** 对已全部抽取成功的库再执行一次回填
- **THEN** 抽取记录数不变
