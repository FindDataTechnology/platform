# Evidence: execution-plane-decoupling（P0 镜像拆薄 + P1 会话级能力挂载）

记录时间：2026-12-30/31（CST）。所有数字都是实测，失败与缺口原样保留。

---

## A1 — 同一个常驻 ACP 进程内两个会话各挂不同 ability digest

### 1) 适配器级回归（可重复、离线）

```
$ node scripts/test-acp-session-ability.mjs
ok - 会话目录落在 <homeRoot>/sessions/<sid>，且拒绝不安全 id
ok - 同 pid 两个会话各挂自己的能力，且 cwd/技能不串台
ok - 换能力 = 换 digest，旧技能不会残留；同 digest 复用同一棵树
ok - 同一会话被要求另一个 cwd 时必须报 SESSION_CWD_MISMATCH（不静默复用）

4/4 checks passed
```

覆盖的判据（对应 spec A1 原文）：真实 spawn 一个 stdio ACP agent → 同 pid 打开两个会话 →
两棵会话树互不串台（各自 `.claude/skills/<name>/SKILL.md` 只在自家）→
`.facet-skills.json` 为 `[{name,digest}]` 且 digest 与 `abilityDigest()` 一致 →
`.facet-context-surface.json` 的 skills 段 `status:"landed"`、`unmapped:[]` →
digest 不匹配抛 `SESSION_ABILITY_MISMATCH` → 换能力后旧技能不残留、同 digest 复用 →
dispose 只删自己那棵子树（`/tmp`、非 `sessions/` 父目录一律拒绝）。

### 2) 真实 harness 实测（生产 pod，claude-code-acp 0.16.2）

环境：`cheap` 集群 `fd-prod/agent-runner-c-5fb8b659bd-shk7m`（cheap-7）。
做法：把 `/app` 整棵树（不含 `node_modules`，软链回 `/app/node_modules`）复制到
`/tmp/sessprobe/app`，只替换本次改动的 4 个文件，**不碰正在服务的 `/app`**；探针复用
runner 自己的 `AGENT_RUNNER_ACP_ENV` 凭据通道。

```
A1 live=true  harness=claude-code  command=/opt/harness-acp/node_modules/.bin/claude-code-acp
run=nqlslu  pidAtStart=771  pidAtEnd=771  samePid=true
  session live-nqlslu-alpha  digest=bf212e9c6e63e4d9850ac65780e27ebf88e40b293dbd03dda77521123e9a53d0
    cwd=/tmp/sessprobe/home/sessions/live-nqlslu-alpha  // absolute-ok: 生产 pod 内探针临时目录（/tmp 下），不是工作区路径
  session live-nqlslu-beta   digest=be62cb9545453a91b8135cdd2d4f7275b9dcbb29ef87f3e9f8b3950afbf2003b
    cwd=/tmp/sessprobe/home/sessions/live-nqlslu-beta  // absolute-ok: 生产 pod 内探针临时目录（/tmp 下），不是工作区路径
```

两会话的 `.facet-ability.json`（真实落盘，逐份可核）：

```
sessions/live-nl1rjf-alpha/.facet-ability.json
  "digest": "bf212e9c6e63e4d9…", "skills": [{"name":"probe-alpha","digest":"c2aa25756fe6…"}],
  "skillsDir": ".../live-nl1rjf-alpha/.claude/skills", "contextLanding": "landed"
sessions/live-nl1rjf-beta/.facet-ability.json
  "digest": "be62cb9545453a91…", "skills": [{"name":"probe-beta","digest":"4f5627e1b9fb…"}],
  "skillsDir": ".../live-nl1rjf-beta/.claude/skills", "contextLanding": "landed"
```

**harness 自己写下的证据**（不依赖我们的声明）：claude-code 把每个会话的项目目录建在
`CLAUDE_CONFIG_DIR/projects/` 下，目录名就是它实际使用的 cwd；每次探针都成对出现：

```
/data/.claude-acp/projects/
  -tmp-sessprobe-home-sessions-live-nqlslu-alpha
  -tmp-sessprobe-home-sessions-live-nqlslu-beta
  -tmp-sessprobe-home-sessions-live-s505pm-alpha
  -tmp-sessprobe-home-sessions-live-s505pm-beta
  -tmp-sessprobe-home-sessions-live-nl1rjf-alpha
  -tmp-sessprobe-home-sessions-live-nl1rjf-beta
  -tmp-sessprobe-home-sessions-live-cydyb6-alpha
```

其 transcript 首条 user 记录里 `"cwd":"/tmp/sessprobe/home/sessions/live-nl1rjf-alpha"` ——  // absolute-ok: 生产 pod 内探针临时目录（/tmp 下），不是工作区路径
真实 harness 确实把该会话根在了它自己的会话目录上，而不是 spawn cwd。

### 3) 明确未完成的半格（不许当成功读）

模型回合**没有拿到成功回答**：上游 `token.finddatatech.cloud` 对 `deepseek-v4.1-flash`
返回 `429 Upstream account queue full` / `502 Upstream service temporarily unavailable`
（`claude-sonnet-4-5` 返回 503 `No available accounts`），退避重试三次仍失败；harness
transcript 里对应记录是 `"model":"<synthetic>"` + `isApiErrorMessage`。因此
「模型回答里念出 probe-alpha/probe-beta 暗号」这一格**未取得**，探针把失败原样写进 JSON
（`live=true` + `error` 字段），没有伪造成通过。

要补齐这一格：上游恢复后在生产 pod 里重跑
`node /tmp/sessprobe/app/scripts/probe-acp-session-ability-live.mjs --home /tmp/sessprobe/home`
即可（探针自带 429/502 退避重试，成功时会同时记录 `modelSawExpectedSkill`）。

---

## A2 — 镜像拆薄与体积预算闸门

### 1) 闸门自身回归

```
$ node scripts/test-image-size-budget.mjs
ok - 全部镜像都在预算内 → 绿
ok - 任一镜像超 1MB → 红，并点名是谁
ok - 缺一个被 gate 的镜像 → 红（缺省不等于达标）
ok - enforced:false 的项超预算只记录不 gate
ok - 别的 harness 的 SDK 出现在同一镜像 → 红
ok - 声明的依赖缺失 → 红（拆薄不许变成少装）
ok - 真实生产单镜像必须被判红（这是本 change 的存在理由）

7/7 checks passed
```

### 2) 现状基线（闸门对真实生产镜像的判定）

2026-12-31 实测 `ccr.ccs.tencentyun.com/finddata/zhiyantai-platform:sha-4234364`：
registry 压缩层合计 **1,160MB**，pod 内 rootfs 解压 **≈4.0GiB**（CI `docker images` 报 5.58GB）。
构成：`/opt` 2.5GB（dsh 981MB、browser-mcp 692MB 含双 Chromium、harness-acp 557MB 含
`@google`+`@qwen-code`+`@oven`、harness-acp-opencode 306MB）、`/app` 980MB。

同一份预算表下，这个镜像至少踩三红：`platform-api` 1,160MB > 350MB（记录项）、
一个镜像里同时有 `@google`/`@qwen-code`/`@oven`（forbid）、`/opt/dsh` 与 `/opt/browser-mcp`
与 harness 同镜像（forbid）。事故面：cheap-5 磁盘 30G 用 74% 时 containerd 解压失败 →
`agent-runner-serving` `ErrImagePull` 38 分钟、0 副本（本文件记录时仍是
`agent-runner-serving-7cdc86478d-8q7ww  Init:ErrImagePull`）。

### 3) 拆薄产物与 CI 接线

| 目标 | 文件 | 预算（压缩） | 内容约束 |
|---|---|---|---|
| `base-runtime` | `docker/base.Dockerfile` | ≤200MB | node + CA + git/procps/ripgrep + tini；无任何 harness/浏览器/OCR |
| `runtime-acp-claude-code` | `docker/harness-runtime.Dockerfile --build-arg HARNESS=claude-code` | ≤450MB | 只装 `@zed-industries/claude-code-acp@0.16.2` |
| `runtime-acp-gemini` / `-qwen` / `-opencode` | 同上（不同 `HARNESS`） | ≤420/420/350MB | 各装各的；opencode 允许 scripts（平台二进制） |
| `runtime-dsh` | `docker/harness-dsh.Dockerfile` | ≤550MB | dsh 树 + prune，不拖累 ACP 构建 |
| `tool-browser` | `docker/tool-browser.Dockerfile` | ≤450MB | `playwright install --with-deps --no-shell chromium`，构建期断言无 `headless_shell` |
| `tool-doc-parse` | `docker/tool-doc-parse.Dockerfile` | ≤250MB | pdfjs/pdf-parse/tesseract.js-core/sherpa-onnx |
| `platform-api` | 根 `Dockerfile`（过渡） | ≤350MB（`enforced:false`） | 见 tasks 1.6 |

CI：`.github/workflows/image-build-check.yml` 新增 `harness-images` job（matrix
`claude-code` / `opencode`）：build base → build harness → `image-size-budget.mjs
--from-docker … --paths …` 过闸门 → 冒烟断言镜像里只有自己的 harness。

### 3b) CI 首次真跑（run 52861535604）：base 构建成功，harness 构建失败 —— 已定位并修

2026-12-31 07:24 CST 起跑的 `harness-images` 两个 matrix 在**第二步**同时失败：

```
#3 ERROR: pull access denied, repository does not exist or may require authorization
ERROR: failed to build: failed to solve: base-runtime:check: failed to resolve source
metadata for docker.io/library/base-runtime:check: pull access denied
```

原因：`docker/setup-buildx-action` 起的是 docker-container 驱动的 BuildKit，它**读不到**
宿主 docker 的本地镜像库；第一步 `build-push-action` 虽以 `load: true` 把 `base-runtime:check`
载进宿主 docker，第二步 `BASE_IMAGE=base-runtime:check` 仍被当成 docker.io 上的镜像去 pull。
修法（`.github/workflows/image-build-check.yml`）：这个 job 去掉 setup-buildx/build-push-action，
两步都改用默认 builder 的 `docker build`（与宿主共用一个本地镜像库，tag 直接命中）。
工作流已跑过 YAML 解析；修后复跑结果见 3c。**这一格当时是红的，不是绿的。**

### 3c) CI 修后复跑（run 52867580341，快照 39fbf5c3e8 之后一版）

修掉 buildx 那处后，`harness-images` 两个 matrix 都真跑出数了（GH runner，`docker save |
gzip -9` 上界口径，即 registry 实际拉取字节的上界）：

| 镜像 | 实测 | 预算 | 判定 |
|---|---|---|---|
| `base-runtime` | **117.2MB**（117,167,759 B） | 200MB | OK |
| `runtime-acp-claude-code` | **203.2MB**（203,241,785 B） | 450MB | OK |
| `runtime-acp-opencode` | **368.3MB**（368,302,927 B） | 350MB | **OVER** |

对照基线：旧单体 `zhiyantai-platform:sha-4234364` registry 压缩 1,160MB / CI 报 5.58GB。
拆薄后 base + 一个 harness 的两层合计 **320.4MB**（claude-code），约基线的 **27.6%**；
再叠上「一个 worker 只拉自己那个 harness」——不用拖 dsh / 浏览器 / 别的 harness。

同时 base 构建 21s、harness 构建 14s、闸门 18s（同一 job 59s 完成）：`base.Dockerfile` 里
`mirrors.aliyun.com` 默认换成 Debian 官方源（`ARG APT_MIRROR` 可覆盖）之后，US runner 上
apt 从 12 分钟级降到 1s 级（日志：`Fetched 27.1 MB in 0s (191 MB/s)`）。

**这一次复跑暴露了两个必须在册的问题（都不是"绿了就算了"）：**

1. **opencode 超预算 18.3MB（368.3 > 350）。** 原因是 `opencode-ai@1.17.3` 把 4 个
   linux-x64 变体都装了（`opencode-linux-x64` / `-baseline` / `-musl` / `-baseline-musl`，
   `npm view dist.unpackedSize` 各 ~150MB 解压）。修法：`docker/harness-runtime.Dockerfile`
   的 opencode 分支装完 `rm -rf` 掉 baseline/musl 三个变体，只留 glibc 的
   `opencode-linux-x64` 并 `test -d` 断言它还在；预算表 `requirePaths` 加
   `opencode-linux-x64`、`forbidPaths` 加被剪掉的三个路径。修后体积见 3d（待复跑回填）。
2. **闸门失败被 `| tee` 吞了。** 这一步 `run:` 是 `node … | tee -a $GITHUB_STEP_SUMMARY`，
   GitHub 默认 shell 是 `bash -e`（无 `pipefail`），管道退出码取 `tee` 的 0 ——
   所以 opencode OVER 打印了 `! size: runtime-acp-opencode is 368.3MB > 350MB budget`
   却仍然 `success`。修法：该 step `set -euo pipefail`。**修前那次 success 不算通过。**

判据也因此收紧：`harness-images` 的 matrix 从 `[claude-code, opencode]` 扩到
`[claude-code, opencode, gemini, qwen]`，四个 harness 各自出数。

### 3d) 复跑（prune + pipefail 之后）

（由下一轮 CI 回填。）

**仍未覆盖的镜像（诚实缺口）**：`runtime-dsh`、`tool-browser`、`tool-doc-parse` 三个
构建目标还没进 CI matrix（各自是独立 Dockerfile），`platform-api` 见 1.6。所以 1.5 的
「逐镜像实测」目前只覆盖 base + 四个 ACP harness，不是全部 9 项。

### 4) 明确未完成的半格

**逐镜像实测压缩体积尚未产出**：本机没有 docker；集群节点（cheap1/3/9）拉不到
`node:25-bookworm-slim` 基线（docker.io 401、mirror.gcr.io 超时、ccr 无 library/node），
因此 A2 的体积数字只能由 CI 构建环境给出。CI job 已接线，待首次真跑后回填本节
（tasks 1.5）。在那之前本 change 不得对外称 P0「已达预算」。

---

## 附：本次验证踩到的两个自身问题（已修）

1. 回归脚本第一次跑绿、之后连跑三次必红：固定会话 id 命中了跨运行共享的全局
   transcript 索引，第二次运行走 `session/load` 而不是 `session/new`，断言随之失效。
   修法：会话 id 带随机后缀（hermetic），并把 `session/load` 也计入「harness 收到了哪个
   cwd」的证据面。
2. spec 要求 `.facet-skills.json` 写 `{name,digest}`，初版只写了名字数组。
   修法：materializer 的读取面对两种形状都兼容（清理只认名字），session-workspace 在
   物化后升级为带 digest 的记录；回归里加了对应断言。

---

## P1 附 — 2.5 技能树内容寻址缓存（只读硬链）

问题：会话级能力挂载把「同一份 ability」在 N 个会话里写了 N 份字节（10 个用户同 ability
= 10 份 SKILL.md 与辅助文件）。2.5 把技能树改成按内容寻址：`<homeRoot>/exports/<name>@<digest>/`
只落一份，其余会话是**只读硬链**（链接后置 0444）。

代码：`agent-runner/skill-cache.js`（新：`skillCacheKey` / `skillCacheEntryDir` /
`landSkillFromCache`，构建走同一个 `writeSkillTree`，先写 `.tmp` 再原子 `rename`）；
`agent-runner/compose-acp.js` 加 `skillCacheRoot` 可选参数（缺省 null = 逐会话直接写，老路径字节不变），
返回 `skillCache` 统计；`agent-runner/session-workspace.js` 默认把缓存根设为
`<homeRoot>/exports`，`.facet-ability.json` 记下 `skillCache:{builds,hits,linked,copied,entries}`。

### 1) 回归（6/6）

```
$ node scripts/test-skill-cache.mjs
ok - 缓存坐标是内容的函数：正文/frontmatter/辅助文件/名字任一变化都换 key
ok - 同 ability 两个会话：SKILL.md 与辅助文件是同一 inode，缓存只建一次
ok - 链接后的技能只读：就地改写必须失败
ok - 换内容 = 换条目：旧条目留在缓存里，新会话挂到新 inode；dispose 后重新命中缓存
ok - landSkillFromCache 直接调用：build → hit，返回结构自证
ok - orphanHomes 不把平台命名空间（sessions/、exports/）当成孤儿 agent home

6/6 checks passed
```

### 2) 两会话同 ability 的实测 inode（本机 macOS，2026-12-31）

```
a.cache builds=1 hits=0   b.cache builds=0 hits=1   entry key 前缀 ec100f8eee901813（两边相同）
SKILL.md ino a 865047063  ino b 865047063  nlink 3  mode 444
scripts/run.sh ino a 865047065  ino b 865047065
```

`nlink 3` = 缓存条目 1 + 两个会话各 1；内容变化时换 key、换 inode（旧条目保留），
dispose 会话树后缓存条目仍在，重开同会话命中缓存不再构建（`builds=0 hits=1`）。

### 2b) 同一份回归与 inode 判据在生产 pod 内（Linux / node v25.9.0 / overlayfs）

把本轮改动的 6 个文件 `kubectl cp` 进 `agent-runner-c-5fb8b659bd-shk7m:/tmp/sessprobe/app`
（上一轮就建好的 `/app` 副本，**不动在服务的 /app**），在 pod 内跑同一份脚本：

```
$ kubectl --context cheap -n fd-prod exec agent-runner-c-5fb8b659bd-shk7m -c runner -- \
    sh -c 'cd /tmp/sessprobe/app && node scripts/test-skill-cache.mjs'
6/6 checks passed   （六条与 §1 同名）

builds/hits a 1 0  b 0 1
ino 21699682 21699682 same true nlink 3 mode 444
node v25.9.0
```

即：硬链 + 0444 只读在生产的容器文件系统上成立（不是只有 macOS APFS 上成立）。

### 3) 顺带修掉的 P1 缺陷：孤儿 home 回收会误删 `sessions/` 与 `exports/`

`orphanHomes()` 把 `homeRoot` 下每个目录都当候选「孤儿 agent home」（只跳过 `ws`）。
P1 新增的 `sessions/<sid>` 与 2.5 的 `exports/` 因此会被统计成孤儿，且
`#reclaimOrphanHomes()` 在 `orphanHomeRetainDays > 0` 时会 `rmSync(<homeRoot>/sessions)`
—— 把**在服务会话**的能力树一起删掉。修法：新增 `agent-runner/home-namespaces.js`
（`PLATFORM_HOME_NAMESPACES = ["sessions","exports"]`）作为生产/消费两侧共用的清单，
`orphan-homes.js` 与 manager 的 idle-TTL 扫描（`reapExternalContexts`）跳过这些命名空间；
回归 `orphanHomes` 那一条即该修正的判据（真孤儿 `stale-agent` 仍被报出）。

### A2 附 — 闸门语义修正 + 4 harness 矩阵实测（2026-12-31）

- 问题一（pipefail 暴露）：`evaluate()` 对全部 9 项 enforced 预算要求有测量，per-harness 矩阵 job 只构得到 `base-runtime + 自己那个 harness`，于是每个 job 都因「别的镜像 missing」判红。修法：`scripts/image-size-budget.mjs` 新增 `--scope name[,name]`，只评点名的镜像（scope 外的 forbid/require 路径表也裁掉）；scope 内缺省仍判红。CI 闸门 step 传 `--scope base-runtime,runtime-acp-${{ matrix.harness }}`。`scripts/test-image-size-budget.mjs` 的「缺一个被 gate 的镜像」用例补了 scope 放行/仍红两条断言（仍 7/7 绿）。
- 问题二：qwen job 判红在 `forbid: still ships /opt/harness/node_modules/@oven`。查 npm：`@oven/bun-linux-x64@1.4.4` 是 `@qwen-code/qwen-code@0.28.7` 自己的 optionalDependency（bun 运行时），不是别人家 SDK；`opencode-ai` 并**不**依赖 @oven。修法：`docker/image-budgets.json` 把 claude-code/gemini/qwen 三条 forbid 里的 `/opt/harness/node_modules/@oven` 换成 `/opt/harness/node_modules/opencode-ai`。
- opencode prune 后实测（run 52871962700，`--from-docker` 口径 = `docker save|gzip -9` 上界）：`runtime-acp-opencode 313.7MB (313,719,293 B) ≤ 350MB OK`，require `/opt/harness/node_modules/opencode-linux-x64` 通过，三个被剪变体 forbid 通过。
- 4 harness 同批实测（run 52871962700 / 52870907963）：base 117.2MB OK｜claude-code 203.2MB OK｜gemini 170.5MB OK｜qwen 347.1MB OK（预算 420）｜opencode 313.7MB OK（预算 350）。对比旧单体 1,160MB 压缩 / pod rootfs≈4.0GiB。
- 状态说明（不粉饰）：`--scope` + `@oven` 两处修正已推 gitee/main（`1524571095`），新快照已发布，对应 run `52873317124` 截稿时仍在 GitHub 队列里（前面排着两个其他车道的快照 run），**尚未拿到该 run 的最终全绿结论**；qwen 的 forbid 误报在此前 run 已定位到具体包并改掉，待该 run 的 4 个 harness job 结果回填。

### A3 — 会话沙箱内核（2026-12-31）

**做了什么**：把设计 v2 里「会话是调度单元 / 手可丢弃 / 状态外置 / 隔离下沉 / 凭证不进沙箱 / 冷启动靠 warm pool / 配额显式拒绝」七条不变式，落成 `agent-runner/session-plane/` 五个纯函数模块 + 17 条回归 + 两份可 apply 的底座清单：

- `lease.js`：一会话一租约；`ALREADY_ACTIVE` 拦住同会话并行占两个 slot；`reschedule()` 崩溃换 slot 但不换 sessionId（attempts+1）。
- `pool.js`：按 harness 分池；一 slot 只服务一会话；池空冷建并记 `coldStarts`；`plan()` 用实测 p95 并发夹取（p95=0 只留 floor，不凭 guard 虚增）；容量到顶即拒绝。
- `sandbox-spec.js`：显式 RuntimeClass、镜像 digest 钉住、禁 hostPort/hostNetwork/hostPID、禁 SA token、只读根、drop ALL、env 无凭证；`assertSandboxSpec` 五类越界实测都能抓；`buildNetworkPolicy` 出口默认拒绝只放 DNS+3128。
- `session-log.js`：append-only + sha256 哈希链，`verify` 在 payload 被改的当条就报 `content-tampered`（brokenAt=3），`replay` 重放出 `["read","edit","bash"]`。
- `quota.js`：`concurrent-limit / cpu-seconds-exhausted / disk-limit` 各自可解释；回收护栏「有 Pending 就跳过」「`LEASE_MIN_AGE` ≥ 最坏拉取×1.5，否则给出 minRequiredSec」。

**真跑**：`node scripts/test-session-plane.mjs` → `17/17 checks passed`（含 10 用户 × 5 harness 端到端算例：10 个 slot 互不共享、warm 6 / cold 4）。`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-exec-plane-decouple --scenario A3` pass。

**当时的半格（2026-12-31 后续已补齐，见 A4）**：写下这段时 `kubectl --context cheap get runtimeclass` 只有 k3s 自带的 `crun / lunatic / nvidia / nvidia-experimental / slight / spin / wasmedge / wasmer / wasmtime`，集群没有 gvisor，egress-proxy 未部署，所以「runsc 真生效」「NetworkPolicy 真拦」当时只有内核与清单在册。**A4 段记录了四节点落地与实测结果。**`manager.js` 仍是「一个 runner pod 内多会话 + 8891+ 端口段」的老形态（5.1 未做），会话状态也仍在 pod 内（6.1 未做）。

### A2 附 — 4 harness 矩阵全绿（run `52875193444`，2026-12-31）

`--scope` 语义修正 + `forbid` 改成拉黑 `opencode-ai` 之后，CI 上 4 个 harness job **全部 success**，各自的 `docker save | gzip -9` 上界读数：

| 镜像 | 实测字节 | MB | 预算 | 结论 |
|---|---|---|---|---|
| base-runtime | 117,166,103–117,171,101（4 job 各自重建，随机偏差 <5KB） | ≈117.2 | ≤200 | OK |
| runtime-acp-claude-code | 203,240,877 | ≈203.2 | ≤450 | OK |
| runtime-acp-gemini | 170,458,726 | ≈170.5 | ≤420 | OK |
| runtime-acp-opencode | 313,723,815（prune 掉 3 个平台变体后，此前 368.3MB OVER） | ≈313.7 | ≤350 | OK |
| runtime-acp-qwen | 347,102,787 | ≈347.1 | ≤420 | OK |

旧单体为 1,160MB 压缩 / pod rootfs≈4.0GiB。7 镜像矩阵补跑后有 3 个新数字（run `52877933077`，7 个 build job 全 success）：`runtime-dsh` 434.3MB（预算 550MB）、`tool-browser` 410MB（450MB）、`tool-doc-parse` 201.7MB（250MB）。至此 8 项预算（base + 5 harness/runtime 树 + 2 sidecar）全部 OK，1.5 勾选。

### A4 — 集群侧 gVisor 沙箱真生效（2026-12-31，四节点实测）

**落地方式**：`agent-runner/session-plane/k8s/install-gvisor-node.sh`（幂等）在 `cheap` 集群四台工作节点 cheap-4 / cheap-5 / cheap-7 / cheap-8 上装 gVisor `release-20261231.0`。2026 起 gVisor 不再发单文件 `runsc`（旧 URL 404），只有整包 `gvisor.tar.bz2`（含 `runsc`、`containerd-shim-runsc-v1`、`gvisor-bin/` 下 7 个辅助二进制）；k3s 的 handler 写进 `agent-runner/etc/containerd/config.toml.tmpl`，`runtime_type = 'io.containerd.runsc.v1'`，重启 `k3s.service` 后 `crictl info` 的 handler 列表变成 `['runc', 'runsc']`。

**踩掉的两个真错**（不是环境变量问题，是配置错）：
1. 先写 `runtime_type = 'io.containerd.runtime.v2.runsc'` → containerd 去找 `containerd-shim-v2-runsc`（不存在），报 `failed to create shim task: no such file or directory`；
2. 把 `gvisor-bin/` 里的文件平铺进 `/usr/local/bin` → 报 `sidecar "gvisor_sentry" not usable: stat /usr/local/bin/gvisor-bin/gvisor_sentry: no such file or directory`；改成 `/usr/local/bin/gvisor-bin/` 子目录后沙箱才起来。

**四节点一致性验收**：`bash agent-runner/session-plane/k8s/conformance-sandbox.sh`（在每台 `facet.io/gvisor=true` 节点各起一个 `runtimeClassName: gvisor`、无 SA token、runAsNonRoot 10001、只读根文件系统、drop ALL 的 Pod，跑完自动清理，退出码 0）：

| Pod | 节点 | 内核指纹 | 直连公网 1.1.1.1:443 | 走 egress-proxy:3128 | SA token |
|---|---|---|---|---|---|
| sess-conf-cheap-4 | cheap-4 | `Linux version 4.19.0-gvisor` | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-cheap-5 | cheap-5 | 同上(gVisor) | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-cheap-7 | cheap-7 | 同上(gVisor) | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-cheap-8 | cheap-8 | 同上(gVisor) | 拦住(exit=1) | 通(exit=0) | absent |

补充：沙箱内 `dmesg` 读到的是 gVisor 合成内核日志（`Starting gVisor...`），不是宿主内核；同一条 NetworkPolicy 下连 `10.43.0.10:443` 也被拦（不只拦公网）；`egress-proxy` 必须有 Service 才能按名字解析（缺 Service 时沙箱里是 `NXDOMAIN`，按 IP 连是通的——这个坑已在 `egress-proxy.yaml` 里补上 Service 修掉）。

**仍然没做的（如实）**：其余 4 台（cheap-6 control-plane、liuliang*）未装 runsc、不带 `facet.io/gvisor` 标签，调度不会把会话送过去；`manager.js` 还没有改成「一会话一沙箱 Pod」（5.1），生产 pod 仍跑 crun、仍是多会话 + 端口段老形态；egress-proxy 是最小版（`nc` 监听，只证明链路通，还没有域名白名单与凭证注入）。

### A5 — 会话接入层真跑：按 sessionId 路由的「一会话一沙箱」（2026-12-31）

**内核 → 服务面**：`agent-runner/session-plane/supervisor.js`（`admit/route/release/recover/restore`）+ `kubectl-port.js`（建/等/取 endpoint/删/日志/查节点，唯一 IO 适配层）+ `scripts/session-admission-smoke.mjs`（真集群冒烟）+ `scripts/test-session-supervisor.mjs`（假 k8s 端口离线回归）。

**离线回归** `node scripts/test-session-supervisor.mjs` → `9/9 checks passed`：两会话两 Pod 两 endpoint、重复 admit 幂等且 apply 只发生一次、warm 命中/冷建各自记账、并发到顶 `ADMISSION_REJECTED(concurrent-limit)` 且不建 Pod、沙箱起不来进 `failed` 且 slot 不泄漏、崩溃 `recover` 换 slot 保 sessionId 且 attempts+1 并删旧 Pod、释放删 Pod 且按 target 回 warm/丢弃、按 append-only 日志重启重建路由、被篡改日志 `LOG_CORRUPT` 拒绝重建。

**真集群冒烟**（`FACET_SMOKE_IMAGE=100.64.0.17:5000/alpine@sha256:d9e8…`，`kubectl --context cheap`）→ `PASSED`：

```
admit A: slot claude-code-slot-1  pod sess-smoke-a-…  endpoint http://10.42.2.119:8891  coldStart=false
admit B: slot claude-code-slot-2  pod sess-smoke-b-…  endpoint http://10.42.5.226:8891  coldStart=true
sess-smoke-a-… @ cheap-8 → Linux version 4.19.0-gvisor #1 SMP ...
sess-smoke-b-… @ cheap-7 → Linux version 4.19.0-gvisor #1 SMP ...
release: {"relA":{"ok":true,"kept":"warm"},"relB":{"ok":true,"kept":"dropped"}}
```

即：两个用户各自拿到独立沙箱、独立 endpoint、跑在 gVisor 上；按 sessionId 路由一致；释放后 Pod 删除、路由失效、池按 target 保留/丢弃无泄漏。

**冒烟过程中暴露并修掉的三个真 bug**（都不是「环境问题」）：
1. `kubectl apply -f -` 用 `execFile` 传 stdin 永远不关闭 → 冒烟卡死 8 分钟；改成落临时文件再 `apply -f <file>`。
2. `buildSandboxPodSpec` 的 init/sidecar 声明了 `runAsNonRoot` 却没写 `runAsUser` → 集群侧 `CreateContainerConfigError: container has runAsNonRoot and image will run as root`，Pod 永远 Pending；已补 `runAsUser: 10001` 并给 `assertSandboxSpec` 加 `RNO_ROOT_USER` 断言（回归 18/18）。
3. `release()` 先走 release 事件再读 `lease.slotId`（已被置空）→ `kept=unknown`、slot 漏账；改成先取 slotId。

**仍然没做的（如实）**：`manager.js` 还没切到「一会话一沙箱 Pod + supervisor 路由」（仍是单 Pod 多会话 + 8891+ 端口段，5.3 未做）；会话事件日志仍在内存（`logSink` 已留直连 PG 的口子，6.1 未做）；warm slot 目前只是池账（真 warm 需要预建 Pod 池，5.4）。

### A6 — warm 池从「池账」升级为「预建真沙箱」+ 沙箱内单会话 runner（2026-12-31）

A5 结束时 warm 槽位只是池账里的逻辑槽，第一个会话仍要真建 Pod。本轮把它变成「已经跑着、等绑定的沙箱」：

**沙箱内的进程** `agent-runner/session-plane/session-runner.js`（只依赖 node 标准库，可直接跑在 base-runtime / node 镜像，不把 ACP SDK 拖进底座）：

| 接口 | 语义 |
| --- | --- |
| `GET /healthz` | `{bound, sessionId, harness, pid}` —— 沙箱自己作证绑没绑、绑的是谁 |
| `POST /bind {sessionId,userId,harness,abilityDigest}` | warm 沙箱认领；同会话幂等、异会话 `409 ALREADY_BOUND`、harness 不符 `409 HARNESS_MISMATCH` |
| `POST /unbind {sessionId}` | 释放退回 warm；会话不匹配 409 |
| `POST /turn {input}` | 未绑 `409 NOT_BOUND`；没接 harness 时 `501 NO_HARNESS`（不伪造成功） |

warm 沙箱出生时 `FACET_SESSION_ID` 为空、无 `facet.io/session`/`facet.io/user` 标签（`assertSandboxSpec` 会拒被预先挂上会话标签的 warm 沙箱 `WARM_HAS_SESSION`）；池里沙箱名 `warm-<harness>-…`、带 `facet.io/warm=true`。

**调度层接线**（`supervisor.js`）：`fillWarm({harness,count})` 预建并等 Ready；`admit` 先 `claimWarm` —— 必须先由沙箱 `/bind` 回 200 才算命中（命中后补 `facet.io/session` 标签、摘 `facet.io/warm`），**认领失败（死/被别人绑走/harness 不符）就删掉它再试下一个，全部不行回落冷建，绝不把没绑上的沙箱当命中**；`release` 在池按 target 仍要 warm 槽位时 `POST /unbind` + 改回 warm 标签退回池里（不删 Pod），否则删 Pod。`kubectl-port.js` 加了 `postJson/getJson/bind/unbind/label`，并支持 `httpVia`：沙箱的 NetworkPolicy 只放 `facet.io/role=gateway` 的 Pod 进 8891，所以真集群探针不直连 Pod IP，而是 `kubectl exec` 进一个临时 gateway 标签 Pod 里发请求（顺带验了这条策略的两面）。

**离线回归**：
- `node scripts/test-session-runner.mjs` → `8/8 checks passed`（warm 出生未绑 + `/turn` 409、`/bind` 幂等与异会话 409 不改原绑定、harness 不符拒绝、`/unbind` 会话不匹配拒 + 轮转绑下一个会话、无 harness 501 接 turnImpl 后 200 且轮次计数、冷建出生即绑、真进程入口、**ConfigMap 符号链接入口**）。
- `node scripts/test-session-supervisor.mjs` → `11/11 checks passed`（原 9 条 + warm 认领/退回/复用同一 Pod + 坏 warm 沙箱被删并回落冷建）。其中 warm 两例的假 k8s 给每个 Pod 拉的是**真 session-runner（本机端口）**，`/bind`、`/unbind` 走真 HTTP，断言的是沙箱自己的回答而不是池账自说自话。
- `node scripts/test-session-plane.mjs` → `19/19 checks passed`（新增 warm spec 用例：env 会话身份为空、无 session/user 标签、`WARM_HAS_SESSION` 被抓）。

**真集群冒烟** `FACET_SMOKE_NODE_IMAGE=100.64.0.17:5000/library/node@sha256:81db02c4… node scripts/session-warm-pool-smoke.mjs` → `PASSED`：

```
warm 沙箱: warm-claude-code-claude-code-myaystda-0 @ http://10.42.8.188:8891
✅ warm 沙箱已就绪且未绑定任何会话（/healthz bound=false）
admit A: {"slotId":"claude-code-slot-1","pod":{"name":"warm-…-myaystda-0","coldStart":false,"warmHit":true}}
✅ 会话 A 命中预建的 warm 沙箱（不是新冷建）
✅ 沙箱自己作证绑到了 A（/healthz sessionId=warm-a-1798685320247）
✅ Pod 标签已改为会话 A（facet.io/session=warm-a-1798685320247）
  warm-…-myaystda-0 runtimeClassName=gvisor kernel=Linux version 4.19.0-gvisor #1 SMP ...
✅ warm 沙箱同样跑在 gVisor 上
admit B: {"pod":{"name":"sess-warm-b-1798685320247","coldStart":true,"warmHit":false}}
✅ 会话 B 冷建了自己的沙箱
✅ 冷建沙箱出生就绑到了真会话 id（/healthz sessionId=warm-b-1798685320247）
release A: {"ok":true,"kept":"warm-pod"}
✅ A 释放后沙箱退回 warm 池（不删 Pod）；✅ A 的路由立刻失效
✅ 退回 warm 的沙箱真解绑了（/healthz bound=false）
admit C: {"pod":{"name":"warm-…-myaystda-0","coldStart":false,"warmHit":true}}
✅ 会话 C 命中同一个 warm 沙箱（零冷启复用）
✅ 同一个沙箱改绑到 C（/healthz sessionId=warm-c-1798685320247）
PASSED
```

即：warm 池里是**真跑在 gVisor 上的沙箱**；认领是沙箱自己 `/bind` 认的；释放是解绑退回池；下一个会话命中同一个 Pod 零冷启。冒烟全过程经临时 gateway 标签 Pod 发 HTTP（运维机直连 8891 被 NetworkPolicy 拦）。

**本轮冒烟暴露并修掉的一个真 bug**：`session-runner.js` 的入口判定原来写 import.meta.url === "file://" + process.argv[1]。ConfigMap 卷挂进来的文件是符号链接（`session-runner.js → ..data/session-runner.js`），`import.meta.url` 是解析后的真路径，两边不相等 → 进程**静默 exit 0**，Pod 直接 `Succeeded`（首跑就是 `warm 沙箱未就绪（Succeeded）`）。改成两边 `realpathSync` 再比，并加了「符号链接入口」回归用例。

**仍然没做的（如实）**：5.3 `manager.js` 还没切到「一会话一沙箱 Pod + supervisor 路由」（生产仍是单 Pod 多会话 + 8891+ 端口段；本轮交付的 `session-runner` 是 L1 沙箱内进程，`/turn` 尚未接真 ACP harness，接上之前返回 501）；`recover()` 重调度仍走冷建（未先试 warm 池）；warm 池补货仍是调用方显式 `fillWarm`，没有后台按 target 自动补；6.1 事件日志进 PG、7.2 image-gc、1.6 platform-api 体积仍未做。

## A7 — 沙箱内真跑一轮（执行体 + 轮次通道 + manager 接线）

第三段：把「一会话一沙箱」从「沙箱能起来、能绑会话」推进到**「沙箱里真跑完一轮、而且这一轮是 manager 按 sessionId 交过来的」**。

**新增件**

- `agent-runner/session-plane/exec-harness.js`：沙箱内最小执行体。`stdin` 收 prompt → `stdout` 出答案 → 退出码表达成败；`usage` 未知即 `null`（不伪造成 0）；失败面 `SPAWN_FAILED` / `HARNESS_EMPTY` / `HARNESS_FAILED`（带 stderr 尾巴）/ `HARNESS_TIMEOUT` / `TURN_ABORTED`。只依赖 node 标准库，命令来自部署 env（`FACET_SESSION_TURN_CMD`，JSON argv），**永远不从请求体取**。
- `session-runner` 加真轮次：配了 `FACET_SESSION_TURN_CMD` 才 `execReady=true`，否则 `/turn` 仍 `501 NO_HARNESS`；新增 `POST /cancel`；单轮纪律（并发第二轮 `409 TURN_IN_PROGRESS`）；`/healthz` 报 `execReady/turning/turns`。
- `agent-runner/session-plane/serving-bridge.js`：轮次通道。`ensure` 只认沙箱自己的 `/healthz`（`bound=true` 且 sessionId 相符）复用；`409 NOT_BOUND` → 重建一次再跑；`501` → `-32003` 硬失败（**绝不落回本地 child 伪装成功**）；同会话串行、不同会话并行；`releaseAll` 退出交回；错误码 `PLANE_CODES`（`-32014` 沙箱起不来 / `-32003` 这轮失败）。
- `manager.js`：`#sessionPlaneUnit` 接缝插在 `#runTurn` 的「拿执行体」这一步 —— 命中 `config.sessionPlane`（`AGENT_RUNNER_SESSION_PLANE=1` + harness 名单 + digest 镜像）就交给沙箱、不 spawn 本地 child；composition / 凭证 / 披露闸 / 计量 / fleet 事件仍在本进程发生，语义不变；健康面标 `plane: session-sandbox`；`stopAll` 走 `releaseAll`。
- `config.js` / `index.js`：`AGENT_RUNNER_SESSION_PLANE*` 一组部署开关（开关 + 名单 + digest 镜像 + namespace/context/gateway Pod + runtimeClass + runner ConfigMap + turn argv + warm 目标），warm 池 60s 自动补货；三样缺一即整块不生效（rollback = 清 env，不换镜像、不改代码）。
- `sandbox-spec.js` / `supervisor.js`：`turnCmd` / `turnEnv` 透传到 Pod env（凭证仍不进沙箱）。

**离线回归（真进程、真 HTTP，不是打桩）**

```
node scripts/test-session-runner.mjs          → 14/14 checks passed
node scripts/test-session-serving-bridge.mjs  → 8/8 checks passed
node scripts/test-session-supervisor.mjs      → 11/11 checks passed
node scripts/test-session-plane.mjs           → 19/19 checks passed
```

`test-session-serving-bridge.mjs` 的沙箱是**真** `session-runner` 实例 + **真** `exec-harness` 子进程：一轮真的跑完并回文本；同会话只 admit 一次；沙箱 `/healthz` 不作证就重新 admit；`501` → `-32003`；同会话两轮串行（实测 ≥5.5s）；`/cancel` 以 `cancelled` 收尾；`releaseAll` 交回；manager 级命中名单时本地 `spawn` 次数 **0**。

**真集群冒烟**（`FACET_SMOKE_NODE_IMAGE=100.64.0.17:5000/library/node@sha256:81db02c4… node scripts/session-warm-pool-smoke.mjs`）→ `PASSED`：

```
warm 沙箱: warm-claude-code-claude-code-myazlfdz-0 @ http://10.42.8.209:8891
✅ warm 沙箱已就绪且未绑定任何会话（/healthz bound=false）
✅ 沙箱里有执行体（/healthz execReady=true, exec=node -e process.stdin.pipe(process.stdout)）
✅ 会话 A 命中预建的 warm 沙箱（不是新冷建）；✅ Pod 标签已改为会话 A
✅ A 在自己的沙箱里真跑完一轮（status=200 text="沙箱内真跑一轮" usage=null）
✅ 轮次计数落回沙箱（/healthz turns=1）
  warm-…-myazlfdz-0 runtimeClassName=gvisor kernel=Linux version 4.19.0-gvisor ...
✅ 会话 B 冷建了自己的沙箱；✅ 冷建沙箱出生就绑到真会话 id
release A: {"ok":true,"kept":"warm-pod"}；✅ 退回 warm 的沙箱真解绑了（/healthz bound=false）
✅ 会话 C 命中同一个 warm 沙箱（零冷启复用）
✅ warm 复用后同一个 Pod 仍能真跑一轮（status=200）
PASSED
```

即：**轮次是在 gVisor 沙箱里的真进程跑完的**（不是本机、不是打桩），输出就是答案、`usage=null` 未被伪造；释放退回 warm 后被复用的同一个 Pod 仍能再跑一轮。冒烟结束 Pod / ConfigMap / 临时 gateway 全部清掉。

**本轮发现并修掉的真问题**：`session-runner.js` 现在静态 `import ./exec-harness.js`，ConfigMap 卷里**必须同时挂两个文件**；只挂 `session-runner.js` 会 `ERR_MODULE_NOT_FOUND`（本地回归实测，原来那条「符号链接入口」用例先红后绿证明了这条依赖）。冒烟脚本与回归都已改成挂两个文件。

**仍然没做的（如实）**

- 沙箱里的"真 harness 一轮"用的是**命令式执行体**（`node -e` echo 证明链路）。接真模型（`claude -p` / `codex exec`）还差**凭证不出沙箱**这一步：必须先把 egress-proxy 做成正式版（域名白名单 + 出口注入 `ANTHROPIC_BASE_URL`/key），否则只能在 Pod env 里放 key —— 那违反不变式 2（凭证不进沙箱），所以不做。
- manager 接线默认关闭（`AGENT_RUNNER_SESSION_PLANE` 未开），生产 `agent-runner-serving` 仍走「单 Pod 多会话 + 8891+ 端口段」老路径；打开前要先做 6.1 事件日志落 PG（会话面现在只把状态留在内存 + append-only 日志对象里）。
- 6.1 事件日志进 PG、6.2 产物对象存储 / COW / turn 边界 suspend、7.2 image-gc 接 `shouldReclaimImage`、1.6 platform-api ≤350MB 仍未做；`recover()` 重调度仍直接冷建（未先试 warm）；其余 4 台节点未装 runsc；公开快照未重做。

## A8 — 模型出口网关：真凭证只在平台侧，沙箱里只有占位 key

A7 留的口子：沙箱内的"真 harness 一轮"用的是命令式执行体，因为接真模型会撞上**凭证不进沙箱**。
这段把「带凭证的出口」做成平台侧独立组件 —— 不是塞进沙箱当 sidecar。

**为什么不是 sidecar**：会话沙箱的 NetworkPolicy 只放 DNS + `egress-proxy:3128`，任何在沙箱 Pod 里跑的进程（哪怕另一个 uid 的容器）都出不了网 —— 这是刻意的。所以凭证注入必须发生在**沙箱之外的平台 Pod**里。

**新增件**

- `agent-runner/session-plane/egress-sidecar.js`：前缀路由 + 凭证注入 + SSE 透传。硬规则：未知前缀 404、方法不在名单 405、体超限 413、上游超时 504、上游错误 502；路由表任何一条不合格（前缀不合法/重复、upstream 非 http(s)、`${env:NAME}` 缺失）**整体拒绝**起服；注入值支持字符串中间插值（`"Bearer ${env:MODEL_API_KEY}"`）；客户端的 `authorization`/`x-api-key`/`cookie` 一律摘掉并计数；`/healthz` 与日志**只报头名与计数，不报值**。
- `agent-runner/session-plane/k8s/model-egress-gateway.yaml`：平台侧 Deployment + Service。源码走 ConfigMap `model-egress-src`；真 key 只经 `secretKeyRef` 进网关容器 env（不进沙箱、不写进任何 Pod spec 明文）；只读根、runAsUser 10000、drop ALL。
- `k8s/networkpolicy-session-sandbox.yaml`：出口加一条「只到 `app=model-egress:8899`」；顺手把线上已有、文件里漏写的 fleet-observer ingress 补回对齐。`sandbox-spec.js` 的 `buildNetworkPolicy` 同步（egress 3 条）。
- `config.sessionPlane.turnEnv`（`AGENT_RUNNER_SESSION_PLANE_TURN_ENV` JSON）+ `index.js` 透传：把执行体的 base URL 指到网关，env 里只带占位 key。
- `scripts/test-egress-sidecar.mjs`：离线回归（真 HTTP/HTTPS、真 SSE、真超时）。
- `scripts/model-egress-gateway-smoke.mjs`：真集群冒烟（gVisor 沙箱 → 网关 → 集群内 echo 上游）。

**离线回归**

```
node scripts/test-egress-sidecar.mjs                  → 28/28 checks passed
REAL_UPSTREAM=1 node scripts/test-egress-sidecar.mjs  → 30/30 checks passed（含真公网 TLS 上游 api.github.com/zen 往返）
node scripts/test-session-plane.mjs                   → 19/19 checks passed（netpol 断言改为 3 条出站且第三条只指向 model-egress）
```

**真集群冒烟**（`FACET_SMOKE_NODE_IMAGE=<node digest> node scripts/model-egress-gateway-smoke.mjs`）→ `11/11 checks passed`：

```
✅ 沙箱进程 env 里没有 MODEL_API_KEY
✅ 沙箱经网关打到上游（status=200）
✅ 上游收到的是网关注入的真凭证（不是占位 key）
✅ 前缀 /llm 被剥掉（上游路径 /v1/echo）
✅ 请求体原样到达上游
✅ 未知前缀 404 ROUTE_NOT_FOUND
✅ 沙箱直连上游被拦（TypeError: fetch failed）
✅ /healthz 不含真凭证；/healthz 只报注入头名
```

沙箱是真的 `runtimeClassName: gvisor` + `facet.io/plane=session-sandbox` 标（netpol 生效），网关与 echo 上游在集群内、网关的「真 key」是本次运行随机生成只写进 Secret 的值。

**本轮抓到并修掉的两个真问题**

1. **`${env:NAME}` 整串匹配**：`envValue` 早先只匹配「整串就是 `${env:X}`」，于是网关路由里的 `"Bearer ${env:MODEL_API_KEY}"` 被当字面量原样发给上游 —— 集群冒烟第一条断言直接红（上游收到 `Bearer ${env:MODEL_API_KEY}`）。改成整串内替换后加了一条离线用例（2b）盯它。
2. **k3s netpol 重算时机**：新建的网关 Pod 没被 kube-router 编进 egress 白名单前，`8899` 一律 `ECONNREFUSED`（连 podIP 也一样），重新 apply 一次 netpol 后立刻 200。冒烟脚本里加了一次幂等重放（并写了注释）。这也说明生产 apply 顺序应是「先网关 Deployment，再（重）apply netpol」。

**仍然没做的（如实）**

- **真模型 key**：本机没有有效模型凭证（`~/.dsh/.credentials.yaml` 的 `LLM_PROVIDER_KEY_FINDDATA` 是占位符，30 字符，打 openrouter `/models` 200 是公开接口的假象、打 `/chat/completions` 直接 401；`LLM_API_KEY` 打 deepseek 也是 401）。所以 `model-egress-gateway.yaml` 里的 prod 对象**没 apply**（Secret `model-egress-creds` 还空着），冒烟用集群内 echo 上游 + 随机 key 证明的是链路而不是模型。
- ~~网关**没有按会话鉴权**~~ → 已在 A9 补齐（调度层签发、网关验签的 per-session grant）。
- 网关没有限流/配额计数。
- `claude -p` 这类真 harness 在沙箱里的 `turnCmd` 还没配（等真 key 到位后：Secret → apply 网关 → 配 `AGENT_RUNNER_SESSION_PLANE_TURN_CMD`/`_TURN_ENV`）。
- 6.1 事件日志落 PG、6.2 产物对象存储/COW/suspend、7.2 image-gc 接 `shouldReclaimImage`、1.6 platform-api ≤350MB、recover 先试 warm、其余 4 台节点 runsc、公开快照重做 —— 同 A7。

## A9 — 按会话授信（grant）：网关只认「本调度层签发的会话」，占位 key 不再是通行证

A8 留的最大口子：任何人带任意占位 key 都能用网关（真 key 虽不在沙箱，但网关是一台不要门票的代理）。
这段把「门票」做成**调度层签发、网关无状态验签**的轻量凭证（HMAC-SHA256 能力令牌，不是模型凭证）。

**设计与为什么这么定**

- **签发在调度层**（`supervisor.admit`）：配了 `AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_KEY` 才签；键是 `facetg1.<b64url{sid,exp}>.<hmac>`，绑定 sessionId + TTL（默认 24h）。
  冷建：写进沙箱 env `FACET_SESSION_GRANT`（`buildSandboxPodSpec({ sessionGrant })`）；warm：随 `/bind` body 的 `grant` 下发；`/unbind` 清空（**不串会话**）。
- **持有在沙箱 runner**：`session-runner` 只存本会话的 grant；`/healthz` 只报 `granted: bool`（不回显值）；`/turn` 通过 `envContext` 交给执行体。
- **替代占位 key 的位置问题**：真 harness 的 SDK 会把「它以为的 API key」塞进 `authorization`/`x-api-key`。那是模型凭证的位置，不是授信位置。
  所以授信单独走 `x-facet-grant` 头（`turnEnv` 写 `"x-facet-grant": "${grant}"`）；同时兼容直接把 `facetg1.` 串塞进 authorization/x-api-key 的客户端。占位 key 不算授信 → `401 GRANT_REQUIRED`。
- **exec-harness 占位替换**：`env` 里值恰为 `${grant}`（或将来别的上下文键）的变量由本轮 `envContext` 填；缺上下文 → `ENV_CONTEXT_MISSING` 硬失败，绝不把字面量 `${grant}` 当凭证发出去。
- **验签在网关**（`egress-sidecar.js`）：`route.requireGrant` 为真时必须有有效 grant：无 → `401 GRANT_REQUIRED`；坏签/过期/格式错 → `401 GRANT_INVALID` + `reason`（BAD_SIG/EXPIRED/MALFORMED）。
  `x-facet-grant` 列入 `CREDENTIAL_HEADERS`，绝不透传上游；日志只记 `grant_sid`，stats 只记 `grantUses/grantDenied` 与每会话次数（≤500 条），不落 token；
  路由要求授信而网关没配 `grantKey` → 拒绝起服（`BAD_ROUTE`），不装样子；`/healthz` 报每条路由 `requireGrant`。
- **签名 key 不出平台**：只在网关 env（`EGRESS_SIDECAR_GRANT_KEY`，secretKeyRef `grant_key`）与调度层 env（`AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_KEY`）两处；沙箱里只有自己的 grant。

**离线回归**

```
node scripts/test-egress-sidecar.mjs     → 44/44（新增：400-line 授信段 12 条 —— 无头/坏格式/伪造/过期/有效/头不透传/兼容 Bearer/stats 不含原文/healthz 报 requireGrant 且不泄漏/没配 key 拒绝起服/逐路由策略）
node scripts/test-session-runner.mjs     → 16/16（新增：bind 带 grant → healthz 只报 granted、turn 上下文拿得到、unbind 清空且下一会话不继承；env 占位 ${grant} 替换成功、缺授信 ENV_CONTEXT_MISSING）
node scripts/test-session-supervisor.mjs → 12/12（新增：冷建 spec 的 FACET_SESSION_GRANT 能验签且 sid=本会话；warm /bind payload 带 grant；未配 key 时不放 grant）
node scripts/test-session-plane.mjs      → 19/19；test-session-serving-bridge 8/8；test-agent-runner 77/77；A5/A6 判据 pass
```

**真集群冒烟**（`FACET_SMOKE_NODE_IMAGE=<node digest> node scripts/model-egress-gateway-smoke.mjs`）→ `16/16 checks passed`（gVisor 沙箱、随机真 key 只进 Secret）：

```
✅ 沙箱进程 env 里没有 MODEL_API_KEY
✅ 沙箱进程 env 里没有签名 key（授信是签发出来的，签名 key 不出平台）
✅ 没授信 401 GRANT_REQUIRED（status=401）
✅ 沙箱经网关打到上游（status=200）
✅ 上游收到的是网关注入的真凭证（不是占位 key）
✅ 伪造授信 401 GRANT_INVALID（status=401）
✅ /healthz 报出路由要求会话授信；/healthz 不含签名 key 也不含授信原文
（其余同 A8：前缀剥离、请求体原样、未知前缀 404、沙箱直连上游被 netpol 拦、/healthz 不含真凭证）
```

**仍然没做的（如实）**

- 真模型 key（同上：本机无有效模型凭证）→ prod `model-egress` 对象未 apply；签名 key 的生成/轮换流程只写在 README 的命令里，无人值守轮换未做。
- 网关没有限流/配额计数（每会话 grantUses 计数已有，但未设上限拒绝）。
- `claude -p` 这类真 harness 的 `turnCmd`/`turnEnv` 未配（等真 key）。
- 6.1 PG 事件日志、6.2 产物对象存储/COW、7.2 image-gc、1.6 platform-api、recover 先试 warm、其余 4 台 runsc、公开快照 —— 未做。

## A10 — 6.1 / 6.2 / 7.2 / 1.6：会话日志落 PG + wake 重放、turn 边界 suspend（对象存储 + COW）、image-gc 接 shouldReclaimImage、platform-api runner bundle

这一段把 A7–A9 留的四个口子按「先判据后实现」逐个落地；能离线真跑的都给真跑证据，不能在本机做的（镜像压缩体积实测）如实标缺口，不冒充达标。

**6.1 会话事件日志落 PG append-only + wake(sessionId) 重放**

- 新件 `agent-runner/session-plane/session-log-pg.js`：`sessionLogDdl()` 建 append-only 表 + 链守卫触发器（跳号 `CHAIN_GAP` / `prev_hash` 不衔接 `CHAIN_MISMATCH` / 重复 seq `SEQ_CONFLICT` / 坏 hash `ENTRY_HASH_MISMATCH`）+ 拒 UPDATE/DELETE/TRUNCATE 的触发器（靠数据库拦，不靠调用方自觉）；`createPgSessionLogStore()` 的 `sink` 带按 seq 的失败重试队列（第 N 条写失败留在 `pending`，下一条 sink 先补 N 再写 N+1，不留洞）；`load(sessionId)` 读回整条链验链后交 `replay`，无日志 `SESSION_NOT_FOUND`，篡改 `LOG_CORRUPT`（带 `brokenAt/reason`）。
- `session-log.js` 新增导出 `canonicalJson(value)`（对象键排序、数组保序、跳过 undefined），`entryHash` 改用 `canonicalJson(payload ?? null)`：PG `jsonb` 会重排对象键，原来 `JSON.stringify(payload)` 验链会把正常落库的条目误判成 content-tampered（这是首跑 4/8 的直接根因）。
- `supervisor.js`：`logSink` 每条事件落库（含 userId），异步失败计 `snapshot.logSinkErrors`；`loadLog` 接 `wake(sessionId)`（`admit`/`ensure` 遇到不在内存的会话走日志重放恢复：重新 claim slot、新 Pod 带 `-a2` 尝试序号、删旧 Pod、链继续；重复 wake 复用活会话；终态会话重放后 `woken:false/released:true` 不建 Pod 不复活；篡改日志拒绝重建）。`agent-runner/config.js` 加 `AGENT_RUNNER_SESSION_PLANE_LOG_PG_URL/_SCHEMA/_TABLE`，`index.js` 配了 URL 才建 `pg.Pool` + `ensureSchema()` 并把 `logSink/loadLog` 注入 supervisor（不配 = 旧行为，回滚就是清 env）。
- 回归 `scripts/test-session-log-pg.mjs` → **8/8 checks passed**（本机真实 PostgreSQL 17.11 `agent_runner_test`，隔离 schema 跑完 DROP）：DDL 触发器真实存在；sink 写入与内存内核逐条一致；UPDATE/DELETE/TRUNCATE 被数据库拒；四类链守卫；wake 重放出 turns/toolCalls/messages/lastSeq；改 payload 后 wake 报 `LOG_CORRUPT`；sink 失败补洞；supervisor 真接线（admit/release 每条进 PG，新 supervisor 只给 `loadLog` 也 wake 恢复并续链）。`test-session-supervisor.mjs` 同步加到 **16/16**（含 sink 失败计数、wake 新 Pod `-a2`、终态不复活）。

**6.2 产物入对象存储 + workspace COW + turn 边界 suspend**

- 新件 `object-store.js`：`createFsObjectStore`（内容寻址 sha256、同内容去重 `deduped:true`、缺对象 `OBJECT_NOT_FOUND`）与 `createS3ObjectStore`（复用 `lib/s3.js` 手写 SigV4，不引 AWS SDK；PUT→GET 往返，404 映射 `OBJECT_NOT_FOUND`）。
- 新件 `workspace-cow.js`：`workspace-snapshot/1` manifest（文件 relpath→digest/size/mode，自身 digest 自校验）；`snapshotWorkspaceFiles/Dir` 同内容只落一份 blob；`writeWorkspaceFilesToDir/materializeWorkspacePayload` 还原前验 manifest 与每个 blob（`OBJECT_CORRUPT`/`MANIFEST_CORRUPT`/`UNSAFE_PATH` 拒绝 `../` 逃逸）；`createWorkspaceCow` 卷层 COW：base 只读 0444、写只进 upper、commit 复用未改 blob，旧 manifest/blob 不变。
- `session-runner.js` 加 `/workspace/export` 与 `/workspace/restore` 真 HTTP（未绑定 409，`../` 400 `BAD_PATH`，正常导出带文件、还原写嵌套目录）。`turn-suspend.js`：`suspendAfterTurn` 从沙箱导出 → 对象存储快照（COW manifest）→ `supervisor.park`/删 Pod/还 slot/路由失效；`restoreBeforeTurn` 在下一轮新沙箱（wake 重建，Pod `-a2`）绑定后按 manifest 还原（二进制/文本都验）。`serving-bridge.js` 接 `beforeTurn/afterTurn` 钩子；`index.js` 加 `AGENT_RUNNER_SESSION_PLANE_SUSPEND_ON_TURN_END`（默认关，显式开）、`WORKSPACE_STORE_DIR`、`S3_*` 配置：未配 S3 用本地目录对象存储，配了走 S3。
- 回归 `scripts/test-session-suspend.mjs` → **7/7 checks passed**（含：本地假 S3 HTTP 服务核对 SigV4 `Authorization` 头与 path-style PUT/GET；真沙箱导出→对象存储→park/删 Pod/还 slot→再 admit 走 wake 新 Pod→restore；serving-bridge 三轮 `prev=hello|saved=world` 证明换沙箱后还原生效，`stats.suspends=3`、日志 `session.suspended`×3、重建 `session.woken` ≥2）。

**7.2 image-gc 接 `shouldReclaimImage`（Pending 感知 + 租约最小年龄）**

- 新件 `agent-runner/session-plane/image-gc-guard.js`：`decideImageGc(...)` 调 7.1 的 `shouldReclaimImage` 判全局（skip 原因 `pending-unknown`/`pinned-unknown`/`candidates-unknown`/`pending-pod`/`lease-too-short`（带 `minRequiredSec`）/`all-in-use`/`nothing-to-reclaim`/`ok`），reclaimable = candidates − inUse（钉住镜像不删）；`extractImagesFromK8sJson` 递归收 image 字段（含 initContainers/Job 模板），`parseCrictlImages` 优先 repoDigests 否则 repoTags、跳过 `<none>`。
- 新件 `scripts/image-gc-guard.mjs` CLI（stdout JSON，退出码 0 可删 / 3 跳过 / 2 用法错；`--reclaimable-out` 落清单）；新件 `agent-runner/session-plane/k8s/image-gc.sh`（锁目录 + trap 清理；kubectl 查 Pending 失败 → `--pending-unknown`，workloads 取图失败 → `--unknown-pinned`，crictl images 失败 → `--unknown-candidates`；guard exit 3 记日志不 rmi；exit 0 才按清单 `crictl rmi`，rmi 失败计 kept，`DRY_RUN` 不调 rmi）。
- 回归 `scripts/test-image-gc-guard.mjs` → **5/5 checks passed**（纯函数决策矩阵；解析；CLI 退出码/清单；stub kubectl/crictl 真跑 bash：正常路径只删非钉住且 in-use 文件中的镜像也被钉住、Pending/lease-too-short/pending-unknown/candidates-unknown 全跳过且 0 次 rmi、DRY_RUN 0 次 rmi）。
- **跨仓缺口（如实）**：老脚本 `fd-infra-deploy/tools/containerd-gc.sh` 在独立仓 `~/finddata/fd-infra-deploy-wanxing-bump-wt`，本仓无法改；本仓提供的是 session-plane 感知的新脚本，节点上的 cron 切换需在 fd-infra-deploy 仓单独提交并出片。

**1.6 P0.5 platform-api runner bundle 独立锁（≤350MB 目标）**

- 新件 `scripts/build-runner-bundle.mjs`：从 `agent-runner/index.js` 出发扫静态 import 闭包（剥注释后整文匹配多行 `import/export ... from`、副作用 import、字面量动态 import/require；注释剥离只认行首/空白后的 `/* */` 与 `//`，避免把正则字面量 `/\/*$/` 误当注释起点），把闭包裸包映射到根 `package-lock.json` 已安装版本，裁剪出独立 lock；`--check` 校验 package.json 依赖 == 闭包裸包、锁结构（lockfileVersion 3、全部 resolved+integrity、无 dev、无服务端重依赖、顶层可解析、与根 lock 版本/integrity 一致）。
- 新件 `agent-runner/package.json` + `agent-runner/package-lock.json`：包名 `facet-agent-runner`，**10 个直接依赖**（`@deepseek-ai/dsh-sdk-client@0.2.2-rc.5`、`@finddatatechnology/fd-knowledge@0.1.8`、`@finddatatechnology/yongyi-client@0.1.10`、`@modelcontextprotocol/sdk@1.32.2`、`acpx@0.23.0`、`better-sqlite3@13.2.0`、`dotenv@17.4.2`、`express@4.22.3`、`js-yaml@4.3.2`、`pg@8.23.1`），锁内 **868 个包**（根锁 1561 的子集），闭包 **166 个文件**；`node scripts/build-runner-bundle.mjs --check` → `runner bundle OK：10 个直接依赖 · 868 个锁内包 · 闭包 166 文件`。
- 新件 `docker/platform-api.Dockerfile`：只 `COPY agent-runner/package.json/lock` 到 `/app` 后 `npm ci --omit=dev --ignore-scripts`（只装 868 包，不再装根锁 1562 包里的 electron/playwright/react/typescript 与全部 harness SDK）；按闭包顶层目录 `COPY`（`agent-runner/ claude/ lib/ packages/ server/ services/ scripts/lib/ *.js`）；`USER node`、`CMD ["node","agent-runner/index.js"]`、监听 8790。
- 改 `docker/image-budgets.json`：`platform-api` 的 note 更新为「runner bundle 已落地，体积实测待 CI 出片」，`forbidPaths` 加 `/opt/dsh`、`/opt/harness*`、`/opt/browser-mcp`、`/app/node_modules/{electron,playwright,typescript,react}` 等，`requirePaths` 加 `/app/agent-runner/index.js`、`express`、`pg`、`@deepseek-ai/dsh-sdk-client`；**`enforced` 保持 `false`**（本机无 docker/podman，≤350MB 未实测，不 gate、不冒充达标）。
- 回归 `scripts/test-runner-bundle.mjs` → **4/4 checks passed**（闭包/依赖精确匹配根 lock；独立锁结构 868 包；`--check` 零发现 + 5 类篡改（删包/加无关包/标 dev/改版本/漏声明）全报红；Dockerfile 指令无 harness/playwright 安装且 COPY 覆盖闭包全部顶层目录、预算接线与生成函数幂等）。

**仍然没做的（如实）**

- 1.6 的镜像压缩体积 **≤350MB 未实测**：本机没有 docker/podman/nerdctl，`docker/platform-api.Dockerfile` 未在 CI 出片过；`image-budgets.json` 的 `platform-api` 仍是 `enforced:false`，实测回填后才有资格改 `true`。
- 6.1 的 PG 路径只在 `AGENT_RUNNER_SESSION_PLANE_LOG_PG_URL` 配置后启用；生产未配该 env 前日志仍只在进程内，`session-log-pg.js` 的隔离 schema 回归不等于生产已接库。
- 6.2 的 turn 边界 suspend 默认关闭（`AGENT_RUNNER_SESSION_PLANE_SUSPEND_ON_TURN_END`）；S3 后端只对本地假 S3（真 SigV4 HTTP）验证过，未对真实 RustFS/生产桶冒烟。
- 7.2 旧脚本 `fd-infra-deploy/tools/containerd-gc.sh` 在独立仓未改（节点 cron 未切换）；`recover()` 重调度仍直接冷建（未先试 warm）；真模型 key、其余 4 台节点 runsc、公开快照重做 —— 同 A8/A9。
