## MODIFIED Requirements

### Requirement: 模型路由只能由平台写入

合成后的 profile SHALL 只包含平台自身写入的模型路由声明。合成结果中 SHALL NOT 出现任何非平台来源的、会注册模型提供方或路由的插件行；命中时系统 SHALL 拒绝启动并给出具名错误（指出该行的 id 与来源 bundle），SHALL NOT 以"部分可用"或"忽略该行"的方式继续。

该断言 SHALL 在写盘前与启动前各执行一次，两次判定 SHALL 使用同一实现。断言 SHALL 覆盖两种来源：profile 补丁层（`cordis.patch.yml` 及同类文件）与 bundle 层贡献的条目。

例外只能来自运营者的例外台账（`dsh-matrix/route-exceptions.json`，可用 `DSH_ROUTE_EXCEPTIONS_FILE` 覆盖），且该台账 SHALL 在执行判定的时刻读取——SHALL NOT 快照进模块常量，否则吊销与到期都要等一次重建才生效。一条例外 MUST 同时具备 `name`、`reason`、`approvedBy` 与数值型 `expiresAt`（epoch ms）；字段不全的条目 SHALL NOT 授予任何例外，且 SHALL 被判为台账自身的错误而不是静默跳过。已到期（`expiresAt` 早于判定时刻）的条目 SHALL NOT 授予例外——在运行期它等同于不存在；同时出片期 SHALL 报出已到期条目并以非零退出码拒绝出片（**一条静默失效的例外无人复核，等于一次没人知道的放行撤回**）。台账不可读或形状不对时，SHALL NOT 授予任何例外，SHALL NOT 被读成"没有例外所以合规"。

#### Scenario: 第三方模型路由被拒启动

- **WHEN** 一个被烘入的 bundle 贡献一行 `{ id: "vendor-llm", name: "@acme/dsh-llm-router" }`
- **THEN** 系统拒绝启动，错误指名该行 id 与来源 bundle，且不进入任何回合

#### Scenario: 平台自己的路由不受影响

- **WHEN** 合成树只含平台写入的 `llm-pi-ai` 与 `spill-policy` 两行
- **THEN** 断言通过，启动照常，行内容与本次变更前逐字节一致

#### Scenario: 删掉该行也不能绕过

- **WHEN** 有人从补丁层删掉平台自己的 llm 行，只留下第三方路由行
- **THEN** 断言仍然失败（不是"没有冲突所以通过"）

#### Scenario: 过期例外在运行期不再放行

- **WHEN** 台账里有一条 `expiresAt` 早于当前时刻的例外，命中的第三方路由行与它同名
- **THEN** 该条目被计入「已过期」而不授予例外，系统仍照常拒绝启动

#### Scenario: 字段不全的例外不放行且被报为台账错误

- **WHEN** 台账某条目缺少 `approvedBy` 或 `expiresAt` 不是数值
- **THEN** 该条目 SHALL NOT 授予例外，且台账加载结果里出现一条指名该条目的错误
  （不静默丢弃、也不因"有一条合法例外"而整体放行）

#### Scenario: 出片期报出已到期条目

- **WHEN** 台账中存在已到期的条目（运行时它已不授予任何例外）
- **THEN** 出片期检查以非零退出码拒绝，并指名该条目的名称与到期时刻——
  「没人去重审」这件事必须在出片期可见，而不是让它在运行期静默失效

### Requirement: 贡献类别必须声明且越界即拒

每个被烘入的 bundle SHALL 在供给白名单中声明其可能贡献的类别（工具 / 技能 / 界面 / 服务），未声明类别的 bundle SHALL NOT 被烘入。合成期贡献出声明类别之外的内容（注册模型路由、建立凭据通道、自起外部渠道进程）SHALL 被拒绝，并指名 bundle 与越界类别。

声明与合成 MUST 是同一份事实的两面，两个方向都要对得上：合成进 profile 却查不到声明的 bundle 是**未审**（SHALL NOT 被烘入）；在供给白名单里声明了、却在模板的合成列表里一处都找不到的 bundle 是**死账**（SHALL 被拒绝出片）。死账不是无害的文档残留：它让「按台账复核」变成复核一行根本没有进产物、也不会影响任何运行时的记录，而台账仍在为它背书。白名单内任意一个 bundle 名字重复出现 SHALL 被拒绝（两条声明意味着两次审校口径被折叠成一条）。

#### Scenario: 未声明类别的 bundle 不被烘入

- **WHEN** 白名单某条目缺少贡献类别声明
- **THEN** 出片被拒，错误指名该 bundle 与缺失的类别

#### Scenario: 越界贡献在合成期被拒

- **WHEN** 一个只声明了 `tool` 的 bundle 在运行时试图建立凭据通道
- **THEN** 合成被拒，错误指名该 bundle 与越界类别

#### Scenario: 声明了却哪都没合成是死账

- **WHEN** 供给白名单里有 `@acme/unused`，而模板的 `dsh.profile.bundles` 里没有它
- **THEN** 出片被拒并指名它是「声明了但合成不到」的死账；
  「白名单里有它」不构成通过

#### Scenario: 同一 bundle 被声明两次

- **WHEN** 供给白名单对同一个 bundle 名字出现两条声明
- **THEN** 出片被拒并指名重复的那个条目（两次声明不会被折叠成一条生效）
