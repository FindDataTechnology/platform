# 5.2 验收证据 — hosted 姿态（2026-12-11 实测）

- 方式：`PORT=3312 HOST=0.0.0.0 node facet/index.js`（bind 非 loopback ⇒ localMode=false，等价的 hosted 姿态；TIDE_DB 指向共享真台账）
- 实测：`GET /api/tide/overview` → **401**；`GET /api/tide/tasks` → **401**（匿名只读面被身份门挡住）
- 写面：`POST /api/tide/dispatch` → **404**、`GET /api/board` → **404**（路由不注册 = route-not-present，spec D1 要求的更强形态：「不可达」而非「被拒」）
- 「登录 200」半条：本实例 login DISABLED，无法测；该半条归 facet 托管部署验收（历史真机已证，登录后只读同一台账）
- 复跑：起实例后 curl 上述四端点对照状态码
