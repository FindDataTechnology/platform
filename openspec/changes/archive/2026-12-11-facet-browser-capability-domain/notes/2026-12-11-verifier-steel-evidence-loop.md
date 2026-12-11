# 2026-12-11 — 验证岗 Steel 证据闭环：真跑通（含 dashboard 可见）

## 结论：goal 核心验收达成
「验证岗用本地/云端 Steel 跑验收 → 截图证据 → 组织化存储 → dashboard 可见」——整条闭环真跑通。

## 链路（全实测通）
1. **验证岗工具 = `tide-regate.mjs`**（`gateProbesOf` 内建 Steel 支持：设 `FACET_BROWSER_BASE_URL` 即用真 Steel 跑 browser-steps 断言）。
2. 实测：造 task `steel-verify-demo`（acceptance: browser-steps goto facet 读面 + screenshot），
   `FACET_BROWSER_BASE_URL=http://127.0.0.1:3100 FACET_BROWSER_OWNER=owner@local node scripts/tide-regate.mjs steel-verify-demo`
   → `acceptance: pass`，gate 事件带 `artifacts:[{kind:screenshot, path:"owner@local/.../step-1.png", bytes:516822}]`。
3. 证据落盘：`<FACET_EVIDENCE_DIR>/<owner>/<run>/step-N.png + manifest.json`（组织化，按 task/owner）。
4. **dashboard 可见**：buildTideTasks 从 task.gate 事件投影 evidence[]，TideBoardPage evidence 列渲染缩略图 + 链接（Steel 跨源开 live 页截图验证：steel-verify-demo 行 evidence 列有真缩略图）。

## 使用（生产/本地验证岗）
设三 env 即可让验证岗用 Steel：
- `FACET_BROWSER_BASE_URL`（facet broker，含 /api/browser/run）—— **关键开关**
- `FACET_BROWSER_OWNER`（跑 steps 的身份）
- facet 侧：`STEEL_BASE_URL`（本地 :3000 或集群 fd-prod/steel）
- 证据根：`FACET_EVIDENCE_DIR`（默认 <DATA_ROOT>/evidence）

本地 Steel 与远程集群 Steel 都实测 pass（goto + screenshot + assertText）。

## 遗留
- **video**：需 Steel session 以 record 模式创建（当前 screenshot 可靠，video 后续增强）。
- **默认开启**：tide-dispatch/tide-regate 需部署侧设 `FACET_BROWSER_BASE_URL` 才走 Steel；未设则 browser-steps 恒 unknown（诚实）。建议生产 gate 进程 env 配上。
- **批量**：对每个 done 的 change 跑一遍验证岗出证据 = dashboard 列全绿，是 goal「完成所有 change 都有证据」的批量活。
