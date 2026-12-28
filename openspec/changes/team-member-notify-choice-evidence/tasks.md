# Tasks: team-member-notify-choice-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-team-member-notify-stories.mjs`：`us-tb-member-notify-choice` 两条场景的真实锚——A1 真实 `provisionFleetFromTemplate` + 真实 SQLite `fleets-db` 实化甲（inbox）乙（webhook）两岗并触发产出通知（甲只落真实 inbox store 且 webhook 0 次；乙只走真实 fetch webhook 一次且 inbox 不追加；两条通知同形、`recipient_kind=user|agent`）；A2 部署只启用 inbox 时，模板解析 / 蓝图校验 / 建队校验 / 真实 HTTP PATCH·POST 写面 / 运行期投递对声明未启用渠道如实报告 `fleet_member_notification_channel_unavailable`（点名岗位与渠道、不静默丢通知也不改走默认渠道），被拒模板不建队、被拒写面不改写既有声明且不建新行
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/team-member-notify-choice-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `us-tb-member-notify-choice.A1` / `.A2`
- [x] 1.3 在 `product-blueprints/team-builder.yaml` 为 `us-tb-member-notify-choice` 登记 `links.changes: [team-member-notify-choice-evidence]` 并追加蓝图 history v8（version 7→8，故事正文与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-team-member-notify-stories.mjs --story us-tb-member-notify-choice --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 复跑 `node --test test/team-member-notify-choice.test.mjs test/team-member-notify-routes.test.mjs` → 6/6 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs team-member-notify-choice-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml`、`openspec validate team-member-notify-choice-evidence --strict`

## Workflow follow-up

- 归档时把 `specs/team-member-notify-choice-evidence/spec.md` 合并到 `openspec/specs/team-member-notify-choice-evidence/spec.md`；故事 status 保持 ready，由 Tide gate/证据链判定 verified，Goal Loop 扫描不再出现该 change 缺口。