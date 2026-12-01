# Tasks

## 1. A · 回绿

- [x] 1.1 design-lint 红点已在真源修掉（`e1ad1a4ff` 改名走 ConfirmDialog、`619608861` 控件尺寸回设计系统、`778996dd4` 清公开 CI 的 lint 与 design-lint 红）；本变更不改它，仅记录证据
- [x] 1.2 修 `scripts/test-agent-runner.mjs` 用例 2.1 的就绪竞态（`ECONNREFUSED`）——已落（commit 43abcab7a `portOpen` 就绪等待）；本机 `node --test scripts/test-agent-runner.mjs` 73/73 绿、无 ECONNREFUSED。
- [x] 1.3 出片后在公开仓确认 push 到 main 的 CI 全绿（A/C 上游修复 + 本变更缓存生效后）——**已证(2026-12-01)**：公开仓快照 `72057d91`(base `3fad523f2`，含本轮的 e2e 陈旧断言修 `c0ebabf66` 与 typecheck 修) CI **success**（run @08:18:53Z）。A/C 上游 + 缓存生效后 CI 回到可解读的绿。

## 2. C · 降 flake

- [x] 2.1 `packs.spec.js` 已在上游给足等待修掉（`cbf23ef09`）；`367df292b` 扩了三个 chronic spec 的等待
- [ ] 2.2 剩余无 flake 历史红点：在 runner 独立复跑 3×，全绿者登记台账（以 spec 文件名为键），任一红者按回归修
- [ ] 2.3 确认 `check-e2e-budget.mjs` 预算 job 在更新后的台账下判据稳定

## 3. B · 提速 / 降本

- [x] 3.1 为三个独立锁文件依赖树加 `actions/cache`：`.dsh-matrix`（unit+e2e）、`facet/cli`（unit）、`app`（unit），键为对应 `package-lock.json` 哈希 + OS + node25；安装步骤按 `cache-hit` 守卫，未命中即就地安装（与原流程一致）
- [x] 3.2 未命中即回退就地安装；`if: steps.<cache>.outputs.cache-hit != 'true'` 守卫保证首跑不破，结果不被误报
- [x] 3.3 历史依赖复核：unit 的 `fetch-depth: 0` 因 `test-knowledge-profile-noop` 搜历史而保留（本变更不改，注释已记录理由）——已核：ci.yml 两处 fetch-depth:0 带注释理由；该 test 确有 5 处 git 历史读取（git log/rev-list），保留成立。
- [x] 3.4 分片划分语义未变：unit 仍按文件列表严格划分、e2e 仍 `workers: 1`；未动 `unit-shard.mjs` / 预算判据
- [~] 3.5 出片后实测：首跑（冷缓存）全绿、次跑命中缓存后 unit/e2e 时长下降；job 数与并发预算的进一步收敛留作后续（降 shard 数会拉长单 run 反馈回路且牺牲红点定位粒度，需权衡）。——**时长下降已实测，冷跑全绿有保留**：unit shard 1 冷缓存首跑（run `46586688403`@05:56Z，cache 落地后第一个 run）**206s** → 命中缓存（run `46609059071`@08:40Z 及后续 `46636489068`@11:26Z）**138–139s**，约 **33% 降**（省在 setup+install 段）。e2e 基本持平（~600s，执行时间为主，缓存的 install 段占比小）。**保留说明**：那个冷跑 run 本身是 failure（当时还有别处代码红，非缓存问题），所以「首跑冷缓存**全绿**」这条我没法据它勾上；缓存命中后的 run 现已多次全绿（见 3.6）。job 数/并发收敛按原意留后续。
- [x] 3.6 出片验证 cache 命中后 push CI 仍全绿。——**已证**：快照 base `c725aae89`→`3cfdc2e`（cache 命中腿）公开仓 push CI **16/16 全绿**（run `46640707522`，含 e2e flake-budget 聚合闸与 unit 全 8 分片）。cache 命中不破坏 push CI 的绿。
