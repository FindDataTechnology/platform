# 分片切流运维（park 分片 router）

> 适用：`fd-prod` 的 platform shard router（NodePort 30071）已在公网路径上、`SHARD_COUNT=2` 的现网。谁执行：平台值班（有 `cheap` 集群 kubeconfig + 节点 SSH + platform Deployment 权限）。目标：查某用户落哪片、把单个用户在两片间迁移、扩/缩分片、回滚到单片，并给出验收与已知限制。
>
> 代码：`gateway/router-entry.js`、`gateway/router.js`、`gateway/shard.js`、`gateway/proxy.js`。部署清单：`fd-infra-deploy/all-services/platform-router/platform-router.yaml`、`all-services/platform-shard-1/platform-shard-1.yaml`、`all-services/prod/platform.yaml`；边缘在 `fd-infra-deploy/edge/Caddyfile`（`reverse_proxy <shard-0 mesh ip>:30071`）。规格：openspec `cell-gateway`「Shard decisions SHALL be observable」及 `park-platform-cells-across-nodes`。

## 拓扑与关键配置

```
Caddy (<edge> 公网)  ──►  platform-router  NodePort 30071  （stateless，fd-prod）
                              │  shard = resolveShard(email)  （override 优先，否则 shardFor 哈希）
              ┌───────────────┴────────────────┐
              ▼                                 ▼
      shard 0 = platform                 shard 1 = platform-shard-1
      <shard-0 node>   hostPath /opt/platform    <shard-1 node>   hostPath /opt/platform-shard-1
      CELL_DATA_ROOT=/data/cells          CELL_DATA_ROOT=/data/cells
      宿主: /opt/platform/cells          宿主: /opt/platform-shard-1/cells
      注册表: …/cells/cells-registry.db   注册表: …/cells/cells-registry.db
```

- **router 无状态**：无 hostPath / nodeSelector / hostNetwork；靠 Service DNS 到两片执行体。`SHARD_COUNT=2`，`SHARD_EXECUTORS` 必须**恰好** 2 条 `host:port`（条目数≠count 直接 CrashLoop）。
- **SESSION_SECRET 三处必须一致**：router、`platform`、`platform-shard-1` 都从 Secret `platform-session-secret` 取 `SESSION_SECRET`。任何一处不同，cell 无法校验会话，用户被踢重登（不报错、只表现为掉登录）。轮换必须三处同改、同刻重启。
- **overrides**：ConfigMap `platform-shard-overrides` 的 `data["overrides.json"]`，形如 `{"<normalized-email>": <shard>}`。当前 27 个存量用户全钉 `0`。以只读 `subPath` 挂到 router 的 `/etc/shard-overrides/overrides.json`。**subPath 不随 ConfigMap 热更新**：改完必须 `rollout restart deploy/platform-router` 才生效（文件本身是每次请求重读，但挂载内容不会变）。
- **决策日志**：`SHARD_DECISION_LOG=1` 时每请求打一行 `[shard-decision] {"emailHashPrefix":"…","shard":N,"via":"override|hash","status":?}`。prefix 是 `HMAC-SHA256(key, trim+lower(email))[:12]`，`key = SHARD_LOG_HMAC_KEY || SESSION_SECRET`；两把 key 都没有时**闭嘴**（fail-closed），只有显式 `SHARD_DECISION_LOG_ALLOW_UNKEYED=1` 才退回无 key 的 SHA-256。日志不含明文邮箱。
- **迁移 flag**：`SHARD_MIGRATING_FILE=/etc/shard-migrating/migrating.json`，内容 `{"<email>":true}`。命中的 cell 一律 `503 + Retry-After`，绝不转发。**当前是 emptyDir**：router pod 被重建/重调度即丢 flag（见「已知限制」）。
- **健康**：`SHARD_ACTIVE_PROBE_SECS` 未设/0 = 仅被动（首次失败后冷却 `RETRY_AFTER_SECS=30s`）；>0 则每 N 秒探各片 `/healthz`。`SHARD_UPSTREAM_TIMEOUT_MS` 默认 `30000`，约束 connect + 响应头（已开始响应不截断；0 关闭）。
- **失败语义**：某片不健康或 cell 在迁移中 → 该用户得到 `503`，**永不改投另一片**（另一片是空目录 = 看着像数据丢失）。

## 一、查看某用户落哪片

```bash
export KUBECONFIG=~/.kube/cheap   # 或按本机习惯加 --context cheap
NS=fd-prod; EMAIL='user@example.com'

# cell id = sha256(trim+lower(email))[:16]，与 spawner.userIdFor 同源
CELL_ID=$(node -e 'const c=require("crypto");process.stdout.write(c.createHash("sha256").update(process.argv[1].trim().toLowerCase()).digest("hex").slice(0,16))' "$EMAIL")
echo "cell_id=$CELL_ID"

# 两片注册表各查一次（宿主 PATH 上有 sqlite3）
ssh <shard-0 node> "sqlite3 /opt/platform/cells/cells-registry.db \"SELECT cell_id,owner_email,state FROM cell_registry WHERE cell_id='$CELL_ID';\""
ssh <shard-1 node> "sqlite3 /opt/platform-shard-1/cells/cells-registry.db \"SELECT cell_id,owner_email,state FROM cell_registry WHERE cell_id='$CELL_ID';\""

# 看 override 里有没有钉
kubectl -n $NS get cm platform-shard-overrides -o jsonpath='{.data.overrides\.json}' | jq .

# 决策日志：先算该用户的 HMAC prefix，再在 router 日志里对
SECRET=$(kubectl -n $NS get secret platform-session-secret -o jsonpath='{.data.SESSION_SECRET}' | base64 -d)
PREFIX=$(node -e 'const c=require("crypto");process.stdout.write(c.createHmac("sha256",process.argv[2]).update(process.argv[1].trim().toLowerCase()).digest("hex").slice(0,12))' "$EMAIL" "$SECRET")
echo "prefix=$PREFIX"
kubectl -n $NS logs deploy/platform-router --tail=500 | grep '\[shard-decision\]' | grep "$PREFIX"
```

判读：`via:"override"` = 被 `overrides.json` 钉住；`via:"hash"` = 按 count 哈希；`status:503` = 目标片不健康/无执行体。

## 二、迁移单个用户（shard → shard）

前置：目标片在跑且 healthy；目标节点盘余量够（见验收）；用户当前在两片之一的注册表里且状态可为 `suspended`；`SESSION_SECRET` 三处一致。

1. **打迁移 flag（router 内写入，读写即时生效）**

   ```bash
   kubectl -n $NS exec deploy/platform-router -- sh -c "printf '{\"$EMAIL\":true}\n' > /etc/shard-migrating/migrating.json"
   # 以真身份验证该用户现在 503 + Retry-After
   curl -s -D - -o /dev/null -b /tmp/cookies.txt https://platform.finddatatech.cloud/api/auth/me | head -1
   ```

2. **把 cell 置 `suspended`**（迁移只允许从 suspended 开始；脚本拒绝其它状态）。用平台侧 admin suspend 能力，或给脚本 `SUSPEND_CMD` 让它先排空：

   ```bash
   ssh <shard-0 node> "sqlite3 /opt/platform/cells/cells-registry.db \"SELECT state FROM cell_registry WHERE cell_id='$CELL_ID';\""
   ```

3. **拷贝 + 校验 + 删源**。`tools/migrate-cell.sh` 会：定位源片 → 检查 `suspended` → 两次 `rsync -a --checksum` → 对目标 `PRAGMA integrity_check` + `chat_messages`/`chat_sessions` 行数比对 → **只有全过才删源**。失败时源保留（exit 3/4），回滚 = 什么都不做。

   ```bash
   SHARD_ROOTS=/opt/platform/cells,/opt/platform-shard-1/cells \
   SUSPEND_CMD='<可选：排空该 cell 的命令>' \
     tools/migrate-cell.sh "$EMAIL" 1     # 迁到 shard 1
   ```

   > **限制**：脚本假设两个 shard 根在**同一台机器**上可见；当前 shard 0 在 <shard-0 node>、shard 1 在 <shard-1 node>，是两台机。没有共享挂载时，用等价的两机手法（同样先 suspended）：
   >
   > ```bash
   > # 源机 <shard-0 node> → 目标机 <shard-1 node>（两遍，第二遍补漏网）
   > rsync -a --checksum -e ssh /opt/platform/cells/$CELL_ID/ <shard-1 node>:/opt/platform-shard-1/cells/$CELL_ID/
   > rsync -a --checksum -e ssh /opt/platform/cells/$CELL_ID/ <shard-1 node>:/opt/platform-shard-1/cells/$CELL_ID/
   > # 目标机校验（integrity + 两张表行数须与源一致）
   > ssh <shard-1 node> "sqlite3 /opt/platform-shard-1/cells/$CELL_ID/data/data/app.db 'PRAGMA integrity_check;'"
   > ssh <shard-1 node> "sqlite3 /opt/platform-shard-1/cells/$CELL_ID/data/data/app.db 'SELECT COUNT(*) FROM chat_messages; SELECT COUNT(*) FROM chat_sessions;'"
   > ssh <shard-0 node> "sqlite3 /opt/platform/cells/$CELL_ID/data/data/app.db 'SELECT COUNT(*) FROM chat_messages; SELECT COUNT(*) FROM chat_sessions;'"
   > # 仅当上面全一致才删源
   > ssh <shard-0 node> "rm -rf /opt/platform/cells/$CELL_ID"
   > ```

4. **移动 override 到目标片**（并把源片注册表里该行视为已不存在；注册表随目录一起搬走）

   ```bash
   OV=$(kubectl -n $NS get cm platform-shard-overrides -o jsonpath='{.data.overrides\.json}')
   NEW=$(printf '%s' "$OV" | jq --arg e "$EMAIL" '.[($e|ascii_downcase)] = 1')
   kubectl -n $NS patch cm platform-shard-overrides --type merge \
     -p "$(jq -Rn --arg v "$NEW" '{data:{"overrides.json":$v}}')"
   kubectl -n $NS rollout restart deploy/platform-router   # subPath 需重启才重挂
   kubectl -n $NS rollout status  deploy/platform-router
   ```

5. **清迁移 flag 并验收**

   ```bash
   kubectl -n $NS exec deploy/platform-router -- sh -c 'printf "{}\n" > /etc/shard-migrating/migrating.json'
   curl -s -o /dev/null -w '%{http_code}\n' -b /tmp/cookies.txt https://platform.finddatatech.cloud/api/auth/me   # 期望 200
   # 两 registry：目标片有该 cell_id、源片没有
   ssh <shard-1 node> "sqlite3 /opt/platform-shard-1/cells/cells-registry.db \"SELECT cell_id,state FROM cell_registry WHERE cell_id='$CELL_ID';\""
   ssh <shard-0 node> "sqlite3 /opt/platform/cells/cells-registry.db \"SELECT cell_id,state FROM cell_registry WHERE cell_id='$CELL_ID';\""
   ```

失败处置：第 3 步 exit 3/4 → 源仍在，删掉目标半成品目录、清 flag、核对 override 仍指向源片，用户即恢复。若已删源但新片 200 不过 → 用目标片里刚拷的库按 `cell-data-restore.md` 思路回填源片，或把 override 留在目标片继续排障。

## 三、新增分片 / 扩容

1. 选节点，确认盘余量 ≥8 GiB（新执行体起服前会写约 1 GiB 可写层；低于 eviction 线 = 必踩 DiskPressure）。
2. 复制 `platform-shard-1` 清单为新片 `platform-shard-N`：`hostNetwork: true`、`nodeSelector` 指新节点、hostPath `/opt/platform-shard-N`、同镜像、`CELL_DATA_ROOT=/data/cells`、`SESSION_SECRET` 取自 `platform-session-secret`；再加 `platform-shard-N` 的 ClusterIP Service。
3. **先钉住所有既有用户再改 count**：把两片注册表里出现的每个 `owner_email` 按其当前所在片写进 `overrides.json`。否则 `shardFor(email,N)` 重排会把未钉用户哈希到新片 → 新片空 cell（看着像丢数据）。
4. **同一次编辑**里把 `SHARD_COUNT` +1、`SHARD_EXECUTORS` 追加一条（条数必须相等），重启 router。
5. 逐片探活、逐用户迁移（第二节）。**不要**在还有用户钉在旧片时删片。

风险：`SHARD_COUNT` 一改，所有未钉用户立刻按新模数重排 —— 这是本流程最容易造成「空 cell」的一步，overrides 必须先行、且覆盖全部存量用户。

## 四、回滚到单片

适用于：分片路由出问题、或全部用户都在 shard 0。

```bash
# 1) 路由降为单片：SHARD_COUNT=1，SHARD_EXECUTORS 只留 shard 0
kubectl -n $NS set env deploy/platform-router \
  SHARD_COUNT=1 \
  SHARD_EXECUTORS='platform.fd-prod.svc.cluster.local:3100'
kubectl -n $NS rollout status deploy/platform-router

# 2) 需要时回滚 router 镜像到上一版 tag（以清单/现网为准，改前先核对）
kubectl -n $NS get deploy platform-router -o jsonpath='{.spec.template.spec.containers[0].image}'; echo
# 当前清单: image=sha-ff5166e，rollback=sha-59029c1
kubectl -n $NS set image deploy/platform-router \
  router=ccr.ccs.tencentyun.com/law-bench/platform:sha-59029c1
```

- 降 count 前确认**没有**用户的 override 指向 shard≥1，否则他们会 `503 shard_missing`（`resolveShard` 对越界 override 明确报错，不会回落到 0）。
- 回滚后匿名 `/` 应恢复 200（SPA 壳由 shard 0 出）。
- 边缘仍指向 `:30071`，无需改 Caddy；真要完全绕过 router，才把 Caddy 改回 `<shard-0 mesh ip>:3100`（不在本 runbook 默认路径内）。

## 五、验收清单

```bash
BASE=https://platform.finddatatech.cloud

# 匿名首页 200（SPA 壳由 shard 0 出）
curl -s -o /dev/null -w 'anon / -> %{http_code}\n' "$BASE/"

# 匿名 API 在 router 就 401
curl -s -o /dev/null -w 'anon /api/me -> %{http_code}\n' "$BASE/api/me"

# 真身份 200（ego-browser 复用登录态，或导出 cookie 到 /tmp/cookies.txt）
curl -s -o /dev/null -w 'auth /api/auth/me -> %{http_code}\n' -b /tmp/cookies.txt "$BASE/api/auth/me"

# 迁移后：cell 只在一个 registry 里（cell_id 见第一节）
ssh <shard-0 node> "sqlite3 /opt/platform/cells/cells-registry.db \"SELECT count(*) FROM cell_registry WHERE cell_id='$CELL_ID';\""
ssh <shard-1 node> "sqlite3 /opt/platform-shard-1/cells/cells-registry.db \"SELECT count(*) FROM cell_registry WHERE cell_id='$CELL_ID';\""

# 盘余量 / inode（低于 eviction 线即风险）
ssh <shard-0 node> 'df -h /opt/platform;  df -i /opt/platform'
ssh <shard-1 node> 'df -h /opt/platform-shard-1; df -i /opt/platform-shard-1'

# router 与两片都在跑、无 CrashLoop；日志有 listening 行与预期决策
kubectl -n $NS get pods -l app.kubernetes.io/name=platform-router
kubectl -n $NS get pods -l app.kubernetes.io/name=platform-shard-1
kubectl -n $NS logs deploy/platform-router --tail=50 | grep -E '\[router\]|\[shard-decision\]'
```

## 六、已知限制

1. **迁移 flag 是 emptyDir**：router pod 一旦被重建/重调度，`migrating.json` 就没了 —— 迁移中的 cell 会被重新转发，半拷库可能被读写。因此：迁移窗口内不要滚 router；pod 被替换后先补写 flag 再继续。后续应把 `/etc/shard-migrating` 改成 PVC（或让 admin suspend 端点成为唯一写入口），这是待办，不是当前能力。
2. **`tools/migrate-cell.sh` 假设两片数据根同机可见**：当前 shard 0 / shard 1 分居 <shard-0 node> / <shard-1 node>，直接跑会找不到另一片根；要么挂共享存储，要么按第二节「两机手法」手工 rsync + 校验 + 删源。脚本的自动校验逻辑仍建议照抄（integrity_check + 两表行数）。
3. **SESSION_SECRET 必须三处同步**：任何单点轮换/漏配都会让对应用户掉登录；轮换前确认 router、platform、platform-shard-1 同时更新同一 Secret 引用。
4. **overrides 的 subPath 不热更新**：改 ConfigMap 后必须重启 router，否则路由仍按旧 map。
5. **不健康的片只 503、不改投**：这是有意的（另一片是空目录）。排障时别把 503 当「router 坏了」，先看目标片 pod / `/healthz` / 决策日志里的 `shard` 与 `status:503`。
6. **prod-pending 的 `platform-shards.yaml` 是历史 Stage C 计划**（`replicas:0`、node <node>）：现网 shard-1 以 <shard-1 node> 的 `platform-shard-1` 为准，别照那份计划操作。
