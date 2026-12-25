# 任务：add-zhiyu-agent-comm-adapter

> 2026-12-25 用户说「继续推进」后按特殊流程（fix 车道，见 `docs/development-lanes.md` §十）一次落地并补齐流程：1.1 / 1.2 全部产物 + 测试。

- [x] 1.1 智语网关 comm 投影路由（`gateway/zhiyu/comm-adapter.js`、`gateway/zhiyu/index.js` 注册点、`scripts/test-zhiyu-comm-adapter.mjs`）
  验证：`node --test scripts/test-zhiyu-comm-adapter.mjs` → 5/5 pass（A1 租户边界/入参校验、A2 幂等 + meta.comm 锚 + agent 成员、A3 humanMessageHook/callAgent 均 0 次、A4 垃圾入参结构化 JSON、A5 普通 human 消息路由仍可用）。
  负例对照（各自跑红后恢复 5/5 绿）：去掉 owner 校验 → A1（与 A5）红；去掉 `clientMsgId` → A2 红；在投影路由里调 `humanMessageHook` → A3 红。
- [x] 1.2 平台 adapter + CLI（`lib/zhiyu-comm-adapter.js`、`lib/zhiyu-comm-adapter.test.mjs`、`scripts/zhiyu-comm-deliver.mjs`、`scripts/test-zhiyu-comm-deliver.mjs`）
  验证：`node --test lib/zhiyu-comm-adapter.test.mjs scripts/test-zhiyu-comm-deliver.mjs` → 8/8 pass（roomIdFromRefs、skipped 两因、URL/headers/body、500/网络异常不抛、CLI 真子进程 exit 0/1/2 且本地 HTTP stub 收到正确 POST）。
- [x] 3.1 回归：`node --test scripts/test-zhiyu-im-bridge-ownership.mjs scripts/test-zhiyu-im-bridge.mjs` → 26/26 pass（注册点位于 im-bridge 之后、404 catch-all 之前，既有机器通道未受影响）。
- [x] 3.2 归档与记账：`docs/fix-log.md` 记一行；本 change 归档；spec 并入 `openspec/specs/zhiyu-agent-comm-adapter/spec.md`。