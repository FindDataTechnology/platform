# Verify gate — flotilla-multi-device-session-layer

- card: `bl-flotilla-multi-device-session-layer--verify`（wave `backlog-1797090194094-acc221`）
- role: tide-verifier（只读；未改功能代码、未勾任务、未 commit、未合并）
- branch: `drive/flotilla-multi` @ `52267b495e51d1591e8391612fe97d85de59f37e`（= HEAD = 卡片基线，工作树未提交）
- at: 2026-12-13 00:51 CST（第 6 轮）

verdict: block

**CI 绿**与**acceptance 打到真实判点**未同时成立，且 must-fix D1/D2/D3 在本轮代码里原样存在 → 卡片停在未过，change 保持 ready，不得进 merged。

## why

1. **CI = no-run**：`gh run list --repo FindDataTechnology/platform --commit 52267b495… --limit 5 --json headSha,conclusion,status,databaseId` → `[]`；
   `gh api …/commits/52267b495…` → 422 No commit found；`git ls-remote github "refs/heads/drive/*"` → 空。
   （gate 显示的 `image-build-check: in_progress` 是 `main@4b23e297` 的 run，**不是本 head**。）
2. **「执行确为真进程」FAIL**：`openAcpxRuntime({manifest})` → `TypeError ERR_INVALID_ARG_TYPE ("paths[0]" … undefined)`；
   补 cwd 后 `new FlotillaAcpxAdapter({runtime:真runtime})` → `runtime is missing createSession()`——真 acpx 0.23.0 只有
   `findSession/ensureSession/startTurn/runTurn/…`，adapter 期望的 `createSession/sendSession/resumeSession/subscribe` 一个都不存在。
   真机枪脚本因此 exit 2（`ERR_INVALID_ARG_TYPE`），先于凭据缺失（`ACPX_AUTH_ANTHROPIC` 未设）。
3. **worker 池绑定点生产不可达**：真 ledger task 无四段地址 → `sessionKeyForTask` = `no_task_address`；池内 binder 仍 `adapter:null`，
   回合证据 `acpxSessionId/acpxRecordId` 恒 null。
4. **一条 spec MUST 未满足**：pack 仍 `"harness": "claude-code"`（`../fleet-packs/tide/tide-coding-roles/manifest.json:201`），
   catalog `flotilla.verified.execute=null`；改 `flotilla` 后真校验 `TIDE_HARNESS_NOT_VERIFIED (execute=none)`；manager 对 flotilla spawn 明确拒绝（15.4）。

## what did pass（真实判点）

- 会话存储（真 sqlite + 独立进程读）：S1 同址跨进程取回 `acpSessionId/acpxRecordId/eventLogPointer`；S2 两租户同址互不可见。
- 租约语义：S3 过期 → `interrupted` 且保留可恢复物；S4 接管 → `resumed` + `resumePlan`（adapter 为注入件）；S5 不可 resume → `SessionResumeRequiredError`。
- fencing：S6 v4 迟到写 → `stale_owner` 且记录未被覆盖；S7 v6 续约通过。
- export/import：S8 跨库导入保留 `acpSessionId`（对真 agent 的 `session/resume` 成功仍无证据）。
- pin：S9/T3 `flotilla-manifest.json` 与 `.openspec.yaml` 同为 `0.23.0`。
- 扩展表：T4 `doubao` → `argv=["doubao","acp","serve"]`、`ACPX_AUTH_ANTHROPIC`；acpx 内置 30 profile 不含 doubao。
- 门与路由：T1 `flotilla` → `TIDE_HARNESS_NOT_VERIFIED`、`flotilla:nope` → `TIDE_HARNESS_NOT_DECLARED`、`claude-code` → ok；
  生产 allowlist 下 `harnessRoute("flotilla:claude-code")` → `kind:"flotilla"`（hosted=true）。
- 本轮新勾项复核：14.3 路由（真 allowlist 翻面）、14.5 心跳投影（API+单测；生产接线为零，如实）、14.6 dispatch 三 id、
  15.2 prune、15.3 facet chat 旁路裁决、16.1 spawner 注入、16.2 fallback 通知、14.8 副本清零——均以命令+真实输出核对（见明细）。
- 本机（**不是 CI**）：flotilla 套件 149 / 148 pass / 0 fail / 1 skip；dispatch+registry+identity 30/30；
  `dsh-contracts.mjs` 22/22 PASS；`openspec validate --strict` valid；`probe-flotilla-runtime.mjs` exit 0 `all_checks_passed`。

## evidence

逐 Scenario 判点、逐任务判决、缺陷复现与全部命令/真实输出：`notes/verify-20261213-005104.md`；
可复跑探针：`notes/verify-probe.mjs`。

## unblock（与第 5 轮一致）

1. 修 `openAcpxRuntime`（按真实 `SharedAcpRuntimeOptions` 构造 + `ensureSession/runTurn` 映射），用真 acpx 起一次真进程回合。
2. 把 `turnRef` 带进 worker 任务对象，池内 binder 注入真实 adapter，证据补齐 `acpxRecordId/acpSessionId`。
3. head 推公开仓 → 报真实 CI run id + conclusion。
4. 真机轮 5.2/6.4/10.2 → catalog `verified.execute="full"` → 同批改 pack `manifest.json:201`。
5. 修 catalog blocker 过期文案；还原 `.facet-acp-sessions.json`。

## gate run（本轮留痕）

```
$ node scripts/tide-regate.mjs bl-flotilla-multi-device-session-layer--verify --role verifier --db /Users/chengsishi/.facet/tide.db
[paths] PLATFORM_DATA_DIR and the store override are both unset; 'data' pins to …/paas-tide-drive-flotilla-multi-wt/data
bl-flotilla-multi-device-session-layer--verify [ready] → verdict block (missing: ci,acceptance)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — image: in_progress
  acceptance: fail — 1 acceptance item(s) not pass: verify-verdict
  openspec: pass
  review row: already block (round 1) — no duplicate filed
GATE_EXIT=1
```

退出码 1 = block（fail）。`acceptance: fail` 的原因是本轮判定不过、本文件不写通过标记行，不是探针缺失。
注：两次运行（00:52）的 `ci:` 行分别显示 `image-build-check: in_progress` / `image: in_progress`——它观察的是公开仓
`main@4b23e297` 的 in-flight run，与本卡片 commit 无关；本 head 的 CI 事实以上方 `gh run list --commit 52267b495…` → `[]` 为准。
