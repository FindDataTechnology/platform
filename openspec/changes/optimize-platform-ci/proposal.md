# Proposal

## Why

壹座（platform）的 CI 在过去一天里 **26/30 次 push 都是红的**，且每次 push 扇出 16 个 job、把完整依赖安装重复跑十几遍。红了的门没人看——lint / 单测 / e2e / flake 预算全被同一个「红」掩盖，等于没有门；同时 16 job/run 几乎占满账号级并发槽，多个并行会话各切快照时互相排队 30–40 分钟。现在要把这三件事一起收口：先回绿，再提速降本，再压 flake。

## What Changes

- **A 回绿（最小、首先）**
  - `scripts/design-lint-baseline.json` 给命令面板落地带来的 3 条新债补基线（`web/src/components/CommandPalette.tsx`：tiny-control ×2、hardcoded-micro-label ×1），或就地改用设计原语消除，二选一。
  - `scripts/test-agent-runner.mjs` 用例 2.1「rebound descriptor reaches composition through the live listener」在 `ECONNREFUSED 127.0.0.1:42014` 上 flake：修掉「端口探活后、真监听起来前就 fetch」的就绪竞态（等监听就绪再发请求），不要让测试靠重跑碰运气。
- **B 提速 / 降本**
  - 8 个 unit 分片 + 4 个 e2e 分片现在每个都执行 `npm ci` + `web:install` + `facet/cli ci` + `app ci` + `dsh-matrix ci`，改成**一次安装、产物分发**（安装 job 产 artifact，分片只还原），在不破坏分片隔离语义的前提下把安装次数从 ~13 降到 1–2。
  - 复核 `fetch-depth: 0`：仅保留真正需要历史的那条测试，其余用默认深度；避免每个 job 都拉全历史。
  - 重新核算 job 数与并发预算，给账号并发槽留余量（并行会话不再互相堵死）。
- **C 降 flake**
  - e2e 预算判为「无 flake 历史却红」的 spec（`packs.spec.js`、`team-directory.spec.js`）在 runner 上独立复跑 3×：真回归就修，flake 就登记进台账。**BREAKING**（仅对「把已知 flake 当回归修」的语义而言：台账变更后，原本被判红的文件可能转为绿灯，需在设计里写明判据）。

## Capabilities

### New Capabilities

（无新增能力。CI 与 e2e 的契约已由既有能力承载。）

### Modified Capabilities

- `ci-pipeline`: 安装去重（一次安装产物分发）、job 数/并发预算、`fetch-depth` 范围、回绿定义。
- `e2e-testing`: 无 flake 历史红点的「独立复跑 3× 证伪」判据与台账登记语义。

## Impact

- `.github/workflows/ci.yml`：`unit` / `e2e` / `gates` 三个 job 的安装步骤、`fetch-depth`、分片依赖关系。
- `scripts/design-lint-baseline.json`、`scripts/test-agent-runner.mjs`、`e2e/*.spec.js` 相关红点文件、`scripts/check-e2e-budget.mjs` 的 flake 台账。
- 公开出片仓 `FindDataTechnology/platform` 的 CI 运行成本与排队时间。
- 不触达运行时、API、部署面；无产品行为变更。
