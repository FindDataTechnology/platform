# fix-ci-rerun-aggregator-blind — Tasks

## 1. 实现

- [ ] 1.1 decideRerun 聚合闸识别 + 全量重跑选择。
  > 判据：注测「失败 job 全为聚合形态」→ full；「单 job 失败」→ failed（负例）；事件具名。

- [ ] 1.2 reader 接线：按 decideRerun 的选择调 gh（rerun 全量或 --failed），配额消耗与真取样本对齐。
  > 判据：注测两种选择各自产出正确 gh 参数；聚合形态事件名 rerun_full_aggregator。

## 2. 验收

- [ ] 2.1 review + strict validate。
