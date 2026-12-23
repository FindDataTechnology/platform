# steward merge — facet-observability-metrics

- repo: /Users/chengsishi/finddata/paas-tide-pump-wt-drive-facet-observability-metrics-wt
- branch: drive/facet-observability-metrics
- branch tip: fd7cda9fb6 (baseline fd7cda9fb6 — lane 分支无自有提交，内容已在 origin/main)
- origin/main before merge: 3482575db6
- delta spec 修正: 把游离的 '## Storage requirement (task 2.2)' 改成合规 Requirement（含 Scenario），strict 由 rc=1 → rc=0
- 判据复跑: node --test facet/cli/metrics-commands.test.mjs → 5/5 pass；node --test lib/facet-tide-collector.test.mjs → 5/5 pass
- 2.2 判据 node -e ... (FACET_METRICS_STORE_URL/本地 JSON) → ok
- merged at: 2026-12-24 00:32:41 +0800

eval delta:
done_cards_aligned: 11（近 7 天合计；done_cards 347）
gate_pass_code: 89.3%（近 7 天 433/485）
slot_hours_per_card: 5.77 h/卡（近 7 天均值）
