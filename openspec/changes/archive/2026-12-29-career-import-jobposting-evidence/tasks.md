# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/career.yaml` 为 `us-a-import-jobposting` 登记 `links.changes: [career-import-jobposting-evidence]`，蓝图 version 12→13、updated 2026-12-29 并追加 history v13（故事正文、两条验收场景与 `status: ready` 不变）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/career-import-jobposting-evidence/spec.md`，以可跑命令声明覆盖 `acc-a-import-1` / `acc-a-import-2`
- [x] 1.3 新增 `scripts/probe-recruitment-import-jobposting.py`：以临时 SQLite `FD_RECRUITMENT_DB` 真调兄弟仓 `fd-recruitment-mcp` 的生产入口（`preview_job_posting` / `import_job_posting` / `get_job_posting` 与 `sources.official_api_stub` / `reject_unlawful` / `linkedin_local_mcp(_jobs)`），不发外网请求、不写兄弟仓工作树
- [x] 1.4 新增 `receipts/import-jobposting-2026-12-29.json`：2026-12-29 从兄弟仓 `origin/main`（`0b13d2d8e78a2fde5071e7c224606611fa808917`）的 `git archive` 隔离副本真跑采集，登记提交号、commit_date 与 10 个关键文件 sha256，以及 `field_mapping` 与诚实边界
- [x] 1.5 在 `scripts/test-career-stories.mjs` 新增 `us-a-import-jobposting` 两条场景判据：定位兄弟仓（`FD_RECRUITMENT_MCP_ROOT` 可覆盖，默认 `~/finddata/fd-recruitment-mcp`）、跑其 pytest 场景用例（acc-1 6 条 / acc-2 5 条）+ Python 真跑探针 + 校验带日期回执口径

## 2. 已跑验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-a-import-jobposting --scenario acc-a-import-1` — `pass`（exit 0）：pytest `6 passed in 1.08s`；probe 输出 `preview/import 归一化 JobPosting：manual_paste job_id=raw_hash/captured_at 在、公司锚 unresolved、薪资 null；user_export source_job_id=3901234567；批量导出拒绝不造岗位`；回执 `2026-12-29` / `fd-recruitment-mcp@0b13d2d`
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-import-jobposting --scenario acc-a-import-2` — `pass`（exit 0）：pytest `5 passed in 1.00s`；probe 输出 `无凭据→auth_required；BOSS 协议禁止/代爬代登录批量→unlawful_access_mode；本地端点不可达→local_tool_unreachable；preview 非法模式 rejected；库内 0 岗位 0 草稿`；回执错误码与 0 岗位一致
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs career-import-jobposting-evidence` — `2 scenario declaration(s) valid`（exit 0）
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` — `OK — 23 story(ies), version 13`，`✔ strict 通过`（exit 0）；全仓 `changes --strict` 仍为基线既有 10 处违反（facet-bench-observation-* / add-bench-observation / mobile-cloud-dev-agent-device-evidence / zhiyantai-internal 仓不可读），未涉及本 change
- [x] 2.5 `/opt/homebrew/bin/openspec validate career-import-jobposting-evidence --strict` — `Change 'career-import-jobposting-evidence' is valid`（exit 0）
- [x] 2.6 `biome check scripts/test-career-stories.mjs` — `Checked 1 file ... No fixes applied`（0 errors，exit 0）；`python3 -m py_compile scripts/probe-recruitment-import-jobposting.py` — 通过；`git diff --check` — 无输出（exit 0）
- [x] 2.7 兄弟仓关键文件 sha256 与回执 `subject.file_hashes` 一致（`origin/main` 归档副本与本地检出树内容一致；工作树仅含未跟踪的 `.facet*` 会话文件）

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图场景文案写 `source_id + fetched_at`：实现字段真源为 `job_id` / `source_job_id` + `captured_at`（另有 `source` / `capture_mode` / `raw_hash`），回执 `field_mapping` 显式登记对应；不伪造缺失字段（判据断言 `field_mapping` 与 `honest_notes` 登记、观测载荷不含 `source_id`/`fetched_at`）
- [x] 3.2 蓝图场景 Given 写「粘贴文本或导出 JSON」：已接线实现是 BOSS 粘贴文本（`manual_paste`）与领英用户导出 `Jobs.csv`（`user_export`）；字面 JSON 导出文件未接 `preview_job_posting`，按漂移如实登记，不伪造支持（探针实传 JSON 得 `rejected/invalid_payload`，回执 `json_export_unsupported` + `honest_notes` 登记，判据断言）
- [x] 3.3 `user_export` 载荷未知薪资不写 `salary_min/salary_max` 键（构造默认 None、读回保持缺键）；`manual_paste` 显式写 `null`；判据把 null/缺键都视为未知，不估算（探针断言 export 缺键 + 构造默认 None，判据断言 preview/import/get 缺键与 manual_paste 显式 null）
- [x] 3.4 故事 `status` 保持 `ready`，不改 `product-blueprints/*.yaml` 的验收正文，不把故事手改成 verified；是否升 verified / 归档留给流程门

## Workflow follow-up

- 归档 `career-import-jobposting-evidence` 时按流程将 `specs/career-import-jobposting-evidence/spec.md` 合并到 `openspec/specs/`。
- 兄弟仓 `fd-recruitment-mcp` 的导入行为或 fixture 变化时，重新采集带日期回执并更新 `receipts/` 与判据。
- 若要闭合 `source_id/fetched_at` 与「导出 JSON」两处命名/形态漂移，需在兄弟仓单独提 change 并更新蓝图验收文案，本包不越界修改。