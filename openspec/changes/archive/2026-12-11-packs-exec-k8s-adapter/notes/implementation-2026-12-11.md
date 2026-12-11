# exec-k8s 适配器：实施记录（2026-12-11，簇 tide/k8s）

本文件是 `packs-exec-k8s-adapter` 的实施证据与**下一位接手人需要知道的事**。
基线 `31d9716`。本簇只做 tasks 1.1–1.3；2.1 真集群轮留部署侧（BLOCKED，见 §5）。

## 1. 交付物

| 文件 | 承担 |
| --- | --- |
| `packs/exec-k8s/manifest.json` | `facetPlugin.provides.exec: ["k8s"]`，`contributes: ["service"]`，无 `routes` |
| `packs/exec-k8s/facet-plugin/index.mjs` | `registerAdapter({register})` + 五方法适配器 + 6 个纯逻辑导出 |
| `packs/exec-k8s/exec-k8s-plugin.test.mjs` | 契约测试（假 kube 客户端，不连集群），16 条 |
| `test/facet-plugin-host.test.mjs:530-563` | manifest 用例族：**磁盘上这一份** pack 过 `validatePackManifest` + `validateFacetPlugin` |
| `scripts/unit-shard.mjs:116-119` | `packs/exec-k8s` 进 pack lane（否则覆盖闸判它 orphaned） |

零核心改动：`FACET_EXEC_KINDS` 早有 `k8s`，`facet/plugin-host.js` 的 `registerAdapter`
支路早已完整。这是「只新增一个插件」的第一次实证（ADR-0007 判据）。

## 2. 判据与实测

```
$ node --test packs/exec-k8s/exec-k8s-plugin.test.mjs
ℹ tests 16  ℹ pass 16  ℹ fail 0

$ node --test --test-name-pattern="exec-k8s pack" test/facet-plugin-host.test.mjs
ℹ tests 1  ℹ pass 1  ℹ fail 0

$ node --test scripts/test-unit-shard-coverage.mjs
ℹ tests 8  ℹ pass 8  ℹ fail 0

$ node scripts/unit-shard.mjs --list | grep exec-k8s
packs/exec-k8s/exec-k8s-plugin.test.mjs

$ openspec validate packs-exec-k8s-adapter --strict
Change 'packs-exec-k8s-adapter' is valid          (exit 0)
```

反向验证（证明测试不是与实现一起绿的空转）：把 `capabilities()` 改成 proposal 写的
`{ background: true }` → 用例红，`assertAdapter` 抛
`reports unknown capability 'background'`；把 `stop()` 的 `deleteJob` 摘掉 → 用例红。
两处均已还原。

全量 `test/facet-plugin-host.test.mjs` 本机 30/31：唯一失败是 3.1（真进程起
`facet/index.js`），原因是本 checkout 没有 `node_modules`（`Cannot find package
'express'`）。与本改动无关（3.1 装的是 audit-ledger），CI 装依赖后由 CI 判。

## 3. 与 proposal 不一致的一处（已按代码裁定，需在主理人处确认）

proposal 写 `capabilities()` 声明 `{ background: true }`，但 kernel 的能力词表
`ADAPTER_CAPABILITIES`（`packages/facet-kernel/src/harness.js:12-23`）里**没有**
`background`，`assertAdapter` 对未知键直接抛 TypeError。声称它 = 让宿主在
`create()` 时炸掉，插件永远起不来。

裁定：**词表优先**，`capabilities()` 返回 `{}`（调用方按 absence 降级，与 proxy-local
同款）。tasks 1.3 的判据本身就写「capabilities 只含词表内值」，与此一致。
若产品确实需要「异步/后台」这个能力位，正确路径是给 `ADAPTER_CAPABILITIES` 加值
——那在 `packages/facet-kernel/`，不在本簇白名单内。

## 4. 形状决定（接手人最容易被绊的三处）

1. **`pid()` 返回 Job 名（字符串），不是整数。** 集群里「这一轮跑在哪个运行时上」的
   诚实对应物就是 Job 名。因此 kernel 的 `assertTurnContract`
   （`packages/facet-kernel/src/turn-contract.js:60`，要求整数 pid）**不适用于**本适配器
   ——那是进程形态的判据，不是 turn 协议的判据。turn 协议本身（`{text, stopReason}`）
   已满足。
2. **`turn()` 接两种调用形状**：`(sessionId, text, options)`（session.js）与 `(text)`
   （work.js 的 harness executor）。后者少一个参数；归一在 `normalizeTurnArgs`，不报错
   ——报错会让 work 路整条哑掉，而它送来的正文没有问题。
3. **Job 名必须跨进程唯一**：`facet-turn-<runId>-<session>-<seq>`。只有 `seq` 时，两个
   宿主都用默认 sessionId `main` 会撞出同名 Job，集群以 `AlreadyExists` 拒收。`runId`
   默认每实例随机 6 hex，部署侧可传 pod 名以便反查。

## 5. 2.1 真集群轮：BLOCKED(needs-environment)

**解除条件**：一台能连集群的机器（cheap 节点或任何有 kubeconfig 的宿主）+ 一个真
kube 客户端装配。最省事的装配：

```js
// 部署侧（不在本仓 CI 里跑）
import { createK8sAdapter } from "./packs/exec-k8s/facet-plugin/index.mjs";
const client = {
  createJob: (spec) => kc.createNamespacedJob({ namespace, body: spec }),
  waitFor:   (spec, timeoutMs) => /* 轮询 Job status + 读 pod logs */,
  deleteJob: (name) => kc.deleteNamespacedJob({ namespace, name, propagationPolicy: "Background" }),
};
```

客户端契约（部署侧必须满足，否则适配器的假设不成立）：

- `createJob(spec)` → resolve `{ name }`；**同 spec 只调一次**。
- `waitFor(spec, timeoutMs)` → resolve
  `{ status: "succeeded"|"failed"|"timeout", stdout, stderr, exitCode }`；
  `stdout` 就是 assistant text。未知 `status` 会被适配器以 `EXEC_K8S_BAD_RESULT` 拒。
- `deleteJob(name)` → resolve `{ deleted: boolean }`；**Job 已不存在时不得抛**
  （`kubectl delete --ignore-not-found` 即可）。`stop()` 靠这一点保持幂等。

证据要求（本 change 2.1 的 verify）：命令 + 真 Job 名 + 日志片段落本目录；
`b5` 的 A1 轮用本适配器复跑。

## 6. 2.2

`openspec validate --strict` exit 0 已验；**归档未做**——归档要移动
`openspec/changes/packs-exec-k8s-adapter/` 到 `archive/`，在本簇文件白名单之外，且
应以 2.1 完成为前提。留给主理人在合并时执行。
