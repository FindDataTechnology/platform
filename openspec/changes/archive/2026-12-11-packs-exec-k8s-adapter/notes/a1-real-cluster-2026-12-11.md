# 2.1 真集群轮证据（转记）：exec-k8s 适配器在 cheap 建真 Job — 2026-12-11

> **这是转记，不是本机复跑。** 本机（macOS 工作站，8GB）无 kubeconfig、无集群。
> 原始证据：`openspec/changes/facet-plugin-host/notes/a1-exec-k8s-real-2026-12-11.md`
> 原始提交：`088823078` `test(evidence): A1 真机轮——exec-k8s 适配器在 cheap 建真 Job 跑通（complete/exit 0）`
> （已是本分支 HEAD `228c3c387` 的祖先）
> 原文件 sha256：`5d8e1af0a61cb916e78b58fb7e88ce40ed22f31e39790aafd5e12366083b56ab`
> 转记人：实施岗 `bl-packs-exec-k8s-adapter`（2.2 归档轮）

## 0. 证据适用性核对（证据与代码同版）

被测适配器 `packs/exec-k8s/facet-plugin/index.mjs` 的 sha256 在三处完全一致：

| 取法 | sha256 |
| --- | --- |
| 证据提交 `088823078`（`git show 088823078:packs/exec-k8s/facet-plugin/index.mjs`） | `4d13968af0be2b474bb7e9aaa9cc1cc61ac609093a003802e995722f4e68025c` |
| 分支 HEAD `228c3c387`（`git show HEAD:packs/...`） | 同上 |
| 当前工作树（`shasum -a 256`） | 同上 |

适配器自 `08fb5e8bd` 落地后未再改动（`git log --oneline -- packs/exec-k8s/facet-plugin/index.mjs` 只有这一条）。
⇒ A1 真机轮跑的确实是本树里的这一份代码，证据可直接归到本 change 的 2.1。

## 1. 装置（原文要点）

- 适配器：`packs/exec-k8s/facet-plugin/index.mjs`（依赖注入契约
  `{createJob, waitFor, deleteJob}`；`waitFor` 回 `{status: succeeded|failed|timeout, stdout, stderr, exitCode}`）
- 客户端：`/tmp/a1-exec-k8s-real.mjs`，用 `kubectl --context cheap` 实现上述三个方法
- 集群：cheap（k3s），namespace `fd-prod`
- Job：`facet-turn-a1real-main-1`，镜像 `busybox:1.36`，
  `sh -c 'echo "EXEC-K8S-REAL OK: $FACET_TURN_TEXT"'`

## 2. 真实输出（原文逐字）

```
start: {"mode":"kubernetes-job","source":"inline","namespace":"fd-prod","created":false}
turn result: {"text":"EXEC-K8S-REAL OK:","stopReason":"complete","exitCode":0}
```

- `start()` 只记录模板、不建资源（`created:false`）
- `turn()` 建 `batch/v1` Job → 轮询到 `succeeded=1` → 读 pod logs 回传 stdout → `stopReason:"complete"`、`exitCode:0`

## 3. 复跑命令（原文）

```bash
kubectl --context cheap get jobs -n fd-prod | grep facet-turn   # 应无残留（有则手动 delete 点名）
node /tmp/a1-exec-k8s-real.mjs
```

## 4. 判读与范围边界（诚实记录，不夸大）

- 「建 Job → 等结束 → 读 logs → 删 Job」四段在真集群成立；stdout 回传与 `stopReason` 符合 turn 协议。
- **范围边界**：A1 轮是**直接调用适配器模块**（`createK8sAdapter`）+ kubectl 三方法客户端，
  没有经过 `facet/plugin-host.js` 的 `registerAdapter` turn 回路。「装配侧接线」那一半由
  本仓契约测试覆盖（`packs/exec-k8s/exec-k8s-plugin.test.mjs` 的 1.3 用例族：声明/注册/半注册摘除）。
- 两个已被原文查明的**非适配器缺陷**：①首次跑残留 Job 是 A1 客户端没转发 `ttlSecondsAfterFinished`
  （适配器 spec 里有 TTL=600s）；②`FACET_TURN_TEXT` 在 Job 内展开为空是测试脚本的
  `sh -c` + `kubectl --env` 双层引号问题，env 注入本身经 `kubectl --env` 确认存在。

## 5. 对 2.1 的裁定

tasks 2.1 的 verify 是「命令 + 真实 Job 输出进 notes；b5 的 A1 轮用本适配器复跑」：

- 命令：§3；真实 Job 名：`facet-turn-a1real-main-1`；日志片段：§2 —— 落点即本文件（`notes/`）。
- b5 的 A1 轮就是 §1–§3 的这次运行，用的是本适配器同版代码（§0 哈希一致）。
- 因此 2.1 判 **通过**，勾选依据是上面这份已提交的真机证据；**本机未复跑**（无集群，解除条件见
  `notes/implementation-2026-12-11.md` §5）。
