# Proposal

## Why

`CELL_CREDENTIAL_LEGACY=1` 是 harden-cell-isolation 留下的回滚开关：其它 cell 内部门（广播、智语、采集）在它打开时接受共享 master。角色自服务写入 `/api/roles/self` 曾经也走这条路，并且**从请求体 `email` 推导目标身份**。共享 master 不指向任何具体身份，而每个 cell 进程都持有它，所以任何持有该 secret 的调用方（或被租户影响的 cell）都能用一行 `body.email` 冒充任意用户改写其业务角色，并让该写入以受害者名义落账。这与 `cell-isolation` 已声明的「角色写入的身份取自凭据而不是请求体」直接冲突；`gateway/index.js` 里也留了 `shortcut:` 注释指出该缺口，但一直没有关掉。

## What Changes

- `/api/roles/self` 在灰开关下不再回落到 `body.email`：共享 master 被显式拒绝（401），目标身份只能来自 per-cell 凭据。
- cell 侧 `writeSelfAssignment` 移除 legacy body-email 分支：无论开关如何，身份都不上行；没有 `CELL_ID` 时直接 fail-closed，而不是把 `email` 放进请求体。
- 红绿测试覆盖：共享 master + `body.email` 冒充受害者被拒；per-cell 凭据与正常 onboarding 写在开关下不受影响。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `cell-isolation`：新增「遗留共享凭据不得代任意身份写角色」要求；把灰开关的适用范围从「角色写入也接受共享 master」收紧为「其它内部门可接受，角色写入必须 per-cell」。

## Impact

- `gateway/index.js`：`/api/roles/self` 删除 legacy body-email 分支，共享 master 显式 401。
- `server/onboarding.js`：`writeSelfAssignment` 不再发送 `email`、不再因 legacy 跳过 `CELL_ID` 检查。
- `scripts/test-onboarding-hosted.mjs`：新增一条网关级红绿用例（真实 gateway + 真实 cell）与一条写路径单元用例。
- 无数据库迁移、无新环境变量：`CELL_CREDENTIAL_LEGACY` 语义仅收窄，其它内部门行为不变。
- 迁移期影响：仍只持有共享 master 的旧部署会在角色写入上 fail-closed（返回 401/502），这是本 change 选择的安全姿态。
