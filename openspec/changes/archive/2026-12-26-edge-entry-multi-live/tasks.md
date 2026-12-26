# 任务：edge-entry-multi-live

- [x] 1.1 第二台入口机部署同一份 edge 配置（复用 edge_caddyfile.sh），双机 443 都可服务（2026-12-26 19:2x 复核：`second-entry-answers` 通过，`craw` 两入口均 200；platform 两入口 200；facet 第二入口见下）
  - [x] 1.1.1 配置真源支持多入口：`fd-infra-deploy/tools/edge_caddyfile.sh` 认 `EDGE_HOSTS`，check 逐台、apply 两阶段（先全员 validate 再逐台装，禁止半滚）；读不到的入口机判红（不是跳过）；`pull` 在多机时要求 `EDGE_HOST=`
  - [x] 1.1.2 第二入口机引导脚本 `fd-infra-deploy/edge/edge-join.sh`（幂等：前置检查 → caddy 同版本拷贝或官方源 → validate 后装同一份 Caddyfile+routes（旧文件留 .bak）→ enable/reload → 可选 `--certs-from` 同步 ACME → 本机 443 自检并按 200/502/000 分诊）
  - [x] 1.1.3 值班手册 `docs/runbooks/edge-failover.md`（000 vs 502 分诊表、§000/§502 处置、DNS 双 A 步骤、第二入口上线、回滚、监控现状）
  - [x] 1.1.4 入口判据探针 `scripts/edge-entry-probe.mjs` + 单测 `scripts/test-edge-entry-probe.mjs`（地址数 <2 判红「入口单点」；000=入口不可达 / 502=后端，动作分流）
  - [x] 1.1.5 在 103.236.94.58 实跑 `edge-join.sh` 并让该机 :443 回 200（2026-12-26 复核：`curl --resolve craw.finddatatech.cloud:443:103.236.94.58` → 200；platform 同 200；facet @94.58 仍 502，见 notes/2026-12-26-env-blocked.md）（2026-12-26 19:2x 复核 craw @94.58 200，`second-entry-answers` 通过；platform @94.58 200；19:4x 在 cheap2 补装 `tunnel-facet.service` 后 facet @94.58 `/` 与 `/api/health` 连续 3 轮 200，见 notes/2026-12-26-dns-dual-a-craw.md）
- [x] 1.2 DNS 加第二 A 记录（文档 + 实际变更步骤）
  - [x] 1.2.1 步骤与验收写进 `docs/runbooks/edge-failover.md` §四（含「先让第二台能服务，再改 DNS」的顺序与逐 IP `curl --resolve` 验收）
  - [x] 1.2.2 在注册商处实际加 A 记录（2026-12-26 19:2x：用户已为 `craw.finddatatech.cloud` 加第二条 A `103.236.94.58`，`dig` 现返回两个地址；19:5x 用户补加 `platform`、`facet` 的第二条 A `103.236.94.58`，权威与公共 DNS 均返回双 A）
- [ ] 2.1 审核
- [x] 3.1 验证：断一台，域名仍 200；两 IP 各 curl 200（2026-12-26：`craw` 两 IP 各自 `curl --resolve` 均 200，`edge-entry-probe.mjs craw.finddatatech.cloud` exit 0；`facet` 两 IP 的 `/`、`/api/health` 连续 3 轮 200；`platform` 两 IP 200；三域名权威 DNS 均为双 A，逐 IP 均 200，见 notes/2026-12-26-dns-dual-a-craw.md）

## 实施记录（2026-12-14，实施岗）

### 基线补齐

本分支基线 `498b57456` 早于提案提交 `f3a3fe479`，change 四件套不在树内。已从
`f3a3fe479` 原样取回 `openspec/changes/edge-entry-multi-live/`（含 `tasks.yaml`）与
`product-blueprints/ops.yaml`（A3 条目），未做内容改写；`openspec validate --strict` 通过。

### 判据在真实数据上的形态（负例先红）

- `dig +short craw.finddatatech.cloud A` → `103.236.89.212`（**1 个地址**）
- `curl --resolve craw.finddatatech.cloud:443:103.236.94.58` → `000`（拒连，39 ms）
- `curl --resolve craw.finddatatech.cloud:443:103.236.89.212` → `000`（8 s 超时）
- `node scripts/edge-entry-probe.mjs craw.finddatatech.cloud` → `exit 1`：
  `✗ … 1 个入口 · 入口单点：… A 记录只有 1 个（103.236.89.212）…；@103.236.89.212 → 000（entry-unreachable）`
- `node --test scripts/test-edge-entry-probe.mjs` → `tests 12 / pass 12 / fail 0`

### 1.1 的剩余一半

1.1.5 需要目标机凭据，本机不可达（见该条 BLOCKED 原文）。它的验收命令就是 change 里
`second-entry-answers`（`curl --resolve …:103.236.94.58 …` 期望 200），当前真实输出是 `000`，
所以本条不勾——勾了就是把没跑过的验证写成通过。

### 两个 infra 文件的落法与本机证据

- 真源是兄弟仓 `fd-infra-deploy`。本机那棵树停在别的分簇分支且带冲突（`git status` 有
  13 个 `UU`），按 worktree 纪律**不碰它**：从 `gitee/main 43b411d3` 开了独立 worktree
  `~/finddata/fd-infra-deploy-edge-entry-wt`（本机 worktree），在那里改并验证。
- 本仓历史上 tide 提交会把 change 点名的 infra 路径暂存在仓内（`316d3319a`、`cfc88ffaa`），
  因此同一份文件按字节原样落到 `fd-infra-deploy/{edge,tools}/`，供 agent 采集后应用回真源仓。
- 本机验证（不联网，用 PATH 上的 ssh/scp stub 模拟两台机）：
  - `EDGE_HOSTS="h1" check` → exit 0（单机行为与改前一致）
  - `EDGE_HOSTS="h1 h2" check`（h2 内容漂移）→ exit 1，逐台点名 `✓ h1` / `✗ h2 DRIFTED`
  - `EDGE_HOSTS="h1 h3" check`（h3 ssh 超时）→ exit 1，`✗ h3: cannot read …`（读不到=漂移，不跳过）
  - `EDGE_HOSTS="h1 h2" pull` → exit 1，`pull reads exactly one host`
  - `EDGE_HOSTS="h1 h2" apply`（h2 故意 validate 失败）→ exit 1，ssh 日志只有两条
    `caddy validate`，**没有任何一台被安装**（两阶段）
  - `bash -n` 两个脚本均通过；`edge-join.sh 127.0.0.1` → exit 2（前置不满足，什么都没改）
- 本机无目标机凭据：`ssh root@103.236.94.58` → `Permission denied (publickey,password)`，
  所以 `edge-join.sh` 只在 stub 上前置/流程验证过，**没有**对真实第二台机跑过。
- 手册含入口机别名与公网入口 IP，属内部运维文档：已按同族先例（`docs/runbooks/shard-cutover.md`）
  加进 `scripts/make-public-snapshot.mjs::EXCLUDE_PATHS`，不进公开快照。

### 并行草稿

02:24 仓内 `fd-infra-deploy/edge/edge-join.sh` 另有一份并行草稿（无备份替换、用
`hostname -I` 私网 IP 做自检、非 200 只打印「不算失败」）。本提交取验证过的版本，
只保留它的「缺 caddy 时走官方 apt 源」思路；其余按本仓纪律（先 validate、先备份、reload 优先、
200 才算绿）改写。

### 复测（2026-12-15，实施卡 1.1 再派）

代码面全部在位并复跑：`node --test scripts/test-edge-entry-probe.mjs` → tests 12 / pass 12 / fail 0；
`bash -n` edge-join.sh、edge_caddyfile.sh 均过；EDGE_HOSTS 多机 check / pull 拒绝 / apply 两阶段
按 tasks.md 1.1.1 的行为在 12-14 已验过，本轮未改。

1.1.5 仍 BLOCKED（needs-environment，本机无凭据）：
- 本机公网侧：ICMP 到 103.236.94.58 0% 丢（38ms）、:22 可连，但 `ssh root@103.236.94.58 →
  Permission denied (publickey,password)`；~/.ssh/config 无 cheap-2 别名；本会话 ssh-mcp-server
  连接超时，上一轮（2026-12-14T20:17+08）曾双机可达，凭证面时有时无。
- 验收命令实测：`curl --resolve craw.finddatatech.cloud:443:103.236.94.58 …` → `000`（exit 7）。
- DNS 仍单 A：dig → 103.236.89.212。
- 解除条件：给本机公钥授权目标机（或 ssh-mcp 凭证恢复），真机轮跑 `edge-join.sh` 并复 curl 200。

### 复测（2026-12-17T05:4x–05:56+0800，implement 卡 1.1 第九轮）

本轮 ssh-mcp `china-cheap-2` 与本地 `ssh cheap1` 都通，把三件此前只在公网侧推断的事在机上钉死了，
并**更正了两条已入库的错误事实**。验收判据本身仍红，原因不在第二入口。

**验收命令逐字复跑**（`second-entry-answers`）：

| 探针 | 真实输出 |
|---|---|
| `curl --resolve craw…:443:103.236.94.58 … \| grep -qx 200` | `502`，`accept_rc=1` |
| `curl --resolve craw…:443:103.236.89.212 …`（首入口对照） | `502` —— 两台同码 |
| `curl --resolve craw…:443:103.236.94.59 …`（负控） | `000`（shell rc=28）—— 判据非恒绿 |
| `dig +short craw… A` | `103.236.89.212`（仍 1 个地址） |

**本轮新增事实（都已复跑，命令在下面）**：

1. **502 的容器侧真因 = Logto 500 打死 platform**（§3.3）：
   `kubectl logs platform-6994545557-twk7d -c platform --previous` →
   `LogtoRequestError: Logto HTTP 500` at `createLogtoAuth (logto-auth.js:210)` → `identity.js:34`
   → `gateway/index.js:117`，pod `CrashLoopBackOff`、`Restart Count 3`、20s 内 exit 1。
   同刻公网 `curl https://auth.finddatatech.cloud/oidc/.well-known/openid-configuration` → **500**
   （响应头 `Logto-Core-Request-Id:`）。所以「修 502」今天是修 Logto，不是解 nodeSelector、不是 DNS。
2. **`kubectl` 在两台入口机上都跑不了**（§3.2）：cheap1 是 k3s **agent**，
   `KUBECONFIG=/etc/rancher/k3s/k3s.yaml kubectl …` → `127.0.0.1:6443 connection refused`；
   强行 `--server 100.64.0.13:6443` → 401 / x509 unknown authority（agent kubeconfig 无客户端证书）。
   cheap2 无 kubectl、无 k3s.yaml。§3.1 那条 `kubectl` 命令只在有 `cheap` context 的机器上可执行。
3. **`127.0.0.1:*` 上游是每台机自己的**（§四）：cheap1 上 3001/9101/9102/9103/9001/8898/8899 全 LISTEN，
   **cheap2 一个都没有**。单变量证据 `facet`：cheap2 502 / cheap1 200，而两台 Caddyfile 归一化 diff 为空。
4. **更正 §十二 的「cheap-1 :443 由 Caddy 直持、无 nginx」**：实测 cheap1 `:443` 属主是
   **容器化 nginx**——`/proc/3114/cgroup` → `docker-42d92825…` → `safeline-tengine`（host 网络），
   宿主机 `/usr/sbin/nginx` 不存在。已在 §十二 表内就地更正。

**复跑命令与结果**：

- `bash -n fd-infra-deploy/edge/edge-join.sh` → rc=0（本轮未改该文件）
- `node --test scripts/test-edge-entry-probe.mjs` → tests 12 / pass 12 / fail 0（不在本卡白名单，未改）
- `kubectl -n fd-prod get deploy platform` → `0/1 READY 0 AVAILABLE 13d`
- `curl -s -o /dev/null -w '%{http_code}' https://auth.finddatatech.cloud/oidc/.well-known/openid-configuration` → `500`
- cheap1/cheap2 端口对照（上文第 3 条）与 `erp`/`lago`/`file` cheap2 `curl` rc=**60**（SAN 门，非上游）

**本轮改动（白名单内）**：`docs/runbooks/edge-failover.md` 新增 §3.2、§3.3、§四 的 loopback 前置门，
并更正 §十二 服务态一行。`fd-infra-deploy/edge/edge-join.sh` 本轮未改。

1.1.5 继续 **BLOCKED（needs-environment）**，解除条件按优先级：
①Logto 恢复（`auth…oidc/…` 回 200），platform 才能在 cheap-7 起来 → 上游 `:3100` 才回 200；
②证书续期（§11.2，2027-01-01 前；`checkend 21d` 目前 rc=1，两台同证书）；
③DNS 加第二条 A（1.2.2，需注册商凭据）。
①②③ 都过之后，`edge-join.sh 103.236.94.58` 与验收命令才会绿——真机轮去勾。
