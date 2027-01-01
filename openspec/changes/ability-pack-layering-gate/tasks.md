# ability-pack-layering-gate — 任务

- [x] 1.1 pack 分层静态闸（R1/R2/R3/R4 + `--self-test` + `--ability-source`/`--packs-fixture`）
- [x] 2.1 基线证据：对线上注册表跑一次并落盘 `docs/ability-portfolio/ability-layering-lint-2027-01-01.{md,json}`
- [x] 3.1 蓝图 story 落位（`us-ability-pack-layering`，ability-layer v8）并过校验器
- [x] 4.1 闸接入 CI：`.github/workflows/ability-layering-gate.yml`（self-test 阻断 + 线上基线棘轮），基线 `ability-layering-lint-baseline.json` 由实测生成
- [ ] 4.2 story 置 `ready`：等该 workflow 在 main 上连续跑绿（现在只在本机验证过），不手改 `verified`
