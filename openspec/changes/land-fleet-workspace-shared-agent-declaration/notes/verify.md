# land-fleet-workspace-shared-agent-declaration — Verify

变更: land-fleet-workspace-shared-agent-declaration
基线（卡片声明）: 10b06049938b053f57bc8e3a13d7e68785e85c52
实测 HEAD: a2202edd201c9a0ac36aa46d4f8ec19dd7080af0（分支 drive/land-fleet-workspace-shared-agent-declaration）
验证角色: tide-verifier
日期: 2026-12-20 22:09
明细证据: openspec/changes/land-fleet-workspace-shared-agent-declaration/notes/verify-20261220-220953.md

## CI

命令: `gh run list --repo FindDataTechnology/platform --commit 10b06049938b053f57bc8e3a13d7e68785e85c52 --limit 5 --json headSha,conclusion,status,databaseId`
输出: `[]`（RC=0）
补证: `gh api repos/FindDataTechnology/platform/commits/10b06049…` → `No commit found for SHA` (HTTP 422)；HEAD `a2202edd…` 同 422。两个 sha 都不在公开仓，公开仓 CI 本身在跑（`CI @ cdc5793052` = failure、`CI @ eb654dde36` = success）。
结论: ci = **no-run（未知）**。结构性原因是交付提交只在 gitee origin / 本地分支，未推 github remote；不是超时、不是鉴权失败。

## Acceptance per Scenario

统一复跑:
- `node tmp/verify-land-fleet-ws-probe.mjs` → **10/10 PASS, 0 FAIL**（rc=0）
- `node --test test/fleet-workspace-on-run-domain.test.mjs` → **11 pass / 0 fail**

| Scenario | 真实判点 | 真实输出 | 判定 |
|---|---|---|---|
| 1 声明落到运行域且读回同形 | 真 sqlite 文件写→读；`probe:64`（`:68` 文件存在、`:70` 同形、`:71/:72` 不补 tenant/unit）+ 真 HTTP 列表读面 `probe:252`（`app.listen` :261 / `fetch` :264） | `{"workspace":{"root":"/srv/disk","members":["m1","m2"]}}`；列表读面 `{"declared":{"root":"/srv/disk","members":["m1","m2"]},"undeclared":null}` | PASS |
| 2 旧行读回 null | `probe:77`（`:89/:90/:91`，含 `notDeepEqual(…,{})`） | `{"legacy":null,"undeclared":null}` | PASS |
| 3 舰队声明驱动运行时落盘 | `probe:96` 真 provisioner(`createFleetDatabase`+`provisionFleetFromTemplate`) → `composeDescriptor` → 真 FS 盘根 | `{"dataDir":"/var/folders/.../srv-shared-disk","tenant":"owner@x.com","workspaceSource":"fleet"}` | PASS（计算落点级；tasks 2.2 仍 BLOCKED） |
| 4 agent 覆盖胜且留痕 | `probe:170` | `{"root":"/srv/agent","workspaceSource":"agent","alias":"agent"}` | PASS |
| 5 agent 单独声明照旧 | `probe:329` | `{"byteIdenticalToBaseline":true,"workspaceSource":"agent"}` | PASS |
| 6 未声明不改变行为 | `probe:340` | `{"hasWorkspace":false,"byteIdenticalToBaseline":true}` | PASS |

附加: B1 `probe:209` PASS（claim 不跳过、无 owner refuse 且不给租约键）；S8 `probe:285` PASS（13 个坏声明形态两级丢弃、合法盘根 trim 后照旧）。

回归（逐文件单跑）: roundtrip 4/4、turn-shared 12/12、hosted 10/10、facet-fleet-from-cast 46/46、shared-claim-lifecycle 0 pass/1 skip（该文件自带既有跳过）→ 合计 83 pass / 1 skip / 0 fail。

## 核心流程（ego-browser 真登录态）

结论: **BLOCKED(needs-environment)**。`lsof` 无本平台端口监听（3000/3001/8080/8081/4310/5173/7800/9000 全空）；无 Chrome 会话可复用（`pgrep -fl "Google Chrome"` 空）。要跑真登录态需要 (a) 在跑的 platform 服务 (b) 已登录租户会话，两者本机都不具备，本岗无该租户凭证。
解除条件: 已部署/已起服且可用登录态的环境，用 ego-browser 跑「建舰队 → 声明 workspace → 成员起实例 → 看 dataDir」。

## 规格面

`openspec context --json` → 根为本工作树（`role: openspec_root`）。
`openspec validate land-fleet-workspace-shared-agent-declaration --strict` → `Change 'land-fleet-workspace-shared-agent-declaration' is valid`（RC=0）；delta 2 Requirement / 6 Scenario。

## 结论

- Acceptance: 6/6 Scenario 打到真实判点（PASS），但 Scenario 3 只到「计算落点」，tasks 2.2 的真 runner 收敛判据仍 BLOCKED(needs-environment)。
- CI: no-run（未知，不是绿）。
- 核心流程: BLOCKED(needs-environment)。
- 完成判据「CI 绿 + acceptance 打到真判点」**未同时成立** → change 保持 ready，不得进 merged。

verdict: blocked(ci-no-run)
