# career-commitment-ledger-evidence Specification

## Purpose

锁定 career 蓝图 `us-a-commitment-ledger` 的故事证据口径：以 `scripts/commitment-ledger.mjs`（内核 `lib/commitment-ledger.js`）的登记命令 `register-commitment` / `register-criterion` / `register-verdict`、陈旧扫描 `stale-scan` 与读面 `read` 的真实输出判定两条场景（登记返回记录 id 且同内容重复登记幂等不改写既有结论 / 判据升版或裁决到期后陈旧扫描标 stale 并在读面区分且扫描幂等），并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-a-commitment-ledger 以登记账 CLI 的真实输出为证据源

career 蓝图的 `us-a-commitment-ledger` SHALL 以本仓 `scripts/commitment-ledger.mjs`（内核 `lib/commitment-ledger.js`）的 `register-commitment` / `register-criterion` / `register-verdict` / `stale-scan` / `read` 输出为证据对象；判据 MUST 可执行（真跑 CLI，临时目录、不联网、不写用户账本），登记未返回内容寻址记录 id、同内容重复登记未返回原记录或改写了既有结论、同 id 冲突未拒绝覆盖、受影响裁决未标 stale 或读面未区分 stale/current、重复陈旧扫描非幂等时 MUST 具名报红。

#### Scenario: 新承诺或新裁决登记返回记录 id 且同内容重复登记返回原记录不改写既有结论

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-commitment-ledger --scenario acc-a-ledger-1`
- **THEN** 退出 0：真跑 `commitment-ledger register-commitment` 返回合法内容寻址 id `cm-<12hex>` 且 `added=true`；同内容再次 `register-commitment` 返回同一 id、`added=false`/`duplicate=true`、记录逐字段一致且账本文件字节不变；真跑 `register-verdict` 返回合法 id `v-<12hex>` 且 `added=true`/`state=pass`，同内容再次登记返回原记录且 `state=pass`、`decidedAt=2026-12-27T00:00:00.000Z` 不变；同 id 不同内容（`state=fail`）以 exit 1 拒绝覆盖，`read --json` 中该裁决仍为 `pass`

#### Scenario: 判据升版或裁决到期后陈旧扫描标 stale 且读面区分、扫描幂等

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-commitment-ledger --scenario acc-a-ledger-2`
- **THEN** 退出 0：真跑 `register-criterion` 将 `weekly-report` 从 v1 升到 v2（`added=true`、`version=2`，v1 保留），且存在 `expiresAt=2027-01-01T00:00:00Z` 的独立裁决；`stale-scan --now 2027-02-01T00:00:00.000Z` 的 `changed=2`，受影响裁决标 `stale=true`、`staleReasons` 含 `criterion_bumped(weekly-report:1->2)` 与 `expired(2027-01-01T00:00:00.000Z)`，未受影响承诺的裁决保持 `stale=false`/`standing=current`；`read --json` 每条裁决带 `standing`（`stale`/`current`）且 `counts.staleVerdicts=2`/`currentVerdicts=1`，人读读面同时输出 `[stale]` 与 `[current]`；再次同一时刻 `stale-scan` 返回 `changed=0`、`newlyStale=[]` 且账本文件字节不变

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-commitment-ledger-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-a-commitment-ledger` 的 `links.changes` 含 `career-commitment-ledger-evidence`，且 status 仍为 ready