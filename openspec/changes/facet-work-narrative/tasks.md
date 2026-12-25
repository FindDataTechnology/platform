# Tasks: facet-work-narrative

- [x] 1.1 核心模型与确定性摘要（lib/work-narrative.js + test/work-narrative-core.test.mjs）
- [x] 1.2 PG 四表存储、每叙事 seq、幂等追加、未读与摘要（lib/work-narrative-store.js）
- [x] 1.3 智语长期话题 sink 与幂等同步（lib/work-narrative-topic.js）
- [x] 1.4 四类权威投影器与联合同步（lib/work-narrative-projectors.js）
- [x] 1.5 Goal CLI 自动投影接线（facet/cli/goal-commands.mjs）
- [x] 2.1 叙事 HTTP 路由与错误映射（facet/narrative-routes.js + facet/work-narrative-routes.test.mjs）
- [x] 2.2 facet narrative CLI（facet/cli/narrative-commands.mjs + facet/cli/facet.js）
- [x] 2.3 叙事看板（facet/web/public/work-narratives.html）与 observability 面板/入口
- [x] 2.4 蓝图、OpenSpec、文档与测试（product-blueprints/work-narrative.yaml、openspec/specs/work-narrative/spec.md、docs/work-narrative.md）
- [x] 3.1 真实运行树同步、broker 重启与真实数据/智语话题冒烟
  - 已同步运行树 `paas-tide-local-wt`：新增 `lib/work-narrative*.js` 4 件、`facet/narrative-routes.js`、`facet/cli/narrative-commands.mjs`、`facet/web/{public,dist}/work-narratives.html`，并补齐智语 PG 依赖 `lib/zhiyu-pg-store.js` 与新版 `gateway/zhiyu/store.js`；`launchctl kickstart -k cloud.finddata.facet-broker` 后 `GET /api/work-narratives` 200、`GET /work-narratives` 200、`GET /observability.html` 200。
  - 真实智语话题联动（临时 goal `smoke-narrative-1798232943`，`goal declare` 自动投影）：`POST /api/work-narratives/sync` 产出 `topic={ok:true, roomId:zy_ad2e8891a3ffedd1bd, created:true, synced:2}`，真实 `zhiyu.zy_rooms` 为 `room_kind='topic'` 且 `zhiyu.zy_room_messages` 有 2 条确定性 `clientMsgId` 的 agent 消息，话题页 `GET /zhiyu/<roomId>` 200；二次 sync `created=false, synced=0`、消息数不增（幂等）；冒烟数据随后已从共享 `facet` / `zhiyu` 库与 `/tmp` 清理。
  - 真实全量 sync（goal/change/work/fleet + topics，`repoRoot=paas-tide-local-wt`）：46 条叙事（change 18 active / work 27 = 18 completed + 9 blocked / fleet_duty 1 blocked）、事件 134、topic `linked=46 errors=[]`；`work_narratives` 46/46 `topic_sync_state=synced` 且带 `topic_room_id`，`zhiyu.zy_rooms` 51（原有 5 + 新建 46），`work_narrative_events.evidence` 与 `zy_room_messages` 中 `[object Object]` 均为 0。修复 `work-narratives.html` 证据值对象渲染后截图复核（1440×1200 无头 Chrome），observability 面板 DOM `nar-total=46` 且 `#narerr` 为空。
  - 回归测试：`TIDE_ALLOW_PG_IN_TESTS=1 node --test test/work-narrative-core.test.mjs test/work-narrative-pg.test.mjs facet/work-narrative-routes.test.mjs facet/goal-routes.test.mjs facet/observability-html.test.mjs test/facet-goal-loop-pg.test.mjs` → tests 27 / pass 27 / fail 0；`node scripts/check-product-blueprint.mjs product-blueprints/work-narrative.yaml --strict` → OK（3 stories, v1）；`openspec validate facet-work-narrative --strict` → valid。
- [ ] 3.2 Tide 特殊流程收口：CI/测试证据、tide.changes 台账、提交推送 gitee main
