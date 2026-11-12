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
