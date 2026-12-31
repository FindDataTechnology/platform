# Tasks: execution-plane-decoupling（P0 镜像拆薄 + P1 会话级能力挂载）

## 1. P0 运行时镜像按 harness 拆薄

- [x] 1.1 `docker/` 下拆出独立构建目标，一个镜像一个 harness：`base.Dockerfile`（base-runtime）/ `harness-runtime.Dockerfile`（`--build-arg HARNESS=claude-code|gemini|qwen|opencode`，每个分支只装一个包）/ `harness-dsh.Dockerfile`（dsh 树单独一个文件，不拖累 ACP 构建）/ `tool-browser.Dockerfile`（单份 Chromium，`install --no-shell`，不给 headless_shell 留位置）/ `tool-doc-parse.Dockerfile`。`platform-api` 过渡期仍由根 `Dockerfile` 出（见 1.6）。
- [x] 1.2 `scripts/image-size-budget.mjs` + `docker/image-budgets.json`：三口径读数（`--from-skopeo` 权威压缩层和、`--from-docker` 上界 proxy、`--report` 纯评估），逐镜像比预算并点名，超阈非零退出；同时核 `forbidPaths`（别的 harness/浏览器混进来）与 `requirePaths`（声明的依赖被少装）。
- [x] 1.3 `.github/workflows/image-build-check.yml` 新增 `harness-images` job：按 harness 矩阵分别构建 base + harness 镜像，逐镜像跑 1.2 的闸门并写进 step summary，任一超阈 fail。
- [x] 1.4 `scripts/test-image-size-budget.mjs`：闸门自身回归 7 例（达标 / 超 1MB 就红 / 缺读数必须红 / enforced:false 只记录 / 混入别的 harness 红 / 少装依赖红 / 真实生产单镜像必须判红）。
- [x] 1.5 CI 真跑 `harness-images` 7 镜像矩阵（run `52877933077`，7 个 job 全 success）并回填逐镜像实测压缩上界（`docker save | gzip -9`）：`base-runtime` 117.2MB / 预算 200MB、`runtime-acp-claude-code` 203.2MB / 300MB、`runtime-acp-gemini` 170.5MB / 260MB、`runtime-acp-opencode` 313.7MB / 350MB（368.3MB OVER 后 prune 3 个平台变体）、`runtime-acp-qwen` 347.1MB / 400MB、`runtime-dsh` 434.3MB / 550MB、`tool-browser` 410MB / 450MB、`tool-doc-parse` 201.7MB / 250MB —— 8 项全 OK，写进 `evidence.md` A2 段。
- [x] 1.6 P0.5 `platform-api` ≤350MB：`agent-runner` + `lib` 闭包已拆出独立 `agent-runner/package.json` / `agent-runner/package-lock.json`（`scripts/build-runner-bundle.mjs` 扫 166 文件闭包 → 10 个直接依赖 / 868 个锁内包，根锁 1561 的子集；`--check` 拦截依赖漂移与锁篡改；`scripts/test-runner-bundle.mjs` 4/4），`docker/platform-api.Dockerfile` 只按独立锁 `npm ci` 且按闭包顶层目录 COPY；`docker/image-budgets.json` 加 forbid/require 路径。**≤350MB 压缩体积待 CI 出片实测回填**（本机无 docker/podman），回填前 `platform-api` 保持 `enforced:false` 只记录不 gate。

## 2. P1 会话级能力挂载（Overlay Loader）

- [x] 2.1 `agent-runner/session-workspace.js`（新）：`openSessionAbility({homeRoot, sessionId, entry, skillContents, harnessName}) → {workspace, digest, skills, reused, dispose}`；`sessionWorkspaceDir` 落到 `<homeRoot>/sessions/<sid>` 并拒绝不安全 id；`abilityDigest` 由 persona + 各技能正文摘要规范化得出；`.facet-ability.json` 记录 digest/技能/落点；换能力整棵重建（旧技能不留残）；`assertSessionAbility` 做 digest 自证；`disposeSessionWorkspace` 只删自己那棵子树。（本卡实测范围到此；内容寻址硬链缓存见 2.5。）
- [x] 2.2 `agent-runner/harness/acp.js`：`turn()` 在调用方没给 cwd 时按 `spawnSpec.sessionCwdProvider(sessionId)` 解析会话 cwd 再走 `#ensureSession(sessionId, cwdOverride)`，同进程多会话各挂各的 ability；provider 缺省时逐字节走旧路径；`SESSION_CWD_MISMATCH` 仍然拦住「同一会话被塞另一个 cwd」。
- [x] 2.3 `agent-runner/manager.js`：`AGENT_RUNNER_SESSION_ABILITY=1` 时注入 provider（能力树按会话物化，记 `#sessionAbilities`），child 退场时把名下会话目录一起回收；开关关闭时不注入，spawn 期物化 `/data/ws/<key>` 的老路径不变。
- [x] 2.4 `scripts/test-acp-session-ability.mjs`（新）：真 spawn 一个 stdio ACP agent，同 pid 两个会话挂 A/B 两份能力，断言会话目录互不串、各自 SKILL.md 只在自家、两份 digest 不同且与 `abilityDigest` 一致、harness 收到的 cwd 正好是两个会话目录、换能力后旧技能不残留、同 digest 复用、dispose 只删自己那棵、会话 id 不安全即拒。4/4 绿（连跑两次稳定，hermetic：会话 id 带随机后缀，不吃全局 transcript 索引的残留）。
- [x] 2.5 `skills/` 内容寻址缓存 + 只读硬链进会话树：`agent-runner/skill-cache.js`（`skillCacheKey` / `skillCacheEntryDir` / `landSkillFromCache`）；条目落 `<homeRoot>/exports/<name>@<digest>/`（先 `.tmp` 再原子 `rename`，构建走同一个 `writeSkillTree`），会话树里是硬链且置 0444；`compose-acp.js` 加 `skillCacheRoot`（缺省 null = 老路径字节不变），`session-workspace.js` 默认启用并把 `skillCache:{builds,hits,linked,copied,entries}` 记进 `.facet-ability.json`；`scripts/test-skill-cache.mjs` 6/6（同 inode、只读拒写、换内容换 key、dispose 后命中缓存、orphanHomes 不误删平台命名空间）。顺带修 `orphanHomes`/idle-TTL 扫描会误把 `sessions/`、`exports/` 当孤儿 home 回收的缺陷（`agent-runner/home-namespaces.js`）。

## 3. 证据与验收

- [x] 3.1 `scripts/test-wanxing-runtime-stories.mjs` 登记 `us-wxr-exec-plane-decouple.A1/A2` 两条真跑判据；A1 额外要求 `evidence.md` 里有 real-harness 的 `live=true` 行（fake agent 只做回归，不许当最终证据）。
- [x] 3.2 `acceptance.yaml` 两条 scenario 绑定 `command-succeeds`。
- [x] 3.3 `evidence.md`：A1 写入生产 pod 内真实 `claude-code-acp` 的同 pid 两会话实测（含 harness 自己 transcript 里记录的 cwd）；A2 写入闸门回归 + 生产单镜像 1,160MB 被判红的实测。
- [x] 3.4 `scripts/probe-acp-session-ability-live.mjs`（新）：真实 harness 探针，共用 runner 的 `AGENT_RUNNER_ACP_ENV` 凭据通道，上游 429/502 退避重试三次后仍失败则原样写进证据（不许伪造成「模型看到了技能」）。

## 4. P2 会话沙箱内核（一会话一沙箱，集群底座已落地并实测）

- [x] 4.1 `agent-runner/session-plane/lease.js`（新）：租约状态机（`created/claimed/running/parked/released/failed`）+ `assertTransition`（未知状态与非法迁移都抛 `LeaseError`）+ `applyEvent`（claim/start/park/resume/release/fail）+ `reschedule()`（崩溃重调度保留 sessionId、换新 slot、attempts+1）。硬约束：同一会话不得并行占两个 slot（`ALREADY_ACTIVE`），终态不可复活。
- [x] 4.2 `agent-runner/session-plane/pool.js`（新）：按 harness 分池的 warm slot 集合。`claim` 一个 slot 只服务一个会话、重复认领返回 `session-already-claimed`；池空则冷建并记 `coldStarts`；`release` 未超 target 回 warm、超 target 丢弃；`plan({p95Concurrency,guard,floor,max})` 按实测并发夹取（p95=0 只留 floor，不凭 guard 虚增）；`admitByCapacity` 到密度上限即拒绝。
- [x] 4.3 `agent-runner/session-plane/sandbox-spec.js`（新）：`buildSandboxPodSpec`（RuntimeClass、digest 钉住、资源档 small/standard/heavy、按需 sidecar、workspace/tmp 卷、无 SA token、无 host 端口）+ `assertSandboxSpec`（14 类违反项）+ `buildNetworkPolicy`（出口默认拒绝，只放 DNS 与 egress-proxy:3128）。
- [x] 4.4 `agent-runner/session-plane/session-log.js`（新）：append-only 会话日志 + sha256 哈希链（seq 单调、`verify` 定位篡改点）+ `replay`（wake 重放出 turns/toolCalls/messages）。
- [x] 4.5 `agent-runner/session-plane/quota.js`（新）：`decideAdmission`（并发 / CPU·秒 / 磁盘超限各自可解释拒绝，不排队）+ `shouldReclaimImage`（有 Pending 跳过、`LEASE_MIN_AGE` ≥ 最坏拉取×1.5）。
- [x] 4.6 `scripts/test-session-plane.mjs`（新）：17 条回归，17/17 绿（含 10 用户 × 5 harness 端到端算例）。
- [x] 4.7 `agent-runner/session-plane/k8s/`（新）：`runtimeclass-gvisor.yaml`、`networkpolicy-session-sandbox.yaml`、`README.md`（runsc 节点安装 + 4 条验收 + 当前状态）。
- [x] 4.8 集群侧装 runsc 并 apply 底座：`install-gvisor-node.sh`（幂等：整包 `gvisor.tar.bz2` 校验解包 → `runsc` + `containerd-shim-runsc-v1` + **`/usr/local/bin/gvisor-bin/` 7 个辅助二进制** → k3s `config.toml.tmpl` 用 `runtime_type='io.containerd.runsc.v1'` → restart `k3s.service`）。已在 cheap-4/cheap-5/cheap-7/cheap-8 四台工作节点装 runsc `release-20261231.0`、`crictl info` handler 均为 `['runc','runsc']`、打上 `facet.io/gvisor=true`；RuntimeClass `gvisor`、NetworkPolicy `session-sandbox`、`egress-proxy`(Deployment+Service) 已 apply。
- [x] 4.9 egress-proxy 部署 + NetworkPolicy 真拦实测：`conformance-sandbox.sh` 在四个 gVisor 节点各起一个沙箱 Pod，四节点逐项全绿 —— 内核指纹 `Linux version 4.19.0-gvisor`、直连 `1.1.1.1:443` exit=1（拦）、`egress-proxy:3128` exit=0（放通）、Pod 内无 SA token；另测得连 `10.43.0.10:443` 也被拦（不是只拦公网）。

## 5. P3 会话接入层与按 sessionId 路由（替掉 8891+ 端口段）

- [x] 5.1 `agent-runner/session-plane/supervisor.js`（新）：会话接入层 `admit/route/release/recover/restore`。admit 幂等（同一会话不建第二个 Pod）、配额超限显式拒绝且不建 Pod、沙箱未就绪置 failed 并释放 slot；recover 保 sessionId 换 slot（Pod 名带尝试序号，避免撞 Terminating 旧 Pod）；restore 只凭 append-only 日志重建会话表与路由，哈希链不通过拒绝重建。`kubectl-port.js` 把建/等/取 endpoint/删/日志收成唯一 IO 适配层（`apply -f -` 的 stdin 会卡死，改落临时文件）。
- [x] 5.2 会话对外入口改为「按 sessionId 路由」：`route(sessionId)` 是唯一入口来源，未知会话返回 null 而不是假入口；真集群冒烟 `scripts/session-admission-smoke.mjs` 两会话两 Pod 两 endpoint 全绿（cheap-8/cheap-7，gVisor 指纹、释放回 warm/dropped）。
- [x] 5.3 `manager.js` 接「按 sessionId 交给会话沙箱」的接缝：`config.sessionPlane` 命中（`AGENT_RUNNER_SESSION_PLANE=1` + harness 名单 + digest 镜像）时 `manager.turn` 走 `serving-bridge`（沙箱内真跑一轮），**不 spawn 本地 child**；composition/凭证/披露闸/计量/fleet 事件仍在本进程，语义不变；健康面标 `plane: session-sandbox`；`stopAll` 走 `releaseAll`。离线 `test-session-serving-bridge` 8/8 + `test-session-runner` 14/14 + 真集群 warm 沙箱里真跑一轮 PASSED。**开关默认关闭**：生产 `agent-runner-serving` 仍走多会话单 Pod + 8891+ 端口段老路径，翻转前先做 6.1（事件日志落 PG）。沙箱内的"真 harness 一轮"目前是命令式执行体（`FACET_SESSION_TURN_CMD`）；凭证注入出口已另行为 6.3（平台侧 model-egress 网关），把 `turnCmd` 换成真 harness（`claude -p` 等）只差把网关的 prod 对象 apply 上并给 `turnEnv` 占位 key。
- [x] 5.4 warm slot 从「池账」升级为「预建沙箱池」（重启免冷启）：`agent-runner/session-plane/session-runner.js`（沙箱内单会话进程，只依赖 node 标准库：`/healthz`、`/bind`、`/unbind`、`/turn`，warm 出生 `bound=false`、`FACET_SESSION_ID` 为空、无会话标签）；`supervisor.fillWarm` 预建真沙箱、`admit` 先 `claimWarm`（必须沙箱 `/bind` 回 200 才算命中，失败的删掉回落冷建）、`release` 在池仍需 warm 槽位时 `/unbind` 退回 warm 池（不删 Pod，下一会话命中同一 Pod 零冷启）；`kubectl-port` 加 `postJson/getJson/bind/unbind/label` + `httpVia`（经 gateway 标签 Pod exec 发 HTTP，运维机直连 8891 被 NetworkPolicy 拦）。离线 `test-session-runner` 8/8、`test-session-supervisor` 11/11、`test-session-plane` 19/19；真集群 `scripts/session-warm-pool-smoke.mjs` PASSED（预建 warm 沙箱 gVisor、A 命中 warmHit、B 冷建出生即绑、释放 A `kept=warm-pod` 且 `/healthz bound=false`、C 命中同一 Pod）。冒烟揪出并修掉 ConfigMap 符号链接入口 `import.meta.url` 不等于 argv[1] 导致进程静默 exit 0（Pod Succeeded）的真 bug。

## 6. P4 状态外置与 wake

- [x] 6.1 会话事件日志落 PG append-only 表（`session-log.js` 的哈希链直接映射），ACP 侧 `wake(sessionId)` 重放恢复：`session-log-pg.js`（DDL 建表 + 链守卫触发器 + 拒 UPDATE/DELETE/TRUNCATE + sink 失败按 seq 重试队列；`entryHash` 用 `canonicalJson` 适配 jsonb 键重排）；`supervisor` 接 `logSink`/`loadLog`，wake 重放续链、终态不复活、篡改拒重建；`config`/`index.js` 配 `AGENT_RUNNER_SESSION_PLANE_LOG_PG_URL` 才启用（不配 = 旧行为）。真 PG 回归 `scripts/test-session-log-pg.mjs` 8/8、supervisor 16/16。
- [x] 6.2 产物入对象存储、workspace 卷 COW 与 turn 边界 suspend：`object-store.js`（fs 内容寻址去重 / S3 复用 `lib/s3.js` SigV4）、`workspace-cow.js`（`workspace-snapshot/1` manifest 自校验 + blob 验真 + base 0444 只读 upper 写 COW）、`session-runner` `/workspace/export|restore` 真 HTTP、`turn-suspend.js`（afterTurn 导出→快照→park/删 Pod/还 slot；beforeTurn 在 wake 新沙箱还原）、`serving-bridge` 接 beforeTurn/afterTurn 钩子；`AGENT_RUNNER_SESSION_PLANE_SUSPEND_ON_TURN_END` 默认关。回归 `scripts/test-session-suspend.mjs` 7/7（含假 S3 真 SigV4 HTTP、真沙箱换 Pod 还原三轮）。
- [x] 6.3 **模型出口网关（凭证注入）**：`agent-runner/session-plane/egress-sidecar.js`（前缀路由 + 凭证注入 + SSE 透传；未知前缀 404、方法 405、体超限 413、上游超时 504、上游错误 502；路由表不合格整体拒绝；`/healthz` 与日志只报头名不报值）+ `k8s/model-egress-gateway.yaml`（平台侧 Deployment+Service，真 key 只经 `secretKeyRef` 进网关 env，**不进沙箱**）+ `networkpolicy-session-sandbox.yaml` 加一条「只到 `app=model-egress:8899`」的出口 + `config.sessionPlane.turnEnv`（把执行体的 base URL 指到网关、只带占位 key）。离线 `scripts/test-egress-sidecar.mjs` 28/28（`REAL_UPSTREAM=1` 时 30/30，含真公网 TLS 往返）+ `scripts/model-egress-gateway-smoke.mjs` 真集群 11/11（gVisor 沙箱 → 网关 → 上游 echo 看到的是真 key、沙箱 env 无 `MODEL_API_KEY`、未知前缀 404、沙箱直连上游被 netpol 拦）。**仍缺**：真模型 key（本机没有有效凭证，网关的 prod 对象未 apply，冒烟用集群内 echo 上游 + 随机 key 证明链路）。

- [x] 6.4 **按会话授信（grant）**：调度层（`supervisor`，`AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_KEY`）为每个会话签 `facetg1.<payload>.<hmac>`（绑 sessionId+TTL）；冷建进沙箱 env `FACET_SESSION_GRANT`、warm 随 `/bind body.grant`；`session-runner` 持有、`/healthz` 只报 `granted`、`/unbind` 清空；`/turn` 以 `envContext` 交执行体，`exec-harness` 把 `turnEnv` 里 `${grant}` 替换（缺则 `ENV_CONTEXT_MISSING`）；网关 `requireGrant` 验签（无授信 401 GRANT_REQUIRED、坏/过期 401 GRANT_INVALID、授信头不透传、日志只记 grant_sid）；`model-egress-gateway.yaml` 加 `EGRESS_SIDECAR_GRANT_KEY`（secret `grant_key`）与 `requireGrant:true`。离线 网关 44/44、runner 16/16、supervisor 12/12、内核 19/19、bridge 8/8、agent-runner 77/77；真集群冒烟 `model-egress-gateway-smoke.mjs` 16/16（无授信 401、伪造 401、有效 grant 200 且上游看到真 key、沙箱无签名 key）。**仍缺**：真模型 key（prod 对象未 apply）、限流/配额拒绝、签名 key 轮换自动化。

## 7. P5 护栏接线

- [x] 7.1 `shouldReclaimImage` 内核（pending 感知 + 租约最小年龄不等式）已落地并有回归。
- [x] 7.2 现有 `image-gc` 改调 7.1：`image-gc-guard.js`（`decideImageGc` 调 `shouldReclaimImage`，未知态 fail-safe 跳过：`pending-unknown`/`pinned-unknown`/`candidates-unknown`/`pending-pod`/`lease-too-short`/`all-in-use`），`scripts/image-gc-guard.mjs` CLI（exit 0/3/2）+ `agent-runner/session-plane/k8s/image-gc.sh`（kubectl Pending/workloads/crictl 任一失败按未知跳过、guard exit 3 不 rmi、exit 0 才按清单 rmi、DRY_RUN 不删）；`scripts/test-image-gc-guard.mjs` 5/5。跨仓老脚本 `fd-infra-deploy/tools/containerd-gc.sh` 本仓无法改（节点 cron 切换需另一仓提交）。

## 收口

- [x] `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-exec-plane-decouple --scenario A1` 与 `--scenario A2` 均 pass（2026-12-31 复跑：A1 pass（含 2.5 的 6/6 技能缓存回归）、A2 pass）
- [x] `node scripts/check-story-acceptance-decl.mjs execution-plane-decoupling` 通过（4 scenario valid）
- [x] `openspec validate execution-plane-decoupling --strict` 通过（valid；blueprint 30 stories v12 strict OK）
- [x] `node scripts/test-session-plane.mjs` 18/18 通过；`node scripts/test-session-supervisor.mjs` 9/9；`--scenario A3/A4` pass（2026-12-31）
- [x] `bash agent-runner/session-plane/k8s/conformance-sandbox.sh` 四节点全绿（2026-12-31，退出码 0）
- [x] `node scripts/test-wanxing-runtime-stories.mjs --scenario A4` pass（2026-12-31，接入层离线 9/9 + 真集群冒烟在册）
