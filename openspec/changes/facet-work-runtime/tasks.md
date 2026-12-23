# Tasks: facet-work-runtime

> 机器可读计划见 `tasks.yaml`（派发器唯一读取）；本文件是人读投影。

## 1. 实现

- [x] **1.1 内核会话执行器与过期租约恢复**（tide-implementer，doubao，priority 200）
  - 修改：`packages/facet-kernel/src/work.js`、`packages/facet-kernel/src/index.js`
  - 新增：`test/facet-work-session-executor.test.mjs`
  - 内容：导出 `createSessionHarnessExecutor({ openSession })`，经 `session.turn(prompt,{taskId})` 执行并收集 `text/stopReason/usage`、`finally` 调 `session.stop()`；`cancelled`/抛错/无执行器均诚实失败或降级；`tick(now)` 恢复 `state=working` 且 `leaseExpiresAt <= now` 的行（周期任务重新挂未来窗口，一次性落 `predicate_failed`），未过期不误回收。
  - 验收：
    - `node --test test/facet-work-session-executor.test.mjs test/facet-work-engine.test.mjs` — 验证：25 tests / 25 pass / 0 fail（session-executor 8 条 + engine 17 条）。
    - `node -e "import('./packages/facet-kernel/src/work.js').then(m=>{if(typeof m.createSessionHarnessExecutor!=='function')throw new Error('createSessionHarnessExecutor not exported');console.log('ok')})"` — 验证：输出 `ok`。

- [ ] **1.2 `facet work` 命令族与 ACP 会话接线**（tide-implementer，doubao，needs 1.1，priority 200）
  - 新增：`facet/cli/work-commands.mjs`、`facet/cli/work-commands.test.mjs`、可选 `facet/cli/work-session.mjs`
  - 修改：`facet/cli/facet.js`（早期拦截 `facet work`；导出并复用 `openAcpSession`/`claudeAcpCredential` 或等价 helper）
  - 内容：`declare|list|show|ledger|pause|resume|run-now|cancel|tick|up`；默认 `FACET_ROOT || ~/.facet` 的 `work/` 账本、space 默认 `local`；`createSessionHarnessExecutor` 接 `createSession` + `AcpHarnessAdapter` + `localAcpSpawnSpec`/`FACET_ACP_BIN`/`FACET_WORK_ACP_SPEC`；`up` 常驻循环 SIGTERM/SIGINT 干净退出；`tick --once` 同一 tick lease。
  - 验收：
    - `node --test facet/cli/work-commands.test.mjs`
    - `bash -c 't=$(mktemp -d); FACET_ROOT="$t" node facet/cli/facet.js work list --json; rc=$?; rm -rf "$t"; exit $rc'`
    - `node --test test/facet-work-engine.test.mjs`

## 2. 审查与验证

- [ ] **2.1 审查**（tide-reviewer，doubao，needs 1.1+1.2）——复跑测试、检查边界与负向对照、写 `openspec/changes/facet-work-runtime/notes/review.md` 含 `verdict: pass`。
  - 验收：`node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs`；`notes/review.md` 含 `verdict: pass`。

- [ ] **2.2 验证**（tide-verifier，doubao，needs 2.1）——`openspec validate facet-work-runtime --strict`；蓝图 strict；临时 `FACET_ROOT` + `FACET_WORK_ACP_SPEC` 指向 `fake-acp-agent.mjs` 做 `declare → run-now → ledger` 独立进程端到端；写 `notes/verify.md` 含 `verdict: pass`。
  - 验收见 `tasks.yaml` 的 `openspec-strict-zero`、`blueprint-strict-green`、`e2e-fake-acp-verification`、`verify-verdict-pass`、`us-facet-work-runtime.ac-fwr-1`、`us-facet-work-runtime.ac-fwr-2`（故事场景证据只在 1.2 CLI 落地后的验证卡上产生，避免 1.1 提前被判红）。