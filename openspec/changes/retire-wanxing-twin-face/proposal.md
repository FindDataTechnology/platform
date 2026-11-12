# 摘除萬星旧替身并把入向消费收成有契约的消费（retire-wanxing-twin-face）

## Why

`gateway/wanxing/` 自 2026-11-06「unify-wanxing-a2a-face」4.x 起就**已摘挂**：`gateway/index.js:1034-1039` 的注释自己写着"nothing in this process imports gateway/wanxing anymore"，卡片/目录/管理路由的唯一出面是萬星 facade（`wanxing.finddatatech.cloud`）。但这份 1332 行的死代码仍在仓里，并且**仍在被维护**：`abf5241cc` 那次 provider.url 脱敏提交还改了它的 `a2a.js`。

更贵的是它的测试还挂在 `test:unit` 上：`package.json:21` 的 `--test scripts/test-*.mjs` 通配会跑

- `scripts/test-wanxing-facade.mjs`
- `scripts/test-wanxing-bookkeeping.mjs`
- `scripts/test-fleet-report.mjs`
- `scripts/bench-wanxing-bookkeeping.mjs`

前两个已被 `fd-wanxing/scripts/` 里的同名版本**超前**（fd-wanxing 版含指纹硬化用例 2.3b 与冷启动死锁回归，paas 版没有）。于是本仓维护着「一份过时的实现 + 一套过时的测试」，而真正的实现在姊妹仓——任何人想改萬星行为，先要判断改哪一份。

同时本仓是萬星公开面的**消费者**，但消费是裸的：

| 消费者 | 位置 | 问题 |
|---|---|---|
| 谦面脊柱 | `facet/supply-catalog.js:199` | `status: a.status ?? "unknown"` —— 而生产上 façade 从来不发 status（见 `close-wanxing-domain-linkage`），这一行永远产出 unknown，且没有任何形状校验 |
| 壹座主人跨线 | `server/routes/fleets.js:1648` | 直接吃 `byCaller[].email/turns/minutes/usd/pending`，无形状断言 |
| 壹座 ops-console | `services/ops-console/index.js:337` | 直接吃 board 的十几个字段（`states`/`runners`/`ingest_lag`/`settled_pending`/`wake_ms`…），无形状断言 |

以及身份语义的第 3、4 份副本：`agent-runner/fleet.js:16` 与 `facet/supply-catalog.js:50` 各写一份 `slugFor`，注释里只能写"mirrors the serving plane's own derivation"（`supply-catalog.js:46`）——靠人读注释对齐。

## What Changes

**① 删除死替身**
- 删 `gateway/wanxing/`（`a2a.js` / `bookkeeping.js` / `core.js` / `fleet-report.js` / `index.js` / `store.js`）。
- 删对应的 4 个过期脚本（含 bench），`test:unit` 的 415 文件基线相应减少。
- 删 `scripts/make-public-snapshot.mjs:407` 里针对该文件的脱敏例外项（文件没了，例外项会成为死配置并掩盖真正的新例外）。

**② 修一处悬空实现指针**
- `openspec/specs/caller-preferences/spec.md:6` 的实现归属注仍指 `gateway/wanxing/a2a.js`。实际活着的直通缝是 `server/a2a-client.js`（被 `cron-runner` / `agent-session` / `team-dispatch` / `turn-request` / zhiyu lane 使用）。改成指向它。

**③ 入向消费升级为有契约的消费**
- vendor 萬星的契约副本到 `facet/contract/wanxing-public-api.v1.json`（与 fd-wanxing 逐字节相同）。
- 三个消费者各加一条按契约的形状断言；脊柱的 facade 投影对畸形条目不静默（丢弃 + 计数）。
- 脊柱的 `status` 从「永远是 unknown 的兜底」变为「透传服务面报的四态；未报仍是 unknown」。

**④ 身份语义按夹具对齐**
- `agent-runner/fleet.js` 与 `facet/supply-catalog.js` 各跑一份萬星发布的 `agent-identity.fixture.json`；不共享代码（借用契约禁进程内耦合）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `supply-catalog`：扩写「The facade species is fed by instance truth」——服务面报的四态 status 必须原样透传，未报才 unknown；消费者对畸形条目必须丢弃并计数，不得静默产出错误行；并新增一条要求：脊柱对萬星公开面的消费按已发布的契约修订号做形状校验。

## Non-goals

- **不改 platform 域的对外行为**：`gateway/wanxing/` 已经摘挂，删除是纯死代码清理，路由面零变化。这也是本 change 不新增「platform 不挂载萬星面」这条要求的原因——那条行为已在 `unify-wanxing-a2a-face` 归档时定型，再写一遍只会制造第二处真相。
- 不把萬星目录/管理面搬回 platform 域（方向相反）。
- 不改 `FLEET_BOARD_URL` / `WANXING_FACADE_URL` 的取值或部署清单。
- 不动 `scripts/probe-wanxing-*.mjs`（它们打的是线上端点，不是死代码）。
- 不处理工作区根下的三份 paas 整仓拷贝（`paas-wecom-archive/`、`paas-ir-hotfix/`、`paas-ir-cards/`，各含一套 `gateway/wanxing/` + `facet/` + `agent-runner/`）：它们不是 git 仓、不是本仓的分支或 worktree，删除或改造需要用户裁决。本 change 只把它们**清点入账**（见 tasks 5.5），不擅自处理。

## 已知账外资产（本次清点，不处理）

| 目录 | 性质 | 与本仓的关系 |
|---|---|---|
| `paas-wecom-archive/` | 整仓拷贝（非 git），63 个 wanxing 相关文件 | 含完整旧替身与脊柱的陈旧影子 |
| `paas-ir-hotfix/` | 整仓拷贝（非 git），63 个 | 同上 |
| `paas-ir-cards/` | 整仓拷贝（非 git），63 个 | 同上 |
| `.work-paas-71/` | 整仓拷贝（非 git，**隐藏目录**，此前未被发现），同上 | 同上 |
| `paas/dist-opensource/{platform,publish}/` | **生成物**（开源导出快照） | 会把旧替身与身份规则一并发布出去 |

用表达式（而非声明名）计数：`slugFor` 在工作区里全量 **60 处**——两仓活代码 9 处、探针/前端 3 处、这 4 棵影子树与 2 份生成物 48 处。它们不是独立实现，是同一实现的陈旧影子；但只要存在，「改一处」就变成「改九处、且要记得另 51 处是什么」。
- 不改 `server/a2a-client.js` 的行为，只修注释指向。

## Impact

**代码（paas）**
- 删：`gateway/wanxing/*`（6 文件）、`scripts/test-wanxing-facade.mjs`、`scripts/test-wanxing-bookkeeping.mjs`、`scripts/test-fleet-report.mjs`、`scripts/bench-wanxing-bookkeeping.mjs`。
- 改：`scripts/make-public-snapshot.mjs`（去例外项）、`facet/supply-catalog.js`（status 透传 + 形状校验 + 畸形计数）、`facet/contract/wanxing-public-api.v1.json`（新）、`agent-runner/fleet.js` 与 `facet/supply-catalog.js`（夹具测试）。
- 测试：`scripts/test-supply-catalog.mjs` 增畸形条目与四态透传用例；新增 `scripts/test-wanxing-contract-consumer.mjs` 覆盖三个消费者。

**规格**
- `openspec/specs/caller-preferences/spec.md:6` 的实现归属注（属 Purpose 区块的注记，按 CLI 对 Purpose 的例外处理；不改任何 Requirement）。
- `supply-catalog` 的 delta。

**运维**
- 无 manifest 变更、无新 env。`test:unit` 覆盖文件数下降（删除的 4 个都是死代码测试），需在 CI 记录新基线以免被误读为「测试被删了」。基线校准依据：`fd-wanxing/scripts/` 下的同名测试已覆盖同一实现且更新，跨仓核对命令见 tasks 1.4。
