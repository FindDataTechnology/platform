# Tasks：verification-scaffold-sample-real-engine

- [x] 硬件样板：ngspice 跑 deck.cir，wrdata 读数折三态（pass / fail / undetermined）
- [x] 科研样板：Lean 4 内核检查命题 + `#print axioms` 公理闭包复核（两道门）
- [x] 反例：R=2k 必 fail；假命题 + sorry 必 fail(sorry_used)；假命题老实证必 fail(kernel_rejected)
- [x] 跨机口径：无引擎 `env_gated` 退出 3，`--allow-env-gated` 只记 gate-ok 不写 pass
- [x] 在 Windows admin 机装真引擎（ngspice 47 / Lean 4.37.1）并跑出全量断言
- [x] 在 macOS 本机复跑，确认只出 `env_gated`，不出 pass
- [x] acceptance.yaml 两条命令可原样复跑并输出 ok
- [x] 与 `docs/verification/contracts.md` 一致（未改共享契约）
- [x] 收口：蓝图 story 已挂本 change，规则校验通过
