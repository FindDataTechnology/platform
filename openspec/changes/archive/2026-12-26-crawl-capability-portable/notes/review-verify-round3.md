# Review + Verify — round 3（2026-12-18）

判定对象：分支 `drive/crawl-capability-portable` @ 36778b60d（基线 6598bbcac）上的 1.1 / 1.2 交付。

## verdict

- REVIEW: **fail**
- VERIFY: **unknown**（`node scripts/tide-regate.mjs bl-crawl-capability-portable--review-verify --role verifier` exit 2）

## 复跑的命令与真实输出

```
$ node --test scripts/test-crawl-render-parity.mjs
ℹ tests 6  ℹ pass 6  ℹ fail 0                      # rc=0（本树有兄弟仓，真源用例真跑）

$ node scripts/probe-crawl-render-parity.mjs
render parity: 3 个真实源，0 处字段漂移              # rc=0
$ node scripts/probe-crawl-render-parity.mjs --self-check
self-check: 4 个真实源字段漂移各被检出一次（3 个真实源）  # rc=0
$ node scripts/probe-crawl-render-parity.mjs --drift abs-sdmx limit 999
DRIFT abs-sdmx.limit: cluster=500 local="999"         # rc=1

$ openspec validate "crawl-capability-portable" --strict
Change 'crawl-capability-portable' is valid            # rc=0
$ openspec status --change "crawl-capability-portable" --json
{ "error": "Unknown schema 'change/v1'. Available: spec-driven, tide" }   # rc=1

$ bash -c 'test -f deploy/local/compose.yaml && test -f deploy/local/install.sh && bash -n deploy/local/install.sh'   # rc=0
$ bash -c 'test -f docs/runbooks/crawl-local-runbook.md && ! grep -qi "argocd\|nodeport" ...'                          # rc=0
$ bash -c 'test -f .../notes/local-run-evidence.md && grep -q "rows>0" ...'                                            # rc=1（文件不存在）

$ node scripts/tide-regate.mjs bl-crawl-capability-portable--review-verify --role verifier --db ~/.facet/tide.db
  ci: unknown — no CI run for commit 6598bbcac yet (nor for its pushed base e10161559)
  acceptance: unknown — 2 acceptance item(s) not pass: mechanism-on-real-sources, mechanism-on-real-sources
  openspec: pass   lint: pass   file-whitelist: pass
                                                       # exit 2
```

### 探针假绿实例（临时目录重建同构树，真实 chart + 真实 manifest）

```
$ node scripts/probe-crawl-render-parity.mjs --root <tmp>            # 对照
render parity: 3 个真实源，0 处字段漂移                                # rc=0
$ echo 'site: cheap9' >> <tmp>/fd-industry-data/spiders/afdc/manifest.yaml
$ node scripts/probe-crawl-render-parity.mjs --root <tmp>
render parity: 3 个真实源，0 处字段漂移                                # 仍 rc=0
$ helm template p fd-infra-deploy/charts/fd-industry-cronjob --set source=afdc --set site=cheap9 ...
（输出 0 条资源——chart 对非 tencent 站点按设计不渲染 CronJob）
```

即：集群形态根本不渲染该源时，探针仍判「逐字段一致」。

### 探针恒等字段

```
$ grep -n data_period fd-infra-deploy/charts/fd-industry-cronjob/templates/cronjob.yaml
（0 命中；probe 第 80 行 dataPeriodField 两侧都读同一份 manifest → 自比自）
$ grep -n applicationset fd-infra-deploy/...  # probe 全文不读 AppSet
```

### 孤立检出（CI 形状）下判据空心

```
$ cp scripts/{probe,test}-crawl-render-parity.mjs <tmp>/scripts && node --test ...
ℹ tests 6  pass 6  fail 0                              # 绿
$ node scripts/probe-crawl-render-parity.mjs
UNKNOWN chart 不可读：.../fd-infra-deploy/charts/...   # rc=2 —— 真源一致性根本没判
```

CI 检出只有本仓，无兄弟仓，故验收命令 `render-parity-probe-green` 在 CI 恒绿而判据不触发。

## 打回理由（must-fix）

1. **空机器三步起量不可达**：`deploy/local/compose.yaml:41` 设 `FD_SCHEMA_MANAGED: "1"`，
   `fd-industry-data/fd_industry_data/writer.py:147` 见状跳过全部 DDL；compose 无任何初始化
   SQL；`docs/runbooks/crawl-local-runbook.md:71` 却验收 `SELECT count(*) FROM semantic_observations`
   ——该表在 bundle 内既无 DDL 也无写者（写者只在集群侧 `scripts/extract_*.py`）。新库上该查询
   直接 `relation does not exist`，连 `crawl_items` 都不会建。Scenario「空机器三步起量 → rows > 0」
   按交付路径不可满足。
2. **本地命令与 manifest 漂移**：runbook:64 起量示例 `abs-sdmx --limit 100`，而该源 manifest
   `limit: 500`（manifest 注释已写明 100 只会落 2001-07..2009-10 且永不前进）。照 runbook 原文执行
   即违反 Requirement「业务语义 MUST 与集群形态一致」。
3. **本地调度器未交付**：「下一次调度即出现该源」无实现。runbook:55/93 只让操作者「给宿主定时器
   加一条条目」，仓内无 systemd unit / 调度循环 / 生成器；加源后不会自动被调度。
4. **render parity 判据有假绿面**：集群侧是重写的 `params()` 而非真渲染链（不读 ApplicationSet），
   非 tencent 站点（chart 渲染 0 资源）仍判 parity（上例 rc=0）；`data_period_field` 在 chart 中
   零引用，探针两侧同读 manifest，属自比自。仓库自己 2026-11-14 的「AppSet 丢参数」缺陷类在此探针下恒绿。

## should-fix

- 孤立检出/CI 下 6/6 绿但真源一致性判据进入 UNKNOWN 分支——验收项空心（demos 见上）。
- `openspec/changes/crawl-capability-portable/.openspec.yaml` schema 为 `change/v1`，
  `openspec status --change` rc=1；同仓其他 change 用 `spec-driven`。
- 词汇：`bundle` 在根 `CONTEXT.md` 的 _Avoid_ 中出现（功能集/服务契约/Agent 服务三处），
  正名为「交付包（Distribution）」；交付文案 runbook:13,38 / install.sh:2,3,23,28 / tasks.md:4 /
  proposal.md:24 共 8 处。属 should-fix，不单独构成 block。

## 未验到的环节

- 本机无 docker（`command -v docker` 空），未真跑 compose 起量；理由 1 的依据是静态链路
  （compose 环境变量 + writer 早退 + 无初始化 SQL + 表无写者），不是活体复现。
- CI：提交 6598bbcac / 36778b60d 不在公开仓（GitHub API 422），无 run 可判 → verifier unknown。
- fd-memory MCP 本会话连接超时，`memory_write_page` 未能落页；台账证据走 `tide review-state`
  与 `tide-regate` 两条写入。
