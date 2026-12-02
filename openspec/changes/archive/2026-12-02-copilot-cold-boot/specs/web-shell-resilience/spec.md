## ADDED Requirements

### Requirement: 新 pod 的壳资产必须预热

服务进程启动后 SHALL 主动读一遍壳入口引用的首屏资产（index.html 与其引用的入口 JS/CSS），使新调度的 pod 的首访不支付磁盘冷读的秒级代价；该预热 MUST NOT 阻塞启动，失败 MUST NOT 影响正常服务。

#### Scenario: 冷 pod 首访不再冷读
- **WHEN** 一个刚启动的 pod 收到第一个页面请求
- **THEN** 首屏资产已在内核页缓存中，首访耗时接近热态而非冷盘

#### Scenario: 预热失败不影响服务
- **WHEN** 预热读文件失败（权限、缺失等）
- **THEN** 服务照常提供页面，仅记录一条告警
