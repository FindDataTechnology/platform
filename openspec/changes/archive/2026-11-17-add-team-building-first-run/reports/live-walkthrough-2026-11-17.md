# 真机走查记录 — add-team-building-first-run

工具：`scripts/probe-build-door-turn.mjs`（会话侧）、Playwright（浏览器侧）。
对象：本地 `http://127.0.0.1:3000`，模型 `deepseek-v4.1-flash`（词元网关 `token.finddatatech.cloud/v1`）。

## 2.3 默认专家会建队（PASS）

提示词：`帮我搭一支客服团队，负责处理工单`

工具调用序列（实际观测，未删减）：

```
skill
mcp__fleet-architect__fleet_list
tool_search ×4
mcp__fleet-architect__fleet_draft
tool_search
mcp__delegation__search_agents
list_mcp_resources
glob
```

判据：调用了 `fleet_draft`（先读名单再出草稿）✅；**未**调用 `fleet_apply` ✅。
上游 `error: null`，整轮正常完成。

> 排查留痕：前三次实跑分别撞到 502/503（网关），以及 401（profile 的 `baseURL` 漂到
> `ark.cn-beijing.volces.com` 而 key 是词元网关的）。根因是运行中的 server 用旧配置写出的
> profile 缺 `finddata` provider；重启后 profile 恢复为 `volces` + `finddata` 双路由均指向
> `https://token.finddatatech.cloud/v1`。**不是本变更引入的问题。**

## 3.5 门卡真机走查（PASS，缺包路径为本次部署的真实形态）

| 断言 | 结果 |
|---|---|
| 门卡在首屏可见 | ✅ |
| 建议提示卡仍为 4 张（门卡不占位） | ✅ 4 → 取消后仍 4 |
| 点开三选一个数 | ✅ 3 |
| 「不确定」→ 澄清落点个数 | ✅ 2（一直盯着 / 一次性） |
| 取消后零残留 | ✅ 选择面板消失，建议卡 4 张不变 |
| 本部署未装团队架构师时如实报缺 | ✅ 显示缺包说明 + 市场入口（未假装切换） |

截图：`reports/door-choices.png` / `door-clarify.png` / `door-missing.png`。

> 本部署 `PACK_MARKETPLACE` 未开启（`/api/mypacks/install` 返 503
> `pack marketplace is not configured`），所以「三选一切成功」这条只能在上产环境验。
> 缺包路径本身就是一次**如实回执**的实测——正是 spec 第三条要求。
