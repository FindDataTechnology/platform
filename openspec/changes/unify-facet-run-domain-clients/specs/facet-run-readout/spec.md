# Spec Delta — facet-run-readout

## ADDED Requirements

### Requirement: 跨域客户端单一实现

谦面访问运行域的服务通道 SHALL 只有一个客户端实现（`facet/run-bridge-client.js`）。
同一能力的两份实现（含逐字相同的纯函数复制）MUST NOT 并存；纯校验函数
`validateSelections` MUST 单独成模块（`facet/run-selections.js`）并被客户端与路由共同
导入，MUST NOT 在两个客户端里各存一份。

#### Scenario: 重复实现被拒

- **WHEN** 存在两个客户端模块导出同一组方法且函数体等价
- **THEN** 判为重复实现，须合并为一份

#### Scenario: 纯函数独立成模块

- **WHEN** 一个纯校验函数与通道无关
- **THEN** 它单独成模块，客户端与路由从它导入，而非各自内联

### Requirement: `read` 是真实方法，调用点与注入形状一致

客户端的 `read` MUST 返回运行域 console 视图（`{ ok, view }`）供 `overlayRunBlocks`
使用，且 SHALL 带短存活缓存。调用点 MUST 用 `runClient.read(...)`，MUST NOT 依赖别名
映射到语义不同的方法（`fetchRun` 返回的是「关联快照」，两者不可混用）。

#### Scenario: read 返回 console 视图

- **WHEN** 谦面对已关联运行域的舰队回映运行块
- **THEN** `read` 经 `/api/fleets/run-readout` 返回运行域 console 视图，运行块回映成功

### Requirement: 运行域故障结构化降级

`/:id/console` 的运行块回映 SHALL 捕获异常并以结构化缺席返回（`runDomain.linked:false`
+ 可读原因），MUST NOT 让异常逃逸成未处理的 500 或未处理 rejection。

#### Scenario: overlay 失败不炸路由

- **WHEN** 运行块回映抛出（方法缺失、网络失败）
- **THEN** 路由返回组织视图 + `runDomain:{linked:false, reason:"overlay_unavailable"}`，进程存活

### Requirement: facet 进程装进程守卫

`facet/index.js` SHALL 安装与 gateway 同一份 `installProcessGuards()`，使任何漏网的
未处理 rejection 被记录而不是直接终止进程。

#### Scenario: 未处理 rejection 不杀进程

- **WHEN** facet 进程内出现未处理 rejection
- **THEN** 进程存活并记录日志，由容器重启策略兜底，而非单次请求杀死整个谦面服务

### Requirement: 测试用生产 factory 驱动客户端依赖

覆盖运行块回映的测试 MUST 用生产实际注入的 factory（`createRunBridgeClient`）构造
客户端，MUST NOT 用手写的、恰好符合调用点形状的替身。

#### Scenario: 生产 factory 驱动 overlay

- **WHEN** 测试 `overlayRunBlocks`
- **THEN** 用 `createRunBridgeClient({ baseUrl, token, fetchImpl })` 驱动，而非手写 `{ read }` 替身