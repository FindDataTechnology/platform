# 任务：deepen-erp

- [x] 1.1 为 erp 增补 4 条用户故事（3 → 7：待补清单 / 额度敞口 / 余额下钻 / 只读接入，各 2 场景）
  验证：`node scripts/probe-blueprint-depth-gap.mjs erp 9` → `probe: erp depthGap now=5 (stories=7 target=12); required < 9` + `gap shrank — pass`（rc=0）；
  基线对照：d9c45e03 归档快照同命令 → `now=9` + `did not shrink`（rc=1），判据真会红；
  `node scripts/check-product-blueprint.mjs` → `product-blueprints/erp.yaml: OK — 7 story(ies), version 2`。
