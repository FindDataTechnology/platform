# Tasks — morning-brief-fleet

## 1. 交付物

- [x] 1.1 `fleet-packs/wire/morning-brief-fleet`（template.json + cast.json + manifest.json）：四岗、错峰 07:40–08:10、三条 handoff 汇入主编；`cast_fleet_template.py` 真铸通过、ledger 回填 packId `iH3p1Mb2wXSagJr_PCGFsQ`。
- [ ] 1.2 `scripts/probe-morning-brief.mjs`：四类判据 + 四态退出码（0 pass / 1 fail 点名 / 2 undetermined）；
- [ ] 1.3 探针登记 `fd-infra-deploy/tools/chain-probes.json`；
- [ ] 1.4 发布 v2 到 facet（占位 v1 已被真铸取代），市场可装；
- [ ] 1.5 本地起一支舰队真点火一轮（三岗+主编），探针 PASS 并留证据；负例：停一岗探针 EXIT=1 点名。

## 2. 验收口径

- `cast_fleet_template.py --check` 逐字段一致；`validate_manifest.py` 0 错；en 全覆盖。
- 探针在「未点火」舰上 EXIT=1 点名缺哪一岗；平台不可达 EXIT=2。
- 真点火一轮后：三岗报数非零、三类草稿带 source_ref、晨报页存在且数字与报数一致、decisions ≥1 项。
