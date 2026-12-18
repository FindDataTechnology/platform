# 任务：fix-proposer-white-account-refile

- [x] 1.1 提案泵三条轴加「归档同名即已立案」判据 + `--dry-run`（含测试）
  验证：`node --test scripts/test-proposer-sweep.mjs` → 40/40 pass；三道骨架守卫亦改走 `changeAlreadyFiled`，两处单变异各恰红 1（39 pass / 1 fail）。`node scripts/tide-proposer-sweep.mjs --repo . --dry-run` → rc=0，输出仅 deepen-wanxing / deepen-yizuo-platform，无 deepen-(data-ontology|ecommerce)。
