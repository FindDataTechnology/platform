# Tasks — fix-mirror-ci-test-parity

## 1. 让被判据读的路径在快照里可缺席

- [x] 1.1 `test-agent-runner-identity.mjs`：两处探针副本改为「在场才校验」，并断言必在的三处副本非空
- [x] 1.2 `test-wanxing-contract-consumer.mjs`：ops-console 判据在服务缺席时显式 skip（写明原因）
- [x] 1.3 `test-ops-console-board.mjs` 加入 `make-public-snapshot.mjs` 的 `EXCLUDE_PATHS`

## 2. 把这一类红变成本地红

- [x] 2.1 新增 `scripts/test-public-snapshot-test-parity.mjs`：解析排除清单 + 扫字面量读路径
- [x] 2.2 守卫形态纳入判据（`existsSync` / `{ skip: … }`）
- [x] 2.3 判不出即 FAIL（清单解析不到 / 零候选），不给「扫了 0 条所以绿」留口子
- [x] 2.4 证明能红：撤 1.1 的守卫 ⇒ 闸点名该行；撤 1.2 的 skip ⇒ 闸点名该行

## 3. 规格与实证

- [x] 3.1 `openspec validate fix-mirror-ci-test-parity --strict`
- [ ] 3.2 归档并 validate `release-line-hygiene`
- [ ] 3.3 出片后：镜像仓 CI 该 commit 的 unit 分片全绿（不再 ENOENT）
