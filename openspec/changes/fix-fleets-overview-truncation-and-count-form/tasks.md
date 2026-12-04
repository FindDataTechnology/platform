# Tasks

## 1. overview 不静默截断

- [x] 1.1 `/api/fleets/overview` 保留采样上限（性能），但响应体显式带 `total`/`returned`/`truncated`，不再静默 `.slice(0,50)`。
- [x] 1.2 `total`=owner 舰队总数，`returned`=本次返回数，`truncated = total > returned`。
- [x] 1.3 真机 before：`/api/fleets` 82 支、`/api/fleets/overview` 50 支且无 total/returned/truncated（已取证）。

## 2. 前端按截断诚实渲染

- [x] 2.1 `TeamsOverviewBoard` 读 total/returned/truncated；`truncated` 时摘要条追加「仅覆盖前 {{returned}}/共 {{total}} 支」，未覆盖的团队卡显示「总览未覆盖此团队」而非「加载中」。
- [x] 2.2 `overview.data===null`（源失败）保持 `abnormalUnknown` + 重试；不与「总计 N」并列显示确定异常数。
- [x] 2.3 单测：截断/不可用分支为纯渲染条件，随真机 ego（after）验证（无 React 组件测试基建）；逻辑以 `coverage.truncated` 单一判据驱动。

## 3. openDecisions 形状统一

- [x] 3.1 统一为 `number`：`/overview` 的 `{count,top}` 改为 `openDecisions: number`，top 另置 `openDecisionTop`；`/api/fleets` 与 `/owner/board` 本就是 number。
- [x] 3.2 前端 `OverviewFleet.openDecisions: number`；`openDecisionTop` 用于卡片 top 决策；排序 `x.b?.openDecisions ?? x.f.openDecisions ?? 0` 同形。
- [x] 3.3 自证：`grep openDecisions server/routes/fleets.js web/src/components/fleet` 三处均为 number，无对象形状。

## 4. 验收

- [ ] 4.1 真机 ego（after）：82 支时摘要条标注覆盖范围（前 50/共 82），异常口径与之同覆盖——待镜像上线。
- [ ] 4.2 负例：第 60 支唯一异常 → 不漏或显式标注未覆盖——待镜像上线。
- [ ] 4.3 源失败（overview 500）→ 摘要条「异常统计不可用」+ 重试，无确定 0——保留既有逻辑，待镜像上线复验。

### before 证据（真机）
- `/api/fleets` = 82；`/api/fleets/overview` = 50；overview 响应无 `total/returned/truncated`。
- `overview.fleets[0].openDecisions` = `{count:0, top:[]}`（object）；`/api/fleets` 同字段 = `number`。
