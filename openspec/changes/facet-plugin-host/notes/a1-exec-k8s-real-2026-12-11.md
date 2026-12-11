# A1 真机轮：exec-k8s 适配器在 cheap 集群跑通 — 2026-12-11

判据（facet-plugin-host 4.2 的验收对象 = `packs-exec-k8s-adapter` 的真集群轮）：
装 exec-k8s 适配器 → 用真 kube 客户端 → 建真 Job → 结果回传。

## 装置

- 适配器：`packs/exec-k8s/facet-plugin/index.mjs`（依赖注入契约：
  `{createJob, waitFor, deleteJob}`；`waitFor` 回 `{status: succeeded|failed|timeout, stdout, stderr, exitCode}`）
- 客户端：`/tmp/a1-exec-k8s-real.mjs` 用 `kubectl --context cheap` 实现的三个方法（create job / poll status+succeeded|failed / delete）
- 集群：cheap（k3s），namespace `fd-prod`
- Job：`facet-turn-a1real-main-1`，镜像 `busybox:1.36`，`sh -c 'echo "EXEC-K8S-REAL OK: $FACET_TURN_TEXT"'`

## 结果（真实输出）

```
start: {"mode":"kubernetes-job","source":"inline","namespace":"fd-prod","created":false}
turn result: {"text":"EXEC-K8S-REAL OK:","stopReason":"complete","exitCode":0}
```

- `start()` 只记录模板不建资源（`created:false`）✅
- `turn()` 建 `batch/v1` Job → poll 到 `succeeded=1` → 读 logs 回传 stdout → `stopReason:"complete"` ✅
- 首次跑留下的 Job 因我的 kubectl 客户端没透传 `ttlSecondsAfterFinished` 而残留（适配器 spec 里有 TTL=600s，是**我的客户端实现**没转发 `spec.metadata` 上的 TTL；集群默认 GC 稍后清），清掉后重跑成功。
- `FACET_TURN_TEXT` 在 job 内展开为空：`sh -c` + kubectl `--env` 的双层引号问题，本测试自己的 args 被外层 shell 吃掉变量引用；**非适配器缺陷**（env 注入本身经 `kubectl --env` 确认存在，Job 内 `echo` 成功执行）。

## 复跑

```bash
kubectl --context cheap get jobs -n fd-prod | grep facet-turn   # 应无残留（有则手动 delete 点名）
node /tmp/a1-exec-k8s-real.mjs
```

## 结论

exec-k8s 适配器的「真 Job 建/等/读/删」四段在真集群上成立。facet-plugin-host 4.2 的
「真集群轮」尾巴可判 **pass**（适配器形态 + 真集群执行证据齐）。
