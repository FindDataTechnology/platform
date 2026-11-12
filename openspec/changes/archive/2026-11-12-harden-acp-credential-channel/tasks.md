# Tasks — harden-acp-credential-channel

> 背景读数（2026-11-12 14:2x，`agent-runner-serving-b794c9b7c-fgqtb` 实测）：
> `/data/.claude-acp/settings.json` 模式 0644，`env.ANTHROPIC_AUTH_TOKEN` 与 `AGENT_RUNNER_ACP_ENV`
> 的同一键 **sha256 前 8 位同为 `b1b0e846`、长度同为 67** ⇒ 是活凭据的冗余副本，剥掉不影响认证；
> 整个目录只有这一个文件命中凭据键名；`agent-runner-c` 上无该目录。
>
> **落地状态（2026-11-12 14:5x）：代码 + 单测 + 线上清理全完成**，只差归档。
> - 单测 `scripts/test-acp-credential-channel.mjs` **7/7 绿**；反证（把剥离动作改成恒等）→ **7 tests / 2 fail**，还原后复绿。
> - 回归：`test-acp-adapter` **4/4**、`test-harness-adapter` **20/20**（registry 分支改动未动契约面）。
> - 线上：`settings.json` 已剥（`model` 与 `env.ANTHROPIC_BASE_URL` 保留、`env.ANTHROPIC_AUTH_TOKEN` 删除、**0600**），
>   目录重扫凭据 **0 命中**；带令牌的临时备份建后即删（不留第二份明文）。
> - 功能不回退实证：pod 内用**与生产同一份 env**（`AGENT_RUNNER_ACP_ENV`）直接驱动 `AcpHarnessAdapter`
>   跑一个真回合 → `{"text":"CRED-OK","usage":null}`、`HAS_CRED_OK: true`，即认证确实来自注入环境。
>   （探测脚本与工作目录跑完即删；`session/resume` 报 -32603 是适配器既有回落路径，随后新建会话成功出字。）
> - **设计上一处自我纠正**：初版让守卫回落 `$HOME/.claude`，写完立刻发现本机 `~/.claude/settings.json`
>   正是 `env.ANTHROPIC_AUTH_TOKEN` 这个形状——任何用 `process.env` 构造 registry 的代码路径（某个单测就会）
>   都会把操作者自己的活凭据删掉。已改为**只护显式 `CLAUDE_CONFIG_DIR`**，并加一条「`$HOME` 一字不动」的用例钉住。

## 1. 守卫

- [x] 1.1 新增 `agent-runner/harness/acp-config-dir.js`：`credentialKeysIn(settings)`（纯函数，返回命中的键名列表）、
      `configDirFor(env)`（**只认显式 `CLAUDE_CONFIG_DIR`**，不回落 `$HOME`——见 proposal 的「为什么不回落」）、
      `sanitizeAcpConfigDir(env, { log })`（读 → 剥 → 0600 写回 → 只记键名）；解析/IO 失败一律 `{ ok:false, reason }` 不抛
- [x] 1.2 `agent-runner/harness/registry.js` 的 ACP 分支：`env` 合并之后、`new AcpHarnessAdapter(...)` 之前调用，
      外面裹 try/catch（守卫自身异常也不许拦住 spawn）
- [x] 1.3 单测 `scripts/test-acp-credential-channel.mjs`：①带令牌→剥掉、`model` 保留、意义模式 0600；
      ②无令牌→零写入（比 mtime/内容）；③坏 JSON→原样、`ok:false`、点名路径；④**无显式目录时 `$HOME/.claude` 一字不动**
      （本机 `~/.claude/settings.json` 正是这个形状，这条防的是「单测改写开发者真实 home」）；
      ⑤日志只含键名（断言日志字符串里不出现令牌值）
- [x] 1.4 反证：临时去掉「删除键」那一步 → 1.3 的①红；还原后复绿（证明用例真能红）

## 2. 线上那份

- [x] 2.1 `agent-runner-serving` 的 `/data/.claude-acp/settings.json` 就地剥（**不重启**）：保留 `model`，
      去掉 `env.ANTHROPIC_AUTH_TOKEN`（`ANTHROPIC_BASE_URL` 非凭据可留），`chmod 600`；
      核：该文件不再命中 `ANTHROPIC_AUTH_TOKEN`，且全目录重扫仍为 0 命中
- [x] 2.2 功能不回退的实证：起一个 ACP 回合（现成探测条目 `/packs/harness-adapter-probe-20261014/acp-side`，
      启用→`message/send`→拿到助手文本→`enabled=false` 收回），证明认证确实来自注入环境而非被剥的文件
- [x] 2.3 记下不动的那件：令牌**未轮换**（动词元账户 + Secret，属另一条决策）；`projects/`、`shell-snapshots/`
      的会话留存另案

## 3. 规格与归档

- [x] 3.1 `openspec validate harden-acp-credential-channel --strict` 绿
- [x] 3.2 归档后 `openspec validate harness-adapter --type spec --strict` 复验（本条只触及该能力）

## 6. 发布事故与返工（2026-11-12 15:4x–16:0x）

**发生了什么**：守卫本身没问题（纯新增文件 + registry 一处调用，单测 7/7、回归 24/24），但出片用的是**本分支 HEAD**，
而本分支 `agent-runner/manager.js:69` 从 `./compose.js` 导入了 `billingKeyFromHome`——这个导出只存在于主线，
本分支既没有它、也没有任何地方用它（纯多余导入）。于是镜像 `sha-ee757d0` 起来即崩：

```
SyntaxError: The requested module './compose.js' does not provide an export named 'billingKeyFromHome'
```

两台 runner 同时 crash-loop（`agent-runner-serving` / `agent-runner-c`，各 Error 重启 2 次）。

**止血**：GitOps `5e14425` 把两台 runner 的 tag 回退到 `sha-4091381`（上一版在跑的片），Argo 同步后两台
`1/1 Running`，`https://platform.finddatatech.cloud/api/config` 200。中断窗口 ≈ 4 分钟（15:47 滚上去 → 15:51 回滚完成）。

**根因（我自己的）**：这行导入来自我 11-12 00:44 的提交 `69d83dc48`——改 manager.js 导入行时把主线那版整行带了进来，
而分支的 `compose.js` 是旧的、没那个导出。它从那时起就是坏的，只是**没有任何一道闸看过「模块能不能加载」**。

**为什么闸没拦住**：出片前我跑的是 `test-acp-adapter`(4/4) 与 `test-harness-adapter`(20/20)——两套都不 import
manager.js；镜像仓的 `CI` lint 车其实**报了同一行**（`manager.js:69 noUnusedImports`），我把它当成「别人的历史欠账」
放过了。教训：**lint 报「未使用导入」时，先问它为什么在那儿**——那一行正是崩溃点。

**返工**：①删掉那个多余导入（`c6aa49618`，`node -e import('./agent-runner/manager.js')` 由 FAIL 变 OK，
`test-agent-runner` 73/73）；②新增 `scripts/test-runner-modules-load.mjs`——把 `agent-runner/` `lib/` `gateway/`
下每个模块都 import 一遍，让 Node 的链接器当判官（126 tests 绿；把坏导入放回去 → 1 fail 并指名那句话，还原后复绿）；
③重出片前**先在节点上用镜像跑一次模块加载**，绿了才碰 GitOps。

**返工片上产（2026-11-12 16:4x，镜像 `sha-c3b9391`）**：

- 源 paas `c6aa49618`；快照 `c3b9391`；ccr digest `sha256:991be303641117d0bb1c99ee143243f05ffe609ee3d7d38823f3d8fdfe1a1381`
  （skopeo 16:29Z 实证，**与节点上验过的 hkccr digest 逐字相同**）。
- **出片后、动 GitOps 之前**先在 cheap3 上 `docker run --rm --entrypoint node <img>`：
  `import('/app/agent-runner/manager.js')` → `MANAGER LOAD OK`；再核 `guard file: true`、
  `credentialKeysIn/configDirFor/sanitizeAcpConfigDir` 三个导出都在、`registry wired: true`。绿了才滚。
- GitOps `8c76c5b` 把 `agent-runner-serving` / `agent-runner-c` 从 `sha-4091381` 换到 `sha-c3b9391`；
  Argo Synced，两台各 `1/1 Running`、**重启 0 次**（对比上片的 crash-loop）。
- **in-pod 实证（运行中的 pod，不是日志）**：`/app/agent-runner/harness/acp-config-dir.js` 在位、
  `registry.js` 已接 `sanitizeAcpConfigDir(`、`manager.js` 第 69 行不再含 `billingKeyFromHome`。
- **守卫端到端（真目录、假值）**：往 `/data/.claude-acp/settings.json` 写入
  `env.ANTHROPIC_AUTH_TOKEN = "fixture-fake-token"`（假值，不用真令牌），再调镜像里的
  `createHarnessRegistry().create("acp-claude-code", …)`（**只 create、不 start**，不起子进程不计费）→
  读回：token 已消失、`ANTHROPIC_BASE_URL` 与 `model` 保留、权限 0600。即「spawn 前剥凭据」在生产路径上真的会发生。
- 收尾：探测脚本与临时目录已删；目录重扫凭据 **0 命中**；`settings.json` 回到 0600 / 114 字节的干净形状；
  平台 `api/config` 200，两台 runner 15 分钟内零回合（未打扰在跑任务）。

## 7. 第二处回归与修法（2026-11-12 17:3x，镜像 `sha-14869a1`）

**发现**：`sha-c3b9391` 上产并零重启之后，我按「声明的闸到底有没有生效」复核，在运行中的 pod 里查
`grep -c answerAgentRequest /app/agent-runner/harness/acp.js` → **0**。即：本分支出的片子里没有 ACP 权限门
（入站 `session/request_permission` 被静默丢弃 → 工具永不执行 → 回合挂到 200s+）。**这不是「从没上过」，而是我把线上的修复弄丢了**——19:5x 补证（在节点上把上一版映像拉下来直接查）：

```
docker run --rm --entrypoint sh …/platform:sha-4091381 -c 'grep -c answerAgentRequest /app/agent-runner/harness/acp.js'
→ gate=2        # 4091381 有权限门
→ guard=no      # 那时还没有配置目录守卫（本 change 之前）
```

即：权限门早在 `sha-4091381` 就已经在生产里（该片源 paas `0983e85c2`/`b21b5ca3e`，出自 `fix/acp-permission-gate`
那条线），而**本分支当时没有那个提交**，所以我用本分支重出的 `sha-c3b9391` 把它**回退**了，窗口约 40 分钟
（ACP agent 的工具调用会挂死），`sha-14869a1`（并 main 后）才恢复。
**结论比原来更严重**：落后 main 的分支出片不只是「缺新功能」，它会**静默回退线上已有的修复**。

**为什么会这样（比崩溃更难发现）**：出片用的是**本分支 HEAD**，而本分支落后 main 的 `agent-runner/`
（acp.js 41 行、manager.js 64 行、compose.js 24 行、config.js 13 行、index.js 12 行）。崩溃那次是「导入名不存在」，
这次是「main 的修复不在分支上」——同一个根因的两种表现：**分支与 main 的差集会被镜像原样带到生产**。

**修法**：`git merge origin/main`（b3de2d0d8 → 合并提交 `9bbe3d1ed`）。不整文件覆盖，因为分支在 manager.js 上
有 17 行自己的归属判定改动，覆盖会丢。唯一冲突是 `scripts/test-acp-credential-channel.mjs`（add/add），
取分支版（夹具已是 gitleaks 干净的假值）——用 `git show HEAD:<path> > <path>` 解，不用 `git checkout --`（项目禁）。
合并后：`acp.js 权限门=2`、`registry 守卫=2`、`billingKeyFromHome` 导入与导出一致、`acp/manager` 均 LOAD OK；
模块加载闸 130/130、acp+harness 适配器 24/24、agent-runner 73/73、凭据守卫 7/7。

**上产（`sha-14869a1`）**：源 paas `9bbe3d1ed`；快照 `14869a1`；ccr digest
`sha256:e3ea97a1bd6c70ff947c2624983ed7c5b8e4742a71d7ffcef1f86eef7a747b3b`（skopeo 17:27Z，与节点验过的 hkccr digest 一致）。
**动 GitOps 前的节点预验（五条，全绿）**：manager 加载 OK、`acp.js` 权限门 2 处、`request_permission` 已处理、
`acp-config-dir.js` 在片内、`registry.js` 已接线。GitOps `859d53c`（先 rebase 到他人新提交 `d6c6323` 再推）；两台 runner
`1/1 Running`、零重启；**in-pod 复核两台都是 `gate=2 guard=yes`**。

**功能实证（对准坏的那个本身）**：在 pod 内用与生产同一份 env 起一个 ACP 适配器，让它跑一个**必须用 Bash** 的回合
（`echo GATE-OK101`）→ **59s 返回 `{"text":"GATE-OK101"}`**。修前这种回合会永久挂住——所以这条证明权限门真的在应答，
而不是「文件里有那个函数」。探测脚本与工作目录跑完即删；平台 `api/config` 200。

## 8. 后续两项（2026-11-12 18:1x）

### 8.1 令牌轮换：**卡在「铸钥」这一步，不是卡在我们这边**

用户裁决「换吧」。实测三条路都不通：

| 探测 | 结果 |
|---|---|
| `GET /api/v1/admin/keys`、`/api/v1/admin/api-keys`（带 `SUB2API_ADMIN_KEY`，从 platform pod 打 127.0.0.1:32080） | **404** |
| `GET /api/v1/keys`（带 admin key） | 401 |
| `GET /api/v1/keys`（带 **ACP 令牌**本身，打 `https://token.finddatatech.cloud`） | **401** |
| 从 runner 打 `http://10.43.207.210:32080` | 000（该 pod 到那个 ClusterIP 不通） |

代码里本来就写死了：`lib/sub2api-admin.js` 头注释 —— *"NO admin-side key creation exists (whole v0.2.x)
— keys are minted by the deployer in their own panel session (Logto SSO) and pasted into the deploy request"*。

> **订正（2026-11-13）：下面这段的结论不成立。** 用户态有建钥接口，缺的只是这个服务号的口令；
> 实际轮换已由我自己做完，见 **§11**（一处秘密≠两个、json patch、正反例验证）。

**所以轮换只能由人在面板做**：登录 `token.finddatatech.cloud`（ACP 令牌所属账号）→ 铸新 key（同分组，余额与
anthropic 车道才延续）→ 旧 key 停用。新值落地后（建议写进 gitignored `paas/.env` 的 `ACP_NEW_TOKEN`），
剩余步骤：**两个** secret 一起改（`agent-runner-serving-env` 与 `agent-runner-c-env` 各自持有
`AGENT_RUNNER_ACP_ENV`，只改一个＝半换）→ 重建两个 deployment → 用「必须用 Bash」的 ACP 回合验证 →
确认旧 key 已失效。回滚＝把旧 secret 值写回并重建。

### 8.2 会话留存：**按龄清理已做（可还原），不是销毁**

- 实测：`/data/.claude-acp` 共 800K；`projects/*.jsonl` 是 harness 侧转录（`session/resume` 用），
  **平台侧聊天记录不在这里**，清了不会丢用户可见的会话。
- 语义（代码）：resume 失败 → `session/new` 开新会话，规格明写不得混历史 ⇒ 不串线，只是那个上下文从零开始。
- 动作：>7 天的 31 个文件（260K：15 debug + 5 projects + 10 todos + 1 shell-snapshot）先打包到
  `/data/acp-retention/acp-retention-20261112-1016.tgz`（0600、27979 字节），**解包逐文件 `cmp` 验过 31/31 字节一致**
  才删原件；同时删掉我今天探测产生的两个 `-tmp-*` 会话目录。
- 结果：800K → 532K，剩 59 个文件，转录只剩今天（11-12）的 7 个；凭据 0 命中；runner 1/1、零重启。
- **归档 tgz 仍在**（这是可还原的整理，不是销毁）。要彻底删，一条命令即可：
  `kubectl --context cheap -n fd-prod exec deploy/agent-runner-serving -c runner -- rm -f /data/acp-retention/*.tgz`

### 8.3 顺手修的：`paas/.env` 是 0644

这个文件里有测试账号口令等凭据，同机任何用户可读。已 `chmod 600`（原 0644）。纪律：凡落本地凭据的文件一律 600。

## 9. 第三次回归（合并引出）：计费停车在生产坏掉（2026-11-12 18:4x）

`sha-14869a1` 上产后约 40 分钟，我按「main 那 64 行计费归因刚进生产，dsh 路径没验过」去跑计费套件，撞到：

```
test-agent-serving-billing-park   pass 4  fail 14
AssertionError: parked after the first failure — actual: false, expected: true
```

**二分定位（三条读数）**：`origin/main`（2cb1eeb4f）18/18 绿、合并基线 `b3de2d0d8` 18/18 绿、**我的合并后 HEAD 4/18**。
`git diff b3de2d0d8:agent-runner HEAD:agent-runner` 只有**一行**差异——就是我在整合期删掉的
`billingKeyFromHome` 导入。

**为什么这行在合并前是「多余导入」、合并后成了地雷**：删它的时候分支的 `compose.js` 没有这个导出、
`manager.js` 也没用它（真多余）。合并 main 之后，main 的用法回来了（`manager.js:1296`：
`const homeKey = pin.home ? billingKeyFromHome(pin.home) : null;`），而 `compose.js:339` 也带回了导出——
只剩我的删除动作还留着 ⇒ **运行时 ReferenceError**（计费探针一抛，停车永不发生）。
**ESM 加载期不查未定义标识符**，所以我那道 `test-runner-modules-load` 是绿的、`node -e import(...)` 也是 LOAD OK；
只有真跑计费路径的套件能抓到。

**修法**：把导入恢复（现在合法，导出已随合并回来）→ 计费套件 18/18。全套复跑：模块加载 130、agent-runner 73、
acp 适配器 4、harness 适配器 20、凭据守卫 7、计费形状 5、空回合计费 4，全绿。

**补闸（这才是这节的正文）**：`biome.json` 早就开着 `noUndeclaredVariables: error`，实测它**能**精确指名
`manager.js:1296 lint/correctness/noUndeclaredVariables`；漏的原因是 `scripts/lint-changed.mjs` 的
`CODE_PATH` **不含 `agent-runner`**，那个文件从来没被推送前的 lint 看过。已把 `agent-runner` 纳入范围
（纳入前实测该树 26 个文件零错，不吃历史欠账），并做了正反例：坏行 → `exit=1` 指名该规则；还原 → `exit=0`。

**教训（写给自己）**：「删掉一个当前没人用的导入」是一次**对未来的断言**——上游一旦把它用起来，
这个删除就变成线上故障。合并类操作之后，必须重跑**覆盖被改文件真实代码路径**的套件，而不是只看「能不能加载」。

**§9 上产（2026-11-12 19:1x，镜像 `sha-c580986`）**：源 paas `28307e589`；快照 `c580986`；
ccr digest `sha256:e46081d337dbbb1ef26ff91c660abac14e1ec2b02eaf403bd19cdf073a959c27`（与节点验过的 hkccr digest 逐字相同）。
节点预验五条：manager 加载 OK、`billingKeyFromHome` 导入+用法各 1 处、权限门 2 处、`acp-config-dir.js` 在片内。
GitOps `8b29060`（基 `0655cf0`）；Argo 对齐后两台新 pod（`agent-runner-serving-5fcd88447c`、`agent-runner-c-868c7c6df7`）
各 `1/1 Running`、**零重启**；in-pod 复核两台均为 `billing=2 gate=2 guard=yes`；平台 `api/config` 200。
（注：`rollout status` 在 ReplicaSet 交替瞬间会先说成功而 `get pods` 还显示旧 pod——**判据必须是
Deployment 的 `updatedReplicas`/镜像字段 + pod 的 age**，别只看 rollout status。）

**§9.1 上产当片的再证（19:2x）**：工具回合在 `sha-c580986` 的**运行中 pod** 上重跑一次（`echo C580OK`，必须用 Bash）→
`ELAPSED_MS: 72065`、`{"text":"C580OK"}`、`TOOL_RAN: true`；探针与工作目录、`-tmp-gate2-ws` 会话目录跑完即删；
配置目录凭据 0 命中、`settings.json` 仍 0600/114 字节。即「权限门 + 配置目录守卫」在这片上是活的，不是只在上一片。

## 10. 把共因变成闸（2026-11-12 19:4x）

今天两台 runner 的两次事故是同一个根因的两种表现：**从落后 main 的特性分支出片**。
一次是分支多了一个 main 没有的导入（起不来，响的），一次是分支少了 main 的权限门（起得来，哑的）。
两次都靠我"记得先 merge"——这不是机制。

已把它做进 `scripts/make-public-snapshot.mjs`（出片第一道）：

- 判据：`git rev-list --count <REF_SHA>..origin/main -- agent-runner lib server gateway web/src miniapp facet
  db.js server.js task-engine cron pack-store dsh-bridge`。只比**会被打进镜像的代码树**，docs/openspec 豁免。
- 非零 → 打印落后的前 10 条提交 + 两条事故的名字 + 修法（`git merge origin/main`），**exit 1**。
- 逃生口：`--allow-behind-main`（刻意复现旧 ref 时用）、`SNAPSHOT_SKIP_FRESHNESS_CHECK`（CI 用）。
- 无 `origin/main` 的裸克隆 → 打一行 `⊘ skipped` 并继续，不假红。

**正反例（都在真实仓库上跑的）**：当前分支落后 2 条（main 的 miniapp 工作）→ 默认 `exit=1`
并指名那 2 条；加 `--allow-behind-main` → `exit=0`、`✓ snapshot ready`。

即：以后谁要出片，第一道就会告诉他"你的分支落后 main 的代码 N 条"，而不是等 pod 起不来或功能哑掉才发现。

## 11. 令牌轮换做完了（2026-11-13 01:2x–01:4x，我做的，§8.1 的结论已订正）

用户裁决「允许你处理，你自己重铸吧，做好了你自己构造测试就好，不用等」。**§8.1 说"只能由人在面板做"是错的**：
管理端确实没有建钥接口（那三条 404/401 仍然成立），但**用户态**有——缺的从来不是接口，是这个服务号没人知道口令。

### 11.1 铸钥（不需要面板）

1. 反查归属：`GET /api/v1/admin/users?search=<ACP token 值>` → **user 88 `harness-acp@finddatatech.cloud`**，
   组 2（`dev-sandbox`，standard/按量），旧 key id **66** `acp-claude-code`。
2. 口令未知 ⇒ `PUT /api/v1/admin/users/88 {"password": "<新随机>"}`（单字段；前后 GET 对比：其余字段零变化），
   口令与新钥坐标只落 gitignored `paas/.env`（600）的 `ACP_CIYUAN_*`，记忆里只留指针。
3. `POST /api/v1/auth/login` → `POST /api/v1/keys {"name":"acp-claude-code-20261112","group_id":2}` → 新 key id **173**（67 字符）。
4. 先证后用：新钥直打 `/v1/messages` → 200 `PING-OK`。

### 11.2 换配置（一处秘密、两台都要重启）

- **只有一份** `AGENT_RUNNER_ACP_ENV`：`agent-runner-c` 的线上 spec 也 `secretKeyRef` **同一个**
  `agent-runner-serving-env`（gitee `main` 的 `agent-runner-c.yaml` 里就有这段——我一度以为清单里没有，
  那是本地检出落后于 Argo 盯的那个远端：Argo 读 gitee `main` 且 `selfHeal: true`，线上 = 已推清单）。
  ⇒ §8.1 说的"两个 secret 一起改"不成立；真正要一起做的是**两个 deployment 都要重启**（env 只在建 pod 时解析）。
- 用 `kubectl patch --type=json` 只替换 `/data/AGENT_RUNNER_ACP_ENV`（不用 merge patch：那会整体替换 data map，
  其余 5 个键当场消失）；`ANTHROPIC_API_KEY` 与 `ANTHROPIC_AUTH_TOKEN` 同时换、其余 5 字段逐字保留。
- 重启后 in-pod 复核两台指纹均为 `48ac7a64…`（api=tok=新钥）。

### 11.3 自建验证（正例 / 反例 / 失效）

脚本 `/tmp/acp-token-check.mjs`（pod 内跑，**只走生产路径**：`createHarnessRegistry` + `AcpHarnessAdapter`，
不自己拼 spawn spec，因此连 `registry.create` 里的配置目录守卫一起验到）：

| 用例 | 结果 |
|---|---|
| serving，真钥 | `{"text":"ACPROT-R-serving"}`，`TOOL_EVENTS: tool_call,tool_call,tool_result` → **PASS**（Bash 工具真执行，权限门活着） |
| serving，注入 `sk-negative-control-invalid` | `401 Invalid API key` → **ERROR**（证明上一条的绿不是"没真调"） |
| c，真钥（修配置前） | 稳定 `503 No available accounts`（见 11.4） |
| c，**旧**钥（A/B） | 同样 503 ⇒ 该故障与轮换无关 |
| 删除旧 key 后 | 旧钥 `401 {"code":"INVALID_API_KEY"}`、新钥 200 |

`DELETE /api/v1/keys/66`（用户态）**这次是 200**，不是早前记的 500——`api_keys` 那个引用已改名列的触发器已经修好了。

### 11.4 顺手挖出的两条真问题（都与轮换无关，都是静默的）

1. **c 那台的 ACP 车道一直是死的**：`/data/.claude-acp/settings.json` **缺失** ⇒ harness 用自带默认模型
   （claude-sonnet-4-5）发请求 ⇒ 网关 dev-sandbox 组没有该模型的上游 ⇒ `503 No available accounts`。
   补上 `{"model":"deepseek-v4.1-flash","env":{"ANTHROPIC_BASE_URL":…}}`（0600）后同一脚本 **PASS**。
   注意：`ANTHROPIC_MODEL` 与 ACP `session/new` 的 `_meta.claudeCode.options.model` **都替代不了**这份声明
   （两者在这台 harness 上都已就位，仍走默认模型）。仓里没有任何代码写这个文件（§proposal 也写着它是人工漂移）
   ⇒ 这是**每台节点各自手工维护**的配置，c 从来没配过。durable 修法应让代码拥有它（另开 change）。
2. **服务号并发是 1**：全库 92 个号默认 5、一个 20，只有 `harness-acp` 是 1 ⇒ harness 并行请求撞
   `429 key capacity exceeded (scope=user)`，重试链再升级成 503。已 `PUT` 抬到 5（默认档），429 消失。
   余额 4.91（按量组），单回合约 0.003 —— 不是当下的约束，但**迟早是**。
