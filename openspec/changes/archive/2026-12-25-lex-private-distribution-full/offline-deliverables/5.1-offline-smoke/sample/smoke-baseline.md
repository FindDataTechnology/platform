# 隔离环境整机冒烟报告

**Bundle 版本**: 未提供  **时间**: 2026-12-08 04:33:23 UTC

## 执行摘要
- 核心功能: 0/9
- 数据通道: 1/3
- 基础设施: 0/6
- 安全隔离: 0/4

| 编号 | 功能 | 状态 | 备注 |
|---|---|---|---|
| SMK-19 | 无外网依赖 | FAIL | 探测到外网可达，环境非隔离 |
| SMK-01 | 法条检索 | BLOCKED | MCP 端点不可达/无 bundle，未实测 |
| SMK-02 | 法条读取 | BLOCKED | 无可用 stable_id（端点不可达） |
| SMK-03 | 类案检索 | BLOCKED | MCP 端点不可达/无 bundle，未实测 |
| SMK-04 | 指导案例检索 | BLOCKED | MCP 端点不可达/无 bundle，未实测 |
| SMK-05 | 法条引用解析 | BLOCKED | MCP 端点不可达/无 bundle，未实测 |
| SMK-06 | 语义检索(本地embedding) | BLOCKED | MCP 端点不可达/无 bundle，未实测 |
| SMK-07 | 合同生成 | BLOCKED | lawbench-api 不可达 |
| SMK-08 | 合同评审 | BLOCKED | lawbench-api 不可达 |
| SMK-09 | LawBench 私有面工具 | BLOCKED | supervisor 不可达 |
| SMK-10 | 离线增量包导入 | BLOCKED | 无 bundle；脚本级完整性校验已在 5.1 样本验证 |
| SMK-11 | 离线整包通道 | BLOCKED | 依赖 3.1 一键安装实测，当前无 docker daemon/隔离环境 |
| SMK-12 | 坏包拒绝 | PASS | 脚本级已验证：篡改包 checksum 不符，exit1 拒绝（见 5.1 样本） |
| SMK-13 | PostgreSQL | BLOCKED | 无 docker/daemon，未连接 PG |
| SMK-14 | Qdrant | BLOCKED | 未在隔离 bundle 内探测 /health |
| SMK-15 | MinIO | BLOCKED | 非生产集群现无 MinIO 实例，bundle 内未实测 |
| SMK-16 | Redis | BLOCKED | 无 docker/daemon，未 PING |
| SMK-17 | 服务健康检查 | BLOCKED | 无编排器 ps 输出 |
| SMK-18 | 监控采集 | BLOCKED | Prometheus targets 未采集 |
| SMK-20 | 密钥不硬编码 | BLOCKED | 无 compose 文件；守卫脚本已覆盖该规则 |
| SMK-21 | 镜像 digest 锁定 | BLOCKED | 无 compose 文件；占位镜像待构建期解析 |
| SMK-22 | provenance 三件套抽样 | BLOCKED | 依赖核心工具可达后抽样 10 次 |
