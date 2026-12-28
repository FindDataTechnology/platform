---
stories:
  - us-a-commitment-ledger
---

# career 故事证据：agent 登记承诺/判据/裁决（幂等+陈旧扫描）

## Stories

- us-a-commitment-ledger

## Why

career 蓝图的 `us-a-commitment-ledger`（ready）已有可跑的登记账内核、CLI 与场景探针：

- `lib/commitment-ledger.js`（纯函数、零 IO）：`schema=commitment-ledger/v1` 登记账内核——内容寻址 id（承诺 `cm-<sha12>`、判据 `cr-<sha12>`、裁决 `v-<sha12>`）、承诺/判据/裁决登记幂等、判据只追加不覆盖（显式版本或内容变化自动升版）、裁决三态（`pass|fail|undecidable`，undecidable 必带缺失清单）、陈旧扫描（`criterion_bumped/criterion_added/criterion_removed/expired/upstream_changed`，单调追加）与读面投影（`stale`/`staleReasons`/`standing` + `counts.staleVerdicts/currentVerdicts`）。
- `scripts/commitment-ledger.mjs`：CLI `register-commitment` / `register-criterion` / `register-verdict` / `stale-scan` / `read`，`--ledger` 指定账本文件（默认 `COMMITMENT_LEDGER_FILE` 或 `~/.career/commitment-ledger.json`），原子写（tmp+rename）；同内容重复登记与无变化的陈旧扫描不重写账本；退出码 0 成功 / 1 拒绝写入 / 2 用法或 IO 错误。
- `lib/commitment-ledger.test.mjs`：8 条单测（含两条验收场景与 CLI 端到端）。
- `scripts/test-career-stories.mjs`：`us-a-commitment-ledger.acc-a-ledger-1` / `acc-a-ledger-2` 两条真跑 CLI（临时目录、不联网、不写用户账本）的场景判据。

但蓝图侧 `us-a-commitment-ledger` 没有挂任何活跃/已归档载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——实时缺口扫描仍把这条 ready 故事判成无载体缺口，蓝图无法把它判成 verified。本次只补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双侧登记，不重复实现登记账内核。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-commitment-ledger.acc-a-ledger-1` / `acc-a-ledger-2`），kind 为 `command-succeeds`，target 指向 `node scripts/test-career-stories.mjs --story us-a-commitment-ledger --scenario <id>`，expect 为 `pass`。
2. `specs/career-commitment-ledger-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. `product-blueprints/career.yaml`：为 ready 故事 `us-a-commitment-ledger` 补 `links.changes: [career-commitment-ledger-evidence]`，version 11→12 并追加 history 说明；story 正文、acceptance 与 `status: ready` 保持不变（不手改 verified）。
4. `tasks.md` / `tasks.yaml`：本 change 的任务与验证判据（decl 校验、两条场景探针、单测、openspec/蓝图 strict）。

不改 `lib/commitment-ledger.js`、`scripts/commitment-ledger.mjs`、`lib/commitment-ledger.test.mjs`、`scripts/test-career-stories.mjs` 的既有实现与判据（只核验并作为证据源引用）。

## 判据口径

- `acc-a-ledger-1`（新承诺或新裁决 → 调用登记工具 → 返回记录 id；同内容重复登记返回原记录、不改写既有结论）：真跑 `commitment-ledger register-commitment` 返回内容寻址 id `cm-<12hex>`、`added=true`；同内容重复登记返回同一 id、`added=false`/`duplicate=true`、记录逐字段一致、账本文件字节不变；真跑 `register-verdict` 返回 `v-<12hex>`、`state=pass`，同内容重复登记返回原记录且 `state`/`decidedAt` 不变；同 id 不同内容（`fail`）以 exit 1 拒绝且既有 `pass` 结论不被改写。
- `acc-a-ledger-2`（判据升版或裁决到期 → 执行陈旧扫描 → 受影响裁决标 stale 并在读面区分；扫描幂等）：真跑 `register-criterion` 把 `weekly-report` 从 v1 升到 v2（新版本记录，v1 保留），另有裁决 `expiresAt=2027-01-01T00:00:00Z` 到期；`stale-scan --now 2027-02-01T00:00:00.000Z` 把 2 条受影响裁决标 `stale=true` 并写 `staleReasons`（`criterion_bumped(weekly-report:1->2)` / `expired(2027-01-01T00:00:00.000Z)`），另一承诺的裁决保持 `current`；`read --json` 每条裁决带 `standing`（`stale`/`current`）且 `counts.staleVerdicts=2`/`currentVerdicts=1`，人读读面输出 `[stale]` 与 `[current]`；再次 `stale-scan` 同一时刻返回 `changed=0`、`newlyStale=[]` 且账本文件字节不变。

## 诚实边界

- 本证据源是本地文件登记账（`--ledger` 指向的 JSON 文件，CLI 原子写）与本地 CLI 输出；不接远端 `fd-commitment-registry` 服务、不联网、不写用户默认 `~/.career/commitment-ledger.json`（探针用临时目录）。
- 「跨会话可引用、第三方可复核」通过内容寻址 id + 持久化账本文件 + `read`/`stale-scan` 可重跑实现；没有引入签名/审计日志/多租户远端存储。
- 蓝图 story 的 `status` 保持 `ready`，不手改 `verified`；由 Tide gate / story verdict 按本 change 的场景证据判定。

## 非目标

- 不重复实现或重构登记账内核/CLI；不改既有账本 schema `commitment-ledger/v1`。
- 不改其他 career 故事、不改 `product-blueprints/career.yaml` 的 story 正文与 acceptance 文本。
- 不实现裁决求值（`us-a-verdict-evaluate`）、试作（`us-a-trial-produce`）或修订远端服务。