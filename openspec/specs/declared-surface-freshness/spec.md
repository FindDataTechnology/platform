# declared-surface-freshness Specification

## Purpose
规定：pack 安装态变化后，客户端所见的 resolved layout（含 pack 声明的入口面 `declared`）必须在同一会话内刷新，不得要求整页刷新。入口面「装了就出现、卸了就消失」的承诺只有在客户端新鲜时成立。

## Requirements

### Requirement: 安装态变化后客户端 layout MUST 刷新

当一次 pack 安装、卸载、导入（含 bundle 导入）成功改变了一个 cell 的已安装 pack 集合，客户端 MUST 在同一会话内重新取得 `/api/config` 的 resolved layout，使依赖 `resolvedLayout` 的组件重渲染。实现 MUST NOT 要求用户整页刷新才能看到入口出现或消失。

#### Scenario: 安装声明入口的 pack 后入口即时出现

- **WHEN** 用户在当前页面安装一个声明了 `container=nav` 入口的 pack
- **THEN** 不刷新页面的情况下，侧栏立即出现该入口
- **THEN** 该入口对应的前端路由立即挂载可进

#### Scenario: 卸载后入口即时消失

- **WHEN** 用户卸载该 pack
- **THEN** 不刷新页面的情况下，侧栏入口消失
- **THEN** 该路由不再挂载（访问走既有 404/redirect，不留幽灵路由）

#### Scenario: 其它标签页也能看到变化

- **WHEN** 同一用户在另一个标签页安装了声明入口的 pack
- **THEN** 当前标签页经服务端广播获知并刷新 layout，入口出现，无需手动刷新
- **THEN** 若实现只覆盖本标签页（在安装调用成功回调里刷新），本条以「同一会话、触发方标签页」为最低要求，跨标签页覆盖为优先项但不阻塞

### Requirement: 刷新失败不得阻塞或回退到错误状态

重拉 resolved layout 失败时，客户端 MUST 保留上一次的有效布局并继续可用，MUST NOT 因刷新失败而清空导航或报错阻断界面。

#### Scenario: 服务端暂时不可达

- **WHEN** 安装成功后的 layout 重拉请求失败
- **THEN** 页面保留刷新前的布局继续工作
- **THEN** 不因该失败中断用户操作
