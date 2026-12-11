# 任务：packs-exec-k8s-adapter

- [x] 1.1 `packs/exec-k8s/manifest.json`：`facetPlugin.provides.exec: ["k8s"]` + `contributes: ["service"]`？不——exec 插件是 service 形态的一种，声明 `exec` 而**不**声明 routes；形状以 plugin-contribution-spec 的 validateFacetPlugin 判据为准 — **verify**: `node --test test/facet-plugin-host.test.mjs` 的 manifest 用例族把新 pack 装进去过 validateFacetPlugin 全绿
- [x] 1.2 `packs/exec-k8s/facet-plugin/index.mjs`：导出 `registerAdapter({register})` → `register("k8s", (options) => adapter)`；adapter 实现 `start/turn/stop/pid/capabilities()` 五方法，kube 客户端从 `options.client` 注入（三方法契约：createJob/waitFor/deleteJob） — **verify**: 契约测试用假客户端：turn 建一次 Job、stdout 回传、失败退出码透传、stop 删 Job；缺 client 时 start 抛带原因错误
- [x] 1.3 `packs/exec-k8s/exec-k8s-plugin.test.mjs`（+ 进 `scripts/unit-shard.mjs` 的 pack lane）：`registerAdapter` 形状、未声明 kind 拒注册（host 侧已有行为，测试钉住）、capabilities 只含词表内值 — **verify**: `node --test packs/exec-k8s/exec-k8s-plugin.test.mjs` 全绿；覆盖率闸 `node --test scripts/test-unit-shard-coverage.mjs` 绿（packs/exec-k8s 已接线）
- [ ] 2.1 真集群轮（deploy 侧）：在 cheap 用真客户端装配（kubectl 或 client-node），`tide`/facet 的一个 turn 走 k8s 适配器建真 Job 并收回结果；证据（Job 名 + 日志片段）落 `openspec/changes/packs-exec-k8s-adapter/notes/` — **verify**: 命令 + 真实 Job 输出进 notes；b5 的 A1 轮用本适配器复跑
  - STATUS 2026-12-11: **BLOCKED(needs-environment)** —— 本机无集群/无 kubeconfig；解除条件与客户端三方法契约见 `notes/implementation-2026-12-11.md` §5。代码侧（1.1–1.3）已绿，勿假勾。
- [ ] 2.2 `openspec validate packs-exec-k8s-adapter --strict` + 归档 — **verify**: 退出码 0
  - STATUS 2026-12-11: validate 已过（exit 0）；**归档未做**——归档移动 `openspec/changes/<id>/` 出本簇文件白名单，且应以 2.1 完成为前提，留给主理人合并时执行。
