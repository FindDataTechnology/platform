---
story: none
story_exempt_reason: "纯工具/测试基建：提案产线机制面（deepen 骨架的蓝图文件解析判据）；产品故事由 tide.yaml/us-tide-blueprint-drives-itself 另行承接"
---

# Proposal: fix-proposer-blueprint-path-resolution

## Why（2026-12-18 实测，负向对照已证）

提案泵 `createShallowSkeleton` 把「领域 id」直接拼成蓝图文件名：

- `scripts/tide-proposer-sweep.mjs:239` — `files: product-blueprints/${domain}.yaml`

但 **领域 id ≠ 产品文件名**。`tide blueprint depth` 的每一行是一个 `uses.domains` 声明，
多个产品可以声明同一个域，也可以声明一个没有同名文件的产品域。实测（本回合真跑）：

```
$ node scripts/tide-blueprint.mjs depth | 逐行 vs product-blueprints/<domain>.yaml
MISS yizuo-platform -> product-blueprints/yizuo-platform.yaml   # 真文件是 yizuo.yaml
MISS facet         -> product-blueprints/facet.yaml             # facet 域由 facet-core.yaml / facet-market.yaml 声明
```

对 `yizuo-platform` 立案时，泵写出 `files: product-blueprints/yizuo-platform.yaml` ——
**白名单里是一个不存在的文件**：

```
$ node -e 'createShallowSkeleton({domain:"yizuo-platform",...})' # 产物 tasks.yaml
files:
  - product-blueprints/yizuo-platform.yaml
```

后果链：
1. 实施卡白名单指向幻影文件 → 实施岗按白名单读不到它，改动只能落在真文件（白名单外）→ collector 拒收（同 [[tide-harness-busy-fallback]] 的白名单外家族）；
2. 或者实施岗试图创建幻影文件 → `check-product-blueprint --strict` 对该空文件报 `BLUEPRINT_FIELD_MISSING`；
3. 无论哪条，这个 change 从立案起就不可交付 —— 与 [[tide-reader-env-gated-coverage]] 的「验收命名幻影文件」同族。

`facet` 域同理（深度读数里 depthGap 行由 facet-core/facet-market 的 `uses.domains` 贡献），
只是它当前 depthGap 已被覆盖、泵还没轮到它 —— 判据不得依赖「还没轮到」。

## What Changes

1. `scripts/tide-proposer-sweep.mjs` 增加纯函数 `blueprintFileFor(domain, repoRoot)`：
   先查 `product-blueprints/<domain>.yaml`；不存在则扫 `product-blueprints/*.yaml` 的
   `uses.domains`，取**第一个**声明该域的文件（按文件名字典序，稳定）；都找不到返回 null。
2. `createShallowSkeleton` / `createChangeSkeleton` / `createCarrierSkeleton` /
   `createEvidenceSkeleton` 用解析结果作 `files:` 白名单；解析不出 → **不立案**并打印
   `proposer-sweep: domain '<d>' has no blueprint file — skipped`（exit 0，诚实跳过而非造幻影）。
3. `--dry-run`（沿用 fix-proposer-white-account-refile 已加的开关）打印解析结果，不写盘。
4. 测试：正例（同名文件存在 → 用它）+ 负例（无同名 → 从 uses.domains 解析到真文件）+ 负例
   （解析不出 → 不立案）+ 稳定序（两文件都声明同域 → 字典序第一个）。

## Capabilities

- **proposer-blueprint-path-resolution**：提案泵写出的每一张卡，白名单文件在仓内真实存在。

## Impact

- 只改提案泵与测试；不动蓝图正文、不动正式规格层。
- `deepen-yizuo-platform` 骨架（本回合立案）已手工改正为本 change 修好前的临时形态；
  1.1 交付后该手工纠正由解析函数取代。
