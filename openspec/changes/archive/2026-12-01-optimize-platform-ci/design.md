# Design

## Context

见 proposal.md - Why。本设计的约束来自现状测量：

- `unit` 8 分片 + `e2e` 4 分片 + `gates` + `dsh-contracts` + `unit-coverage` + `e2e-budget` = 16 job/run；账号级并发槽很快被单 run 占满。
- 每分片的准备步骤是 5 条安装：`npm ci`（跳过 web 构建）、`web:install`、`facet/cli ci`、`app ci`、`dsh-matrix ci`（拷到 `$HOME/.dsh-matrix`）。同一份活跑 ~13 次。
- `unit` job 用 `fetch-depth: 0`，注释指出 `test-knowledge-profile-noop` 会搜历史找引入某拼写的 commit 并归档其父。这是唯一确证需要全历史的地方（需在实现时逐一复核）。
- 红点证据：
  - `test-design-lint.mjs`：公开树 `actual 3, expected 0`，3 条全在 `CommandPalette.tsx`。
  - `test-agent-runner.mjs` 2.1：`fetch failed / connect ECONNREFUSED 127.0.0.1:42014`，端口探活与真实监听之间的 TOCTOU。
  - `check-e2e-budget.mjs`：`packs.spec.js` 无 flake 历史却红 → 判回归。

## Goals / Non-Goals

**Goals:**
- 让 `push` 到 `main` 的 CI 回到可解读的绿/红（红必须指向真问题）。
- 把每个 run 的依赖安装次数从 ~13 降到 1–2，缩短 run 总时长并降低并发槽占用。
- 给 e2e「无历史红点」一个机械可执行的证伪路径，而不是靠人反复重跑。

**Non-Goals:**
- 不改产品运行时、API、部署面。
- 不引入自托管 runner / 第三方 CI（本变更是把现有 GHA 工作流收敛，不是换平台）。
- 不扩大或缩小测试覆盖；分片划分语义保持不变（unit 按文件列表严格划分、e2e `workers: 1` 的进程约束不动）。

## Decisions

**D1 · 安装产物分发，而非合 job。**
- 选择：新增一个轻量 install job，做一次全量安装（root + web + facet/cli + app + dsh-matrix），把 `node_modules` 相关目录打包成 artifact；分片 job 下载还原后直接跑测试。
- 备选：把安装塞进一个 job 再用 matrix 复用——matrix 无法跨 job 共享态，排除。合并分片减少 job 数——会牺牲分片并行度与红点定位粒度（当前「哪个文件红了」正是靠分片隔离），排除。
- 权衡：artifact 体积大（node_modules 可达数百 MB），但 artifact 存储曾触碰免费额度上限（历史 ~575 MB vs 500 MB）。因此**优先考虑用 `actions/cache` 缓存安装产物按 lockfile hash + OS 命中**，而非 upload-artifact；cache 不占 artifact 配额。这是 D1 的关键取舍，实现时以 cache 为主、artifact 仅作 cache 未命中的兜底或不采用。**BREAKING 风险点**：公开快照 `EXCLUDE_PATHS` 会让各分片文件集不同，缓存内容必须覆盖所有分片所需依赖（web/app/facet 全套），不能按分片裁剪。

**D2 · `fetch-depth` 收窄。**
- 选择：unit 分片保留全历史仅当复跑证明某测试确需历史（`test-knowledge-profile-noop` 是候选）；若能把该测试改成不依赖历史（给定 commit 或改用 fixtures），则 unit 恢复默认深度。e2e/gates 默认深度。
- 备选：全部 shallow——会打红需要历史的测试，排除。全部全历史——浪费，排除。

**D3 · agent-runner 就绪竞态修正。**
- 选择：测试在探活端口后，真监听启动与首次 `fetch` 之间加入就绪等待（轮询到监听建立或监听方上报 ready 事件）再发请求；删除「靠随机推进端口碰运气」的隐式假设。
- 备选：加固定 sleep——掩盖竞态、拖慢，排除。加重试——把竞态藏起来，排除。

**D4 · e2e 无历史红点的证伪判据。**
- 选择：`check-e2e-budget.mjs` 维持「无 flake 历史的红 = 回归」的默认判定，但把「独立复跑 3× 全绿即判 flake 并登记台账」写成显式、可由实现任务执行的流程；台账登记以 spec 文件名为键。
- 备选：放宽为「红就红」——失去回归信号，排除。

**D5 · 回绿定义。**
- 选择：「回绿」= push 到 main 的 CI 在**不改测试判据、不 skip 门**的前提下全绿。禁用以 `continue-on-error`、`if: false`、删测试作为回绿手段。

## Risks / Trade-offs

- [cache 命中不可靠，安装仍重复] → 用 lockfile hash + OS + Node 版本做 key；命中率低时回退到当前逐分片安装（保留原步骤作为兜底）。
- [artifact 触发免费存储配额] → 优先 cache 而非 artifact；若必须 artifact，控制 retention-days: 1 并在设计说明里标注配额风险。
- [收窄 fetch-depth 打红隐藏的历史测试] → 实现时先全量复跑 unit，逐条确认无历史依赖后再收窄；有依赖的改测或保留该 job 的全历史。
- [复用安装产物漏掉公开快照的文件差异] → 安装 job 跑在**出片后的树**/与分片同一 ref，绝不跨 ref 复用；分片下载后仍执行必要的轻量校验（如关键包存在性）。
- [flaky 复跑证伪被滥用成「重跑到绿」] → 固定 3× 且必须全绿才登记台账；任一红则按回归处理。

## Migration Plan

1. 先落 A（baseline 补 3 条 + agent-runner 就绪修正），单独出片验证「push 回绿」。
2. 再落 C（e2e 复跑证伪 + 台账），确认预算 job 判据稳定。
3. 最后落 B（安装去重 + fetch-depth），灰度：先在 unit 分片试 cache 命中率与时长，再推广到 e2e。
4. 回滚：每一步都是 `ci.yml`/脚本层面的独立改动，回滚即 revert 对应 commit；不改运行时不需回滚数据。

## Open Questions

- `test-knowledge-profile-noop` 是否可以脱离历史（改用固定 commit/fixtures）？——可在 B 实现时实测，不影响 A/C 与 spec 契约。
