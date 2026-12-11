# Tasks

## 1. 契约对拍闸（green baseline 先行）

- [x] 1.1 `scripts/bench-contract-parity.mjs`：静态提取消费方路径/字段/认证面（`lib/bench-proposal-client.js`、`lib/bench-ops-client.js`）与生产方路由/模型（`law-bench/src/web/routes/distribution.py` 装饰器路径 + Pydantic 字段） — **verify**: 输出两行 parsed counts（客户端路径数 / 生产方路由数），两侧都被真实读到（非零计数）
  - 实测：`client paths 10 (proposal 2 / machine 8) · client bodies 5 · producer routes 27`（含 console.py 的会话面 `/api/d/` 4 条）。
  - 偏离 design 的一处事实：生产方**没有 Pydantic 模型**（`distribution.py` 直接 `request.json()` + `payload.get("…")`），所以「模型字段集」取的是 handler 实际读取的键集（比模型更严：模型有但 handler 不读的字段，客户端发了也没用）。理由写进脚本 `parseProducer` 头注释。
- [x] 1.2 三类断言：路径存在 / 字段子集 / 认证面匹配；失败指名漂移项 — **verify**: 测试夹具双书——配套→exit 0；改字段名→exit 1 且输出含该字段名；删路径→exit 1 且输出含该路径
  - 三个 drill 各一条测试：`字段漂移…指名 note`、`路径漂移…指名该路径`、`认证面漂移…指名两个头`。
- [x] 1.3 `KNOWN_DIVERGENCES` 基线清单（每条带 reason），基线之外才红 — **verify**: 基线内的已知差异不红；新增未登记差异必红
  - 两条：`submitted_by`（`/proposals`）、`verdict`（`/runs`）。`基线之外才红` 一条测试同时钉两侧（已知差异 → 绿；同形态未登记字段 → 红）。
- [x] 1.4 坐标纪律：以 paas-tide 为根；law-bench 缺失时显式 `SKIP: producer source not found at <path>` — **verify**: 临时移动 law-bench 路径后闸输出 SKIP（不伪造绿）
  - 验证方式：`--root` 指向一份不含生产方的临时树（不动维护根里的真仓），输出 `SKIP: producer source not found at …` 且 exit 0 —— SKIP 是「本机没有这个仓」，不是「契约一致」，所以它必须是一行字面说明而不是一句 OK；且 SKIP 之前先判客户端自检（掏空 ops client → 仍是 `SELF-CHECK FAILED`，不因 SKIP 放过）。`PRODUCER_ROOTS = ["", ".."]`（仓内 → 维护根兄弟）；`不读旧 checkout` 测试用一份矛盾的 `paas/` 幻影证明它不被读。
- [x] 1.5 闸自身单测（`scripts/bench-contract-parity.test.mjs`）进 CI — **verify**: `node --test` 该文件全绿
  - 23/23；文件在 `scripts/`，`scripts/*.test.mjs` 已在 `unit-shard.mjs` 的 `UNIT_DIRS` 里（`scripts` 的 `f.endsWith(".test.mjs")` 分支）。

## 2. 配置解析合并

- [x] 2.1 `lib/bench-config.js`：`resolveBenchConfig(env)` 单源（BENCH_URL + proposal/machine 两凭据面 + domain） — **verify**: 单测覆盖四组合（url 缺失/machine 缺 token/proposal 缺 token/齐备）
  - 形状：`{ url, domain, mode, fleetRef, proposalToken, machineToken }`（未判定），两个 face 判定在 `resolveProposalFace` / `resolveMachineFace`。四组合见测试 `resolveConfig/resolveOpsConfig：四组合…`。
- [x] 2.2 `resolveConfig`/`resolveOpsConfig` 改薄包装 delegate，行为逐字段一致 — **verify**: 两 client 既有测试全绿（零改动断言）
  - `node --test scripts/test-bench-proposal-client.mjs scripts/test-bench-ops-client.mjs` → 73/73。两条 message 逐字保留（含 ops 的「另一枚值顶不上」那句），坏模式名仍只由提案面拒绝。
- [x] 2.3 全仓 grep 确认无第二份 `BENCH_URL` 解析 — **verify**: `grep -rn "BENCH_URL" lib/` 只命中 bench-config.js 与注释
  - `grep -rn "String(env.*BENCH_URL" lib/` 只命中 `lib/bench-config.js`；`lib/bench-turn-writeback.js` 只在注释里提到它。测试 `无第二份 BENCH_URL 解析` 把这条钉成判据（不是一次性 grep）。

## 3. facet 客户主视图最小补齐

- [x] 3.1 `facet/web/src/` `BenchResourcesSection`：按域卡片（已发布概念数、覆盖率、可见性徽标），复用既有 Card/StatusPill — **verify**: 组件测试：三域夹具渲染计数正确；不可见域不出现
  - 判定全部在 `facet/web/src/lib/bench-resources.ts`（纯函数，`node --test` 直测 9 条）；组件是薄壳，徽标复用共享 `StatusPill`，不新造 pill。
- [x] 3.2 未接入态：bench 端点未配置时如实显示（不渲染空表） — **verify**: 未配置夹具 → 「未接入」文案；不发起请求
  - `resolveBenchOverviewUrl` 返回 null 即 `not-connected`，**不发请求**；测试钉住 standalone 未配置 → null。
- [x] 3.3 数据源接既有 distribution 摘要端点（经 facet 代理或直连 + 配置门，按 Open Question 就近选） — **verify**: 配置后真实数据渲染；复算覆盖率与 payload 一致
  - 数据源 = 生产方匿名总览 `GET /api/public/overview`（`law-bench/src/web/routes/public_overview.py`：只投影 `ontology_publications` 最新行，正合 spec「只列已发布」）。直连 + 配置门（`VITE_BENCH_BASE_URL`，同 origin 走代理相对路径）。合计由行复算（`totals`），覆盖率三态分计、`ratio` 可手算复核。
  - 事实注记：该总览**今天不带对齐计数**（`counts.alignment`），所以覆盖率如实显示「未取得」而非编造；payload 一旦带上，`coverageOf` 即读数（两条测试分别钉住有/无）。

## 4. CI 与收口

- [x] 4.1 CI workflow 加闸 step（per-change；与既有 check 同批） — **verify**: 故意改一字段推 CI → 该 step 红并指名
  - `.github/workflows/ci.yml` `gates` job：`Bench cross-repo contract parity`（紧随 `Capability-check writer facts`；不依赖 `npm ci` 产物，纯 node 内置模块）。
  - 诚实边界：GitHub runner 上没有卫星仓 `law-bench` → 该 step 打 `SKIP`，此时**只判客户端那半**（6 条必需路径 + 解析下界；`生产方缺失但客户端解析塌陷` 一条测试钉住它照样红）。跨仓那半（路径/字段/认证面）只在有维护根的机器上全量跑（本地 / tide gate）。「改字段→红且指名」因此以 `--root` 夹具在本地验证，不是靠 CI 造漂移。
- [x] 4.2 green baseline 证据落 notes/（parsed counts + 退出码） — **verify**: notes 文件存在、可复跑
  - `openspec/changes/bench-contract-parity/green-baseline.md`（本变更目录内，不新开 `notes/` 顶层目录）：三条命令 + 真实输出 + 退出码，含 73/73 的 resolver 零回归证据。
- [x] 4.3 `openspec validate bench-contract-parity --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 bench-contract-parity
  - `validate --strict` → `Change 'bench-contract-parity' is valid`（exit 0）。
  - **归档未做**：归档会把 spec delta 并入 `openspec/specs/` 并把 change 移入 `archive/`，那是 tide 结算（gate 之后）的动作；本 turn 只交可判的树。

## Workflow follow-up

- `check_domain_render_parity` 恒红事件（2026-12-10 实测）已作为反例写进 proposal/design；本闸验收必须包含「能跑绿」证明。
- registry 的 openspec 根归并留下轮，不在本 change。
