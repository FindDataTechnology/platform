# career-import-jobposting-evidence Specification

## Purpose

为 career 蓝图的 ready 故事 `us-a-import-jobposting` 提供可复跑的验收证据载体：以兄弟仓 `fd-recruitment-mcp` 的 `preview_job_posting` / `import_job_posting` / `get_job_posting` 与 `sources` 降级面真实入口为证据源（临时 SQLite、不发外网请求），覆盖归一化 `JobPosting` 幂等导入、主体锚与未知薪资 `null` 口径、无凭据/无端点/不合规访问模式的结构化拒绝与不造岗位，并登记蓝图场景文案与实现字段/形态之间的诚实边界。

## ADDED Requirements

### Requirement: career 的 ready 故事 us-a-import-jobposting 以 fd-recruitment-mcp 真实入口的导入输出与结构化拒绝为证据源

career 蓝图的 `us-a-import-jobposting` SHALL 以兄弟仓 `fd-recruitment-mcp`（`origin/main` = `0b13d2d8e78a2fde5071e7c224606611fa808917`，2026-12-12）的 `preview_job_posting` / `import_job_posting` / `get_job_posting` 与 `sources` 降级面的真实调用为证据对象；判据 MUST 可执行（node 探针跑兄弟仓 pytest 场景用例 + Python 真跑探针，临时 SQLite 库、不发外网请求），并核对本 change 带日期回执；字段缺溯源、薪资估算成 0、品牌名主体锚未 unresolved、自动抓取伪造岗位时 MUST 具名报红。

#### Scenario: 粘贴文本或用户导出导入为归一化 JobPosting 并挂主体锚

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-import-jobposting --scenario acc-a-import-1`
- **THEN** 退出 0：BOSS 粘贴文本经 `preview/import/get_job_posting` 返回归一化 `JobPosting`（title/company_display_name/location/salary_text/description 齐、`source=boss`、`capture_mode=manual_paste`、`raw_hash==job_id==sha256(原文)`、`captured_at` 可解析），导入幂等且读回一致；只有品牌名（云帆科技）时 `company_anchor=unresolved`；未知薪资（含面议 `salary_text=null`）`salary_min/salary_max=null` 不估算；领英用户导出单条 `source_job_id=3901234567`、`captured_at` 在、未知薪资不估算；批量导出被拒 `single_job_only` 不造岗位

#### Scenario: 无凭据/无端点/访问模式不合规的自动抓取返回结构化错误且不伪造岗位

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-import-jobposting --scenario acc-a-import-2`
- **THEN** 退出 0：领英官方 API 无凭据返回 `degraded/auth_required`；BOSS 官方 API 与代爬/代登录/批量模式返回 `rejected/unlawful_access_mode`；本地只读桥端点不可达返回 `degraded/local_tool_unreachable`（回包无 `jobs`）；`preview_job_posting` 传 `official_api`/`local_mcp` 模式返回 `rejected/invalid_payload` 且无 `job/draft_id`；失败尝试后 SQLite 库内 `job_postings=0`、`import_drafts=0`，来源注册表不夹带岗位

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs career-import-jobposting-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/career.yaml` 的 `us-a-import-jobposting` 的 `links.changes` 含 `career-import-jobposting-evidence`，且 status 仍为 ready

#### Scenario: 诚实边界的命名/形态漂移与未知薪资口径可复核

- **WHEN** 运行 `node scripts/test-career-stories.mjs --story us-a-import-jobposting --scenario acc-a-import-1`
- **THEN** 退出 0：回执 `field_mapping` 显式登记 `source_id→job_id/source_job_id` 与 `fetched_at→captured_at`，观测载荷不伪造 `source_id`/`fetched_at`；`user_export` 未知薪资在 preview/import/get 均保持 `salary_min`/`salary_max` 缺键、`manual_paste` 显式 `null`（判据按 null/缺键皆视为未知，不估算）；字面 JSON 导出传入 `preview_job_posting(..., "linkedin", "user_export")` 返回 `rejected/invalid_payload` 且无 `job/draft_id`（仅接 `Jobs.csv`），回执 `honest_notes` 登记命名漂移、CSV 形态与 JSON 未接