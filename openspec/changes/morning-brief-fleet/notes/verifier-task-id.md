# Verifier task id — morning-brief-fleet

- task_id: `bl-morning-brief-fleet--2.2`
- role: `tide-verifier`（派发命令用 `--role verifier`，不是 coordinator 自跑）
- gitee/main base: `808616d4f`（已收编 1.1 接线 + 1.2 四判据探针增强）
- CI 参考：run `50198768746`（success，快照 `bdffa64`；新 push 尚未切快照，gate ci 仍 unknown 属时序）
- 记录时间：2026-12-18 10:12 CST
- 状态：2.1 review 卡 active claim 占用中，按 change 级在途闸等待其 settle 后再开 lane；未手动 settle、未 kill。
- 验收判据：`npx --yes -p openspec openspec validate morning-brief-fleet --strict` + 探针 `--selftest` 四判据红绿反例 + 真舰队 probe（facet 0/1 时标 BLOCKED_ENV）。
