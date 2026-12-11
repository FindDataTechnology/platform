# 提案：packs-exec-k8s-adapter —— exec-k8s 适配器插件（facet-plugin-host 4.2 的验收对象）

## Why

`facet-plugin-host` 任务 4.2 的原判据写的是「`exec-k8s` 适配器插件…真集群轮留环境门」。2026-12-11 复核（b5 实测 + 协调者复跑）证明**从未实施**：

- `lib/plugin-contribution-spec.js:184` 的 `FACET_EXEC_KINDS = ["local", "k8s"]` 是校验闭集，声明 `k8s` 合法；
- `facet/plugin-host.js:485-520` 的 `registerAdapter({register})` 接线完整（未声明的 kind 注册会被拒、半注册会摘除）；
- 但 `packs/` 里没有任何插件声明 `provides.exec: ["k8s"]`，也没有 `registerAdapter` 导出——**功能未写，不是等环境**。

后果：facet-plugin-host 的 ac-pad-1/2 故事验收没有对象可跑；「集群调度执行形态」只是词表里一个值。

## What Changes

1. 新 pack `packs/exec-k8s/`：manifest 声明 `facetPlugin.provides.exec: ["k8s"]`，entry 导出 `registerAdapter({register})` 注册 `k8s` 适配器。
2. 适配器实现 facet-kernel `assertAdapter` 的接口（`start / turn / stop / pid / capabilities()`），把一次 turn 映射成一个真实 Kubernetes Job：
   - `start`：记录 job 模板来源（ConfigMap 或内联），不建资源；
   - `turn`：用注入的 kube client 建 Job（`batch/v1`）并等待完成，返回 stdout/stderr/exitCode；
   - `stop`：删除/取消该 Job；
   - `pid`：返回 `jobName`（进程概念的诚实对应物）；
   - `capabilities()`：声明 `{ background: true }`（Job 异步运行）等既有词表内的值。
3. **kube 客户端依赖注入**（不是 SDK）：适配器只调 `client.createJob(spec)` / `client.waitFor(spec, timeoutMs)` / `client.deleteJob(name)` 三个方法，contract 测试用假客户端；真集群轮由部署侧装配 `@kubernetes/client-node`（或 kubectl exec）实现同一三方法。
4. `facet-plugin-host` tasks.md 4.2 的定性已更正（见 9872dec）；本 change 合入后 4.2 按真机轮重评，ac-pad-1/2 才有对象。

## Impact

- 新增：`packs/exec-k8s/`（manifest + entry + contract 测试）。
- 不改核心：`FACET_EXEC_KINDS` 已有 `k8s` 值，`plugin-host` 接线已存在——本 change 是**只新增一个插件**，零核心改动（ADR-0007 的判据）。
- 验收：假客户端契约测试（本仓 CI 可跑）+ 真集群轮（在 cheap 建真 Job，`deploy 侧验证`）。

## Stories

- `us-plugin-add-only-diff`（ac-pad-1/2 的对象）：作为团队管理员，我要装一个 exec-k8s 插件就让集群调度可用，核心代码一行不改。
