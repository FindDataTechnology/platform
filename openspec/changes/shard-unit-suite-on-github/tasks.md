# Tasks — shard-unit-suite-on-github

## 1. 切分器

- [x] 1.1 `scripts/unit-shard.mjs`：唯一真源是 `scripts/test-*.mjs`（与 `test:unit` 同一个 glob）；
      round-robin 文件切片；`--shard i/N` 打印清单、`--manifest` 落 JSON、`--run` 自带
      `--test-concurrency=1 --test-timeout=180000`、`--check-artifacts <dir>` 做收口断言
      - `--shard 3/8` = 72/574 个文件；`npm run test:unit:shard -- 3/8` 本机实测 **67 s / 613 条**
- [x] 1.2 `scripts/test-unit-shard-coverage.mjs`：并集 == 全集、两两不交、每片非空、大小差 ≤1
      （分片数 1..8 逐一验）
- [x] 1.3 **反向证明护栏能红**：给 `shardFiles` 注入"每片悄悄丢掉最后一条"，覆盖用例立刻报
      `✖ every shard count 1..8 partitions the files exactly once`；还原后 4/4 绿（备份 cp + 覆写 + cp 还原，
      未用 `git checkout --`）
- [x] 1.4 收口判据的 CLI 路径也反向验：8 份 manifest → `✓ 所有分片并集 == 全集（574 个文件，无重复、无遗漏）`
      exit=0；删掉 `shard-6.json` → 同时点名 `shard indexes are 1,2,3,4,5,7,8 but 8 shards were declared`
      与 `72 suite file(s) ran on NO shard`，exit=1
- [x] 1.5 `package.json` 增 `test:unit:shard` / `test:unit:shard:check`；`test:unit` 本身一个字未改
      （`test-unit-shard-safety.mjs` 仍钉着 `--test-concurrency=1` 与"禁 `--test-shard`"）

## 2. CI 拓扑

- [x] 2.1 `ci.yml`：`unit` 矩阵 8 片，`fail-fast: false`，`timeout-minutes: 45`；每片
      `npm ci` + 装 dsh 矩阵树（**不 link**，与旧行为同形）+ 写 manifest 后跑自己那片
- [x] 2.2 `unit-coverage` job：`needs: unit` + `if: always()`，`download-artifact` `merge-multiple`，
      跑 `--check-artifacts`；不 `npm ci`
- [x] 2.3 `gates` job 删掉 "Unit tests" 一步，job 名改成 `lint → typecheck → locales → build → e2e (fast)`；
      120 分钟上限保留（现在是余量而不是止损）
- [x] 2.4 YAML 解析验证：jobs = `unit, unit-coverage, gates, dsh-contracts`，矩阵 8 片，
      `gates` 里已无 unit 步
- [ ] 2.5 **真跑一次（未做，需要公开仓同步）**：把本分支推到 `FindDataTechnology/platform` 才有
      runner 可看。判据：8 个 `unit (shard i/8)` job 全部结出、`unit (shards cover the whole suite)`
      打印 `✓ 所有分片并集 == 全集`；任一 shard 失败时 `unit-coverage` 仍然给出并集结论（否则
      "少跑了一片"会被读成"测试少了"）

## 3. 本地用法（本单的日常价值）

- [x] 3.1 改了哪个方向就只跑那一片：`npm run test:unit:shard -- 3/8`（67 s vs 全量 ~15 min）
- [ ] 3.2 把这条写进 `AGENTS.md` 的执行偏好段（等 2.5 绿了再写，免得先教一个没验过的做法）
