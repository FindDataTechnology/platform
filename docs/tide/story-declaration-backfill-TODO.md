# 故事声明回填待办（2026-12-17）

以下 17 个活跃 change 的 proposal.md 缺 `stories:` / `story: none` 声明，
且蓝图的 links.changes 反查不到（没有故事指向它们）。逐个判断：挂到某个故事，
还是 `story: none` + 理由（基础设施类：改 tide/部署/发布管道，不承载产品故事）。

判据：`stories:` 让 change 进入 blueprint-triage 的 carrier 索引（diff 命中故事 →
找对应 change 复查）；`story: none` 是合法豁免但须带理由。

- [ ] acp-harness-execute-rollout
- [ ] add-payment-ledger-infrastructure
- [ ] deepen-bench
- [ ] facet-mobile-dispatch
- [ ] facet-settings-surface
- [ ] fix-ac-oct2-allowlist-fragility
- [ ] fix-roster-connectstate-producer
- [ ] flotilla-multi-device-session-layer
- [ ] knowledge-standalone-deploy
- [ ] land-fleet-workspace-shared-agent-declaration
- [ ] lex-private-distribution-full
- [ ] mcp-scope-hardening-after-archive
- [ ] pack-face-references
- [ ] runtime-profile-tiers-and-subagents
- [ ] slim-and-automate-android-release
- [ ] subagent-metering-runner-hook
- [ ] wire-mobile-gaps-found-in-audit
