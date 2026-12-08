## 1. 实现

- [x] 1.1 `agent-runner/orphan-homes.js` 纯函数列量孤儿 home（homeRoot 与 ws/）
  - 锚点：`agent-runner/orphan-homes.js:23` `orphanHomes({ homeRoot, servedKeys, retained, now, dirBytes })`；ws/ 命名空间与 `ws` 根自身排除在 `:32,:41`。
- [x] 1.2 `#emitStorageSample` 同节拍 emit `orphan_home`
  - 锚点：`agent-runner/manager.js:1779-1782`，按 served/retained 白名单列量后 `#fleetEmitRaw({ kind: "orphan_home", payload: { key, bytes, age_days } })`。
- [x] 1.3 `config.orphanHomeRetainDays`（默认 0 只测量）+ 日节拍二次确认后回收 + `orphan_home_reclaimed` 审计
  - 锚点：`agent-runner/config.js:228` `orphanHomeRetainDays`（env `AGENT_RUNNER_ORPHAN_HOME_RETAIN_DAYS`，默认 0）；`agent-runner/manager.js:1790-1808` `#reclaimOrphanHomes`：先 `registryClient.listServedAgents()` 二次确认服务集，超龄才 `rmSync`，`:1804` 发 `orphan_home_reclaimed`（key/bytes/at）；registry 不可达 `:1793-1794` 拒绝猜删。
- [x] 1.4 fd-wanxing `EVENT_KINDS` 收 `orphan_home` / `orphan_home_reclaimed`
  - 锚点：fd-wanxing `services/fleet-observer/store.js:136` 两 kind 入列；`scripts/test-fleet-observer.mjs:855-871` 批提交两种 kind 200 且回执可读。
- [x] 1.5 单测（orphan-homes.test.mjs 6 例红绿，含 ws/ 命名空间与白名单回归）
  - 证据：`node --test agent-runner/test/orphan-homes.test.mjs` 6/6 通过（含 ws/ 根非 home、直落文件非 home、白名单保留）。

## 2. 验收

- [x] 2.1 真 runner 上制造孤儿 home → 观测面出现字节；设小 retainDays → 回收留审计；warm zone 内不被收
  - 证据：`node --test agent-runner/test/storage-pass-ops.test.mjs` 4/4，真实 `ChildManager` + 真实临时 homeRoot：
    - measure-only（retainDays=0）：`orphan_home` 事件带 12_288 / 8_192 字节，磁盘不删，warm-entry 不进孤儿面（用例 1）。
    - retainDays=5：超龄 `sh6-orphan-home` 与 `ws/sh6-ws-orphan` 被回收，各留一条 `orphan_home_reclaimed` 审计（bytes>0、at 有值）；`young-orphan`（1 天，保留期内）与 `warm-entry` 保留；二次 pass 幂等空回收（用例 2）。
    - registry 不可达：拒绝猜删，目录保留（用例 3）。
    - ops 路由：无 token 404、错 token 401、对 token 200 且 `reclaimed` 正确（用例 4）。
  - 跨仓：fd-wanxing `node --test scripts/test-fleet-observer.mjs` 36/36，两种 kind 落库可读。
  - 遗留（不阻塞）：prod ego 观测面的上线读数随下一 runner 镜像上线后补录；本轮无代码改动，不需要新出片。
