---
stories: [us-tide-ci-verdict-per-delivery, us-tide-reader-judges-what-matters]
---

## Stories

- us-tide-ci-verdict-per-delivery — CI 判据按交付面分级——无关模块的红不挡本卡，schedule 面不进判词
- us-tide-reader-judges-what-matters — CI 判官按交付面与触发面判——等待不是红，无关面不挡卡

# Proposal: tide-ci-snapshot-tiering — 快照按门槛套/产品套分级判绿

> 用户 2026-12-14 判词（原话）：「为什么不同模块的 ci 快照可以卡到所有的模块，这个模式
> 设计我觉得有点问题」。属判据类型学「域过宽」族在 reader 层的残留（6ff5e398c 只收了
> gate 侧默认 workflow=CI，reader 的「整快照全绿」判定没收）。

## Why（实测三案）

1. **51439b6f8（归属修正）**：该案 iOS app-build 红实为 **schedule 触发**
   （event=schedule，07:13Z），已由协调岗的 filterSnapshotRuns 修复覆盖——
   schedule 不进绿判据。tiering 的靶子是**同一形态在 push 面**（产品套被 push
   触发且红），见第 2 案。
2. **TCR 504 案**（12-14 凌晨）：image-build-check 的 registry 瞬态红冻结全仓卡，
   后来靠手动 rerun 解。
3. **日频红案**（reader 注释 12-13）：nightly 红曾让 52 张 ci-wait 卡整晚冻结，已用
   push-only 过滤缓解一次——同族问题第三次换面出现。

判据本身的定义缺陷：卡的 `ci` check 名义上是「本卡交付的 CI 是绿的」，实际判的是
「整个仓全部 workflow 全绿」。38 分钟最慢最脆的 iOS 构建绑架全仓判词。

## What

### 分级模型（两级）

- **门槛套（gate tier）**：`ci.yml`（lint/typecheck/locales/build/unit/e2e）——**所有卡**
  都必须等它绿。它覆盖的是代码正确性的公共底。
- **产品套（product tier）**：`app-build`（iOS/Android）、`image`（镜像构建）、
  `image-build-check`、`app-e2e` 等——**只挡交付面与其相关的卡**。

### 相关性判据（per-card，双向）

卡的 gate 判 ci 时：
1. 门槛套必须全绿（不变）。
2. 产品套：按卡交付 commit 的 `changed_files` 判相关性——卡改动面与某产品套的构建面
   相交（如 `app/**` 对 app-build、`Dockerfile|server|web` 对 image），则该套纳入本卡
   判据；不相交的套红不挡本卡。
3. 相关性**无法判定**（如产物面未声明）时 fail-open 回全绿（保守，与既有行为同）。

### reader 面

- `snapshot green` 从布尔改为 `{gateTier: green|red|pending, productTier: {[wf]: …}}`。
- 卡的 regate 只用「门槛套 + 相关产品套」子集判绿。
- 快照级红事件保留（可见性不减），但不再一刀切冻结全部卡。

### 判据风味

- 与 6ff5e398c（gate 默认 workflow=CI）的关系：那条收了 gate 对「整快照结论」的读法，
  本条收的是 reader 对「快照绿」的判定——同一缺陷的两层，修完两层才闭环。

## 验收判据（负例先行）

- **正例**：构造快照——门槛套全绿 + app-build 红——交付 lib/ 的卡 pass、交付 app/ 的卡
  仍 blocked。负例：旧实现下两者都 blocked（本 change 上线后该行为 MUST NOT 出现）。
- **正例**：门槛套红 + 产品套全绿 → 所有卡 blocked（门槛套不许绕）。
- **负例自证**：相关性判不出（卡无 changed_files 记录）时 fail-open 全绿——并产生可观测
  的「relevance_unknown」计数，不许静默。

## 不做

- 不动 GitHub Actions 的 workflow 定义本身（判据在 reader 侧，不动 CI 面）。
- 不做三套以上分级（两级够用；多级是过度设计）。
