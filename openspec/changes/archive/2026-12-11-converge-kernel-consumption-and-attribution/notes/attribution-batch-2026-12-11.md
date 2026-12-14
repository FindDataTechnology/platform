# 归属台账一批：派生重算 + credential/settings/config 族归类（scratch 取证，2026-12-11）

Tasks 3.1 / 3.2 的落点是 `fd-infra-deploy/tools/execution-module-attribution.json`。该仓不在本簇可写范围
（白名单只列 `execution-module-attribution.{js,ts,tsx,jsx}`，无 `.json`），且该仓当前分支
`lane-hi-reader-probes` 有 4 个未解决 `UU`（`all-services/prod/{capability-attribution-reader,chain-probes-gate,fleet-bridge-run-snapshot-reader,fleet-workspace-reader}.yaml`），
写入即改他人工作树。因此派生与归类在 scratch 完成并记录在此，供台账 owner 机械套用。

`lib/rhythm.js → kernel` 已由 `facet-work-route` 9.1 出过 patch（见
`openspec/changes/facet-work-route/notes/attribution-rhythm-2026-12-10.md`），本文件不重复。

## 1. 重派生：88 → 92，可重复

台账 `_meta`：`derived_from: paas@gitee/main`、`derived_at: 2026-12-06T17:07:56+08:00`、`pure_module_count: 88`。

本 worktree（`--ref HEAD` = `5f422443e`）重派生：

```
$ python3 tools/derive_pure_modules.py --ref HEAD --out /tmp/derive-a.json   # 92 条
$ python3 tools/derive_pure_modules.py --ref HEAD --out /tmp/derive-b.json   # 92 条
$ diff /tmp/derive-a.json /tmp/derive-b.json && echo DETERMINISTIC
DETERMINISTIC: two runs byte-identical
```

与台账逐条比对：

- **ADDED（派生有、台账无）4 条**：`lib/bench-config.js`、`lib/subagent-metering.js`、
  `lib/tide-runner-lifecycle.js`、`lib/zero-output-warn.js`
- **REMOVED（台账有、派生无）0 条**

与核查闸同结论（4 条 `MISSING_IN_ATTRIBUTION`，无 `STALE_IN_ATTRIBUTION`）：

```
$ PAAS_REPO=/Users/chengsishi/finddata/paas-tide-conykern2-wt \
    python3 fd-infra-deploy/tools/check_execution_module_attribution.py --ref HEAD
FAIL
  - MISSING_IN_ATTRIBUTION: lib/bench-config.js (pure module not registered)
  - MISSING_IN_ATTRIBUTION: lib/subagent-metering.js (pure module not registered)
  - MISSING_IN_ATTRIBUTION: lib/tide-runner-lifecycle.js (pure module not registered)
  - MISSING_IN_ATTRIBUTION: lib/zero-output-warn.js (pure module not registered)
```

**ref 必须钉死。** 同一份台账在两个 clone 上给出不同缺失集：`facet-work-route` 当时在
`paas-tide-consume2-wt` 上只报 2 条（`subagent-metering`、`zero-output-warn`），本 worktree 报 4 条
（多 `bench-config`、`tide-runner-lifecycle`）。原因是派生集随 `--ref` 变，而台账 `_meta.derived_from`
只记了 `gitee/main` 这个名字、没记 sha。台账落地时应把 `derived_from` 写成 `paas@5f422443e` 这类带 sha 的形式。

## 2. 归类与理由（按现有三档口径）

现有分档锚点：`kernel` = 执行层语义、纯函数、不引用宿主私有概念（如 `lib/cell-mcp-budget.js`「Cell 的 MCP 预算，执行层语义」）；
`host` = 宿主运行时/进程/部署约定（如 `lib/catalog-restart-retry.js`「宿主生命周期」、`lib/config-apply.js`「配置应用」）；
`domain` = 业务规则或通用工具函数（如 `lib/fetch-with-timeout.js`「带超时 fetch，工具函数」）。

### 2.1 新增 4 条（3.1 的必然产物）

```json
{
  "module": "lib/bench-config.js",
  "tier": "host",
  "reason": "bench 对端配置读取（BENCH_URL 归一、提案面/运营面令牌、域名与 mode），env 名即宿主部署约定，无业务规则",
  "consumers": ["lib/bench-proposal-client.js", "lib/bench-ops-client.js"],
  "precondition": null
}
```

```json
{
  "module": "lib/subagent-metering.js",
  "tier": "kernel",
  "reason": "子代理子回合的计量归属与累加（upstream 标识 > 派发戳 > none），纯函数无 I/O，属执行层语义",
  "consumers": ["server/dsh-events.js", "server/runner-subagent-metering.js", "agent-runner/manager.js"],
  "precondition": null
}
```

```json
{
  "module": "lib/zero-output-warn.js",
  "tier": "domain",
  "reason": "零输出诊断（聚合边界「N 输入 0 输出」告警），通用工具函数，不含宿主状态",
  "consumers": ["server/builtin-pack-bootstrap.js", "lib/fleet-ops-manager.js", "lib/copilot-presets.js"],
  "precondition": null
}
```

```json
{
  "module": "lib/tide-runner-lifecycle.js",
  "tier": "host",
  "reason": "Tide runner 进程生命周期（SIGTERM/SIGINT 下 claim 结算），宿主进程模型特有",
  "consumers": ["scripts/tide-run-backlog.mjs"],
  "precondition": null
}
```

### 2.2 credential / settings 族（3.2 点名）

```json
{
  "module": "lib/platform-credential-keys.js",
  "tier": "host",
  "reason": "平台凭证键名单一清单（构建闸 check-bundle-credentials 与子进程环境擦除 dsh-profile 共读），宿主部署约定",
  "consumers": ["dsh-profile.js", "scripts/check-bundle-credentials.mjs", "agent-runner/child.js"],
  "precondition": null
}
```

```json
{
  "module": "lib/settings-keys.js",
  "tier": "host",
  "reason": "用户设置键名单一清单（settings.json → 子进程环境的三处消费者共读），宿主运行时约定",
  "consumers": ["electron/config/settings.js", "supervisor/steward-main.js", "local-services.js"],
  "precondition": null
}
```

`lib/rhythm.js` → `kernel` 见 §0 提到的 `facet-work-route` patch，本批不改判。

## 3. 落地方式：合并，不覆盖

`derive_pure_modules.py --out <台账>` 会以派生结果**整份覆盖**，把 30 条已分类条目（kernel 5 / host 9 / domain 16）
全部打回 `undecided`。落地 MUST 是「派生集 ∪ 既有 tier」的合并，且只对新增模块取 §2 的归类：

1. 读既有台账，按 `module` 建索引保留 `tier` / `reason` / `consumers` / `precondition`；
2. 对 §1 的 4 条新模块写入 §2.1 的条目；
3. 对 §2.2 的 2 条改写 `tier` 与 `reason`；
4. `_meta.pure_module_count` 改 92，`derived_from` 带 sha；
5. 复跑核查闸须 `OK`（无 `MISSING_IN_ATTRIBUTION`、无 `STALE_IN_ATTRIBUTION`）。

## 4. 阻塞与解除

- **阻塞**：台账 `.json` 不在本簇白名单；`fd-infra-deploy` 工作树带 4 个 `UU`，写入即污染他人合并。
- **解除条件**：(a) 台账 owner 清掉 `lane-hi-reader-probes` 的 4 个 `UU`；(b) 授权本簇写该 `.json`（或由 owner 按 §2/§3 套用）；(c) 复跑 §1 的核查命令至 `OK`。

## 5. 落地（2026-12-11 晚，本文件 §1–§4 的数字作废）

§1–§4 是「只差写入」时的取证，其中 **92 条 / ADDED 4 条** 是 `5f422443e` 上的结论，不是本簇基线。
实际落地按本簇基线 `bd794a24561eb77826b165244893b3cab1e4d5cb` 重算，并写进了 `fd-infra-deploy` 的独立
worktree（`.worktrees/attr-converge`，自 `origin/main@14034e43` 开分支 `tide/attribution-converge-2026-12-11`，
commit `a2d9766a`）——共享树 `lane-hi-reader-probes` 的 4 个 `UU` 一点没碰。

- **93 条，不是 92**。ADDED = `lib/bench-config.js`、`lib/blueprint-rules.js`、`lib/subagent-metering.js`、
  `lib/tide-runner-lifecycle.js`、`lib/zero-output-warn.js`；REMOVED 0。多出的 `lib/blueprint-rules.js`
  是 `ef62f5386` 去掉 `node:crypto` 之后才变成零 import 的，11-08 那批取证时它还不是纯模块。
- **`lib/rhythm.js` 的 consumers 不照抄 `facet-work-route` 的 patch**。那份 patch 写
  `cron.js` / `server/cron-runner.js`，但本树这两个文件对 `rhythm` 零引用；真实 consumers 是
  `agent-runner/scheduler.js`、`agent-runner/rollover.js`、`lib/pack-manifest.js`。
- **`_meta.derived_from` 记 sha**（`paas@bd794a245…`），不再是 `paas@gitee/main`——§1 里
  「两个 clone 两套缺失集」的根因就是它没记 sha。
- `derive_pure_modules.py` 增 `PAAS_REPO` 环境变量（与 checker 同约定）；否则默认 `/tmp/L7-paas`
  在本机不存在，这条派生无法复现。
- 红绿：同 checker、同 `--ref bd794a245…`、同 `PAAS_REPO`，基线台账 `FAIL`(5 条 `MISSING_IN_ATTRIBUTION`，
  rc=1) → 新台账 `PASS`(rc=0)。
- 剩余：该 commit 待 `fd-infra-deploy` owner 合并进 main；合并前卫生链第 67 项在 canonical 树仍红。
