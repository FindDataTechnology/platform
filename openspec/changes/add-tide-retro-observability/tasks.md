# 任务：add-tide-retro-observability

- [x] 1.1 `lib/tide-retro.js` 纯函数（分类/聚合/环比/建议/渲染）
- [x] 1.2 `scripts/tide-retro.mjs` run|collect|snapshot|report（PG/SQLite 双后端，幂等批量写入）
- [x] 1.3 `scripts/test-tide-retro.mjs` 5 测试全绿（node --test）
- [x] 1.4 launchd `cloud.finddata.tide-retro.plist` 每小时采集，实测写 `~/.facet/tide-retro-report.md`
