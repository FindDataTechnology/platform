## 1. 客户端（读函数 + 回写扩展）

- [x] 1.1 `lib/bench-ops-client.js` 加 `listVerdicts()` / `getVerdict()` / `listRulers()` 三个函数，沿用既有 `transport=` 注入缝与错误分类（补齐 `not_deployed` 类：对端 404 与「没有结论」必须分开）；验证：`node --test scripts/test-bench-ops-client.mjs` 新增用例全绿
- [x] 1.2 `recordRun()` 增可选 `verdict` **嵌套对象**（`ruler_kind`/`ruler_key`/`ruler_digest`/`gate`/`outcome`），不传时请求体逐字节不变；嵌套而非平铺的原因写在代码里：`outcome` 这个名字已被**运行结局**占用（ok/partial/failed/skipped），与评测结局（pass/fail/inconclusive）是两套词汇，平铺会让一次运行 ok 悄悄变成结论 pass。验证：契约测试断言旧调用请求体不变 + 两套词汇不合并
- [x] 1.3 本地闭集校验：`gate` 四值、`outcome` 三值，未知值在客户端即拒（不等到对端）；验证：传 `"better-than"` 得结构化拒绝

## 2. MCP 工具注册

- [x] 2.1 `server/bench-ops-mcp.js` 注册 `bench_verdict_list` / `bench_verdict_get` / `bench_ruler_list`（与既有工具同源同凭据）；验证：`tools/list` 能列出，缺凭据时调用返回指名环境变量的结构化错误
- [x] 2.2 `bench_run_report` 的 inputSchema 增可选 `verdict` 对象（五个必填子字段，enum 由 `VERDICT_GATES`/`VERDICT_OUTCOMES` 生成），描述写明四道门与三态；验证：`tools/list` 回读 schema 含该对象且旧字段描述不变
- [x] 2.3 三态透传断言：假对端返回 `inconclusive` 时工具原样返回，不折叠；验证：契约测试

## 3. REST 读路由

- [x] 3.1 `GET /api/tuning/verdicts` 返回结论摘要 + `subjects[]` 逐对象汇总（最新结论、baseline 引用、`comparison` 三态、`delta`、`provisional`、`asOf`）；一次拉取后本地按 `user_presets`/`custom_skills`/`skill_candidates` 过滤（这三张表无 owner 列，只有 `skill_candidates` 有 `proposed_by` —— 除了那里，过滤是**按 cell 单用户语义**如实不按邮箱）。验证：`scripts/test-tuning-verdict-routes.mjs` 8 例（越权对象不出现、未知/不属于本域的 key 不出现）
- [x] 3.2 对端不可达 / 404 时如实报因（区分「该面未上线」与「没有结论」）；验证：注入失败 transport 的用例

## 4. 记分卡读区

- [x] 4.1 `/tuning` 增「对象记分卡」区块：按对象汇总行（`comparison` 三态 + `delta`）+ 明细列表、`provisional` 明示、`inconclusive` 与失败分列；验证：**没有组件测试先例**（仓内 `*.test.tsx` 为零），改用 typecheck + 生产构建 + 五种 locale 齐备做验证；行为由后端 11 例覆盖。若未来建组件测试基建，补这四态的渲染用例
- [x] 4.2 零对象空态给出可达下一步；验证：空态用例断言出现真实入口而非「暂无数据」
- [x] 4.3 纯读断言：路由只 `prepare` `SELECT` 形状的语句（无 INSERT/UPDATE/DELETE），且不触发任何评测；验证：`test-tuning-verdict-routes.mjs` 的「no write-shaped query」用例逐条匹配 `^SELECT`

## 5. 两侧同片验收

- [x] 5.1 真机验收（2026-11-18）：
  - 出片前：pod 内 `GET /verdicts` → **404**（路由不存在）。
  - 上产后：同一请求 → **401** `缺少机器凭据：X-Consumer-Token`（路由存在、鉴权生效）。
  - 带临时 fleet token：`/verdicts` 返回 7 条结论（含 `subject_kind`/`gate`/`outcome`/`provisional`）、
    `/verdicts/{id}` 返回逐条判据、`/rulers` 返回 88 把尺子带 digest。
  - 验收用的临时消费者与写入的结论行已清理（consumers 回到 3、eval_runs 回到 16）。
  - 期间挖出并修掉一个真机缺陷：生产 `eval_runs` 无主键导致启动 CrashLoop（见 law-bench-internal `fix-ensure-schema-lock-masking` 的 `_PK_REPAIRS`）
- [x] 5.2 `bench_proposal_submit` 与既有 `bench_run_report` 调用零回归；验证：既有 14 例契约测试全绿（新加 23 例共 37）
