# 任务：add-image-gate-for-change-pipeline

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 纯函数镜像面识别 + 树摘要 + 单测（`scripts/lib/image-gate.mjs`、`scripts/test-image-gate.mjs`）— **verify**: `node --test scripts/test-image-gate.mjs`
  - COPY 解析必须按任意顺序跳过 `--xxx` 标志（真实形态 `COPY --chown=node:node --from=builder`，37 行（as of `55b0bad2b`）；`^COPY --from=builder` 命中 0 行）——spec scenario「带 --chown 前导的 COPY 仍命中」
- [ ] 1.2 `node scripts/tide-image-gate.mjs` 子命令 CLI（plan/request/record/status）+ 注入式单测（`scripts/tide-image-gate.mjs`、`scripts/test-tide-image-gate.mjs`）— **verify**: `node --test scripts/test-tide-image-gate.mjs`
  - 依赖 1.3 的 `lib/wave-ledger.js` 事件 helper（`recordWaveEvent` / `imageGateRequestFor` / `latestImageGateVerdict`）：CLI 默认 ledger 适配器静态 import，先于 1.3 落地会在 import 期红 → `tasks.yaml` needs 1.3
  - 快照出口只在 `dist-opensource/tide-image-gate/<digest12>`；build-only 切片显式 `SNAPSHOT_SKIP_LINEAGE_CHECK=1`；不写 `SNAPSHOT_SKIP_LINE_CHECK`；freshness 失败照实红；缺 gitleaks 拒点火（recon：`notes/2026-12-13-preflight-anchors.md` F1/F2/F3/F4/F7）
- [ ] 1.3 gate 第五检查 image + 事件存取 + 探针测试（`server/tide-gate.js`、`server/tide-gate-probes.js`、`server/tide-dispatch.js`、`lib/wave-ledger.js`、`server/tide-image-gate-probe.test.js`）— **verify**: `node --test server/tide-image-gate-probe.test.js`
- [ ] 1.4 卡片提示点火 + 测试（`server/tide-task-card.js`、`server/tide-image-gate-prompt.test.js`）— **verify**: `node --test server/tide-image-gate-prompt.test.js`
- [ ] 2.1 review：对拍 delta 与实现，含负向对照（openspec-only 不判 relevant / 无判据 gate=unknown / 非镜像面恰四项 / 异树 run 拒绝）— **verify**: 四组测试全绿 + notes/2026-12-13-review.md 含「判据」
- [ ] 3.1 verify：strict 复跑 — **verify**: `npx openspec validate add-image-gate-for-change-pipeline --strict`
