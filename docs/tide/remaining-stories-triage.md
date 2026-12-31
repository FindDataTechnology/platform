# 剩余 269 条故事：各自需要什么（2026-12-18 生成）

当前 345 条故事：verified 76 / ready 95 / blocked 23 / draft 151。

按「离 verified 差什么」分三类：

## A. ready 且无 change 挂（52 条）——需要：立 change + 写可执行探针

这批故事已定稿（status: ready），但没有任何 change 声明覆盖它的场景。做法固定：

1. `openspec propose <域>-story-evidence`，acceptance.yaml 里按 `<story>.<scenario>` 声明；

2. 写 `scripts/test-<域>-stories.mjs` 的真实锚断言（文件在/命令退出码/结构断言，缺能力如实红）；

3. 跑 `check-story-acceptance-decl` + 逐场景实跑，派卡走 tide。

按域分组：

- **product-blueprints/career.yaml** (13): us-h-seeker-approve-trial, us-h-recruiter-choose-path, us-h-recruiter-write-commitment, us-h-recruiter-decide-bid, us-h-org-choose-channels, us-h-arbiter-rerun-verdict, us-a-import-jobposting, us-a-commitment-ledger, us-a-verdict-evaluate, us-a-trial-produce, us-a-employer-attestation, us-a-resume-draft, us-a-board-refresh
- **product-blueprints/wire-platform.yaml** (3): us-wp-safe-self-serve-onboarding, us-wp-tenant-isolation, us-wp-panel-caliber-visible
- **product-blueprints/yizuo.yaml** (3): us-yz-role-assembled-workspace, us-yz-fleet-from-template, us-yz-runs-and-usage-visible
- **product-blueprints/ai-native-language.yaml** (2): us-ainl-legal-golden-samples, us-ainl-human-ai-shared-surface
- **product-blueprints/artifact-studio.yaml** (2): us-as-draft-then-publish, us-as-reviewable-artifact
- **product-blueprints/coding-workspace.yaml** (2): us-cw-isolated-workspace, us-cw-artifacts-persist
- **product-blueprints/document-processing.yaml** (2): us-dp-generate-editable, us-dp-edit-in-place
- **product-blueprints/education.yaml** (2): us-edu-web-license-catalog, us-edu-quickstart-subject-search
- **product-blueprints/erp.yaml** (2): us-erp-ledger-balance, us-erp-three-way-match
- **product-blueprints/facet-market.yaml** (2): us-fm-anonymous-browse, us-fm-install-from-listing
- **product-blueprints/investment-research.yaml** (2): us-inv-series-lookup, us-inv-demo-first-run
- **product-blueprints/legal-text.yaml** (2): us-lt-caliber-retrieval, us-lt-cited-conclusion
- **product-blueprints/ops.yaml** (2): us-alert-reaches-human, us-single-point-freedom
- **product-blueprints/service-desk.yaml** (2): us-sd-seamless-handoff, us-sd-ticket-ownership
- **product-blueprints/video-generation.yaml** (2): us-vg-declarative-cut, us-vg-self-hosted-render
- **product-blueprints/wanxing.yaml** (2): us-wx-catalog-browse, us-wx-metering-console
- **product-blueprints/yizuo-cluster.yaml** (2): us-yzc-compose-team, us-yzc-iterate-without-rebuild
- **product-blueprints/zhiyu-communication.yaml** (2): us-zc-one-table, us-zc-no-duplicate
- **product-blueprints/mobile-cloud-dev.yaml** (1): us-mcd-miniapp-remote-devtools
- **product-blueprints/securities-trading.yaml** (1): us-sec-account-summary
- **product-blueprints/wanxing-runtime.yaml** (1): us-wxr-connectors

## B. ready 且挂了 change（43 条）——需要：补场景探针或等 CI

change 已在，gate/review 也部分过了，但场景覆盖不全（covered < total）。缺的是场景级证据：

- product-blueprints/marketing.yaml us-mkt-entity-directory：场景覆盖 2/2，挂 1 个 change
- product-blueprints/marketing.yaml us-mkt-landing-page：场景覆盖 2/2，挂 1 个 change
- product-blueprints/marketing.yaml us-mkt-quickstart-signal-search：场景覆盖 2/2，挂 1 个 change
- product-blueprints/mobile-cloud-dev.yaml us-mcd-ios-sim-evidence：场景覆盖 1/3，挂 1 个 change
- product-blueprints/ops.yaml us-backup-restore-rehearsed：场景覆盖 1/2，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-agent-activity-timeline：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-board-per-personal-ledger：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-board-reads-are-honest：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-card-carries-context：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-card-first-board：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-card-manages-work：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-human-attention-queue：场景覆盖 1/3，挂 2 个 change
- product-blueprints/tide-dashboard.yaml us-human-intervention：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-many-pack-dashboards：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide-dashboard.yaml us-story-panorama：场景覆盖 1/3，挂 2 个 change
- product-blueprints/tide.yaml us-change-solution-review-gate：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-aging-no-starvation：场景覆盖 0/3，挂 2 个 change
- product-blueprints/tide.yaml us-tide-browser-evidence-local-and-cloud：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide.yaml us-tide-budget-and-whitelist：场景覆盖 0/2，挂 2 个 change
- product-blueprints/tide.yaml us-tide-card-harness-routing：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-card-lifecycle-intervention：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide.yaml us-tide-cards-carry-prior-knowledge：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-coordinator-schedules：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-delivery-lands-without-human：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-dispatch-log-truthful：场景覆盖 0/1，挂 1 个 change
- product-blueprints/tide.yaml us-tide-dispatch-opens-wave：场景覆盖 1/2，挂 2 个 change
- product-blueprints/tide.yaml us-tide-dispatch-resilience：场景覆盖 0/4，挂 1 个 change
- product-blueprints/tide.yaml us-tide-env-gated-has-exit：场景覆盖 0/2，挂 2 个 change
- product-blueprints/tide.yaml us-tide-fleet-observable：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide.yaml us-tide-flow-weight-tiers：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-half-landed-recoverable：场景覆盖 0/1，挂 1 个 change
- product-blueprints/tide.yaml us-tide-harness-busy-adaptive：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-judge-file-reachable：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide.yaml us-tide-role-handoff-carries-context：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-role-private-memory：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-roles-measure-themselves：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide.yaml us-tide-supersede-retires-ghosts：场景覆盖 0/2，挂 2 个 change
- product-blueprints/tide.yaml us-tide-task-pool-decoupled：场景覆盖 0/2，挂 2 个 change
- product-blueprints/tide.yaml us-tide-timeout-means-burn-not-clock：场景覆盖 0/3，挂 1 个 change
- product-blueprints/tide.yaml us-tide-wave-close-recoverable：场景覆盖 0/2，挂 1 个 change
- product-blueprints/tide.yaml us-tide-worktree-per-change：场景覆盖 0/2，挂 1 个 change
- product-blueprints/yongyi-memory.yaml us-ym-cross-session：场景覆盖 0/2，挂 1 个 change
- product-blueprints/yongyi-memory.yaml us-ym-handoff：场景覆盖 0/2，挂 1 个 change

## C. blocked（23 条）——已有判据且如实红，需要：修能力或等快照

- **product-blueprints/tide.yaml** (9): us-tide-verify-evidence-not-verdict, us-tide-blueprint-drives-itself, us-tide-harness-usage-skill, us-tide-ci-verdict-per-delivery, us-tide-batch-dispatch, us-tide-reader-judges-what-matters, us-tide-subscribe-not-poll, us-tide-archive-when-done, us-tide-notes-evidence-hygiene
- **product-blueprints/facet-core.yaml** (5): us-local-zero-dependency, us-one-core-two-hosts, us-plugin-add-only-diff, us-stories-climb-to-verified, us-facet-task-dashboard
- **product-blueprints/ops.yaml** (3): us-edge-multi-live, us-disk-pressure-cycles, us-node-memory-budget
- **product-blueprints/tide-dashboard.yaml** (3): us-local-first-board, us-local-pack-dashboards, us-board-is-usable
- **product-blueprints/ai-native-language.yaml** (2): us-ainl-compile-time-disambiguation, us-ainl-kernel-dialect-seam
- **product-blueprints/career.yaml** (1): us-a-fetch-truth

blocked = 判据写了、跑了、红了。要么能力没交付（修它），要么 gate 卡在 CI 快照（等）。

## D. draft（151 条）——需要：产品决策（是否要做）

draft 是「写进蓝图但没人确认要做」。130 条连 change 都没有。这批不是工程任务，是产品决策：

先由主理人把要做的 draft 转 ready，再走 A 类流程。按域分布：

- product-blueprints/data-ontology.yaml: 12
- product-blueprints/sentiment-analysis.yaml: 12
- product-blueprints/serious-text.yaml: 11
- product-blueprints/education.yaml: 10
- product-blueprints/securities-trading.yaml: 10
- product-blueprints/erp.yaml: 9
- product-blueprints/gov-politics.yaml: 9
- product-blueprints/marketing.yaml: 9
- product-blueprints/bench.yaml: 8
- product-blueprints/investment-research.yaml: 8
- product-blueprints/wanxing.yaml: 8
- product-blueprints/yizuo.yaml: 8
- product-blueprints/yongyi-memory.yaml: 8
- product-blueprints/ecommerce.yaml: 7
- product-blueprints/zhiku-knowledge.yaml: 6
- product-blueprints/video-creation.yaml: 5
- product-blueprints/serious-social.yaml: 3
- product-blueprints/facet-market.yaml: 2
- product-blueprints/tide.yaml: 2
- product-blueprints/career.yaml: 1
- product-blueprints/facet-core.yaml: 1
- product-blueprints/mobile-cloud-dev.yaml: 1
- product-blueprints/ops.yaml: 1
