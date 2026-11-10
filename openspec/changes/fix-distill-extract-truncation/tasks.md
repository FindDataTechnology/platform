## 1. 先让截断可见（不改行为）

- [ ] 1.1 在服务端按 sidecar 回传的 `llm_calls[]` 判定「可能截断」：存在 `stage=coding_extract`、`ok!=false`、`completion_tokens >= 阈值`（默认 `max_tokens*0.98`，可配 `FD_MEMORY_EXTRACT_CEILING_RATIO`）。verify：单测构造三条 llm_calls（未触顶 / 恰好触顶 / 超触顶），断言判定分别为 false/true/true，且 `ok:false` 的调用不参与判定
- [ ] 1.2 指标面新增 `distill.truncated`：`{runs_with_truncation, runs, ratio, threshold}`。verify：单测喂 2 次触顶 + 3 次正常，断言 ratio=0.4；`threshold` 反映当前配置
- [ ] 1.3 每次运行的 log 行追加 `trunc=yes/no`，仅此一处改动、不改任何控制流。verify：跑既有蒸馏夹具，断言日志行含 `trunc=` 且既有断言（页数、游标、budget）全部不变

## 2. 截断时退避而不是沉默

- [ ] 2.1 检测到截断时对半拆批重发（最多一次）；两半都触顶则记 `last_error="extract_truncated"`、`gaps+=1`。verify：单测构造「一次调用即触顶」的 sidecar，断言该批次被拆成两次调用、第二次不再触顶时产出正常落库
- [ ] 2.2 截断失败时**不写 cursor**。verify：单测断言拆批后仍触顶的运行结束后 `note_cursor`/`handoff_cursor` 未前进；同一批材料在下一轮被重新提交（第二次 distillNow 的 items 与第一次相同）
- [ ] 2.3 未触顶的空产出仍推进游标且不记 gap。verify：单测构造「返回空数组且未触顶」，断言游标前进、`gaps` 不变
- [ ] 2.4 卡死保护：同一批次连续 `gaps >= FD_MEMORY_EXTRACT_TRUNCATED_MAX_GAPS`（默认 3）时，游标越过该批并记 `last_error="extract_truncated_skipped"`。verify：单测连跑 3 轮，断言第 3 轮后游标越过该批且错误码为 skipped 而非 truncated

## 3. 摊薄的依据（不改参数，只出结论）

- [ ] 3.1 用 1.2 的指标与 7.1 的 stage 分布，产出「每条材料成本」的实测表（当前 CHUNK=2 vs 假设 chunk=8/20）。verify：表格里每个数字都能指到具体的 stage 累计值与 items 总数
- [ ] 3.2 若触顶比例 < 5%，写出可否加大 `CHUNK` 的结论与目标值；若 ≥5%，结论必须是「先降低触顶，不加分片」。verify：结论引用 1.2 的真实比例数字，而不是阈值假设

## 4. 收尾

- [ ] 4.1 全量测试与 `npm run leak-check` 通过。verify：`npm test` 全绿、leak-check 退出码 0
- [ ] 4.2 更新 `docs/distill-cost-tuning.md`：把「假设的杠杆」与「实测的杠杆」并列保留，结论以实测为准。verify：文档中出现的数字与 3.1 的表一致
- [ ] 4.3 `openspec validate fix-distill-extract-truncation --strict` 通过。verify：退出码 0
