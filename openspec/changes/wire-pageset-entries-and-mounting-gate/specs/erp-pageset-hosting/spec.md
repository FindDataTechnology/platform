# Spec Delta

## MODIFIED Requirements

### Requirement: 按租户授权组合装载且未授权不可见

页面集 SHALL 按租户授权组合启用：端内在登录后经底座 REST 读取租户被授权的页面集（pagesetKey ∈ `supply-chain.ue|se|sp|cp` 以及 `restaurant.ops|agriculture.entry`，即注册表里的全部页集）与页面级 requiredGrants，**入口据此在登录后的真实入口（drawer 或 chat 首页）渲染**；未授权页面集 SHALL 端内不可见（不可见≠置灰），直入其路由 SHALL 被守卫拦截；服务端逐页权限校验 SHALL 为准（端上守卫为体验层）。页面集装载 SHALL 成文为「页面级 pack」并与既有 `vertical-packs`（skill+MCP+agent 组合）的不同构裁定一并落档。

#### Scenario: 未授权页面集对租户完全不可见

- **WHEN** 一租户未被授权某页面集（如 `supply-chain.cp`）而登录 miniapp
- **THEN** 端内无该页面集任何入口渲染，直接访问其页面路径被守卫拦截并给出可解释提示

#### Scenario: 授权组合变更后可见性跟随

- **WHEN** 租户被追加授权一个页面集后重新登录
- **THEN** 该页面集入口在真实入口出现，其页面所需 requiredGrants 由服务端逐页校验

#### Scenario: 授权页集从真实入口可点达

- **WHEN** 一租户被授权某页面集且登录 miniapp
- **THEN** 该租户能从登录后的真实入口（drawer / chat 首页）点到一个渲染出的页集入口，点击后导航到该页集首页（不是只在页集内部有入口而外部无门户）

#### Scenario: 无门户的页集是交付失败

- **WHEN** 某注册页集的首页在核心入口无任何渲染出的入站导航（只有页集内部页的「返回失败回退」引用）
- **THEN** 该页集被判为不可达（机检红），不得以「页面已注册、单测通过」充当已交付

## ADDED Requirements

### Requirement: 页集挂载闸的求值域与注册表一致

「注册↔落盘一致性」闸的求值域 SHALL 从页面集注册表推导（覆盖全部页集 surface，含 `ops`/`entry`），MUST NOT 硬编码一个可能漏项的 surface 列表；闸 SHALL 输出其实际求值域，使「声称覆盖全部页集」与「实际检查了哪些」可被核对。

#### Scenario: 新页集自动进闸

- **WHEN** 注册表新增一个页面集 surface
- **THEN** 挂载闸对该 surface 的孤儿页检查自动生效，无需改闸的硬编码列表

#### Scenario: 求值域可见

- **WHEN** 挂载闸运行
- **THEN** 它输出本次实际检查的 surface 集合，可与其名称声称的域比对

#### Scenario: 漏项即视为域收窄

- **WHEN** 某注册表的页集 surface 不在闸的求值域内
- **THEN** 闸判红（域不得比其名称窄）
