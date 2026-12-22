# Tasks

- [x] lib/facet-metric-ontology.js：实体/指标/关系/缺口 + validateOntology + ontologyCoverage + ontologyLayersSummary
- [x] facet/cli/metrics-commands.mjs + facet/cli/facet.js：`facet metrics ontology [--json] [--layer]`
- [x] lib/facet-tide-collector.js：单位与 ontology 对齐（张/个/条/次/分钟/会话·卡）
- [x] lib/facet-metric-ontology.test.mjs：结构校验正负例 + collector 覆盖率正负例 + CLI
- [x] L1-platform facet 服务自身指标 collector（HTTP QPS/错误率/延迟、进程存活、错误日志计数）：facet/request-metrics.js + GET /api/metrics + lib/facet-platform-collector.js（12 项，已实测快照）
- [ ] L4-outcome blueprint_progress collector（故事 verified 进度）
- [ ] retro.* 12 项注册为 facet collector（当前仅声明，经 tide retro report --json 读取）
