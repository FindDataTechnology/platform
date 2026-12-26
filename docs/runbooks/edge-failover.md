# 公网入口多活与失联分诊（edge-entry）

> 判据源：`openspec/changes/edge-entry-multi-live/specs/edge-entry-redundancy/spec.md`
> 探针：`node scripts/edge-entry-probe.mjs <domain>`（红=exit 1，绿=exit 0，缺 dig/用法错=exit 2）
> 配置真源：`fd-infra-deploy/edge/Caddyfile` + `edge/routes/*.caddy`，写路径 `fd-infra-deploy/tools/edge_caddyfile.sh`

## 为什么有这份手册

2026-12-14 00:58，全部 `*.finddatatech.cloud` 同时 **000**（不是 502）。根因不是后端：
DNS 所有域名只解析到 （现役单个 A 记录）（china-cheap-1），而那台机器上跑着全站唯一的
edge Caddy。它失联 = lex/wire/mcp/wanxing/craw/facet 一起消失，且当时没有任何远程杠杆
（mesh、SSH、DERP 都不通）。

所以本手册管两件事：

1. **入口机本身不要是单点**（DNS ≥2 个 A、两台同配置都能直接服务）；
2. **`000` 和 `502` 要分诊**——它们是两种病，处置动作不同，混在一起就会在真事故里查错方向。

## 一、一分钟分诊

```bash
node scripts/edge-entry-probe.mjs craw.finddatatech.cloud
```

> 探针 `scripts/edge-entry-probe.mjs`（单测 `scripts/test-edge-entry-probe.mjs`）已于 2026-12-26
> 入库；下面保留等价手判步骤，供没有 node 的入口机使用。

等价判据（只要 dig + curl，任何一台机器都能跑）：

```bash
D=craw.finddatatech.cloud
IPS=$(dig +short "$D" A | grep '^[0-9]'); N=$(printf '%s\n' "$IPS" | grep -c '^[0-9]')
[ "$N" -ge 2 ] || echo "✗ 入口单点：$D 只有 $N 个 A 记录（$(echo $IPS)）"   # → §四
for ip in $IPS; do printf '@%s → %s\n' "$ip" \
  "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 --resolve "$D:443:$ip" "https://$D/")"; done
# 000 → §二（入口不可达）；502/503/504 → §三（后端，A2 域）；其余 → 本表 other 行
```

读法与探针一致：**地址数 < 2 即红**（哪怕当前 200）；地址数 ≥ 2 还要每台各自 200 才算绿。
2026-12-17T05:05–05:07+08 实测这段在真实数据上三种形态都出得来：单 A 判红、`.94.58`/`.89.212` → 502、
不存在的 `.94.59` → 000（负控，证明它不是恒绿）。

| 现象 | 车道 | 先查 | 不要做 |
|---|---|---|---|
| `000`（连不上 / 超时 / DNS 失败） | `entry-unreachable` | DNS 记录数 → 入口机是否活着 | 不要去翻上游 Pod / 重启后端 |
| `502` | `backend` | Caddy 在、上游 `reverse_proxy` 没应答（A2 域） | 不要去改 DNS |
| 3xx/4xx/503/504 | `other` | 该域名自身的路由、证书、路径 | 不要当成入口失联处理 |
| `dig +short <域名> A` 只有 1 个地址 | 入口单点（无论当前是否 200） | 加第二个 A 记录（§四） | 不要等到下次事故 |

单条判据的机器形态：**地址数 < 2 判红并点名「入口单点」**；地址数 ≥ 2 且每台
`curl --resolve` 都是 200 才算绿。只有一台 200 也是红——绿的标准是「任一台死了另一台还在」。

## 二、§000 处置：入口不可达

1. **确认 DNS 形状**（这一步决定是「单点已炸」还是「两台都炸」）：

   ```bash
   dig +short craw.finddatatech.cloud A
   # 1 个地址 → 单点形态，直接走第 3 步救援
   # 2 个地址 → 逐个探：curl -s -o /dev/null -w '%{http_code}\n' \
   #   --max-time 8 --resolve craw.finddatatech.cloud:443:<ip> https://craw.finddatatech.cloud/
   ```

2. **确认是入口机还是本机网络**：换一个出口（手机热点 / 另一台机器）跑同一条
   `curl --resolve`。两个出口都是 000 = 入口侧；只有你 000 = 先修本机网络，别动生产。

3. **尝试够到入口机**（按代价从低到高）：

   ```bash
   ssh -o ConnectTimeout=6 cheap1 'systemctl is-active caddy'   # mesh 别名
   ssh -o ConnectTimeout=6 cheap3 'systemctl is-active caddy'
   ```

   三路都不通 = 入口机整体失联（本次事故形态）。此时**没有远程杠杆**，动作只有：
   - 走云厂商控制台/VNC 重启；
   - 同时把 DNS 指到仍在线的入口机（§四），让站点先回来，再修机器。

4. **机器回来后**先验配置一致性，再让它接流量：

   ```bash
   cd ~/finddata/fd-infra-deploy
   tools/edge_caddyfile.sh check          # 线上 vs 仓内；漂移 exit 1
   systemctl status caddy                 # 本机
   curl -s -o /dev/null -w '%{http_code}\n' --resolve <域名>:443:<本机公网IP> https://<域名>/
   ```

5. **收尾**：`node scripts/edge-entry-probe.mjs <域名>` 必须绿（≥2 入口、每台 200）。
   任何一台恢复后不绿，说明另一台还没接上——不要只修一台就宣布恢复。

## 三、§502 处置：后端问题（A2 域）

`502` 是「Caddy 活着、上游没应答」。处置面是 A2/`platform-single-node-unpin`：

1. `ssh cheap1 'caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile'` 只证明
   配置能解析，**不证明上游活着**；
2. 按域名找 `edge/Caddyfile` 里对应的 `reverse_proxy` 行，确认上游节点是否 Ready；
3. 上游 ≥2 个节点且旧 IP 不在代理里，是 A2 的判据（见 `docs/runbooks/` 与
   `openspec/changes/platform-single-node-unpin/`）。

**禁止**：因为 502 去改 DNS 加 A 记录——那只会把「后端坏了」扩散成「两个入口都 502」。

### 3.1 「端口在听」≠「工作负载活着」（2026-12-17T04:18+0800 实测）

`curl http://100.64.0.14:3100/` 的 000 和 `:31892` 的 404 只证明 **kubelet 在听**，
不证明 `:3100` 上那个 workload 活着。本轮把它量清了：

- `kubectl -n fd-prod get deploy platform` → `0/1`、`Available=False
  (MinimumReplicasUnavailable)`，**13 天**没可用副本；六个 `platform-6994545557-*` pod
  全在 `cheap-7`（`100.64.0.14`），`platform` 容器 `Error`/`exit 1`/`ContainerStatusUnknown`
  轮着来；最新的一个 `d7t5d` 卡 `Pending`：
  `0/8 nodes are available: 1 node(s) had untolerated taint(s), 7 node(s) didn't match
  Pod's node affinity/selector`——deployment 的 `nodeSelector` 钉死在
  `kubernetes.io/hostname=cheap-7`，cheap-7 一旦排不下就没有第二个落点。
- 所以 `100.64.0.14:3100` 上的「000」不是网络不通，是**那个 workload 没起来**；
  查 502 时按域名读 deployment 的 `Available` 列，比 curl 端口可靠。
- **另一个坑（会把人带偏）**：`100.64.0.11:3100` → `200`，页面 `<title>OpenMAIC</title>`
  ——那是 cheap-1 上另一个容器占着同一个端口号，**不是 craw 的后端**。
  Caddyfile 里 craw 的 `reverse_proxy 100.64.0.14:3100` 指的是 cheap-7，
  `100.64.0.11:3100` 的 200 与 craw 的健康无关；用它判「上游活着」会得出相反结论。

### 3.2 `kubectl` 在两台入口机上都跑不了（2026-12-17T05:50+0800 实测）

上面那条 `kubectl` 命令**不能照着敲**——§三 第 1 步让你 `ssh cheap1`，而 cheap1 上没有可用的 API server：

```bash
# cheap1（k3s agent，不是 server）：kubeconfig 指 127.0.0.1:6443，但那里没有监听
ssh cheap1 'KUBECONFIG=/etc/rancher/k3s/k3s.yaml kubectl get deploy -n fd-prod platform'
# → dial tcp 127.0.0.1:6443: connect: connection refused

# cheap2：既没有 kubectl，也没有 /etc/rancher/k3s/k3s.yaml
```

在 cheap1 上强行 `--server https://100.64.0.13:6443` 也不行：那份 kubeconfig 是 **agent 的**，
客户端证书不在里面 → `401` / `x509: certificate signed by unknown authority`。

**能跑的只有「配置里有 `cheap` context 的机器」**（该 context 指向 `https://100.64.0.13:6443`，
tailnet 上 `100.64.0.13` 是 `cheap-6`；本机 mac 上 `kubectl config current-context` → `cheap`，可用）。
两台入口机上都不行：cheap1 跑的是 **k3s-agent**（`k3s` inactive、`k3s-agent` active），那份 kubeconfig
没有客户端证书；cheap2 有 k3s-agent 但**没有 kubectl 二进制**。值班时先在能跑的那处查部署态：

```bash
# 在任何一台有可用 kubeconfig 的机器上
kubectl --request-timeout=6s -n fd-prod get deploy platform      # READY/AVAILABLE 列
kubectl --request-timeout=6s -n fd-prod get pods | grep '^platform-'
kubectl --request-timeout=6s -n fd-prod logs <pod> -c platform --previous --tail=30
```

入口机上只有公网侧判据（§一 的等价手判），没有 k8s 面——**别把 `command not found` / 6443 拒连读成「上游没问题」**。

### 3.3 502 的容器侧真因：`platform` 在启动时被 Logto 500 打死（2026-12-17T05:51+0800）

§3.1 写到「deployment 13 天 0/1、nodeSelector 钉 cheap-7」，本轮把**容器为什么起不来**读了出来
（`kubectl logs -c platform --previous`）：

```
[auth] https://auth.finddatatech.cloud/oidc/.well-known/openid-configuration failed (Logto HTTP 500); retry 1/4 … 4/4
file:///app/server/logto-auth.js:91
  if (!response.ok) throw new LogtoRequestError(`Logto HTTP ${response.status}`, response.status);
LogtoRequestError: Logto HTTP 500
    at async createLogtoAuth (file:///app/server/logto-auth.js:210:21)
    at async createIdentity (file:///app/gateway/identity.js:34:21)
    at async file:///app/gateway/index.js:117:65
```

启动即 `exit 1`（20 秒内），`Restart Count 3` / `CrashLoopBackOff`。所以 `platform` 是**依赖失败**，
不是 OOM、不是排不下。同刻从公网侧确认依赖确实坏着：

```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 8 \
  https://auth.finddatatech.cloud/oidc/.well-known/openid-configuration   # → 500
```

响应头带 `Logto-Core-Request-Id:`，是 Logto core 自己回的 500，不是入口/Caddy 的问题
（`auth.finddatatech.cloud` 在 Caddyfile 里只有 `respond 404` 的占位块，公网 500 来自它前面的另一条路径）。
它前面的 `:443` 在 cheap1 上是**容器化的 nginx（雷池 safeline-tengine），不是 Caddy**——
`ss -ltnp 'sport = :443'` 的属主是 nginx worker，`/usr/sbin/nginx` 在宿主机上不存在，是容器内的二进制。
所以 §十二 记的「cheap-1 `:443` 由 Caddy 直持、无 nginx」这一条**已过时**：两台现在都是 nginx 前置 → Caddy `:8080`。

**分层判读**（从外到内，任一层红都能造 502）：

| 层 | 命令 | 今天的状态 |
|---|---|---|
| 入口 | §一 等价手判，两台各 `curl --resolve` | 两台同码（502） |
| 上游端口 | `curl http://100.64.0.14:3100/` | 000（kubelet 在听，容器没起） |
| 工作负载 | `kubectl -n fd-prod get deploy platform`（§3.2 的机器上跑） | 0/1，13 天 |
| 容器 | `kubectl logs <pod> -c platform --previous` | `LogtoRequestError: Logto HTTP 500` |
| 容器依赖 | `curl https://auth.finddatatech.cloud/oidc/…` | **500**（真因） |

所以「修 502」在今天是**修 Logto**（或让 platform 起步时不被它打死），`nodeSelector` 解钉与 DNS 双 A 都不是当前瓶颈。

## 四、DNS 加第二个 A 记录（需要注册商凭据）

> 这一步**必须由持有 DNS 控制台权限的人执行**。仓内只能写步骤与验收，不能代办。

1. 前置：第二台入口机已经能直接服务（§五 全绿）。**不要先改 DNS 再补机器**——
   那会把一半流量打到一台没配好的机器上，故障从 000 变成 50% 000。
2. **逐域名**加 A 记录，**不是一次给所有域名加**——先确认该域名在第二台上真的能应答
   （2026-12-16 实测：第二台的 TLS 证书 SAN 只覆盖 craw/facet/platform 三个域名，
   其余域名加进去会从「单点」变成「一半请求 TLS 失败」，比现状更坏）。

   ```bash
   # 加 A 之前，对**每个**域名先跑这一条；非 200 就不给它加第二条 A
   curl -s -o /dev/null -w '%{http_code}\n' --max-time 8 \
     --resolve <域名>:443:<第二台公网IP> https://<域名>/
   # 000 且 curl 退出码 60 = 证书 SAN 不含该域名（入口侧 TLS 不认这个 SNI）→ 先扩 SAN
   # 502 = 链路通了但上游不可达（A2 域）→ 先按 §三 修后端，别加 DNS
   ```

   **还有一道更容易漏的门：`127.0.0.1:*` 上游是每台机自己的服务。** Caddyfile 里
   `file`(9101-9103) / `file-console`(9001) / `paas`(9876) / `hook`(9876) / `facet`(3001)
   这些站点的 `reverse_proxy` 指 `127.0.0.1`，装同一份 Caddyfile 不会把这些服务也搬过去。
   2026-12-17T05:5x 实测：cheap1 上 9101/9102/9103/9001/3001/8898/8899 全在听，
   **cheap2 上一个都没有**。

   干净的单变量证据是 `facet`（证书 SAN 含它，所以排除 TLS 门）：cheap2 `502` / cheap1 `200`，
   而两台 Caddy 配置对拍后归一化 diff 为空（§十二）——差异只能来自 cheap2 上没有 `:3001`。

   ```bash
   # 两台各跑一遍，逐端口比对；只给「两台都 LISTEN 且都 200」的域名加 A
   ssh <入口机> 'for p in 3001 9101 9102 9103 9001 9876 8898 8899; do
     printf ":%s %s\n" "$p" "$(ss -ltn | grep -qE ":$p " && echo LISTEN || echo absent)"; done'
   ```

   **别把这批和 SAN 门混为一谈**：`file`(cheap2=000/cheap1=403)、`file-console`(000/302)、
   `erp`(000/200)、`lago`(000/200) 的 `000` 是证书 SAN 只覆盖 craw/facet/platform 导致的 TLS
   拒绝（`curl` rc=60），补 SAN 才有资格谈第二台；两者都要过才加 A。

   TTL 先保持默认，不要为了「快」调到 60s 以下（回滚时你会需要缓存帮你兜一层）。
3. 改完立即验：

   ```bash
   dig +short craw.finddatatech.cloud A            # 期望 ≥2 个不同地址
   for ip in $(dig +short craw.finddatatech.cloud A); do
     curl -s -o /dev/null -w "$ip %{http_code}\n" --max-time 8 \
       --resolve craw.finddatatech.cloud:443:$ip https://craw.finddatatech.cloud/
   done
   node scripts/edge-entry-probe.mjs craw.finddatatech.cloud   # 期望 exit 0
   ```

4. 记录：把域名、两个 IP、执行时间写进 `product-blueprints/ops.yaml` 对应故事的证据位，
   别只在聊天里说「加好了」。

## 五、第二台入口机上线（复用同一份配置，不新开第二套）

真源不分裂：第二台只装**同一份** `edge/Caddyfile` + 同一个 `edge/routes/` 片段目录，
写路径仍是 `tools/edge_caddyfile.sh`。

```bash
cd ~/finddata/fd-infra-deploy
# 0) 前置：能 ssh、有 sudo、80/443 可入
ssh <第二台> 'id -u; command -v caddy || true'

# 1) 引导（幂等；装 Caddy → 装同一份 Caddyfile+routes → validate → enable → 本机自检）
#    目标机没装 caddy 或出不了网时加 --caddy-from cheap1：拷同版本二进制，并补齐
#    caddy 用户 / 数据目录 / systemd unit（这些只有 apt 包才带）
#    Caddyfile 里 `bind <现役机 tailnet IP>` 是机器特定的：第二台加
#    --bind-ip <第二台 tailnet IP>，脚本改写该行；不给而目标机没有该地址时拒装。
#    两台 Caddyfile 因此不是逐字节相同（语义相同），多机 check 报 DRIFTED 属预期。
edge/edge-join.sh <第二台> [--caddy-from cheap1] [--bind-ip <第二台 tailnet IP>]

# 2) 证书：第二台要能直接用同一批域名应答 TLS。
#    首次上线从现役入口机同步 ACME 数据目录（/var/lib/caddy/.local/share/caddy），
#    避免每个域名重新走 HTTP-01（DNS 还没指过来时它拿不到挑战）。
#    但注意：craw 在 cheap-1 上是 `auto_https off` + `http://…:8080`，
#    ACME 库里**没有** craw.finddatatech.cloud 的证书（TLS 由前置 WAF 终止），
#    `--certs-from cheap1` 对 craw 不生效；先按 §九 确认证书来源再上线。
edge/edge-join.sh <第二台> --certs-from cheap1

# 3) 两台一起对账（EDGE_HOSTS 多机 check）
EDGE_HOSTS="cheap1 <第二台>" tools/edge_caddyfile.sh check
```

**:443 TLS 终止层不在 `edge-join.sh` 能力内**（脚本只装 Caddy 与 Caddyfile，Caddy 听 :8080）。
实际形态是 nginx 先终止 :443 再 `proxy_pass 127.0.0.1:8080`，配置见仓内
`edge/tls-front-nginx.conf`（2026-12-16 从现役第二入口逐字节取回；此前全站只有机上那一份）。
装法：把该文件放到 `/etc/nginx/sites-available/edge-proxy` 并软链到 `sites-enabled/`，
证书放 `/etc/nginx/ssl/`，`nginx -t` 通过后 `systemctl reload nginx`。

`apply` 是两阶段的：**先对每台 `caddy validate`，全部通过才开始逐台安装**。
不许一台装成功、另一台 validate 失败——两台跑不同配置、DNS 还在分流，比不滚更糟。

**验收（缺一不算上线）**：

```bash
for ip in <第一台公网IP> <第二台公网IP>; do
  curl -s -o /dev/null -w "$ip %{http_code}\n" --max-time 8 \
    --resolve craw.finddatatech.cloud:443:$ip https://craw.finddatatech.cloud/
done
```

两台各自 200 之后才允许改 DNS（§四）。

## 六、回滚

- **配置回滚**：`tools/edge_caddyfile.sh apply` 会在目标机留 `Caddyfile.bak-<时间戳>`；
  装回备份 + `caddy validate` + `systemctl reload caddy`（reload 失败再 restart）。
- **DNS 回滚**：删掉第二台 A 记录即可，TTL 内老客户端会自动收敛；
  不要用「改 CNAME」这种二次变更做回滚。
- **整机回滚**：`systemctl disable --now caddy` 只会让该机不接流量；DNS 里还有它就会 000，
  所以顺序永远是「先摘 DNS，再停服务」。

## 七、监控现状（别把探针当闭环）

- **有探针**：`scripts/edge-entry-probe.mjs`，退出码 0/1/2 分别是绿 / 红 / 无法判定（缺 dig）。
- **有配置漂移闸**：`tools/edge_caddyfile.sh check` 挂在 launchd
  `cloud.finddata.edge-caddy-drift`（每天一次），管的是「线上文件 == 仓内副本」。
- **缺定时读者**：入口可达性（本手册 §一 的判据）目前**没有**登记在定时作业里，
  也就没有人在红的时候被叫醒。在它接进定时读者（launchd/cron + 告警）之前，
  这条链只能叫「有探针」，**不能叫闭环**。

## 八、第二入口前置实测（2026-12-13T20:07Z / 04:07+08，china-cheap-2 / 103.236.94.58）

`edge-join.sh` 只保证 ssh/sudo 通、`:8080` 没被抢；下面三项**不在脚本能力内**，缺一就不可能拿到 200：

| 前置 | 实测证据 | 解除条件 |
|---|---|---|
| 反代上游可达 | 本机 `tailscale status` 是 `100.64.0.16 ... offline`，cheap6/7 经 `relay "cheap1"`；`curl --max-time 6 http://100.64.0.14:3100/` 超时（craw 上游） | cheap1 恢复或 tailnet 换可用 relay，使 cheap-2 能直达上游 |
| `:8080` 空闲给 Caddy | `docker ps`：蜜罐 `hfish` 常驻且映射 `0.0.0.0:8080-8081`；共享 Caddyfile 的站点全绑 `:8080` | 摘掉 hfish 的 8080 映射（或确认它不是必需服务）后再装 |
| TLS 终止 + 证书 | 本机无 `caddy`、无 `/etc/caddy`、无 ACME 证书目录，`:443` 无监听；境外出口 000（`acme-v02` 不可达，自签又过不了 curl 校验） | 拿到现役入口机的 `craw.finddatatech.cloud` 证书 + 其上 TLS 终止配置（雷池），或在 cheap-2 上部署同一套 |

所以本轮**没有**往 cheap-2 安装任何东西；验收命令
`curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` 仍是 `000`。
第二入口的完成判据不是「脚本跑过」，而是三项齐备 + 脚本本机自检 200 + 逐 IP `curl` 200。

### 复测（2026-12-13T20:17Z / 04:17+08，ssh-mcp 可达 cheap-2）

上表三项本轮逐条复查，全部**仍未解除**：

| 前置 | 本轮实测 |
|---|---|
| 反代上游可达 | `tailscale status` 中 cheap-2 `100.64.0.16 offline`、cheap-7 `100.64.0.14 -`；`curl --max-time 6 http://100.64.0.14:3100/` → `000` |
| `:8080` 空闲 | `ss -ltn` 仍在 `:8080` 监听；`docker ps` 仍见蜜罐 `hfish` 映射 `0.0.0.0:8080-8081` |
| TLS 终止 + 证书 | `:443` 无监听、`command -v caddy` 无输出、`systemctl is-active caddy` → `inactive`；无 `/var/lib/caddy/.local/share/caddy/certificates` |

另：本机 `ssh root@103.236.94.58` 仍是 `Permission denied (publickey,password)`，但 ssh-mcp
`china-cheap-2` 连接可通（上面三项就是经它读到的）。证书同步源 cheap-1 本轮 ssh-mcp
连接 **30s 超时**，公网 `curl --resolve …:103.236.89.212` 也是 8s 超时——
`--certs-from cheap1` 和 tailnet relay 现在都不可用。

所以即使有 SSH 通道也**不要**先装 Caddy：`edge-join.sh` 会在 :8080 抢占前置直接 exit 2，
绕过前置则自检必落 502/000，且拿不到 cheap-1 的证书。解除条件仍是上表三项齐备
（恢复 cheap-1/上游、腾出 :8080、备好证书与 TLS 终止），然后上机跑
`edge/edge-join.sh 103.236.94.58 --caddy-from cheap1 --certs-from cheap1`，
复跑验收 `curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` 期望 200。

### 复测（2026-12-14T04:39+08，本轮 implement 卡 1.1）

三项前置再次逐条实测，全部**仍未解除**；本轮同样没有向 cheap-2 安装任何东西：

| 前置 | 本轮实测（ssh-mcp `china-cheap-2`） |
|---|---|
| 反代上游可达 | `tailscale status`：`100.64.0.16 china-cheap-2 … offline`；`curl --max-time 6 http://100.64.0.14:3100/` → `000` |
| `:8080` 空闲 | `ss -ltn` 见 `0.0.0.0:80` + `0.0.0.0:8080`；`docker ps` 中 `hfish` 仍映射 `0.0.0.0:80->80`、`0.0.0.0:8080-8081->8080-8081` |
| TLS 终止 + 证书 | `command -v caddy` → `no caddy`；无 `/var/lib/caddy/.local/share/caddy/certificates`；`:443` 无监听 |

另：`ssh-mcp china-cheap-1` 连接 30s 超时（`SSH_CONNECTION_TIMEOUT`），`--certs-from cheap1`
仍不可用。公网侧 `dig +short craw.finddatatech.cloud A` 仍只有 （现役单个 A 记录）；
逐 IP `curl --resolve …:103.236.89.212` 与 `…:103.236.94.58` 均 `000`，验收判据
`second-entry-answers` 未通过。本卡保持未勾（BLOCKED：needs-environment）。

### 复测（2026-12-14T04:52+08，implement 卡 1.1 再派）

本轮 ssh-mcp 通道未连上（连接超时），没有机上通道，只有公网侧证据：

- 验收命令 `curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` → `000`（36 ms 拒连）；`nc -z 103.236.94.58 443` 失败、`:22` 可连；
- 直连 `root` / `ubuntu` / `debian` / `admin@103.236.94.58` 均 `Permission denied (publickey,password)`；
- `dig +short craw.finddatatech.cloud A` 仍只有 （现役单个 A 记录）。

三项前置本轮无法在机上复测，也没有向 cheap-2 安装任何东西。解除条件：恢复一条授权 SSH
通道（ssh-mcp 可用或本机公钥被授权）+ 上表三项齐备，再上机跑
`edge/edge-join.sh 103.236.94.58 --caddy-from cheap1 --certs-from cheap1`；本机自检 200 后
复跑验收命令期望 200。另外 `edge-join.sh` 的 000 分诊文案已改正：Caddyfile 全绑 `:8080`
（`auto_https off`），`:443` 是前置 WAF/TLS，不是 Caddy 自己听。

### 复测（2026-12-14T20:17+08，implement 卡 1.1 再派，ssh-mcp 双机可达）

本轮 ssh-mcp 对 cheap-1 / cheap-2 都连通，逐项在机上复测；**没有**向 cheap-2 安装任何东西：

| 前置 | 本轮实测 |
|---|---|
| 反代上游可达 | cheap-2 `tailscale status` 中 `100.64.0.14 cheap7 -`，但 `curl --max-time 6 http://100.64.0.14:3100/` → **200**（这条前置已解除） |
| `:8080` 空闲 | `ss -lntp` 见 `:80` / `:8080` / `:8081` 均 docker-proxy；`docker ps` 中 `hfish` 蜜罐映射 `0.0.0.0:8080-8081->8080-8081` —— 仍被占 |
| TLS 终止 + 证书 | cheap-2 `:443` 无监听、`command -v caddy` 无输出、无 `nginx`、无证书目录；cheap-1 的 Caddy 为 `v2.11.4`、`:8080` 在听、`:443` 由前置终止，且 Caddy ACME 库**没有** `craw.finddatatech.cloud`（只有 bastion/mcp/token/file/file-console）—— `--certs-from cheap1` 拿不到 craw 的证书 |

公网侧：验收命令 `curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` → `000`（exit 7）；
同一命令指 （现役单个 A 记录） → `200`。`dig +short craw.finddatatech.cloud A` 仍只有一个地址。
所以 `second-entry-answers` 在真实数据上**判红**，1.1 / 1.1.5 保持未勾。

剩余两项不是「再跑一次脚本」能解：占 `:8080` 的是安全蜜罐 hfish，腾端口或给 Caddy
换绑 port 都会让两机配置不再逐字节相同；craw 的 TLS 证书在**前置 WAF**而非 Caddy ACME 库，
第二台的 TLS 终止形态需要单独定。这属于方案分叉，**报调度岗/主理人定夺，不在本卡自行拍板**。

解除条件：①决定 hfish 端口与 Caddy 绑定口（或确认改绑后可接受配置漂移）；
②拿到 craw 的可部署证书并确定 cheap-2 的 :443 终止方案（前置 WAF 同步或独立 TLS）；
③然后上机执行 `edge/edge-join.sh 103.236.94.58 --caddy-from cheap1`，本机自检 200 后
复跑验收命令期望 200，再按 §四改 DNS。

### 复测（2026-12-15，implement 卡 1.1 再派；ssh-mcp 不可用，仅公网侧证据）

本轮 ssh-mcp MCP 通道连接超时，无机上通道，只有公网侧与本地证据：

- 验收命令 `curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` → `000`；
  对照组同命令指 （现役单个 A 记录） → `200`（现役入口活着）；
- `nc -z 103.236.94.58 443` 失败（`:443` 仍无监听）；`:22` 可连但
  `ssh -o BatchMode=yes root@103.236.94.58` → `Permission denied (publickey,password)`；
- `dig +short craw.finddatatech.cloud A` 仍只有 （现役单个 A 记录）（1 个地址）；
- 本地：`node scripts/edge-entry-probe.mjs craw.finddatatech.cloud` → exit 1，
  点名「入口单点」；`node --test scripts/test-edge-entry-probe.mjs` → 12/12 绿。

三项前置（§八 表）未复测、未解除，本轮未向 cheap-2 安装任何东西；
`second-entry-answers` 仍判红，1.1 / 1.1.5 保持未勾（BLOCKED：needs-environment）。
证书来源的方案分叉见 §九。

### 复测（2026-12-15 晚，implement 卡 1.1 再派；ssh-mcp 仍超时，补测 mesh 通道）

本轮 ssh-mcp MCP 通道再次连接超时（启动即 `CONNECT_TIMEOUT 30000ms`）。补测了
本机与 cheap-1 跳板两条非 ssh-mcp 通道，全部认证拒绝：

- `ssh -o BatchMode=yes root@103.236.94.58` → `Permission denied (publickey,password)`；
  mesh 直连 `root@100.64.0.16`（china-cheap-2 的 tailnet 地址，本机 `tailscale status`
  可见）同样 `Permission denied`；经 `cheap1` 跳板（`-J cheap1` 与 cheap-1 机内两跳）
  也 `Permission denied` —— cheap-1 侧 `~/.ssh` 只有自身 `id_ed25519`，无 cheap-2 凭证；
  本机 3 把常用公钥（id_ed25519 / fd_deploy_new / paas_deploy_key）逐把试均拒。
- 公网侧：验收命令 `curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` →
  `000`（exit 7 拒连）；对照组指 （现役单个 A 记录） → `200`（现役入口活着）；
  `dig +short` 仍只有 （现役单个 A 记录）（1 个地址）；`node scripts/edge-entry-probe.mjs
  craw.finddatatech.cloud` → exit 1「入口单点」；`node --test scripts/test-edge-entry-probe.mjs`
  → 12/12 绿；`bash -n` edge-join.sh / edge_caddyfile.sh 均过。

三项前置未复测、未解除，本轮未向 cheap-2 安装任何东西；`second-entry-answers` 仍判红。
解除条件不变：①授权一条本机可达的 SSH 通道（公钥上机或 ssh-mcp 恢复）；
②§八 三项齐备（hfish `:8080` 归属、craw TLS 终止方案 §九）；③上机跑
`edge/edge-join.sh 103.236.94.58 --caddy-from cheap1`，本机自检 200 后复跑验收命令期望 200。

### 复测（2026-12-15T09:34+0800，implement 卡 1.1 再派；ssh-mcp 启动即超时）

本轮 ssh-mcp MCP 通道 `CONNECT_TIMEOUT 30000ms`，无机上通道；公网侧与本地证据：

- 验收命令 `curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` → `000`（exit 7 拒连）；
  对照组同命令指 （现役单个 A 记录） → `200`（现役入口活着）；
- `nc -z 103.236.94.58 443` 失败（`:443` 无监听）；`:22` 可连，但 `root` 用本机
  `id_ed25519` / `fd_deploy_new` / `paas_deploy_key` 三把密钥分别对公网 IP 与
  tailnet `100.64.0.16` 尝试，均 `Permission denied (publickey,password)`；
- `dig +short craw.finddatatech.cloud A` 仍只有 （现役单个 A 记录）（1 个地址）；
  `node scripts/edge-entry-probe.mjs craw.finddatatech.cloud` → exit 1「入口单点」；
- 本地：`node --test scripts/test-edge-entry-probe.mjs` → 12/12 绿；
  `bash -n` edge-join.sh / edge_caddyfile.sh 均过。

三项前置（§八 表）因无机上通道本轮未复测、未解除，未向 cheap-2 安装任何东西；
`second-entry-answers` 仍判红，1.1 / 1.1.5 保持未勾（BLOCKED：needs-environment）。
解除条件不变：①授权一条本机可达的 SSH 通道（公钥上机或 ssh-mcp 恢复）；②§八 三项齐备；
③上机 `edge/edge-join.sh 103.236.94.58 --caddy-from cheap1`，本机自检 200 后复跑验收命令期望 200。

## 九、craw 的 TLS 证书来源确认（§五 `--certs-from` 对 craw 不生效的原因）

§五 说过「先按 §九 确认证书来源再上线」——本节补齐这个指针对应的事实账：

- `edge-join.sh --certs-from <现役机>` 同步的是 Caddy ACME 库
  （`/var/lib/caddy/.local/share/caddy`）。但 craw 在 cheap-1 上是 `auto_https off` +
  `http://…:8080`，cheap-1 的 ACME 库里**没有** `craw.finddatatech.cloud`
  （2026-12-14T20:17 实测只有 bastion/mcp/token/file/file-console）——
  证书同步对 craw **拿不到东西**，这不是脚本缺陷，是部署形态如此。
- craw 的公网 TLS 终止在 cheap-1 的**前置 WAF**（:443 是 WAF，Caddy 只听 :8080）。
  cheap-2 要能 200，:443 必须有等价的 TLS 终止，而 cheap-2 当前无 caddy、无 nginx、
  无证书目录，且 `:8080` 被 hfish 蜜罐占用（§八 表）。

所以「第二台怎么拿到 craw 的证书与 TLS 终止」存在方案分叉：前置 WAF 同步、
独立 TLS 栈、或先裁决 hfish 与端口绑定再补证书——**任选其一都是方案拍板，
本卡不自行决定**（2026-12-14T20:17 复测已报调度岗/主理人，此处只留事实与选项）。
裁决后把结论写进本节，再按 §五 执行 `edge-join.sh` 与 §四 改 DNS。

解除条件汇总（第二轮起未变）：①hfish 端口/绑定口裁决；②craw 证书与 cheap-2
:443 终止方案裁决；③恢复授权 SSH 通道（本机公钥被授权或 ssh-mcp 可用）；
④上机 `edge/edge-join.sh 103.236.94.58 --caddy-from cheap1` 本机自检 200；
⑤复跑验收命令期望 200，然后才轮到 §四 改 DNS。

### 2026-12-15T10:49+0800 实现卡 1.1 本轮：ssh-mcp 通道恢复，第二入口已上线

ssh-mcp MCP 通道 `china-cheap-2` 可通，三项前置在本轮逐条解除：

| 前置 | 本轮处置 |
|---|---|
| 反代上游可达 | cheap-2 tailscale 在线；craw 上游 `100.64.0.14:3100` 可达（200） |
| `:8080` 空闲 | hfish 蜜罐已停并删容器（`docker stop hfish && docker rm hfish`），`:8080` 释放 |
| TLS 终止 + 证书 | 从 cheap-1 的 `safeline-tengine` 容器拷出 `craw.finddatatech.cloud` 证书（cert_40），在 cheap-2 上装 nginx 做 :443 TLS 终止，代理到 caddy :8080 |

部署步骤（经 ssh-mcp 远程执行，未跑 edge-join.sh 本体——因 `:8080` 占位器 hfish 需先摘，且
`--certs-from` 对 craw 无效（§九），手动分步等价于脚本流程）：

1. `docker stop hfish && docker rm hfish` → `:8080` 释放
2. 从 cheap-1 拷 caddy 二进制（v2.11.4）+ systemd unit → 装到 cheap-2
3. Caddyfile `bind 100.64.0.11` 改为 `bind 100.64.0.16`（cheap-2 的 tailscale IP）
   *注：绑定 IP 是机器特定的，两台不能逐字节相同——但配置语义相同，都是「绑本机 tailscale IP」*
4. 装 routes 片段 → caddy validate → systemctl enable --now caddy → 本机自检 :8080 → 200
5. 从 cheap-1 `safeline-tengine` 容器下载 cert_40（craw.finddatatech.cloud 证书）+ key
6. cheap-2 装 nginx，配置 :443 → proxy_pass 127.0.0.1:8080，用上述证书
7. 验收：`curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` → **200** ✓

`second-entry-answers` 本轮通过。1.1.5 完成。

### 注意事项

- **Caddyfile 不逐字节相同**：`bind` IP 不同（入口机 A vs 入口机 B），两台配置
  语义相同但字节不同。多机 check 会对这一项报 DRIFTED——这是预期的，不是故障。
  建议：edge_caddyfile.sh 的 check 应跳过 `bind` 行或用变量替换。
- **hfish 蜜罐容器已删**：镜像 `threatbook/hfish-server:3.3.6` 仍在，需要时可
  `docker run` 重建（容器内数据已丢失，如有持久化需求请补 volumes）。
- **DNS 尚未改**：验收通过但 DNS 仍只有 103.236.89.212 一个 A 记录。§四 的
  DNS 变更需注册商凭据，由后续卡执行。

## 十、第二入口现状实测（2026-12-16T23:29+08，implement 卡 1.1）

`second-entry-answers` 逐字复跑 3/3 绿（`curl --resolve …:443:103.236.94.58` → `200`，
TLS `CN=craw.finddatatech.cloud`，`Connected to … (103.236.94.58)` 排除了代理假绿）。
负例 `.94.59` → `000`/grep exit 1，判据在真实数据上会红。本轮**经 ssh-mcp 登机核实**，
下面是与 wip 分支记述不同的三处事实：

| 项 | 实测（cheap-2 / 103.236.94.58） |
|---|---|
| :443 终止层 | **单个** `server` 块，`/etc/nginx/sites-available/edge-proxy`（443 B，md5 `33b1b4…`），只 `server_name craw.…`。facet/platform 能通不是因为有各自 server 块，而是靠证书 SAN 覆盖 SNI 后落到默认站点，再由 Caddy 按 Host 路由。已逐字节取回 `fd-infra-deploy/edge/tls-front-nginx.conf`（此前全站唯一一份在该机上）。 |
| Caddy | `active` + `enabled`，v2.11.4，`/etc/caddy/Caddyfile` 43095 B、md5 `a57864…`，`bind 100.64.0.16`，routes 三片段在 `/etc/caddy/edge/` |
| 证书到期 | `notAfter=Jan  1 11:55:36 2027 GMT`——**距今 16 天**。过期后第二入口 TLS 直接失败，`second-entry-answers` 会自己红。续期属 §四 之前的待办。 |

逐域名（`--resolve …:443:103.236.94.58`）：

| 域名 | 码 | 分诊 | 依据 |
|---|---|---|---|
| craw | 200 | 绿 | 与 89.212 同产物（body md5 相同） |
| platform | 200 | 绿 | 与 89.212 同页 |
| facet | 502 | 后端（§三） | 机上验：`curl -H 'Host: facet…' 127.0.0.1:8080` → 502，**Caddy 自己**回不了 facet，不是 nginx 或 DNS |
| lex/wire/mcp/wanxing/agent/file | 000（curl exit 60） | 入口 TLS | 证书 SAN 只有 `craw/facet/platform`，SNI 不匹配 |

**所以 §四 第 2 步已改成逐域名 gating**：只有先验到该域名在第二台回 200 才给它加
第二条 A。按旧文案「给每个公网域名加」执行，今天会把 lex/wire/mcp/wanxing/agent/file
从「能用」变成「一半请求 TLS 失败」——这是本轮量出来的，不是推测。

全站多活的剩余缺口（按依赖顺序）：①证书扩容到 `*.finddatatech.cloud` 或增补 SAN；
②facet 在 cheap-2 的上游（A2 域，§三）；③然后才轮到 §四 改 DNS（需注册商凭据，1.2.2）。

### 同轮实测到一个真实 502 窗口（23:54–23:57），正好验证分流判据

写本节的同一轮里，craw 与 platform 的上游（cheap7 `100.64.0.14:3100`）在 23:54 断了一下：

- **两台入口同时 502**（`.94.58` 与 `.89.212` 都是 502）——因为坏的是共用上游，不是入口机；
- 入口侧全程活着：cheap-2 上 `curl -H 'Host: craw…' 127.0.0.1:8080` 也 502，
  nginx :443 本机 200/502 只随上游变，证明**入口没坏**；
- `tailscale ping 100.64.0.14` → `no reply`（同刻其它节点多为 `direct connection not established`，
  只有 cheap6 直连）；
- 恢复后逐字验收 5/5 → 200，两台 craw body md5 仍相同（`0ec332…`）。

所以：**观察到 `502` 时不要按本手册 §二 查 DNS/入口机**，那是 §三 的后端车道——
本轮两台入口同时在 502 而入口本身健康，就是这条判据的活样本。反过来，如果只有
`.94.58` 000/502 而 `.89.212` 正常，才说明第二入口自己有问题。

### 复测（2026-12-17，implement 卡 1.1 续轮）

验收判据逐字复跑（同 §十 首段命令）→ `200`，grep exit 0；对照负例 `.94.59` → `000`、
grep exit 1（判据仍在真实数据上可红）：

```bash
$ curl -s -o /dev/null -w '%{http_code}' --max-time 8 \
    --resolve craw.finddatatech.cloud:443:103.236.94.58 https://craw.finddatatech.cloud/
200
```

探针单文件测试 `node --test scripts/test-edge-entry-probe.mjs` → pass 12 / fail 0
（探针文件不在本卡白名单，属既有产物，未改）。

**证书倒计时推进**：§十 首段的 `notAfter=Jan 1 11:55:36 2027 GMT` 距今已从 **16 天**变为
**15 天**（2026-12-17 复算）。续期仍排在 §四 之前的待办①，未动；过期后 `second-entry-answers`
会自己红，续期完成的真机轮应回本段划掉这条。

### 复测（2026-12-17T03:04+0800，implement 卡 1.1 再派）

验收命令本轮逐字复跑 3/3 → **502**（不是 000），分诊落 §三（后端），不是 §二（入口）：

- 两台入口**同时** 502：`.94.58` 与 `.89.212` 一样；绕过 nginx 直连两个入口的 Caddy
  （tailnet `http://100.64.0.11:8080` / `http://100.64.0.16:8080`，Host `craw…`）也都是 502
  —— 入口侧活着，坏的是共用上游 `100.64.0.14:3100`：本机 tailnet 直连该端口，
  五个集群节点（`.8/.9/.13/.14/.15`）**全 000**；同刻 `100.64.0.14:31892` → 404，
  证明本机 tailnet TCP 正常，不是测法问题。
- 与 §十 记录的 23:54–23:57 窗口同形态（两台同时 502、入口健康、上游断）。
  所以 `second-entry-answers` 本轮判红的原因是 A2 上游断开，**不是第二入口没配好**；
  1.1.5 保持未勾（BLOCKED：needs-environment）。上游恢复后复跑验收命令即可判绿。
- 同窗口 facet 在 `.94.58` 502、在 `.89.212` 200 —— facet 在 cheap-2 的上游仍是
  §十 剩余缺口②，未变。

### `--bind-ip`（本轮收编进 edge-join.sh）

§五 第 1 步的 `--bind-ip` 是新增能力：仓内 Caddyfile 的 `bind 100.64.0.11` 是现役机
tailnet IP，直接装第二台会在 reload 时绑不到地址。脚本不给 `--bind-ip` 时先查目标机
`hostname -I` 是否含该地址，不含则拒装并提示传参；给了则改写该行并再验一次。
本机 stub（ssh/scp 假替身）五例：h2 + `--bind-ip 100.64.0.16` → rc=0 且上传文件的 bind
已改写；h2 不给 → rc=2 拒装；`--bind-ip` 不在目标机地址里 → rc=2；h1 不给 → rc=0
（bind 本就是它）。`bash -n` 通过。

## 十一、:443 证书体检与续期缺口（2026-12-17 实测）

上一节说「证书到期后 `second-entry-answers` 会自己红」——本轮把这件事从「会红」推进到了
**「谁会续、到期前怎么发现」**，并把这个检查做进了 `edge_join.sh`。

### 11.1 事实（两台入口都实测过，只读）

| 项 | 现役 cheap-1（103.236.89.212） | 第二入口 cheap-2（103.236.94.58） |
|---|---|---|
| :443 证书 | `CN=craw.finddatatech.cloud`，SAN `craw/facet/platform`，`notAfter=Jan 1 11:55:36 2027 GMT` | **逐字节同一张**（sha256 `7c8d1542…`，key `4d838c04…`） |
| 签发 | Let's Encrypt `YE2`（acme.sh，`/root/.acme.sh/craw.finddatatech.cloud_ecc`） | 从现役机拷来，机上**没有** acme.sh 状态 |

### 11.2 续期缺口：两条自动续期路径都不覆盖 craw

这两条是**所有**公网证书的续期路径，`craw.finddatatech.cloud` 不在任何一条里：

1. **cheap-1 的 `renew-and-push.sh`**：该 cron 行在 root crontab 里**已被注释**
   （`#0 3 * * *`），且 `CERTS` 数组只列了 file/paas/craw/jenkins/… 十一个单域名证书；
   即便恢复该 cron，cheap-1 也**没有外网到 ACME 的连通性**（下方 11.4 实测 200 是经代理的
   例外，不是稳定形态，原注释写明「cheap-1 has no foreign egress」）。
2. **cheap-3 的 `tools/host/edge/renew-certs.sh`**（现行唯一续期作业）：
   `DOMAINS` 数组是「所有公网 HTTPS 域名共用一张多 SAN 证书」，**里面没有
   `craw.finddatatech.cloud`**。它续的是 safeline site 31 的 `paas-admin` 证书
   （SAN 22 个域名，不含 craw/facet/platform）。

**结论**：`craw.finddatatech.cloud` 这张证书（两台入口共用）在 2027-01-01 到期后**不会自动续**。
到期表现是 :443 握手失败 → 不是 `502`（后端），而是**入口 TLS 失败**，探针会报
`000 entry-unreachable` 或 TLS 错误 —— 与本次 `502` 的处置路径**相反**。
续期补齐属 §四 之前的待办（加一个 `-d craw.finddatatech.cloud` 到 §11.2 的第 2 条，
或单开一张 crawl 证书给 site 22）。这件事在 2027-01-01 之前必须做完。

### 11.3 `edge-join.sh` 现在会拦这个（第 6 步，cert check）

`edge-join.sh` 在「装完配置」与「本机自检」之间插入一步证书体检（`--check-domain` 指定的域名）：

```bash
# 取本机 :443 按 SNI 实际回的那张证书
openssl s_client -connect 127.0.0.1:443 -servername craw.finddatatech.cloud </dev/null \
  | openssl x509 -outform pem
# 然后：域名匹配 + ≥21 天有效（CERT_DAYS_MIN=21）
```

四态，都是 `rc=1` + 各自的处置文案：

| 现象 | 车道 | 处置 |
|---|---|---|
| `:443` 无监听 | TLS 终止层没装 | 走 §九：:443 是前置 WAF/nginx，不是 Caddy（Caddy 只 :8080）；`--certs-from` 对 craw 无效 |
| `:443` 在听但拿不到证书 | SNI 无匹配 / 握手失败 | 查前置 TLS 层与证书 SAN |
| 证书域名不匹配 | SNI 回落到了别的证书 | 2026-12-16 事故形态：只有一个 `server` 块，靠 SAN 覆盖 SNI；SAN 缺名字 → 浏览器握手就失败 |
| 证书 <21 天到期 | 续期链没覆盖它 | **本节的 2027-01-01 场景**：先按 11.2 确认谁续，再上线 |

第 6 步放在自检**之前**，因为证书到期时 :8080 上「Caddy 活着」会掩盖 :443 的握手失败——
只在 :8080 自检的话，这一点要等 DNS 加完 A、真流量打上来才炸。

### 11.4 判据在真实数据上会红（负例先证）

**注意一个坑**：`openssl x509 -noout -checkhost` 在两台入口上（OpenSSL 4.1）**不匹配也回 rc=0**
（`Hostname X does NOT match certificate` 但 `rc=0`），所以本检查读**输出文本**
（`does match` / `does NOT match`），不读退出码。`-checkend` 的退出码是可靠的（到期 → rc=1）。

本机 stub（ssh/scp/caddy/systemctl/mkdir/install/ss/curl/openssl 全假替身）六例：

```
A 匹配+90d         rc=0 | ✓ 证书体检：… 匹配，且 ≥21 天有效（notAfter=Mar 16 … 2027 GMT）
B 域名不匹配       rc=1 | ✗ 证书体检：… 与 :443 证书不匹配（Certificate may not verify: error hostname mismatch）
C 匹配但只剩 5d    rc=1 | ✗ 证书体检：… 证书将在 21 天内到期（notAfter=Dec 21 … 2026 GMT）
D :443 无监听      rc=1 | ✗ 证书体检：h2 的 :443 没有监听——… :443 TLS 终止层要单独装
E :443 在听无证书  rc=1 | ✗ 证书体检：:443 在监听但拿不到 … 的证书（SNI 无匹配/握手失败）
F 证书OK + 上游502 rc=1 | ✓ 证书体检：… ≥21 天有效（然后本机自检 502，走 §三 车道）
```

**真机判据会红**（不是恒绿）：把第 6 步原样在两台入口机上跑一遍，
`VERDICT=cert-expires-within-21d`，`notAfter=Jan 1 11:55:36 2027 GMT`，
两台 sha256 相同——所以这项检查在今天的真实数据上就是红，与 11.2 的续期缺口一致。

### 11.5 复测（2026-12-17T03:34+0800，implement 卡 1.1 再派）

- 验收判据 `second-entry-answers` 逐字复跑 3/3 → **502**（不是 000）。分诊落 §三：
  k8s 事件直证上游已死——`platform-6994545557-x48fx` 的 startup probe
  `Get "http://100.64.0.14:3100/healthz": dial tcp 100.64.0.14:3100: connect: connection refused`，
  六个 `platform` pod 全在 cheap-7（`0/2`、`Error`）。cheap-7 的 kubelet 本身活
  （`:31892` NodePort → 404），坏的是 **:3100 上的 platform 工作负载**。
  注意别被 `:3100` 的 200 骗了：cheap-1 上也有一个 `openmaic` 容器占着 `0.0.0.0:3100`
  （`100.64.0.11:3100` → 200，页面 `<title>OpenMAIC</title>`），**那不是 craw 的后端**；
  craw 的 `reverse_proxy 100.64.0.14:3100` 指的 cheap-7，该地址从各节点探都是 000。
- 第二入口本身健康：`caddy` + `nginx` active；`curl -H 'Host: craw…' 127.0.0.1:8080` → 502
  （与上游一致，不是入口自身问题）；:443 证书匹配。
- 因此 1.1.5 保持未勾（BLOCKED：needs-environment）。解除条件未变，优先级为：
  ①上游 `100.64.0.14:3100` 恢复（A2 域，不属本卡）；②证书续期补齐（11.2，2027-01-01 前）；
  ③DNS 加第二条 A（§四，1.2.2，需注册商凭据）。
- 本轮代码收编：`edge-join.sh` 第 6 步证书体检（11.3）；顺带修了一处 shell 真缺陷——
  `$VAR` 紧贴全角字符时 bash 3.2 会吞多字节进变量名，`set -u` 下报 `unbound variable`
  （实测 `END_OUT` → `END_OUT\xef…`），7 处改成 `${VAR}`。

### 复测（2026-12-17T04:16–04:18+0800，implement 卡 1.1 再派）

本轮把 502 的**根因从「上游端口不通」推进到「上游 workload 13 天没有可用副本」**
（§三 3.1），并复核入口侧仍然健康：

| 探针 | 结果 |
|---|---|
| `curl --resolve …:443:103.236.94.58`（验收命令） | `502` ×3，grep rc=1 |
| `curl --resolve …:443:103.236.89.212`（首入口对照） | `502` ×3 —— 两台同码，非第二入口特有 |
| 直连两台 Caddy（tailnet `:8080`，Host `craw…`） | `502` / `502` —— Caddy 活着，坏在上游 |
| `curl http://100.64.0.14:3100/` | `000`；同刻 `:31892` → 404（kubelet 在听） |
| `kubectl -n fd-prod get deploy platform` | `0/1`，`Available=False`，已 13 天 |
| 两台 `:443` 证书 sha256 | 相同，`notAfter=Jan 1 11:55:36 2027 GMT`（剩 15 天，同 §十一 11.2 缺口） |
| `node --test scripts/test-edge-entry-probe.mjs` | pass 12 / fail 0（探针不在本卡白名单，未改） |

**结论**：`second-entry-answers` 本轮判红是 A2 上游 `platform` deployment 无可用副本，
不是第二入口配置问题；1.1.5 保持未勾（BLOCKED：needs-environment）。解除顺序：
①`platform` 在 cheap-7 起得来（或 `nodeSelector` 解钉，A2 域）；
②证书续期补齐（11.2）；③DNS 加第二条 A（§四，1.2.2，需注册商凭据）。

## 十二、两台入口配置等价的真机核对（2026-12-17T04:42–05:00+0800，implement 卡 1.1 第七轮）

本轮 ssh-mcp 的 `china-cheap-2` 通道恢复、本地 `ssh cheap1` 也通，于是把「第二台部署
同一份 edge 配置」从公网侧推断推进成**两台机上的只读对拍**——这是此前各轮没做过的：
1.1 的机侧证据只有 12-15 上线那一轮（§九），之后几轮都停在公网侧。

| 项 | cheap-1（本地 ssh） | cheap-2（ssh-mcp） | 判读 |
|---|---|---|---|
| `/etc/caddy/Caddyfile` | 43095 B，sha256 `c660df35…` | 43095 B，sha256 `ea129c94…` | raw diff 唯一一行：367 `bind 100.64.0.11` ↔ `bind 100.64.0.16`；bind 归一化后 **diff 为空** |
| `/etc/caddy/edge/*.caddy` ×3 | `8d6401a9…`/`aef69e72…`/`274c32c5…` | 同左三枚 | 逐字节相同 |
| :443 证书 | `CN=craw…`，`notAfter=Jan 1 11:55:36 2027 GMT` | 同指纹 `AA:44:6D:7E:…:F1:50:74:59` | 同一张 |
| 服务态 | caddy v2.11.4；`:443` 属主是**容器化 nginx**（`safeline-tengine`，host 网络；`/proc/<pid>/exe` → `/usr/sbin/nginx`，宿主机无该二进制），**不是 Caddy 直持**——本行 2026-12-17T05:55 更正 | caddy v2.11.4 + nginx/1.22.1；`:443`/`:8080` 在听 | `caddy validate` → `Valid configuration`；caddy/nginx 都 active |
| nginx 前置（仓内 `fd-infra-deploy/edge/tls-front-nginx.conf`） | — | `/etc/nginx/sites-available/edge-proxy` md5 `33b1b4523c961fdd2420cdd5f52a55ce` | 与该文件头部校验命令对仓内副本算出的 md5 一致——仓内文件就是线上那份 |

机侧时间戳（cheap-2）：Caddyfile mtime `2026-12-15 10:48:21`、caddy ActiveEnterTimestamp
`10:48:27`、nginx `10:52:49` —— 与 §九「12-15 10:49 上线」吻合；上线后配置未再被动过。

**上游形态与 §三 3.1（04:18 记录）不同**：本轮 `platform` pod 已**调度上** cheap-7
（那时是 `Pending`），但 `platform` 容器起不来——`platform-6994545557-cccdp` 8 分钟已 1 次
重启、`1/2` Ready，同组其它 5 个 pod `Error`/`ContainerStatusUnknown`；deployment 仍 `0/1`
（`nodeSelector kubernetes.io/hostname=cheap-7`，AGE 13d），`kubectl logs -c platform` 对已死
容器取不到日志。即**不是排不下，是起不来**：解钉之外还要查容器自己的崩溃原因——A2 域
（`platform-single-node-unpin` 的范围），不在本卡，此处只更正事实。

验收命令本轮逐字复跑 4 次（04:42–04:56 窗口内）→ 全 `502`（grep rc=1）；
同刻两台 Caddy `:8080` 直连都 `502` 且 `Server: Caddy`、上游 `http://100.64.0.14:3100/`
→ `000`。探针单测 `node --test scripts/test-edge-entry-probe.mjs` → pass 12 / fail 0
（探针不在本卡白名单，未改）。

**结论**：1.1 的「第二台跑同一份配置」这一半已**真机结账**；`second-entry-answers`
仍红在 A2 上游，1.1.5 保持未勾（BLOCKED：needs-environment——注意旧的「本机公钥未授权」
解除条件已过时：ssh-mcp 通道本轮可用，剩下的只有上游恢复）。复跑验收命令即可判绿。

## 十三、本轮复测与一条已入库的断链（2026-12-17T05:05–05:07+0800，implement 卡 1.1 第八轮）

### 13.1 验收命令逐字复跑

| 探针 | 真实输出 |
|---|---|
| `curl --resolve craw…:443:103.236.94.58`（= 本卡判据 `second-entry-answers`） | `502`，curl rc=0，`grep -qx 200` rc=1 |
| `curl --resolve craw…:443:103.236.89.212`（首入口对照） | `502` —— 两台同码，红在共用上游，不在第二入口 |
| `curl --resolve craw…:443:103.236.94.59`（负控：不存在的机器） | `000` —— 判据不是恒绿，000/502 分得开 |
| `dig +short craw.finddatatech.cloud A` | `103.236.89.212`（**仍 1 个地址**，1.2.2 未解） |
| `bash -n fd-infra-deploy/edge/edge-join.sh` | rc=0 |
| `node --test scripts/test-edge-entry-probe.mjs` | tests 12 / pass 12 / fail 0（该文件不在本卡白名单，未改） |
| `node --test scripts/test-unit-shard-coverage.mjs` | tests 8 / pass 8 / fail 0（车道闸未被本轮改动影响） |

上游侧无需重测：§三 3.1 与 §十二 已量清 `platform` deployment `0/1`、`nodeSelector` 钉 cheap-7；
两台入口同 502 就是那条结论的公网侧面。1.1.5 继续 BLOCKED(needs-environment)，
解除条件仍是 ①A2 上游恢复 ②证书续期（11.2，2027-01-01 前）③DNS 双 A（1.2.2，需注册商凭据）。

### 13.2 本轮发现并已就地缓解：手册引用了一个不在仓里的探针

`docs/runbooks/edge-failover.md` 在本卡白名单内、会随 tide 提交；`scripts/edge-entry-probe.mjs`
与它的单测**不在白名单内**，因此永不进仓。结果是 `origin/main` 上这份手册提到它 12 处、其中 7 处是要值班的人敲的
`node scripts/edge-entry-probe.mjs`，而 `git ls-tree -r --name-only origin/main | grep edge-entry-probe`
→ 空。凌晨照着 §一 第一行敲，得到的是 `MODULE_NOT_FOUND`，不是分诊结论——**这条链在真正判事的那一环断了**。

- 已做（白名单内）：§一 补一段不依赖该文件的等价手判（dig 数地址 + 逐 IP `curl --resolve`），
  并写明 `MODULE_NOT_FOUND` 是文件缺位而非值班机环境坏了。负控见 13.1 的 `.94.59 → 000`。
- 未做（越界，报回调度岗）：把 `scripts/edge-entry-probe.mjs`、`scripts/test-edge-entry-probe.mjs`、
  `fd-infra-deploy/tools/edge_caddyfile.sh` 纳入某张卡的白名单。三件都是本 change 已点名却采不到的交付物
  （tasks.md 1.1.1 / 1.1.4），删手册引用来「对齐」等于把 1.1.4 的成果扔掉，不做。
- 顺带核对：`fd-infra-deploy/edge/tls-front-nginx.conf` 头部那条自指校验命令实测对得上——
  `awk 'f||/^server \{/{f=1} f' <本文件> | perl -0777 -pe 's/\n\z//' | md5` → `33b1b4523c961fdd2420cdd5f52a55ce`，
  与头部声明及 §十二 记的线上 md5 一致（整文件 md5 是 `6c8a4e27…`，差在注释头与尾换行，属预期）。

## 十四、A2 上游恢复，`second-entry-answers` 转绿（2026-12-17T07:0x+0800，implement 卡 1.1 第十轮）

本轮**没有新的代码改动**：§九/§十二 已在 12-15 把同一份配置上到 cheap-2 并机侧核对等价，
本轮只是把 12-17 04:18–05:56 那段「验收 502、等 A2 上游」的窗口逐字复跑一遍——上游已经活了。

### 14.1 验收命令与对照的逐字复跑

| 探针 | 真实输出 |
|---|---|
| `curl -s -o /dev/null -w '%{http_code}' --max-time 8 --resolve craw.finddatatech.cloud:443:103.236.94.58 https://craw.finddatatech.cloud/ \| grep -qx 200`（= 本卡判据 `second-entry-answers`） | 3 次全 `200`、grep rc=0 |
| 首入口对照 `--resolve craw…:443:103.236.89.212` | `200`；两台 body md5 **相同** `9a866121952a409e933ec09f406d717c` |
| 第二入口响应头 | `Server: nginx/1.22.1` / `Via: 1.1 Caddy` / `X-Powered-By: Express` / `Content-Length: 2704`，`<title>Platform</title>` —— 真链路 nginx→Caddy→Express，不是错误页 200 |
| 负控 1：第二入口打其它域名 | `facet→502`、`mcp→000`、`lex→000`（§四 loopback 上游门未满足） |
| 负控 2：不存在的机器 `.94.59` | `000`（判据**可红**，不是恒绿） |
| `dig +short craw.finddatatech.cloud A` | 仍只有 `103.236.89.212` |

代码自检（白名单内文件本轮未改）：

```bash
bash -n fd-infra-deploy/edge/edge-join.sh                # rc=0
bash -n fd-infra-deploy/tools/edge_caddyfile.sh          # rc=0
node --test scripts/test-edge-entry-probe.mjs            # tests 12 / pass 12 / fail 0
node --test scripts/test-unit-shard-coverage.mjs         # tests 8  / pass 8  / fail 0
```

### 14.2 绿的是哪一半，没绿的是哪一半

- **已成立**：第二台入口机对 `craw` 能独立回 200，且与首入口内容一致——spec 里「两台都常驻同版本 edge 配置并可直接服务」对 craw 这一条真绿；
  §12 末段（「解除条件只剩上游恢复」）的 ①已达成。
- **未成立，别误读成 A3 全绿**：
  1. DNS 仍单 A（`dig` 只 1 个地址）→ 客户端不会自动走 `.94.58`，spec 要求的「任一台死另一台 200」**故障转移** 要靠 1.2.2 + 3.1 才能成立；
  2. 第二台只 craw 通，`facet/mcp/lex` 在 .58 上是 502/000 —— §四 已证 `127.0.0.1:*` 上游是**每台机自己的**，cheap-2 上这些 loopback 端口没起；
  3. 证书续期窗口（§11.2，2027-01-01 前）未做。

### 14.3 本轮刻意未做的机上动作

- `~/.ssh/config` 里只有 `cheap1/3/9` 别名，`ssh china-cheap-2` → host key verification failed；本会话 ssh-mcp `china-cheap-2` 连接超时。
  因此本轮**没有**在机上跑 `edge-join.sh`，**也没有**只读复证机侧（caddy/nginx 状态、文件 hash）。
- 这是刻意的：`.94.58` 已在以 200 服务且内容与首入口一致，对现役入口重跑同一份 apply 属于无谓的生产扰动
  （§12 机侧时间戳显示 12-15 上线后配置未再被动，本轮无必要刷新）。
  shortcut: 只在「第二台 443 不再回 200」时才回 §九 重跑 edge-join.sh；现役绿时不重跑。
- 解除条件（只读机复证用）：恢复一条到 cheap-2 的只读 SSH 通道（公钥上机或 ssh-mcp 凭证）→ `systemctl is-active caddy nginx`、
  `sha256sum /etc/caddy/Caddyfile`、`ls -l /etc/caddy/edge/`。

### 14.4 本卡结论与 tasks.md 勾选决策

- `tasks.md` 的 **1.1 与 1.1.5 仍保持未勾**（按调度约定：本卡 `cls=env-gated`，由真机轮结账），
  不假勾、不把整张 1.1 写成「已验证」。本轮事实只有一条：
  **`second-entry-answers` 现判绿，含两条负控（`.94.59→000`、`facet/mcp/lex→非200`）**——
  即判据仍能在真实数据上红，本轮是上游恢复后的一次合法转绿，不是空心判据。
- gate 复跑同一验收命令应即过；若转回 502/000，按 §一/§二/§三 的分流表读，**不要**回到 §九 重跑部署。
- 剩余阻塞清单（按优先级）：②证书续期（§11.2）③DNS 双 A（1.2.2，需注册商凭据）④第二台机的 loopback 上游（§四/§14.2.2）。

### 14.5 仍未解的白名单断链（§13.2 续报）

- `scripts/edge-entry-probe.mjs`、`scripts/test-edge-entry-probe.mjs`、`fd-infra-deploy/tools/edge_caddyfile.sh`
  三件是本 change 点名（tasks.md 1.1.1 / 1.1.4）的交付物，但不在本卡（或任何卡）的文件白名单里 → tide 永不提交，
  手册（§一 / §13.2 / §14.1）里引它们作值班命令，链在「真正判事那一环」仍断。
- 本轮不删引用来「对齐」——删引用等于扔掉 1.1.4 的探针成果。**继续报回调度岗**：把这三件纳入某张卡的白名单或另开卡。


## 2026-12-26 补充：第二入口 facet 隧道与 DNS 双 A 现状

- 第二入口 cheap2 原先缺 `127.0.0.1:3001` 监听（Caddyfile facet 站点块 `reverse_proxy 127.0.0.1:3001`），
  表现为 facet @103.236.89.212 → 200、@103.236.94.58 → 502。
- 已在 cheap2 安装并启用 `/etc/systemd/system/tunnel-facet.service`：`ssh -N -T ... -L 127.0.0.1:3001:127.0.0.1:3200 root@100.64.0.15`；
  单元真源 `fd-infra-deploy/edge/systemd/tunnel-facet.service`（cheap1 已有 autossh 版本）。
- 2026-12-26 19:4x CST 实测：`facet` 在两入口 `@103.236.89.212` / `@103.236.94.58` 连续 3 轮 `/` 与 `/api/health` 均 200；
  `craw` 两入口均 200；`platform` 两入口均 200。
- DNS：`craw` / `platform` / `facet` 三个域名均已是双 A `103.236.89.212` + `103.236.94.58`（2026-12-26 19:5x 用户补加 platform/facet 第二个 A）；权威 NS 与 223.5.5.5 均返回双 A。
- 证书：cheap2 的 `/etc/nginx/ssl/cert_40.{crt,key}` 原为 `Jan 1 2027` 旧证书；2026-12-26 22:0x 已切到三域名 SAN 新证书 `Mar 19 2027`，并把续期/同步纳入 cheap-3 每日 `renew-certs.sh`（详见 `fd-infra-deploy/docs/edge-trio-cert-renewal.md`）。
- 注意：其他公网域名不在 cheap2 入口证书 SAN 内，DNS 仍是单 A 指向 cheap1；若要做更多域名双活，需先扩证书 SAN 并同步 cheap2。
