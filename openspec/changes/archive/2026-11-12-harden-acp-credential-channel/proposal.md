## Why

ACP 系的 harness（`claude-code-acp`）**只用进程 env 认凭据**——`ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` 由 runner 按 spawn 注入（`add-harness-adapter` D9 的实测结论，`AGENT_RUNNER_ACP_ENV` 走 k8s Secret）。这是既定通道，本身没问题。

**但线上还有第二份，而且是明文落盘的**。2026-11-12 在 `agent-runner-serving` 实测：

- `/data/.claude-acp/settings.json` 权限 **0644**（全 pod 可读），内容
  `{"model":"…","env":{"ANTHROPIC_BASE_URL":"…","ANTHROPIC_AUTH_TOKEN":"<明文令牌>"}}`；
- 该文件建于 2026-10-14 手工作业（当时为了让子进程拿到 base_url/model），此后一直躺着；
- **里面有值就是当前活令牌**：文件里的 token 与 `AGENT_RUNNER_ACP_ENV` 的 token sha256 前 8 位同为
  `b1b0e846`、长度同为 67 —— 不是残留旧值，剥掉这份副本不影响任何功能；
- `/data` 是 hostPath 卷（`mountPath: /data`），所以这份明文**跨 pod 重启存活**，并会被卷级备份带走；
- 污染面已扫：整个 `/data/.claude-acp` 里只有这一个文件命中凭据键名
  （`.claude.json` 是 0600 且只有 userID/onboarding 之类；`session-env/`、`shell-snapshots/`、`projects/`、`debug/` 都不带凭据）；
- `agent-runner-c` 上还没有这个目录（它此前没托管过 ACP），所以只有 runner-serving 一处。

**为什么会复发**：代码里没有任何路径写这个文件（全仓 `CLAUDE_CONFIG_DIR` 只出现在 10-14 的归档文档里），它是**人工漂移**。人工漂移没有闸，就会再有下一次——而且下一份可能落在更松的权限上。

所以本条做两件事：①**一次性**把线上那份剥掉；②在唯一的 spawn 汇聚点加一道守卫，让「配置文件里留凭据」这件事在每次 spawn 时被自动清掉，而不是靠人记得。

## What Changes

- **新增守卫 `agent-runner/harness/acp-config-dir.js`**：纯函数 `credentialKeysIn(settings)` 判定哪些键算凭据
  （`env.ANTHROPIC_AUTH_TOKEN`、`env.ANTHROPIC_API_KEY`、顶层 `apiKey`/`primaryApiKey`）；
  `configDirFor(env)` **只认显式 `CLAUDE_CONFIG_DIR`**（不回落 `$HOME/.claude`，理由见下）；
  `sanitizeAcpConfigDir(env, {log})` 读到就剥、写回 **0600**、只记键名不记值。
- **为什么不回落 `$HOME`**：`~/.claude/settings.json` 里有 `env.ANTHROPIC_AUTH_TOKEN` 的**正是开发者本机**的形状
  （本机实测就是这个形状）。一旦守卫拿 `process.env` 跑一次——比如某个单测用环境变量构造 registry——就会把
  操作者自己的活凭据静默删掉并把 settings 改权限。所以只护「runner 明确指过的目录」，这是可证的边界。
  生产 ACP env 一定带这个键（它在 `AGENT_RUNNER_ACP_ENV` 里），不构成漏口。
- **接在 `harness/registry.js` 的 ACP 分支**（`env` 合并之后、构造适配器之前）——那是所有 ACP spawn 的唯一汇聚点；
  守卫**绝不失败 spawn**：解析不了、读不了、写不了都只报告（点名路径），因为「凭据文件脏」不该变成「agent 起不来」。
- **线上一份就地剥**（不重启 pod）：保留 `model`，去掉 `env` 块里那两个 token 键（`ANTHROPIC_BASE_URL` 可以留，它不是凭据），
  文件改 0600。**不做**的是轮换令牌——那要动词元账户与 Secret，属于另一条决策。

不做的事：不改凭据注入通道（env 注入是对的，D9 已定）；不动 dsh 的 credentials 文件通道（那是另一套，且设计上就在私有 home 里）；
不清理 `/data/.claude-acp` 下的会话记录（`projects/`、`shell-snapshots/` 属数据留存问题，与本条无关，另行处理）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `harness-adapter`: ACP 凭据 SHALL 只经 spawn 环境进入子进程；runner 指向的任何 harness 配置目录 SHALL NOT 在持久卷上保留凭据值——
  每次 spawn 检查该目录的 `settings.json`，带凭据值则剥离并以 0600 写回（只记键名），解析失败则原样保留并报告，且 MUST NOT 因此拒绝 spawn。

## Impact

- 代码：新增 `agent-runner/harness/acp-config-dir.js`；`agent-runner/harness/registry.js` ACP 分支加一处调用（约 3 行）。
- 数据/运维：`agent-runner-serving` 卷上的 `/data/.claude-acp/settings.json` 被就地改写（0600、无 token）；`runner-c` 无需动作。
- 测试：`scripts/test-acp-credential-channel.mjs`（剥离/零写入/坏 JSON/`HOME` 兜底/只记键名）+ 反证（删掉删除动作 → 用例红）。
- 发布：走 `paas-release` 标准线；本条不改变任何功能行为，验收=剥后一个 ACP 回合仍正常回话。
