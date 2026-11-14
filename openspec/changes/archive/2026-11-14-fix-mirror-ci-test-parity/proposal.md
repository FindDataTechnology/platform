# fix-mirror-ci-test-parity

## Why

镜像仓（`scs001/platform-image-verify`）的 CI 从 2026-11-14 01:00Z 之后的第一次出片起
连续 5 轮红，而出片本身不依赖 CI 绿（`image-publish` 与 `CI` 是两条 workflow），于是
**红着出片两个多小时、没有一个人看见**——发现它靠的是我出片前顺手翻运行历史。

原因不是产品缺陷，而是两张清单脱钩：公开快照按 `EXCLUDE_GLOBS` / `EXCLUDE_PREFIXES`
排除内部文件（探针、内部服务），而测试仍**无条件**读这些路径。

- `scripts/probe-*.mjs` 被 GLOB 排除 ⇒ `test-agent-runner-identity.mjs` 里两处
  无条件 `readFileSync` ⇒ unit 分片 `ENOENT scripts/probe-deployment-secrets.mjs`；
- `services/ops-console/` 被前缀排除 ⇒ `test-wanxing-contract-consumer.mjs` 与
  `test-ops-console-board.mjs` 无条件读/import ⇒ 同一形态。

本地永远绿（本地有那两个文件），所以这类红**只能在镜像仓出现**，而镜像仓的红没人看。

## What Changes

1. 两处无条件读改成「在场才校验」：探针副本缺席即在此树不可判（不是通过）；
   ops-console 的那条判据在服务不在快照时显式 skip 并写明原因。
2. `scripts/test-ops-console-board.mjs` 进 `EXCLUDE_PATHS`：它测的就是被排除的内部服务，
   在公开快照里既没有被测模块也没有意义（与 `test-kf-api.mjs` 等同一类）。
3. 新增闸 `scripts/test-public-snapshot-test-parity.mjs`：解析 builder 的排除清单，
   扫全部测试里的**字面量**读路径（`path.join(ROOT, …)` / `new URL("..")` / `import("..")`），
   凡落在「被排除」或「仓外」且没有 `existsSync` / `{ skip: … }` 守卫的，一律 FAIL 并给出两种修法。
   判不出（解析不到清单、或一个候选都没核到）时 FAIL，不静默通过。

## Impact

- 受影响能力：`release-line-hygiene`（新增一条要求）
- 受影响文件：2 个测试的读法、1 条排除清单、1 个新闸
- 生产影响：无（不碰运行时代码）；收益是「出片 CI 红」不再需要人去翻运行历史才发现
