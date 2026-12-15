# 边界账：gateway 四件套归属（B 步，待主人裁决）

采证命令（在工作区根执行）：

```
for f in gateway/packs.js gateway/supply-store.js gateway/vendors.js gateway/market.js; do
  grep -rn "$f" --include='*.js' --include='*.mjs' --include='*.ts' --include='*.json' . 2>/dev/null | grep -v node_modules
done
```

以下清单只列真实代码消费者（file:line），注释命中与 `tmp/` 临时目录单列/剔除。
结论只做归属建议，**不搬模块**；搬迁须等主人裁决后另立施工 change。

## gateway/packs.js — 双线共用（市场注册表面）

- `server.js:173` `import { createPackRegistry, registerPackRoutes as registerMarketPackRoutes }` — paas 服务生产消费
- `fd-payments/src/gateway-admin.js:5,40` — 支付服务 admin 面（注释 + 覆盖块分工说明）
- `fd-payments/test/credential-boundary.test.mjs:29` — 支付服务凭证边界测试
- `scripts/test-runtime-profile-gate.mjs:33`、`scripts/test-publish-rate-admin.mjs:6`、`scripts/test-deploy-roster-gate.mjs:30`、`scripts/test-facet-platform.mjs:23,684,749`、`scripts/test-facet-publish-bridge.mjs:23`、`scripts/test-facade-matters.mjs:22`、`scripts/test-gateway-sessionless.mjs:20`、`scripts/test-packs-route-surface.mjs:30`、`scripts/test-official-showcase.mjs:29`、`scripts/test-market-locale-refetch.mjs:28`、`scripts/test-migrate-single-to-cell.mjs:20` — 测试面消费
- `web/src/lib/packs-api.ts:101`、`server/pack-manifest-source.js:182` — 前端/服务端注释引用（非 import）

建议归属：独立市场注册服务（或 facet 域内服务 + 显式 API），paas 与 fd-payments 走接口而非源码 import。
拆分代价：4098 行、路由注册与 admin key 覆盖块耦合，需先切 registry/routes 接口并迁移 11+ 测试与生产 import。

## gateway/supply-store.js — facet 主消费

- `facet/index.js:26` `import { createSupplyStore, registerSupplyStoreRoutes }` — facet 服务生产消费
- `scripts/test-supply-store.mjs:28`、`scripts/test-supply-store-migrate.mjs:30`、`scripts/test-face-endpoint-contract.mjs:24` — 测试面消费

建议归属：facet。拆分代价：低（单消费者 + 3 测试），随 facet 镜像独立出片即可。

## gateway/vendors.js — facet 主消费

- `facet/index.js:27` `import { registerVendorRoutes }` — facet 服务生产消费
- `scripts/test-market-revenue-share.mjs:24`、`scripts/test-vendor-supply-open.mjs:21`、`scripts/test-stored-admin-route-consistency.mjs:25` — 测试面消费
- `tmp/tide-review-repro/cross-vendor-credit.test.mjs:21` — 临时复现目录，不计入归属判断

建议归属：facet。拆分代价：低-中（与 market 的分配/结算路径有测试层耦合）。

## gateway/market.js — 双线共用（结算表面）

- `facet/index.js:29` `import { registerMarketRoutes }` — facet 服务生产消费
- `fd-payments/test/gateway-port-market.test.mjs:19`、`fd-payments/test/credential-boundary.test.mjs:28,102` — 支付服务测试消费
- `scripts/test-stored-admin-route-consistency.mjs:27`、`scripts/test-market-revenue-share.mjs:25,314` — 测试面消费
- `fd-payments/src/gateway-admin.js:5`、`fd-payments/src/ledger-client.js:3`、`fd-payments/test/gateway-port-market.test.mjs:3` — 注释引用（账本端点约定）

建议归属：与 packs.js 同批裁决（市场/结算域），不得单独挪走；fd-payments 必须经账本端点而非源码直调。
拆分代价：中-高（余额闸读 market_purchases 账本，涉及结算语义回归）。

## 负例自证（路径隔离）

`node --test scripts/test-facet-image-workflow.mjs` — 1/1 pass，实测输出：

```
Facet paths: [ 'facet/**', '.github/workflows/facet-image.yml' ]
Paas paths-ignore: [ 'facet/**', '.github/workflows/facet-image.yml' ]
All workflow path filter assertions passed.
```

即：改 `facet/**` 不触发 paas image workflow，facet 有独立 workflow 路径过滤。

## 残留项（不是本卡判据，如实记录）

`grep -rn 'facet/acceptance' server/ scripts/ lib/` 仍命中 3 处（均为 1.2 声明文件之外的卡外文件）：
- `server/gate-command-shell-dialect.test.js:45` — 仍相对 import `../facet/acceptance/acceptance.js`
- `scripts/test-acceptance-kinds-agreement.mjs:29` — 读 shim 源码做一致性比较
- `scripts/build-facet-tide.mjs:54` — 构建清单仍列 shim 路径

按 spec「shim 除外」口径，这些是对 shim 的引用而非 shim 自身；是否算 1.2 验收残留由主理人裁决，本卡不改代码。
