# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 本轮时间: 2026-12-17T05:46:22Z；波次 backlog-1797484692751-yg9uht
- 基线: `6c6813b05`；交付提交: `ef2f30e94`（265 files）
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261217-134622.md`

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓，指定命令） | no-run | `gh run list --repo FindDataTechnology/platform --commit 6c6813b05... --limit 5 --json ...` → `[]`（EXIT=0）；交付 sha `ef2f30e94` 亦 `[]`；`git ls-remote` 仅 4 条 head（main/ci-chat-fixes/ci-harness-verify/facet-cli-v0.3.0），无本分支；workflow 重建后仍 untracked（白名单无前导点，collector 明写 skipped outside_whitelist） |
| acceptance（逐任务真判点） | 3 PASS / 2 kit 级 PASS（环境门 BLOCKED） / 8 BLOCKED | 0.1 台账在册（gate-verdict 行 lineage=fail）PASS；3.1 守卫/渲染/manifest 三探针真红真绿（含上轮 must-fix 同行明文密钥复验被抓）；3.2 compare 同/异/空 0/1/2；5.1 坏包 exit1 好包 exit0；1.1 闸对真实台账真红指名 3 项；1.2 `not_measured` exit3；2.1 空样本/缺权重 exit1；4.1 真实样本 `NO-GO blockers=28` exit1；5.2 delta 仍写「未执行」且 reports/ 不存在 |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构） |
| 本机套件（辅助，非 CI） | pass | `run-offline-tests.sh` → suites=10 failed=0 tests=255；`run-offline-shell-tests.sh` → shell_suites=5 failed=0 assertions=49；跑批器钉测 4/4 绿 |
| 核心流程（ego-browser / 真登录态） | blocked(no-run-target) | 8080 → HTTP 404（过期 facet 静态服务 ENOENT 页，非本 bundle）；8081 → http=000；docker absent；无 bundle 实物 |
| 任务勾选 | 10 未勾 / 2 已勾 | 0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 全部未勾，与 BLOCKED 事实一致 |

## gate 重跑（收尾，原样）

```
$ node scripts/tide-regate.mjs bl-lex-private-distribution-full--verify --role verifier --db /Users/chengsishi/.facet/tide.db
→ verdict block (missing: ci,acceptance)；file-whitelist pass / ci unknown / acceptance fail(verify-verdict) / openspec pass
REGATE_EXIT=1   （block，非 pass）
```

## 结论

- 不是「CI 红」，是**没有任何 CI 跑过这套交付物**（分支未推公开仓、workflow 不在交付提交内），且 10 项环境门任务真判点 BLOCKED(needs-environment)。按完成判据（CI 绿 + 验收打到真实判点）判 **blocked**；change 保持 ready，不进 merged、不归档。
- 解除条件：①白名单改 `.github/workflows/` 使 workflow 入提交，分支推公开仓出覆盖本 change 的绿 CI run（run id + headSha）；②80GB+ GPU、box 凭据、离线权重实物、隔离环境、wire 会签逐项解除后真机实测 10 项环境门。
- 未改代码、未勾任务、未 commit；探测产生的三个杂散 notes 目录已清除。
