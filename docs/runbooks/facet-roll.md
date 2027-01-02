# Runbook：facet 生产滚版（facet-roll/1）

**这份 runbook 的唯一目标**：把「换一片 facet 镜像」从"凭手感操作、掉十几分钟"变成"一条命令 + 两个数字"。
两个数字是：`prepullSeconds`（镜像真到节点上花了多久）与 `watch.downtimeSeconds`（用户真的不可用了几秒）。

## 什么时候用

- 要换 `fd-prod/facet` 的镜像（新片、回滚片都算）；
- **不要**用来做"只改 env"的变更——那种变更不必预热，但要知道它仍然会掉 15–25 秒（`Recreate` 一次性换 pod）。

## 前置（顺序不能反）

1. **镜像必须先在 ccr 上可见**（节点只从 ccr 拉）：
   `skopeo inspect docker://ccr.ccs.tencentyun.com/finddata/zhiyantai-facet:<tag>`
   tag 用**快照 sha7**（`facet-<snapshot sha 前 7 位>`），不是 gitee sha。
2. **先改部署清单再滚**，否则 Argo 的 `selfHeal` 会把 `set image` 的成果改回去。
3. **临时关掉 Argo 的 automated 同步**（滚完再恢复），否则它会抢在预热前自己拉镜像：

```bash
kubectl --context cheap-ts -n argocd get application all-services-prod -o jsonpath='{.spec.syncPolicy}' > /tmp/argo-syncpolicy.json
kubectl --context cheap-ts -n argocd patch application all-services-prod --type json \
  -p '[{"op":"replace","path":"/spec/syncPolicy/automated","value":null}]'
```

4. 确认节点上的 image GC cronjob 当前**没被**别人暂停（脚本会自己停/恢复，但别踩别人的窗口）。

## 滚

```bash
node scripts/facet-roll.mjs \
  --tag facet-<sha7> \
  --context cheap-ts --namespace fd-prod --deploy facet \
  --registry ccr.ccs.tencentyun.com/finddata/zhiyantai-facet \
  --node <node-name> \
  --gc-cronjob image-gc-cheap8 --gc-namespace node-debugger-privileged \
  --probe https://facet.finddatatech.cloud/api/health=200 \
  --probe https://facet.finddatatech.cloud/api/abilities/cloud-access/catalog=401 \
  --watch-interval 5 --poll 10 --prepull-timeout 2400 --rollout-timeout 900
```

- `--preflight-only`：只停 GC + 预热 + 删临时 pod，不动 Deployment（用来先验"镜像能不能到节点"）。
- `--dry-run`：只打印计划（CI 用它钉顺序）。

## 判据（不满足就不算滚完）

| 判据 | 看哪 |
| --- | --- |
| 窗口 | 结果 JSON 的 `watch.downtimeSeconds < 60`（真前滚实测可以是 0） |
| 新片真在跑 | `kubectl -n fd-prod get pod -l app.kubernetes.io/name=facet -o jsonpath='{.items[0].spec.containers[0].image}'` |
| 语义级验证 | **用旧片没有的路由**判：未登录 `/wake`、`/invoke` 必须是 401（不是 404/503） |
| 关机点复位 | cronjob `spec.suspend == false`、Argo automated 已恢复 |

## 收尾

```bash
kubectl --context cheap-ts -n argocd patch application all-services-prod --type merge \
  -p "{\"spec\":{\"syncPolicy\": $(cat /tmp/argo-syncpolicy.json)}}"
```

失败时脚本会自动切回旧片并等其收敛（退出码 1）——**不要**手工再 `set image` 一次，先把 `/tmp/roll-*.json` 的 `rollback` 段看清楚。

## 已知坑（都实测过）

- 节点每 15 分钟的 `crictl rmi --prune` 会删掉"刚预热但还没有容器引用"的新镜像 → 预热完必须立刻切；
- GC 的 content prune 与在飞拉取并发会删 ingest（`rename …/ingest/… no such file`）→ ErrImagePull 反复重试；
- 冷拉在这台节点约 0.5–0.8MB/s，387MB 的片预热约 10 分钟；瘦身（展开 1.46GB→1020MB）直接决定这个数字。
