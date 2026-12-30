# Tasks：verification-scaffold-sample-health

- [x] 以 CQL 官方参考实现（cql-execution）跑一条 40–75 岁筛查区间规则（ELM 承载）
- [x] 外部手算基准 expected.json（三队列），不由引擎回填
- [x] check.mjs 三态：一致 pass、判词相反 fail、缺出生日期 undetermined
- [x] 引擎解析不回退：显式 CQL_EXECUTION_DIR 指空目录 → no_verifier
- [x] 探针两场景（三态 + 零配置起样板），带 --require-engine / --allow-env-gated
- [x] macOS 与 Windows 双机跑出全量断言
- [x] acceptance.yaml 两条命令可原样复跑并输出 ok
- [x] 与 docs/verification/contracts.md 一致（未改共享契约）
- [x] 收口：蓝图 story 已挂本 change，规则校验通过
