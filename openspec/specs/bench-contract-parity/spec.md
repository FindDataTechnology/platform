# bench-contract-parity Specification

## Purpose
定义知验台（bench）跨仓契约的静态对拍纪律：消费方客户端与生产方路由模型之间的路径/字段/认证面对齐可机检，配置解析单一化，闸自身必须可跑可红——避免「恒红的闸等于没闸」。

## Requirements

### Requirement: 跨仓契约静态对拍

系统 SHALL 提供 `scripts/bench-contract-parity.mjs`：静态解析消费方（`lib/bench-proposal-client.js`、`lib/bench-ops-client.js`）与生产方（`law-bench/src/web/routes/distribution.py`），逐项断言——
- 客户端使用的每条 machine 路径（`/api/v1/distribution/{domain}/…`）在生产方路由装饰器中存在；
- 客户端构造的请求体字段集是生产方对应 Pydantic 模型字段集的子集；
- 认证面按路径族明确（machine 面 `X-Consumer-Token`；proposal 面 Logto）；
任一断言失败 SHALL 非零退出并指名漂移项（路径/字段/面向）。

#### Scenario: 现状为基线

- **WHEN** 两侧均为当前代码
- **THEN** 闸退出 0（green baseline 钉住现状）

#### Scenario: 字段漂移被抓

- **WHEN** 生产方把 `complete` 请求的 `note` 字段改名
- **THEN** 闸非零退出，指名「客户端发送 `note`，生产方模型无此字段」

#### Scenario: 路径漂移被抓

- **WHEN** 生产方删除 `/work-orders/{id}/claim` 或改前缀版本
- **THEN** 闸非零退出，指名缺失路径

### Requirement: 闸必须可跑（坐标纪律）

闸 SHALL 以 paas-tide 树为坐标解析两侧源码，MUST NOT 读旧 checkout（如 `paas/` 落后副本）；生产方不可达时（law-bench 不在维护根机器上）SHALL 输出显式 SKIP 状态并注明缺失坐标，MUST NOT 伪造绿。

#### Scenario: 生产方缺失显式 SKIP

- **WHEN** law-bench 源码不在本机
- **THEN** 输出 `SKIP: producer source not found at <path>`，退出码按 CI 约定（默认 0 但输出可见）

#### Scenario: 不读旧 checkout

- **WHEN** 本机同时存在 `paas/`（旧）与 `paas-tide/`（当前）
- **THEN** 闸解析的是 paas-tide 的文件；两树不一致时不影响结果

### Requirement: 配置解析单一化

两个客户端 SHALL 共用一份 `resolveBenchConfig(env)`（`lib/bench-config.js`）：解析 `BENCH_URL`、两套凭据（proposal 面 Logto 用户 / machine 面 `X-Consumer-Token`）、domain，返回统一形状；`resolveConfig`/`resolveOpsConfig` 作为兼容出口保留但内部委托。MUST NOT 存在第二份 `BENCH_URL` 解析实现。

#### Scenario: 默认值单源

- **WHEN** 检查两个客户端的配置来源
- **THEN** 都经 `resolveBenchConfig`；`BENCH_URL` 默认值只在一处定义

#### Scenario: 既有导出兼容

- **WHEN** 既有调用方 import `resolveConfig` / `resolveOpsConfig`
- **THEN** 行为与合并前逐字段一致（回归测试断言）

### Requirement: facet 客户主视图最小补齐

facet 端 SHALL 按 `facet-bench-resources` spec 的「已发布本体 + 覆盖率 + 可见性裁剪」渲染知验台数据主视图；实现 SHALL 复用既有 facet 卡片/console 模式，MUST NOT 新造渲染框架。

#### Scenario: 按可见性裁剪

- **WHEN** 某域可见性为“需登录”且访客未登录
- **THEN** 该域条目不出现在主视图中（裁剪在服务端或共享 render，不靠前端隐藏）

#### Scenario: 覆盖率可见

- **WHEN** 主视图渲染
- **THEN** 每个域显示已发布概念数与覆盖率读数，来源字段可从 payload 复算

### Requirement: 闸进 CI 与反例纪律

闸 SHALL 进 CI（per-change 或 daily）；其存在理由 SHALL 以本仓实测反例锚定——`check_domain_render_parity.mjs` 曾因坐标停在旧 checkout 而恒红一天（2026-12-10 实测 exit 1）。本闸验收 SHALL 包含「能跑绿」的证明（green baseline 截图或测试输出）。

#### Scenario: CI 捕获回归

- **WHEN** 任一侧契约漂移合入
- **THEN** CI 该 step 红，报告指名漂移项

#### Scenario: 基线可复现

- **WHEN** 在干净树上执行闸
- **THEN** 退出 0 且输出 parsed counts（客户端路径数/生产方路由数），证明两侧都被真实读到了
