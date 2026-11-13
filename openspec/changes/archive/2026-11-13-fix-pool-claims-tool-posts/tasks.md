## 1. 判定

- [x] 1.1 `server/worker-slots.js` 的 `dispatcher()` 增加 `if (task.targetType === "tool") return no("targetType=tool");`，位置紧接 a2a / cluster 两行，注释写明"引擎恒写 `preset=<工具名>`，所以 `!preset` 永远拦不住它"——验证：pod 内 `grep -c 'return no("targetType=tool")' /app/server/worker-slots.js` = 1
- [x] 1.2 确认判定不看 `preset` 有无——验证：单测构造 `tool` 任务（其 `preset` 就是工具名 `websearch::web_search`），断言不被认领

## 2. 红证明

- [x] 2.1 先写用例、在未改动的实现上跑：`actual: [ 'websearch::web_search' ]`——旧实现真的拿工具名当岗位造了一个 worker，与产线 `Unknown agent preset` 同一成因（记录 `/tmp/tool-red.txt`）
- [x] 2.2 改完转绿，并断言该任务不在池队列里（`state !== "queued"`）、`poolStats()` 的 `busy+idle === 0`

## 3. 回归

- [x] 3.1 `scripts/test-worker-pool.mjs` 28/28 绿（含上一条 change 的回收用例）
- [x] 3.2 `scripts/test-fleet-carrier.mjs` 15/15 绿（同样经过 `dispatcher` 的 carrier 闸）
- [x] 3.3 岗位目标（persona）的认领行为不变——既有并行 / persona 复用 / 人优先用例全绿

## 4. 上线与观测

- [x] 4.1 出片并上线：镜像 `daf47c5`（= 合并后的 `e44e1bfc7`：本修复 + 空闲 worker 回收 + 另一条线的「机修：模型窗口按家族表解析」），relay OK + skopeo 在 ccr 查到 digest `sha256:ece7950a…`，清单 `sha-67333c1 → sha-daf47c5` 推 gitee，Argo 同步，`platform` / `platform-demo` 均 rollout 成功；pod 内两项标记各 1 处、`BUILD-INFO.baseCommit` = `e44e1bfc7…`
- [x] 4.2 线上实证（提前做，不等次日 09:00）：用 `POST /api/cron/<id>/run` 直接点火 `job_1794224747477_wjg1rw`，两轮读数把两层缺陷分开钉住——
      ① 只修池后：`failed` / `Error: Search relay unreachable (fetch failed)`（不再是 `Unknown agent preset` ⇒ 已走对工具执行器，换成工具自身的错）；
      ② 再修 relay 地址后：`done` / `success:true` / `duration 18467ms`，`text` 里有真实搜索结果（“我国跨境电商相关政策有哪些？_互动交流 - 福州市人民政府”）。判据成立。
- [x] 4.3 `openspec validate fix-pool-claims-tool-posts --strict` 通过

## 6. 顺着这条线挖出的第二个产线故障（已修，同一轮上线）

工具岗点火后暴露：`web_search` 在生产**整体不可用**。`search-relay` 是 hostNetwork 且钉在节点 `liuliangjkiimypbdzxa`，而 `platform` pod 钉在 `cheap-7`，清单里 `SEARCH_RELAY_URL=http://127.0.0.1:4597` 打的是 cheap-7 自己的回环（注释里“the only caller runs on this same node”从 `15d6025` 起就不成立；`platform-demo` 早因同样原因改用 ClusterIP）。

- [x] 6.1 判据：platform pod 内 `127.0.0.1:4597` → connect failed；`10.43.104.254:4597`（Service ClusterIP）→ 200
- [x] 6.2 修法：`all-services/prod/platform.yaml` 的 `SEARCH_RELAY_URL` 改成与 demo 相同的 `http://10.43.104.254:4597`，注释写明节点不同这件事（commit `8289ac3`，rebase 到 gitee 新头后推送）
- [x] 6.3 生效判据：Argo 同步后 `platform-config` 的值为新地址，`rollout restart` 让 env 生效（ConfigMap 热更新不重建容器），pod 内实测 relay `/v1/search` → 200 且有结果
- [x] 6.4 记录教训：**同一份清单里两个 hostNetwork + 两个节点钉死，用回环互通是静态假设**；判据只能是"从调用方 pod 里 curl 目标"，注释不能当证据

## 5. 发布过程（记录）

- [x] 5.1 出片期间检测到**多条线并发推同一镜像仓**：我的 `67333c1`（已上产）与 `2baa408`（未上产）、另一会话的 `8a23c8d`（含 a2a 出站链深、缺我这两处修复）、以及 `f2f5b7a87`（把「机修」合到**我这条出片分支**上）。处置不是抢，而是**合并**：把 `f2f5b7a87` 合进 `eb378d6e0` 得 `e44e1bfc7`，从它出片——一片同时含双方工作。判据：合并后两项标记各 1 处，`test-llm-client-family-table.mjs` 3/3 绿。
- [x] 5.2 快照仓无历史（每次 push 都是无共同祖先的根提交），内容判据只能按文件取：`gh api "repos/<mirror>/contents/<path>?ref=<sha>"`（zsh 下 URL 必须加引号，否则 `?` 被当 glob）。据此确认 `8a23c8d` 有 `outboundDelegationDepth` 而无我的修复。
- [x] 5.3 Argo 的 `rollout status` 会在**尚未 apply 新 revision 时也报成功**（清单仍指向旧 tag）。判据只能是 deploy 的 `image` 字段变成新 tag；本次轮询 4 次（约 80 秒）才真正 apply。
