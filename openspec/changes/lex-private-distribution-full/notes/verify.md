# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 本轮时间: 2026-12-22T22:52:50Z；波次 backlog-1797978184169-muu7lf
- 基线: `900b222d221d8bf903e33fe681606ae267e529b4`；交付 HEAD: `0883fb79bf4da47d486609be64710e3cedcb6eb7`
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261223-065250.md`

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓，指定命令） | no-run | `gh run list --repo FindDataTechnology/platform --commit 900b222d221d8bf903e33fe681606ae267e529b4 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（EXIT=0，无 run id）；HEAD `0883fb79b` 同样 `[]`；`gh api .../branches/drive/lex-private-distribution-full` → 404；最近 run 只有 main，不能冒充本卡 CI |
| acceptance（逐任务真判点） | 1 PASS / 3 kit 级 PASS / 8 BLOCKED | 0.1 台账在册 gate-verdict=fail；1.1 真实台账闸红（3 项具名）；1.2 not_measured exit3；2.1 缺权重/空样本/空正文均 exit1（旧件空正文 exit0 真红）；3.1 manifest good/bad/null、render 缺变量、guards clean/云依赖/同行明文、坏 tarball 解包门、compose sha256 两侧 `22c2725d…` 一致；3.2 compare 同 0/异 1/空 2；4.1 真实样本 NO-GO blockers=28 exit1；5.1 坏包 exit1/好包 exit0、SMK-21 浮动 tag 旧件 PASS 新件 FAIL、整机冒烟 PASS=0 FAIL=1 BLOCKED=21；5.2 delta 仍写未交付且 change 根 `reports/` 不存在 |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构） |
| 本机套件（辅助，非 CI） | pass | `run-offline-tests.sh` → suites=10 failed=0 tests=330；`run-offline-shell-tests.sh` → shell_suites=6 failed=0 assertions=83；跑批器钉测 4/4 绿 |
| 核心流程（ego-browser / 真登录态） | blocked(no-run-target) | `docker absent`；`127.0.0.1:{8080,8081,8083,9000,9090}` 全 Connection refused；`ego-browser nodejs` → `Failed to start ego lite` EXIT=4，`open -a 'ego lite'` EXIT=1；不产出录屏截图 |
| 任务勾选 | 10 未勾 / 2 已勾 | 0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 全部未勾，与 BLOCKED 事实一致 |

## 结论

- 不是「CI 红」，是指定 commit **零 CI run**，且 10 项环境门任务真判点未过。按完成判据（CI 绿 + acceptance 打到真实判点）判 **blocked**；change 保持 ready，不进 merged、不归档。
- 解除条件：①交付分支推公开仓取得覆盖本 change 的绿 run（run id + headSha）；②80GB+ GPU、box 凭据、Qwen3-Embedding-0.6B 权重、docker 隔离环境、N 版客户实例、wire 会签逐项解除后真机实测；③5.2 主 spec 注记随交付同步。
- 未改功能代码、未勾任务、未 commit、未动生产 tag；0.3 探针生成的根 `notes/` 已清除；仅新增本文件、逐条证据文件与 tide-regate 自动 note。
- 台账写入声明：本卡的 `tide-regate` 已由 PostgreSQL 台账记录（`wave_reviews` id `4623`，reviewer=`tide-verifier`、verdict=`block`、round=1；该会话同时写入了两条探索性故障注入行，均不改变结论）。复跑命令仍是 `node scripts/tide-regate.mjs bl-lex-private-distribution-full--verify --role verifier --db /Users/chengsishi/.facet/tide.db`。
