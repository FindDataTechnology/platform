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
