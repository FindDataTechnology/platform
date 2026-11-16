# unify-gateway-health-wait

## 1. 共用入口

- [x] 1.1 新增 `scripts/lib/wait-for-health.mjs`：`waitForHealthy(base, { path, budgetMs, intervalMs, init, accept, onDead, failMessage })`，
      预算缺省 30s、`HEALTH_BUDGET_MS` 可覆盖；失败抛 `failMessage(waitedMs, { dead })`（不传则用默认文案）
      - 30s 这个缺省不是新拍的：`test-app-pairing.mjs` 已经论证过（CI run 42477779338：15s 在 2 核争用机上被读成硬失败，
        而同一提交本地 15/15 过），理由随实现搬进模块头注释
      - 预算只许**放大**：`healthBudgetMs()` 对 `0` / 负数 / `abc` 一律退回 30000（自证里三路都钉了）
- [x] 1.2 `scripts/test-gateway-health-wait.mjs`：自证八路 + 一条结构断言，实跑 **8/8 绿**
      - 八路：预算缺省与环境变量覆盖（含非法值）／轮询次数算术（30s/250ms=120、60s/100ms=600、极小预算≥1）／
        健康即返回／超时抛错且念出「预算 + 实际等待 + 路径」／`onDead` 早退不耗满预算／
        `failMessage` 两分支（dead / 非 dead）都带调用方自己的日志／`init` 与 `accept`（204 不算就绪）
      - 结构断言：收编文件里出现 `if (i === <字面量>) throw` 即 ✗，且必须引用 `scripts/lib/wait-for-health.mjs`

## 2. 收编各处（每处：删循环、保留原报错文案）

- [x] 2.1 `scripts/test-cell-gateway.mjs`（20s ⇒ 30s 缺省）
- [x] 2.2 `scripts/test-cell-bindings.mjs`（20s ⇒ 30s）
- [x] 2.3 `scripts/test-gateway-sessionless.mjs`（20s ⇒ 30s；顺手删掉收编后无人调用的 `sleep` 定义）
- [x] 2.4 `scripts/test-onboarding-hosted.mjs`（原 30s，只换成共用入口；同样删掉孤儿 `sleep`）
- [x] 2.5 `scripts/test-session-share.mjs`（原 10s：100×100ms）
- [x] 2.6 `scripts/test-mp-auth.mjs`（原 10s）
- [x] 2.7 `scripts/test-mp-demo.mjs`（原 10s）
- [x] 2.8 `scripts/test-app-pairing.mjs`（它的 30s 口径搬进 lib，函数保留、注释指向模块）
- [x] 2.9 **普查多出来的第九处** `scripts/test-cell-isolation.mjs`（原 120×500ms=60s，轮询 `/api/ready` 且要 200）：
      用 `init: { headers: identity }` + `accept: (res) => res.status === 200` + `budgetMs: 60_000` 收编
      - 普查口径：`grep -l "i === 1[12][0-9]\|i === 79" scripts/test-*.mjs` ⇒ 收编后只剩本自证文件（注释引用）
      - **故意不收**：`test-cell-auth-paths.mjs` / `test-cell-workspace.mjs` 也 loop `i < 100`，但那是 `readDump`
        等 `spawn-dump.json` 可解析（文件轮询，失败语义不同），并进去只会让断言含义变糊——写进自证注释里
      - **故意不收**：`test-cell-gateway.mjs` 里 `for (i < 40) … if (i === 0) assert…` 那段是等冷启 store 载作业，
        首轮就断言、没有超时语义；结构断言因此收紧成「必须 `throw`」才判红（第一版按 `if (i === N)` 判，把它误报了）

## 3. 验证

- [x] 3.1 逐个跑收编过的文件，把红的按「环境红 / 真红」分开记录
      - **放宽预算（`HEALTH_BUDGET_MS=90000`）八份全绿**（`~/.finddata/ci-substitute/1116/hw/summary.txt`）：
        `mp-auth` 18 条 / `session-share` 8 / `gateway-sessionless` 1 / `mp-demo` 7 / `onboarding-hosted` 2 /
        `cell-bindings` 1 / `cell-gateway` 3 / `app-pairing` 15，全部 `rc=0 fail=0`
      - 其中 `cell-gateway`（改前 301s 全红）与 `cell-bindings`（改前 229s 全红）现在都 `rc=0` ⇒ 那些红确实是预算不足，
        不是产品缺陷（同族于 `startup-slower-than-liveness-budget-looks-like-a-hang`）
      - **缺省预算**另跑 `test-mp-auth.mjs` ⇒ `rc=0`、18/18（先前一次 `tests 1 / fail 1` 是批量跑刚结束时的残留端口，复跑不复现）
      - `biome check` 覆盖我改过的 11 个文件：0 error（顺带抓到两处 import 插错位——一处落进了 stub 模板字符串、
        一处因为「已包含 wait-for-health.mjs」的判据撞上了我刚写的注释而根本没插）
- [x] 3.2 结构断言实跑通过；红证已做
      - 红证：往 `test-cell-gateway.mjs` 的 `await waitForHealthy(base, {` 前插
        `for (let i = 0; i < 80; i++) { if (i === 79) throw new Error("probe"); }` ⇒
        `✖ 收编过的文件不许再自己数探测次数 … test-cell-gateway.mjs: 仍在自己数探测次数`
      - 恢复：`cp` 回备份，`sha256` 与改动前逐位相同（`cb16f0c0…`），自证回到 8/8
