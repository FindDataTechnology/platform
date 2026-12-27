# wire-platform-safe-onboarding Specification

## Purpose
`us-wp-safe-self-serve-onboarding`（开户幂等可重入，重跑不换凭据）的验收口径：平台侧开户（fd-wire cell-manager）与
控制台首登开户（fd-wire api）对同一 customer_id 重跑不新建容器、不换已有 key、非法 customer_id 在任何副作用前被拒；
场景判据以真实运行兄弟仓实现的可复跑命令为证据。

## Requirements

### Requirement: 同一 customer_id 重跑开户不新建容器且原样保留授权
平台侧开户（兄弟仓 `fd-wire` 的 `cell_manager`）对已开过户的 `<customer_id>` 重跑
`provision` MUST 为 no-op：不新建容器、不重复注册条目、不重建数据卷，容器规格（env/mounts）
保持不变；重跑 `grant` MUST 幂等 upsert：scope 文档、条目 `group-restricted` 可见性与
`wire-cust-<customer_id>` 组、预检 caller-map 与首跑一致；`runner.run_once` 对 ACTIVE 客户
MUST 跳过 provision/grant。

#### Scenario: 重跑后容器与授权原样保留
- **GIVEN** 企业 `acme` 已开过户：1 个容器 `fd-wire-cell-acme`、数据卷 `daas.db`、scope
  `mcp-wire-cell-acme`、group-restricted 条目与 caller-map 已就位
- **WHEN** 真实运行 `CellManager.provision("acme")`、`CellGrant.grant("acme")` 与
  `runner.run_once` 重跑
- **THEN** `driver.call_count("create", "fd-wire-cell-acme") == 1`、容器规格与首跑逐字段相同、
  scope / 条目可见性 / 允许组 / caller-map 逐字段不变、runner 步骤为 status(already active) /
  relay / registry

### Requirement: 重跑开户不换已有 key
重跑开户链路 MUST NOT 触碰 key 通道：`provision` / `grant` / `runner` 不调用铸 key 或吊销；
`cells.json` 中既有 `customer_key_ids` 保持不变、旧 key 不被吊销。控制台首登开户
（兄弟仓 `fd-wire/api` 的 `onboard_console_customer`）对已映射客户重复调用 MUST 返回
`key_once=None` 且不再次铸 key；处于 `minted` 断点的重试 MUST 续作映射落库而不重复铸 key。

#### Scenario: 重跑与断点续作均不重复铸 key
- **GIVEN** `acme` 已铸过一把 key（key_id=kid-1）并在 `cells.json` 留档；控制台 `sub-acme`
  已完成首登开户（key_once 已交付一次），另有 `sub-break` 处于 minted 断点（key_id 已落簿）
- **WHEN** 重跑 `provision` / `grant`，并对 `sub-acme` 重复调用、对 `sub-break` 重试
  `onboard_console_customer`
- **THEN** key 通道铸/吊调用数不增加、`customer_key_ids` 仍为 `[kid-1]`；两次重试均返回
  `key_once=None`，`mint` 调用数不增加，簿记 key_id 不变，明文 key 不落状态/审计/平台库

### Requirement: 非法 customer_id 被拒且不产生半开状态的容器
`customer_id` MUST 匹配 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`（字母数字开头、仅
`[A-Za-z0-9._-]`、长度 1..64）；不合法时 `provision` / `grant` / `mint-key` 与 CLI MUST 抛出
`InvalidCustomerIdError` 并给出可读原因（白名单正则 + alnum start），且 MUST 在任何
建卷 / 建容器 / registry 写入 / 铸 key 之前拒绝。

#### Scenario: 非法 customer_id 拒绝且零副作用
- **GIVEN** 一批非法 `customer_id`：非字母数字开头（`-acme` / `_acme` / `.acme` / `../escape`）、
  字符集越界（`acme corp` / `a/b` / `acme@corp` / `客户`）、超过 64 位（65/80 字符）与空串
- **WHEN** 逐个调用 `provision` / `grant` / `mint-key` 及 CLI `provision` / `mint-key`
- **THEN** 全部以 `InvalidCustomerIdError` 拒绝且消息含 `invalid customer_id`、
  `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` 与 `alnum start`；零容器（`FakeDriver.names == []`）、
  零数据卷、零 state 记录、零 registry 条目/scope/caller-map、零铸 key，审计仅 error 行

### Requirement: 故事场景判据以真实实现执行为证据
`scripts/test-wire-platform-onboarding.mjs` SHALL 真实运行兄弟仓 `fd-wire` 的 cell-manager
pytest 5 例、wire-api 控制台开户 pytest 4 例与 `scripts/wire-onboarding-probe.py`，并核对
文档 §2 与接线；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-wire-platform-onboarding.mjs --story us-wp-safe-self-serve-onboarding --scenario A1` 与 `--scenario A2`
- **THEN** 两条命令均退出 0 并输出 `pass us-wp-safe-self-serve-onboarding.A1` / `.A2`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出
