---
name: tide-evidence
description: 把 GitHub Actions 的 E2E/CI 原始材料经受管映射导入 Tide verify 证明、读客户证据与映射状态。当用户问 CI 证据怎么进 Tide、verify-evidence-bundle 为什么被 gate 拦、映射文件怎么写/校验/映射、或在看板哪里看证据和映射时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(node:*)
license: MIT
metadata:
  author: finddata
  version: "1.17.0"
---

# CI 原始材料 → Tide verify 证明（tide-evidence）

> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

## 什么时候读这份

- 用户问「GitHub Actions 跑出来的截图/视频/日志，怎么变成 Tide 的 verify 证明」；
- `tide-regate` 或 gate 卡在 `verify-evidence-bundle` / `evidence_provenance_failed`；
- 需要新建、评审、校验或映射 `openspec/changes/<change>/notes/verify-evidence-map.json`；
- 想在 Tide 看板看客户证据（`#/tide?view=evidence`）或受管映射（`#/tide?view=mappings`）。

## 三层解耦（先讲清再动手）

1. **CI 只产原始材料**：复用 `.github/workflows/e2e-raw-evidence.yml` 上传 artifact，不写 Tide 的 verdict/客户视图/change id，也不要求产物里有任何 Tide 文件。
2. **Tide 导入层只验来源**：`tide-import-raw-evidence.mjs` 把 GitHub run 的 artifact 落到 `.tide/evidence-raw/<change>/github-<runId>-<artifact>/`，写 `import-receipt.json`（`ci-evidence-raw-import/1`：run/commit/文件 sha256+bytes）。不在这一层写 gate 路径。
3. **Tide 映射层受管**：映射关系固定在 `openspec/changes/<change>/notes/verify-evidence-map.json`（schema `verify-evidence-map/1`，随 change 进仓可评审）；映射器按规则把 raw 文件编译成 `verify-evidence-bundle/1`，gate 与看板消费同一个 bundle。

## 一步步做

```sh
# 1 导入原始材料（先对齐 workspace HEAD 与 CI 实际测试 commit）
node scripts/tide-import-raw-evidence.mjs --repo <owner/repo> --run-id <runId> --change <change> --workspace <worktree>

# 2 从 raw 清单生成 DRAFT 映射（覆盖每个 raw 文件；verdict=blocked，媒体默认 internal）
node scripts/tide-map-evidence.mjs --raw <raw-dir-or-import-receipt.json> \
  --init-map <worktree>/openspec/changes/<change>/notes/verify-evidence-map.json \
  [--change <change>] [--title "…"] [--replace]

# 3 人工改映射：确认场景语义、evidenceMode/note、visible/visibility、customerView，再把 verdict 改成 pass

# 4 干跑（省略 --map 自动读规范路径；只输出解析结果，不落盘）
node scripts/tide-map-evidence.mjs --raw <raw> --workspace <worktree> --check

# 5 映射构建 bundle（走 gate 路径，可按需同时写 evidence root）
node scripts/tide-map-evidence.mjs --raw <raw-dir-or-import-receipt.json> \
  --workspace <worktree> [--evidence-root "$FACET_EVIDENCE_DIR"] [--replace]

# 6 列映射状态（校验/规则数/是否已映射）
node scripts/tide-map-evidence.mjs --list-mappings --workspace <worktree>
```

## 看板在哪看

- 客户可见证据：`#/tide?view=evidence`（`GET /api/tide/evidence-bundles` / `evidence-bundle`）；只投影 `customerView.visible=true` 且 `visibility="customer"` 的产物，篡改/缺 provenance 直接 409/跳过。
- 受管映射：`#/tide?view=mappings`（`GET /api/tide/evidence-mappings`）；每个 change 显示生命周期（草稿 / 未映射 / 已映射 / 已过期 / 映射无效 / 缺解析快照）、场景与规则（`match → kind`、可见性）、解析统计与错误清单。看板的工作区由服务端 `TIDE_WORKSPACE` / `FACET_WORKSPACE` / 启动 cwd 固定，不接受 query 指定任意路径。已过期（`stale`）表示映射构建成 bundle 后又被修改（与 `mapping-spec.json` 快照不一致），必须重跑 `--replace` 映射，不能当已映射。

## 判据与常见卡点

- **DRAFT 不算通过**：`--init-map` 产物 `verdict=blocked`、`customerView.visible=false`；必须人工确认语义并改 `verdict=pass`，否则 gate 仍 block。
- **覆盖 fail-closed**：raw 里每个文件都要被某条规则映射，或在 `unmapped` 里显式忽略（或 `unmappedPolicy: "ignore"`）；同一 raw 文件不能被两条规则复用；必需规则匹配为空即报错。
- **来源字段不可伪造**：`commit` / `ciRunId` / `branch` / `environment.kind="ci"` 及 `environment.ci` 由 raw receipt 钉死，不信任映射文件里的占位值；`changeId` 必须与 receipt 和规范目录一致。
- **一旦落盘就别手改**：`verify-evidence/` 下的 `bundle.json`、`mapping-spec.json`、`mapping-resolution.json`、`import-receipt.json` 任一被改/删，`verifyEvidenceProvenance()` 直接 block，看板返回 `409 evidence_provenance_failed`。要改语义就改规范映射并重新映射（冲突时显式 `--replace`）；改完规范映射没重跑映射，看板/`--list-mappings` 会显示 `stale`（已过期）。
- **legacy 兼容**：显式 `--map <verify-evidence-bundle-spec/1>` 与 CI 预构建 bundle + `tide-import-evidence.mjs` 仍可用，但新接入优先 raw → 受管映射。
- **不编造**：真实 CI 材料不能标 `real` 以外的假 provenance；mock/mixed 必须在映射 note 里说清假的部分。

## Input
- `--run-id`、`--change`、`--raw`、`--map` 省略时：从当前 worktree 的 `openspec/changes/<change>/notes/verify-evidence-map.json` 与最近一次 CI run 推断；推不出就停下询问用户，不猜 change、run 或可见性。
- 出现多个候选（多个 change、多个 run artifact、多个未映射 raw 文件）属于歧义：先列出候选并请用户澄清，确认后再执行映射。

## Handle states
- **If 映射仍是 DRAFT（`verdict=blocked`）:** 改 `openspec/changes/<change>/notes/verify-evidence-map.json` 为 `verdict=pass` 并确认 `customerView.visible`，再重跑 `node scripts/tide-map-evidence.mjs --raw <raw> --workspace <worktree> --check`。
- **If 看板/`--list-mappings` 显示 `stale`（已过期）:** 规范映射在映射后被修改；不要手改 `verify-evidence/` 快照，重新运行 `node scripts/tide-map-evidence.mjs --raw <raw> --workspace <worktree> --replace` 刷新映射与快照，再确认生命周期回到 `mapped`。
- **If 校验报 `evidence_provenance_failed` 或 409:** 不手改已落盘文件；改规范映射后重跑 `node scripts/tide-map-evidence.mjs --raw <raw> --workspace <worktree> --replace` 重建 bundle。
- **If raw 文件未被规则覆盖或缺少 receipt 字段:** 回到 `node scripts/tide-import-raw-evidence.mjs --repo <owner/repo> --run-id <runId> --change <change> --workspace <worktree>` 重新导入后再映射。

## Output
完成后向用户报告以下内容：
- 结论：已映射 / 仍被 gate 拦 / 缺哪些材料，以及 change、CI run/commit、映射 verdict 与规则数。
- 产物与验证：bundle 路径、客户可见产物、provenance 校验结果，以及可复现命令和 `#/tide?view=evidence`、`#/tide?view=mappings` 入口。

## Guardrails
- 不把 DRAFT 说成通过，不伪造 CI provenance、commit/run id 或客户可见性。
- 不手改 `verify-evidence/` 下已落盘的 `bundle.json`、`mapping-spec.json`、`mapping-resolution.json`、`import-receipt.json`；raw 覆盖不全时不拿旧 bundle 冒充新证据。

## Entry types
- **模糊进入**（「CI 的截图怎么让 Tide 认」「verify-evidence-bundle 为什么被 gate 拦」）→ 按「导入 raw → 生成/改映射 → `--check` → 构建 bundle」逐步排查，缺材料先问。
- **明确点名**（用户已给出 run id、change 或映射文件）→ 直接进入对应步骤，不再重复讲三层解耦。

## 相关

- 详细契约与故障排查：`docs/verify-evidence-bundle.md` 的「GitHub Actions CI 产出与导入」；
- gate/admit 判读：`tide-status`、`tide-merge`；
- 岗位职责（验证岗 / 审核岗 / 主理人）：`tide-role` 与 job pack 的 `tide-ci-evidence-mapping` 技能。