## ADDED Requirements

### Requirement: Cold-pod first visit does not pay cold-disk shell latency

服务进程在 boot 完成后 SHALL 预热壳引用的哈希资产（把 `web/dist` 入口文件读一遍），使新 pod 首访首屏不至于因磁盘冷读多付秒级等待。预热失败 MUST 只告警，不得影响服务启动或任何请求。

#### Scenario: 新 pod 首访不冷读
- **WHEN** 一个新 pod 完成启动后收到第一个页面请求
- **THEN** 壳引用的哈希资产已在缓存中，首屏不出现磁盘冷读造成的秒级额外等待

#### Scenario: 预热失败不阻断
- **WHEN** 预热读取失败（dist 缺失/权限问题）
- **THEN** 只打一条告警，服务照常启动并提供页面
