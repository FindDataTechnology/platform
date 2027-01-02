# browser-capability-domain Specification

## Purpose
FACET 身份化的浏览器执行资源域：按调用方身份与所选 provider，提供 A（判据：给步骤 → 返回 pass/fail + 证据）与 B（租借：给会话句柄 → 调用方自驱动）两种形态，登录态按 owner 复用且跨 owner 严格隔离。它是 tide gate、验证岗、外部控制器的统一浏览器判据/执行面。

## Requirements

### Requirement: 身份化获取浏览器会话

系统 SHALL 只向已登录身份（`resolveUser` 解析出的 owner）发放浏览器会话，且会话归属于该 owner。未登录/身份缺失 MUST 拒绝（401 语义），MUST NOT 发放匿名会话。

#### Scenario: 未登录被拒
- **WHEN** 一个没有有效身份令牌的请求尝试获取浏览器会话
- **THEN** 系统返回未授权，不创建任何浏览器会话

#### Scenario: 登录后获得归属自己的会话
- **WHEN** 用户 A 以有效身份请求获取会话
- **THEN** 系统返回一个归属 A 的会话句柄，且该会话的登录态产物只对 A 可见

### Requirement: 两种调用形态（判据 A / 租借 B）

系统 SHALL 支持两种形态：A 判据形态——调用方给出一个步骤序列（导航、断言、交互、截图），系统执行后返回结构化的 `{status: pass|fail|unknown, evidence}`；B 租借形态——系统返回会话的连接句柄（如 CDP 端点/会话标识），由调用方自行驱动。B 形态 MUST NOT 要求系统理解调用方的具体操作；A 形态 MUST NOT 在步骤失败时伪造通过。

#### Scenario: A 形态返回判据与证据
- **WHEN** 调用方以 A 形态提交"打开 X、断言出现 Y、截图"的步骤
- **THEN** 系统执行并返回 pass（含截图证据）或 fail（含失败步骤与当时页面证据），或页面不可达时返回 unknown

#### Scenario: B 形态返回可用句柄
- **WHEN** 调用方以 B 形态请求会话
- **THEN** 系统返回一个可被标准 CDP 客户端连接的句柄，调用方在其上执行的操作都落在同一会话上下文

### Requirement: provider 可选且按能力如实降级

系统 SHALL 支持按调用方指定或默认策略选择 provider（自托管的浏览器服务 / 外部 CDP 端点）。当所选 provider 不可用、或其能力不满足调用方要求时，系统 SHALL 返回明确不可用及原因，MUST NOT 静默换用另一 provider 冒充成功。

#### Scenario: 指定 provider 不可用如实报错
- **WHEN** 调用方指定一个此时不可达的 provider
- **THEN** 系统返回不可用及原因，不回落其它 provider

#### Scenario: 真人介入由 interactive live-view 承担
- **WHEN** 操作遇到需真人完成的步骤（无凭据登录、验证码、二次验证）且该 provider 提供可交互的实时视图
- **THEN** broker 把可交互视图交给该 owner 由其接管操作，完成后在同一会话上下文续跑；provider 不提供可交互视图时如实返回该能力不可用，不冒充

#### Scenario: 能力不匹配如实暴露
- **WHEN** 调用方要求某项 provider 不具备的能力
- **THEN** 系统如实标注该要求当前不可满足，而不是用降级会话冒充成功

### Requirement: 登录态按 owner 复用且严格隔离

系统 SHALL 以 owner 为键持久化浏览器登录态上下文，使其在后续同一 owner 的会话中被复用；任一 owner 的登录态、cookie、本地存储、页面产物 MUST NOT 对另一 owner 可见，MUST NOT 被该 owner 名下的子代理之外的第三方读取。

#### Scenario: 登录态跨会话复用
- **WHEN** 同一 owner 先完成一次登录，随后发起新的会话
- **THEN** 新会话复用该 owner 既有登录态，无需重新登录（除非已过期）

#### Scenario: 跨 owner 不可见
- **WHEN** owner B 获取会话并访问同一站点
- **THEN** B 呈现未登录态，看不到 A 的登录态或页面产物

### Requirement: 登录态在线上持久化且加密落地

线上（集群）部署时，系统 SHALL 把 owner 的登录态上下文持久化到跨副本共享的存储（PG 或 Redis），使 pod 重启或多副本 SHALL NOT 丢失登录态、SHALL NOT 要求用户反复重登。登录 cookie 等同凭据，MUST 以密文存储（信封加密，key 来自 k8s secret），直接读取数据库/缓存 MUST NOT 得到明文 cookie；只有持有 key 的 broker 能解密读取。当持久化存储不可达时，系统 SHALL 如实报 `context_store_unavailable`，MUST NOT 静默发放未登录会话。

#### Scenario: pod 重启不丢登录态
- **WHEN** 集群内 broker 所在的 pod 重启后，同一 owner 再次请求会话
- **THEN** 从持久化存储取回其登录态，无需重新登录

#### Scenario: 落库为密文
- **WHEN** 直接读取持久化存储中该 owner 的 context 字节
- **THEN** 得到密文，看不到明文 cookie；解密需 broker 持有的 secret key

#### Scenario: 存储不可达如实报错
- **WHEN** 持久化存储不可达
- **THEN** broker 返回 `context_store_unavailable`，不创建会话、不假装已登录

### Requirement: 登录态的两种来源（真人 owner 与服务账号）

系统 SHALL 支持两种登录态来源：真人 owner 经该会话的可交互实时视图自行登录一次，broker 随后导出 cookie 存入其 context；以及共享服务账号经 k8s secret 取凭据、由无头脚本登录一次导出 context。登录态归属 SHALL 是其 owner（service owner 亦然），失效时 SHALL 如实标 `needs_reauth` 并允许经实时视图重登，MUST NOT 伪造已登录状态。

#### Scenario: 真人登录一次后续复用
- **WHEN** 真人 owner 经实时视图在某站点登录一次
- **THEN** broker 导出其 cookie 存入该 owner 的 context，其后续会话复用、无需再登

#### Scenario: 服务账号由 secret 驱动
- **WHEN** tide gate 以共享服务账号跑登录
- **THEN** 凭据取自 k8s secret（不落代码/pack），无头脚本登录一次导出 context 供该 service owner 复用

#### Scenario: 失效如实标重登
- **WHEN** 某 owner 的登录态失效（cookie 过期）
- **THEN** 系统标 `needs_reauth` 并提供实时视图重登，不返回假登录会话

### Requirement: 作为 tide gate 可用的判据

浏览器判据 SHALL 能以 A 形态被 tide gate 调用，其结果 `pass` 只有在步骤全部满足时给出、`fail` 在明确不满足时给出、`unknown` 在无法判定（不可达、超时）时给出；gate MUST NOT 把 `unknown` 当作 pass。

#### Scenario: gate 采信浏览器判据
- **WHEN** 一个任务的验收含"浏览器步骤"判据且 A 形态执行返回 pass
- **THEN** 该项在 gate 中记为通过；若返回 unknown，则该项不得记为通过，整体 gate 不判 pass
