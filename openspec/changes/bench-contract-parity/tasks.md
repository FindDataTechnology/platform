# Tasks

## 1. 契约对拍闸（green baseline 先行）

- [ ] 1.1 `scripts/bench-contract-parity.mjs`：静态提取消费方路径/字段/认证面（`lib/bench-proposal-client.js`、`lib/bench-ops-client.js`）与生产方路由/模型（`law-bench/src/web/routes/distribution.py` 装饰器路径 + Pydantic 字段） — **verify**: 输出两行 parsed counts（客户端路径数 / 生产方路由数），两侧都被真实读到（非零计数）
- [ ] 1.2 三类断言：路径存在 / 字段子集 / 认证面匹配；失败指名漂移项 — **verify**: 测试夹具双书——配套→exit 0；改字段名→exit 1 且输出含该字段名；删路径→exit 1 且输出含该路径
- [ ] 1.3 `KNOWN_DIVERGENCES` 基线清单（每条带 reason），基线之外才红 — **verify**: 基线内的已知差异不红；新增未登记差异必红
- [ ] 1.4 坐标纪律：以 paas-tide 为根；law-bench 缺失时显式 `SKIP: producer source not found` — **verify**: 临时移动 law-bench 路径后闸输出 SKIP（不伪造绿）
- [ ] 1.5 闸自身单测（`scripts/bench-contract-parity.test.mjs`）进 CI — **verify**: `node --test` 该文件全绿

## 2. 配置解析合并

- [ ] 2.1 `lib/bench-config.js`：`resolveBenchConfig(env)` 单源（BENCH_URL + proposal/machine 两凭据面 + domain） — **verify**: 单测覆盖四组合（url 缺失/machine 缺 token/proposal 缺 token/齐备）
- [ ] 2.2 `resolveConfig`/`resolveOpsConfig` 改薄包装 delegate，行为逐字段一致 — **verify**: 两 client 既有测试全绿（零改动断言）
- [ ] 2.3 全仓 grep 确认无第二份 `BENCH_URL` 解析 — **verify**: `grep -rn "BENCH_URL" lib/` 只命中 bench-config.js 与注释

## 3. facet 客户主视图最小补齐

- [ ] 3.1 `facet/web/src/` `BenchResourcesSection`：按域卡片（已发布概念数、覆盖率、可见性徽标），复用既有 Card/StatusPill — **verify**: 组件测试：三域夹具渲染计数正确；不可见域不出现
- [ ] 3.2 未接入态：bench 端点未配置时如实显示（不渲染空表） — **verify**: 未配置夹具 → 「未接入」文案；不发起请求
- [ ] 3.3 数据源接既有 distribution 摘要端点（经 facet 代理或直连 + 配置门，按 Open Question 就近选） — **verify**: 配置后真实数据渲染；复算覆盖率与 payload 一致

## 4. CI 与收口

- [ ] 4.1 CI workflow 加闸 step（per-change；与既有 check 同批） — **verify**: 故意改一字段推 CI → 该 step 红并指名
- [ ] 4.2 green baseline 证据落 notes/（parsed counts + 退出码） — **verify**: notes 文件存在、可复跑
- [ ] 4.3 `openspec validate bench-contract-parity --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 bench-contract-parity

## Workflow follow-up

- `check_domain_render_parity` 恒红事件（2026-12-10 实测）已作为反例写进 proposal/design；本闸验收必须包含「能跑绿」证明。
- registry 的 openspec 根归并留下轮，不在本 change。
