# Tasks：ACP 运行时边界收窄与落位诚实化

## 1. 沙箱写面收窄

- [x] 1.1 `lib/runtime-sandbox.js`：`compileSandboxPolicy` 支持 `writeDenies`，SBPL 规则在 allow 之后追加 deny（配置文件、用户工作区、shell rc、ssh）。
- [x] 1.2 `lib/runtime-sandbox.js`：`writeRoots` 收窄为运行态必需目录（projects/todos/logs/cache），不再整目录放行 `~/.claude`、`~/.codex`、`~/.config`、`~/Doubao`。
- [x] 1.3 `lib/runtime-sandbox.js`：`enforcement` 增加 `reads`、`writeDenies`、`osSandboxRequired` 字段。

## 2. 车道与 fail-closed

- [x] 2.1 `facet/cli/facet.js#openAcpSession`：未传 `sandbox` 时使用默认边界（`FACET_SANDBOX_DEFAULT`，默认 on）。
- [x] 2.2 `lib/runtime-sandbox.js`：`requireOsSandbox` → 无 OS 后端时抛 `SANDBOX_UNAVAILABLE`；`openAcpSession` 透传 `FACET_SANDBOX_REQUIRE`。

## 3. 上下文落位诚实化

- [x] 3.1 `lib/harness-catalog.js#acpLandingFor`：返回 `supported`，识别 catalog 显式 `landing: unsupported`（doubao/kimi）。
- [x] 3.2 `lib/harness-catalog.json`：doubao/kimi 标记 `execute.landing: "unsupported"` 并写明原因。
- [x] 3.3 `agent-runner/compose-acp.js#materializeAcpWorkspace`：有声明无落位时抛 `CONTEXT_LANDING_UNSUPPORTED`；`FACET_CONTEXT_LANDING=degrade` 降级并写 `contextLanding: degraded`。

## 4. 探针与测试

- [x] 4.1 `scripts/probe-acp-boundary-closure.mjs`：四组断言（越界写拒绝 / 配置改写拒绝 / chat 默认沙箱 / 落位拒绝），输出 `pass <story>.<scenario>`。
- [x] 4.2 `test/runtime-boundary-closure.test.mjs`：纯策略断言（deny 规则生成、requireOsSandbox、landing supported 判定）。
- [x] 4.3 `test/runtime-closure-pg.test.mjs` 回归通过（既有沙箱契约不被破坏）。

## 5. 上线与可见面

- [x] 5.1 本机 runtime 更新到本分支提交，`/api/health` 通过。（见 evidence.md §1）
- [x] 5.2 真实 `facet chat` 会话在沙箱下跑通一轮（doubao harness `end_turn`，沙箱经伪 agent 自报 `/bin/ps` 被拒实证；见 evidence.md §2b/§3b）。
- [x] 5.3 doubao 部署在 fail-closed 下返回 `CONTEXT_LANDING_UNSUPPORTED`（可见面报错文案）。
      `scripts/probe-context-landing.mjs` 5/5：claude-code/codex 落位 `landed` 且 unmapped 为空；doubao/kimi 抛出 `CONTEXT_LANDING_UNSUPPORTED`，文案含 harness 名、缺失部分（persona, skills）与开关 `FACET_CONTEXT_LANDING=degrade`；置该开关后 doubao 得到 `degraded` 而非抛出。
