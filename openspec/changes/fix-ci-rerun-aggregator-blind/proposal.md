# fix-ci-rerun-aggregator-blind — flake 重跑守卫对「聚合闸红」是空操作

## Why（2026-12-16 22:4x 实测）

新快照 2b3c52498 的 e2e 红形态：**4 个 shard 全 success，只有 aggregator 红**
（「11 reds exceed the measured flake band (10)」）。reader 的 flake 重跑守卫
（`scripts/tide-ci-reader.mjs:601`）调 `gh run rerun --failed`——只重跑失败的
aggregator，而 aggregator 读的是**上一轮 shard 上传的同一批 artifacts**，
输入不变、判定必同。实测：rerun 后 aggregator 以同一句话再判 11 红。

且这次 rerun 消耗了 `rerun:<runId>` 一次性配额（`lib/ci-rerun.mjs` 的 seen 集），
下一轮 reader 看到的就是「二次尝试仍红」——一份 **33 个 job 里 32 个绿的 flake
快照被当回归吃掉**，卡住 fix-ci 立案判断（reader 只会开出「修真缺陷」的卡）。

## What Changes

1. `decideRerun` 增加「聚合闸形态」识别：一次 run 里**失败 job 全部是聚合/汇总
   job（名字含 aggregator/汇总/预算 或 jobs 依赖其它 job 的 artifacts）且存在
   成功 job ≥ 其失败面**时，重跑策略降级为**全量 rerun**（`gh run rerun` 不带
   `--failed`），并在事件里具名 `rerun_full_aggregator`。
2. 实现取保守白名单：仓库里用 `name:`/`job name` 显式标记聚合 job（platform 的
   `e2e (all shards — flake budget + lane coverage)` 已含 "all shards"），命中
   `AGGREGATE_JOB_HINTS = ["all shards", "aggregator", "汇总"]` 才触发；未命中的
   形态保持现行为（`--failed`）。**负例**：单 job 真失败（如 unit shard）仍走
   `--failed`（全量重跑会浪费 20 分钟）。
3. 事件/日志具名记录选择，reader 的 `rerun:<runId>` 配额只在**真取到第二样本**
   （全量或失败 job 非聚合）时消耗。

## Out of Scope

- 不改 FLAKE_BUDGET=10 的带宽本身（e2e flake 债治理是独立话题）。
