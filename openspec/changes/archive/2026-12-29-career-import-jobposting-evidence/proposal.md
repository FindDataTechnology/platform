---
stories:
  - us-a-import-jobposting
---

# career 故事证据：agent 导入岗位即归一化并挂主体锚（fd-recruitment-mcp 兼容入口）

## Stories

- us-a-import-jobposting

## Why

career 蓝图里 `us-a-import-jobposting` 已是 ready，但它没有挂任何载体 change，两条 Given/When/Then 场景也没有被任何 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

实现本体在兄弟仓 `fd-recruitment-mcp`（`origin/main` = `0b13d2d8e78a2fde5071e7c224606611fa808917`，2026-12-12）：

- `server.preview_job_posting(text, source, capture_mode)` / `server.import_job_posting(draft_id, confirm=True)` / `server.get_job_posting(job_id)`：把用户合法拿到的 BOSS 粘贴文本（`manual_paste`）或领英用户导出（`user_export`，Jobs.csv）一次归一为 `JobPosting` 并幂等落库，保留溯源（`source` / `capture_mode` / `captured_at` / `raw_hash` / `job_id`、导出 URL 解析的 `source_job_id`）；
- `models.JobPosting` + `compat_entry`：未知薪资存 `null`（不估算），只有品牌名（如云帆科技）时 `company_anchor=unresolved`；
- `sources.official_api_stub` / `reject_unlawful` / `linkedin_local_mcp(_jobs)`：无凭据 / 无端点 / 访问模式不合规返回 `auth_required` / `local_tool_unreachable` / `unlawful_access_mode` 等结构化错误，不伪造岗位（README 同口径）。

本仓缺的是 change 侧场景声明、真跑判据（跑兄弟仓真实入口 + 带日期回执）与蓝图侧 `links.changes` 双侧登记。本 change 只补故事证据载体与可复跑场景判据，不重复实现兄弟仓行为，不改故事正文与 ready 状态。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-import-jobposting.acc-a-import-1` / `acc-a-import-2`），target 指向 `node scripts/test-career-stories.mjs --story us-a-import-jobposting --scenario <id>`。
2. `scripts/test-career-stories.mjs`：新增两条场景判据——定位兄弟仓 `fd-recruitment-mcp`（`FD_RECRUITMENT_MCP_ROOT` 可覆盖，默认 `~/finddata/fd-recruitment-mcp`），跑它的 pytest 场景用例 + `scripts/probe-recruitment-import-jobposting.py` 真调 `preview/import/get` 与降级面，并核对 `receipts/import-jobposting-2026-12-29.json` 回执口径。
3. `scripts/probe-recruitment-import-jobposting.py`：真跑探针（临时 SQLite `FD_RECRUITMENT_DB`，不写兄弟仓库、不发外网请求；`--capture-receipt` 可复现回执）。
4. `receipts/import-jobposting-2026-12-29.json`：2026-12-29 从 `fd-recruitment-mcp` `origin/main` 的 `git archive` 隔离副本真跑采集（含提交号与关键文件 sha256）。
5. `specs/career-import-jobposting-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
6. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-a-import-jobposting` 双侧登记（`links.changes` 挂本 change，版本 12→13；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-a-import-1`：真调 `fd-recruitment-mcp` 生产入口。BOSS 粘贴文本（`fixtures/boss_job_page_paste.txt`）→ `preview_job_posting(..., "boss", "manual_paste")` 返回 `status=ok` + 归一化 `JobPosting`（五核心字段齐、`raw_hash==job_id==sha256(原文)`、`captured_at` 可解析、`source/capture_mode` 在）→ `import_job_posting(confirm=True)` 返回同一 `job_id` 且幂等 → `get_job_posting` 读回一致；只有品牌名（云帆科技）时 `company_anchor=unresolved`，`salary_min/salary_max=null`；面议短粘贴 `salary_text=null` 且 salary min/max 显式 null；领英导出单条 → `source_job_id=3901234567`、`captured_at` 在、未知薪资不估算；批量导出仍 `rejected/single_job_only` 不造岗位。
- `acc-a-import-2`：无凭据 `official_api_stub("linkedin")` → `degraded/auth_required`；BOSS 官方 API 与 `reject_unlawful("scrape" | "login" | "batch")` → `rejected/unlawful_access_mode`；本地 MCP 端点不可达（`127.0.0.1:1` + 600 token 文件）→ `degraded/local_tool_unreachable`（`jobs` 键不得出现）；`preview_job_posting` 传 `official_api` / `local_mcp` 模式 → `rejected/invalid_payload` 且无 `job/draft_id`；以上尝试后库内 `job_postings=0`、`import_drafts=0`，来源注册表不夹带岗位。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图场景写「`source_id + fetched_at`」：实现字段真源（2026-12-12 产品侧裁决的归一化最小集）是 `job_id`（manual_paste 无平台真 id 时由 `raw_hash` 派生）/ `source_job_id`（user_export 从 URL 解析）与 `captured_at`，另有 `source` / `capture_mode` / `raw_hash` 溯源三件套。回执 `field_mapping` 显式登记该对应。
- 蓝图场景 Given 写「粘贴文本或导出 JSON」：已接线形态是 BOSS 粘贴文本（`manual_paste`）与领英用户导出 `Jobs.csv`（`user_export`）；字面 JSON 导出文件未接 `preview_job_posting`（传 JSON 不会解析出岗位），此处如实记漂移、不伪造支持。
- `user_export` 载荷的未知薪资不写 `salary_min/salary_max` 键（`JobPosting` 构造默认 None、落库读回保持缺键）；`manual_paste` 显式写 `null`。判据按 null/缺键皆视为未知，不估算。

## Non-goals

- 不把蓝图故事状态改成 verified（由 Tide gate / story verdict 按证据判定）。
- 不修改兄弟仓 `fd-recruitment-mcp` 的代码或测试；回执固定到 `origin/main` 提交 `0b13d2d8e78a2fde5071e7c224606611fa808917`。
- 不联网、不接触真实招聘账号/凭据；探针只用临时 SQLite 库与本地 fixture，端点不可达用 `http://127.0.0.1:1/mcp`。
- 不在本仓重复实现 `fd-recruitment-mcp` 的解析/存储逻辑，也不新增宿主 HTTP 路由或 RBAC 清单条目。