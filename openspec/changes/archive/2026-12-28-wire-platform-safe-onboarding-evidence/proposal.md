---
lane: fix
stories:
  - us-wp-safe-self-serve-onboarding
---

# Change: wire-platform-safe-onboarding-evidence

## Why

`us-wp-safe-self-serve-onboarding`（开户幂等可重入，重跑不换凭据）的实现已经落地在兄弟仓
`fd-wire`：`cell-manager` 的 `CellManager.provision` 对已 ACTIVE 客户 no-op、
`CellGrant.grant` 幂等 upsert scope / 条目可见性 / 预检映射、`runner.run_once` 对 ACTIVE
客户跳过 provision/grant；控制台首登开户 `onboard_console_customer` 对已映射客户直接早退
（`key_once=None`）、`minted` 断点续作不重复铸 key；`validate_customer_id` 在建卷/建容器之前
校验 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` 并在拒绝时给出可读原因。

但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop
因而持续把它列为 story gap，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的 fd-wire 开户行为，不改故事正文与
ready 状态（不把故事标成 verified）。

## Stories

- `us-wp-safe-self-serve-onboarding` — 开户幂等可重入，重跑不换凭据。

## What Changes

- 在 `product-blueprints/wire-platform.yaml` 的 `us-wp-safe-self-serve-onboarding` 故事上登记
  `links.changes: [wire-platform-safe-onboarding-evidence]`，并追加蓝图 history v4。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把两条验收场景 `A1` / `A2` 绑定到
  可复跑探针。
- 新增 `scripts/test-wire-platform-onboarding.mjs` + `scripts/wire-onboarding-probe.py`：
  - 平台侧开户（cell-manager）：真实运行兄弟仓 `fd-wire/cell-manager` 的 pytest 5 例
    （provision 幂等、非法 customer_id 拒绝、grant 幂等 upsert、runner 幂等重跑、CLI 非法 id），
    并用探针在临时 home + `FakeDriver`/`FakeRegistryClient` + 桩 key 通道上真跑
    `CellManager.provision` / `CellGrant.grant` / `mint_customer_key` / `runner.run_once`：
    同 customer_id 重跑容器数仍为 1 且规格不变、scope / 条目可见性 / 组 / 预检映射原样、
    key 通道零新增铸/吊且 `customer_key_ids` 不变；
  - 控制台首登开户（wire-api）：真实运行兄弟仓 `fd-wire/api` 的 pytest 4 例（首登自动开户、
    sub2api 不可达无半开户态并恢复、铸 key 失败恢复不重复铸、minted 断点续作不重复铸），
    并在探针里用临时 sqlite 平台库真跑 `onboard_console_customer`：重复调用 `key_once=None`
    且 `mint` 调用数不变、minted 断点续作不重铸、明文 key 不落库；
  - 非法 `customer_id`（非字母数字开头 / 字符集超出 `[A-Za-z0-9._-]` / 超过 64 位 / 空）：
    探针覆盖 `provision` / `grant` / `mint-key` 三入口与 CLI 子进程，断言拒绝原因可读
    （白名单正则 + alnum start）且零容器 / 零卷 / 零状态 / 零 registry 写入 / 零铸 key，
    审计只留 error；
  - 接线/文档核对：`validate_customer_id` 先于 `init_volume` / `driver.create`；provision 的
    ACTIVE 分支 no-op；grant 不触 key 通道；console 铸 key 受 `pending` 门控且已映射客户早退；
    onboarding 文档 §2 的幂等口径与 customer_id 白名单原文。
- 新增 `specs/wire-platform-safe-onboarding/spec.md` 规格增量，锁住开户重入幂等、key 不重铸、
  非法 customer_id 无半开状态的验收口径。

## Non-goals

- 不改兄弟仓 `fd-wire` 的 `cell_manager` / `console/onboarding.py` / 文档；
- 不改 `product-blueprints/wire-platform.yaml` 的既有故事正文与 ready 状态；
- 不在本仓重复实现开户编排；
- `mint-key` 是显式一次性命令，不在重跑链路（provision/grant/runner）内；本 change 不把
  重复调用 `mint-key` CLI 当作幂等入口。

## Impact

- 文档：`product-blueprints/wire-platform.yaml`、`openspec/changes/wire-platform-safe-onboarding-evidence/*`。
- 测试：`scripts/test-wire-platform-onboarding.mjs`、`scripts/wire-onboarding-probe.py`
  （依赖兄弟仓检出或 `FD_WIRE_ROOT`；兄弟仓/运行依赖缺失时探针报红而非放绿）。