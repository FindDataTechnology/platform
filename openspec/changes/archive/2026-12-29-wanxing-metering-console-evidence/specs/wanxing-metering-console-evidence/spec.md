# Delta for wanxing-metering-console-evidence

## Purpose

锁定 `us-wx-metering-console` 故事两条验收场景（`acc-wx-3` / `acc-wx-4`）的可复跑判据：控制台需登录并按角色展示各自范围的用量与结算；已部署驻留服务发生调用即产生含时间/调用方/单价的计量行，只读目录浏览不产生计量。作为 `wanxing-metering-console-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: 控制台按角色展示用量与结算
`acc-wx-3` SHALL 真跑兄弟仓 `fd-wanxing` 的真实 facade 控制台与 Runtime Plane observer：未登录或无效凭据访问控制台读面 MUST 401；服务提供者 MUST 只见自己部署的调用记录与结算汇总，读他人 MUST 403；ops 凭据 MUST 见全量但 `my/earnings` MUST 403；控制台生成结算 MUST 记录提供者身份且对账一致。

#### Scenario: 提供者登录看到本服务调用量与结算，角色范围不同，未登录不可见
- **GIVEN** 真实 facade 控制台（console.js + selfservice.js + 真实 SQLite store）接入真实 Runtime Plane observer（Express + SQLite 账本 + 回环 HTTP 上游），两位提供者各有部署与调用/分成记录
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-metering-console --scenario acc-wx-3`
- **THEN** 退出 0：8 个控制台读面未登录/无效凭据 401；提供者 A 只见自己部署（2 回合/3 分钟、`usd30d=1.5`、待结算 `$1.5`、费率可见、earnings `0.75/0.25/2`），读 B 403；提供者 B 只见自己；ops 见全量（3 回合/7 分钟、待结算 `$2.5`）但 `my/earnings` 403；提供者控制台 board 见 `calls_total=1`/`unit_price_usd=0.0025`/`cost.usd=0.0025`，控制台生成结算 `created_by=提供者` 且 `reconciliation.matches_amount=true`

### Requirement: 调用发生即产生计量行，目录浏览不产生计量
`acc-wx-4` SHALL 真跑兄弟仓 `fd-wanxing` Runtime Plane：已声明并上架驻留的服务经真实入口调用后 MUST 产生含时间、调用方、单价的计量行并与 workload 用量/成本对齐；只读目录浏览 MUST NOT 产生或新增计量行。

#### Scenario: 入口调用产生计量行（时间/调用方/单价），目录浏览不产生计量
- **GIVEN** 一个已声明、已上架、已定价（`unit_price_usd=0.0025`）的驻留服务
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wx-metering-console --scenario acc-wx-4`
- **THEN** 退出 0：目录列表/详情浏览前后 `invocations.summary.total` 为 0 不增长；持 workload-key 入口调用一次后 `summary.total=1`，计量行含 `started_at`/`caller=metering-caller`/`caller_kind=workload-key`/`key_id`/`cost.unit_price_usd=0.0025`/`cost.usd=0.0025`，workload 视图 `usage.calls_total=1`、`cost.usd=0.0025`；再次浏览目录后计量行仍为 1、usage/cost 不变

### Requirement: 探针缺失兄弟仓或被拒绝时具名报红
`scripts/test-wanxing-runtime-stories.mjs` SHALL 定位兄弟仓 `fd-wanxing` 实现（`FD_WANXING_ROOT` 可覆盖；扫描兄弟仓与 `git worktree list`；都没有时临时检出钉住提交 `d88d9f9` 复用 `node_modules`）；找不到实现/依赖或断言失败 MUST 非零退出并输出具名 `fail`，不得静态放绿。

#### Scenario: 检出不可用或断言失败时报红
- **WHEN** `fd-wanxing` 检出不可用或探针断言失败
- **THEN** 命令非零退出并输出 `fail us-wx-metering-console.acc-wx-3` / `acc-wx-4` 及缺失原因

### Requirement: 声明与蓝图双侧登记
`product-blueprints/wanxing.yaml` 的 `us-wx-metering-console` 的 `links.changes` MUST 含 `wanxing-metering-console-evidence`，且故事 status MUST 保持 ready（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs wanxing-metering-console-evidence`
- **THEN** 2 条 dotted 场景声明 valid