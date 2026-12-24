# 隔离环境整机冒烟清单（22 项）

**环境**: 无外网访问（物理断网或网络策略拦截所有出站流量）
**Bundle 版本**: {{BUNDLE_VERSION}}
**测试时间**: {{TIMESTAMP}}
**测试人员**: {{TESTER}}

> 状态口径: PASS=离线实测通过；FAIL=可达但结果/校验不满足；BLOCKED=缺隔离环境/镜像/数据/前置，未实测；SKIP=无被测对象。
> 不得把 BLOCKED 记为 PASS；不得把在线云端环境结果记为离线结果。

## 核心功能冒烟

| 编号 | 功能 | 工具/接口 | 预期结果 | 状态 | 备注 |
|---|---|---|---|---|---|
| SMK-01 | 法条检索 | `law_search` | ≥1 条结果，含 `source`/`stable_id`/`as_of` | ☐ | |
| SMK-02 | 法条读取 | `law_read` | 返回全文，含 provenance 三件套 | ☐ | |
| SMK-03 | 类案检索 | `guide_cases_search` | ≥1 条，含裁判文书稳定标识 | ☐ | |
| SMK-04 | 指导案例检索 | `wenshu_search` | ≥1 条，含稳定标识 | ☐ | |
| SMK-05 | 法条引用解析 | `law_reference` | 解析出条级定位；无法解析如实说明 | ☐ | |
| SMK-06 | 语义检索（本地 embedding） | `law_semantic_search` | 无外网返回结果，向量维度 1024 | ☐ | 关键：验证 embedding 本地化（依赖 2.1） |
| SMK-07 | 合同生成 | `contract_generate` | 合同含条级引用，provenance 完整 | ☐ | |
| SMK-08 | 合同评审 | `contract_review` | 结论含 provenance 三件套 | ☐ | |
| SMK-09 | LawBench 私有面工具 | `rubric_manage`/`prompt_manage` | 私有化交付面可用 | ☐ | 仅私有面 |

## 数据通道冒烟

| 编号 | 功能 | 验证方式 | 预期结果 | 状态 | 备注 |
|---|---|---|---|---|---|
| SMK-10 | 增量包拉取（离线） | 执行离线增量包导入脚本 | 校验通过后增量入库，最新法规可检索 | ☐ | 脚本级校验已验证；入库待 DB |
| SMK-11 | 离线整包通道 | 完整 bundle 离线安装 | 安装后核心功能可用 | ☐ | 对应 3.1 |
| SMK-12 | 坏包拒绝 | 提供损坏增量包 | 校验失败、不应用、数据原状 | ☐ | 脚本级已验证（checksum 不符拒绝） |

## 基础设施冒烟

| 编号 | 组件 | 验证方式 | 预期结果 | 状态 | 备注 |
|---|---|---|---|---|---|
| SMK-13 | PostgreSQL | `pg_isready`/连接测试 | 可连接、读写正常 | ☐ | |
| SMK-14 | Qdrant | `/health`/向量查询 | 向量检索返回结果 | ☐ | |
| SMK-15 | MinIO | `/minio/health/live`/上传下载 | 对象存储读写正常 | ☐ | 非生产集群现无 MinIO 实例 |
| SMK-16 | Redis | `PING` | 响应 PONG | ☐ | |
| SMK-17 | 服务健康检查 | 编排器 `ps` | 全部 healthy | ☐ | |
| SMK-18 | 监控采集 | Prometheus targets | 所有 target UP | ☐ | |

## 安全与隔离验证

| 编号 | 检查项 | 验证方式 | 预期结果 | 状态 | 备注 |
|---|---|---|---|---|---|
| SMK-19 | 无外网依赖 | 出站连接/抓包 | 无出站连接尝试 | ☐ | 关键：验证完全离线 |
| SMK-20 | 密钥不硬编码 | grep compose/.env | 密钥经 secrets/文件注入 | ☐ | 守卫脚本已覆盖 |
| SMK-21 | 镜像 digest 锁定 | 检查编排文件 | 所有镜像 `@sha256:...` | ☐ | |
| SMK-22 | provenance 三件套 | 抽样 10 次工具调用 | 100% 含 source/stable_id/as_of | ☐ | |

## 失败项记录表

| 编号 | 失败项 | 错误现象 | 根因分析 | 修复建议 | 优先级 |
|---|---|---|---|---|---|
| | | | | | P0/P1/P2 |

## 总体判定

- 核心功能: {{CORE_PASS}}/9
- 数据通道: {{CHANNEL_PASS}}/3
- 基础设施: {{INFRA_PASS}}/6
- 安全隔离: {{SEC_PASS}}/4
- 整体判定: ☐ PASS / ☐ FAIL / ☐ BLOCKED
