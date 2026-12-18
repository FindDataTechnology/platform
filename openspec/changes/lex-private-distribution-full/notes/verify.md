# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 本轮时间: 2026-12-18T00:01:06Z；波次 backlog-1797549352935-1hmrrf
- 基线: `a55a099bd7c3c7c06e7d5628d65eb309c6b5305f`；交付 HEAD: `e7678972533306506629b6f811498f7d5c2437c0`
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261218-000106.md`

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓，指定命令） | no-run | `gh run list --repo FindDataTechnology/platform --commit a55a099bd7c3c7c06e7d5628d65eb309c6b5305f --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（EXIT=0，无 run id）；HEAD `e76789725` 与已推基线 `972a24a03` 亦 `[]`；`git ls-remote` 4 条 head 无本分支；workflow 4 steps 可解析但 `git ls-files` 未收录 |
| acceptance（逐任务真判点） | 1 PASS / 3 kit 级 PASS / 8 BLOCKED | 0.1 台账在册 gate-verdict=fail；3.1 manifest 好/坏、render 缺变量、ci-guards 干净/云依赖/同行明文探针真红真绿（compose 两侧 sha256 `fab0f7eb…` 一致）；3.2 compare 同 0/异 1/空 2；5.1 坏包 exit1/好包 exit0；1.1 真实台账闸红指名 3 项；1.2 `not_measured` exit3；2.1 空样本与缺权重均 exit1；4.1 真实样本 `NO-GO blockers=28` exit1；5.2 delta 仍写未交付且 `reports/` 不存在 |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构） |
| 本机套件（辅助，非 CI） | pass | `run-offline-tests.sh` → suites=10 failed=0 tests=255；`run-offline-shell-tests.sh` → shell_suites=5 failed=0 assertions=49；跑批器钉测 4/4 绿 |
| 核心流程（ego-browser / 真登录态） | blocked(no-run-target) | `docker absent`；`127.0.0.1:{8080,8081,8083,9000,9090}` 全 `000`，无监听；无 bundle 实物，不产出录屏截图 |
| 任务勾选 | 10 未勾 / 2 已勾 | 0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 全部未勾，与 BLOCKED 事实一致 |

## 结论

- 不是「CI 红」，是指定 commit **零 CI run**，且 10 项环境门任务真判点未过。按完成判据（CI 绿 + acceptance 打到真实判点）判 **blocked**；change 保持 ready，不进 merged、不归档。
- 解除条件：①workflow 入白名单/交付提交，分支推公开仓出覆盖本 change 的绿 run（run id + headSha=交付 sha）；②80GB+ GPU、box 凭据、离线权重实物、隔离环境、wire 会签逐项解除后真机实测 10 项环境门。
- 未改代码、未勾任务、未 commit、未动生产 tag；0.3 探针生成的根 `notes/` 已清除。
- `report_status` 工具本会话不可用（无 `mcp__fleet__report_status`），槽位 `changes_verified` / `evidence_items` 未上报，不伪造。
