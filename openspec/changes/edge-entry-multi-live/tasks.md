# 任务：edge-entry-multi-live

- [ ] 1.1 第二台入口机部署同一份 edge 配置（复用 edge_caddyfile.sh），双机 443 都可服务
  - [x] 1.1.1 配置真源支持多入口：`fd-infra-deploy/tools/edge_caddyfile.sh` 认 `EDGE_HOSTS`，check 逐台、apply 两阶段（先全员 validate 再逐台装，禁止半滚）；读不到的入口机判红（不是跳过）；`pull` 在多机时要求 `EDGE_HOST=`
  - [x] 1.1.2 第二入口机引导脚本 `fd-infra-deploy/edge/edge-join.sh`（幂等：前置检查 → caddy 同版本拷贝或官方源 → validate 后装同一份 Caddyfile+routes（旧文件留 .bak）→ enable/reload → 可选 `--certs-from` 同步 ACME → 本机 443 自检并按 200/502/000 分诊）
  - [x] 1.1.3 值班手册 `docs/runbooks/edge-failover.md`（000 vs 502 分诊表、§000/§502 处置、DNS 双 A 步骤、第二入口上线、回滚、监控现状）
  - [x] 1.1.4 入口判据探针 `scripts/edge-entry-probe.mjs` + 单测 `scripts/test-edge-entry-probe.mjs`（地址数 <2 判红「入口单点」；000=入口不可达 / 502=后端，动作分流）
  - [ ] 1.1.5 在 103.236.94.58 实跑 `edge-join.sh` 并让该机 :443 回 200（BLOCKED：本机公钥未授权，`ssh root@103.236.94.58` → `Permission denied (publickey,password)`；需目标机授权或人工执行。**本项未完成前 1.1 不算完成**）
- [ ] 1.2 DNS 加第二 A 记录（文档 + 实际变更步骤，需用户/注册商凭据）
  - [x] 1.2.1 步骤与验收写进 `docs/runbooks/edge-failover.md` §四（含「先让第二台能服务，再改 DNS」的顺序与逐 IP `curl --resolve` 验收）
  - [ ] 1.2.2 在注册商处实际加 A 记录（BLOCKED：需 DNS 控制台凭据；且前置 1.1.5 未完成，先改 DNS 会把故障从 000 变成 50% 000）
- [ ] 2.1 审核
- [ ] 3.1 验证：断一台，域名仍 200；两 IP 各 curl 200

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
  `/Users/chengsishi/finddata/fd-infra-deploy-edge-entry-wt`，在那里改并验证。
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
