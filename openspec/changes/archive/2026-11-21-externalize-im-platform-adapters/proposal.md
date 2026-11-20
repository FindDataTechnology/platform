## Why

2026-11-19 一次真实迭代把问题暴露得很干净：为了改三句群里的文案、调一个超时数字，
走了 **快照 → GHA → relay → GitOps → ArgoCD → pod 滚动** 整条出片链，十几分钟一份镜像。

用户的原话：「这种内容，为什么还要 paas 重新出片，这是一个严重的设计问题啊，这个就应该
做成可配置的，以后还要对接更多的类似 wecom 的方面」。

这个判断对。当前状态是：**平台知识被硬编码在业务代码里**。

```js
// server/zhiyu-im-bridge.js —— 每个平台的群文案
const SYSTEM_SAY = { commander_receipt: (row) => `已收到，正在处理（…）…`, … };
// gateway/zhiyu/im-bridge.js —— 哪些事件可以回给群
const ECHO_EVENTS = new Set([...]);
// server/bots/wecom.js —— 群 ID 与成员 ID 走不同 API 的分派规则
const isGroup = /^wr[A-Za-z0-9_-]{8,}$/.test(chatKey);
```

三类问题混在一起，但它们的**可配置性完全不同**，混为一谈会做出错的东西：

1. **纯数据**（文案、事件白名单、超时、分流规则）—— 应该零代码。
2. **平台协议**（签名验签、加解密、payload 形状）—— 必须有代码，但是**每个平台一份、写一次**。
3. **发布**（改了要不要出片）—— 这是**部署形态**问题，不是代码组织问题。

今天真正让人恼火的不是第 1 类写在代码里，是**第 3 类：连第 1 类也要出片**。

现状还有一个反例可参照：同仓的 `lib/caas-forms.json` + `lib/caas-envelope.js` 已经是
「数据在 JSON、代码只读」的范式——但它 `readFileSync` 从模块目录读，**也打进镜像**，
所以它同样躲不开出片。抄它只能解决一半。

部署侧的事实（2026-11-19 实读）：
- 平台 pod 已经挂了 5 个 ConfigMap：`registry-groups-config` / `platform-mcp-config` /
  `erp-identity-bindings` / `line-manifests` / `dshhome`。
- **`subPath` 挂载不热更新**（k8s 已知行为）：`registry-groups.json`、`mcp.json`、
  `erp-identities.json` 都用了 `subPath`，改完必须重启 pod。
- 只有 `line-manifests` 是**整目录挂载**，那种形态才能被 kubelet 原子替换、无需重启。

## What Changes

把 IM 平台的「数据层」抽出来，做成**运行时读、可热更**的一份配置，代码只留协议实现。

- 新增 `gateway/zhiyu/im-lanes.json`（随包发的**默认值**）与一个**运行时覆盖层**：
  挂载目录 `/etc/im-lanes/*.json` 存在时以它为准，缺失/损坏时退回随包默认，且**永不因
  配置错误而拒绝启动**（降级到默认并向房间/日志如实标注）。
- 配置内容 SHALL 覆盖：每个平台的群文案与事件白名单、发送路径分派规则（群/成员）、
  各类超时、以及每个平台的出流能力声明。
- 读取 SHALL 支持热更：配置文件变化后，**下一次回合**即生效，无需重启、无需出片。
- 新增平台 SHALL 仍然只需要写一个适配器模块（协议代码无法配置化），但它 SHALL NOT
  需要改任何业务代码 —— 文案、白名单、超时、能力声明全部来自配置。
- 部署侧 SHALL 用**整目录挂载**（不用 `subPath`），否则热更承诺不成立；这一点写进
  运维文档并用一条判据守住。

非目标：不做「零代码接新平台」（签名/加解密不可能配置化）；不改 IM 桥的消息路由语义；
不把 Web 端文案搬进这份配置（那是 i18n 词表的事，走另一条链）。

## Capabilities

### New Capabilities

- `im-lane-configuration`: IM 通道的数据层配置——文案、事件白名单、分派规则、超时、
  能力声明；运行时读取、热更、缺省安全。

### Modified Capabilities

- `zhiyu-im-bridge`: 「IM 侧切段与送达如实」——文案来源由硬编码改为配置，且配置缺失时
  的降级行为要如实。

## Impact

- 新增 `gateway/zhiyu/im-lanes.json`（默认值）+ `gateway/zhiyu/lane-config.js`（读取/校验/热更）
- `gateway/zhiyu/im-bridge.js` — `ECHO_EVENTS` 改读配置
- `server/zhiyu-im-bridge.js` — `SYSTEM_SAY` 改读配置；`isGroup` 分派规则改读配置
- `server/bots/adapter.js` — 出流能力声明可由配置覆盖（默认仍来自适配器）
- `fd-infra-deploy` — 新增 ConfigMap + **整目录挂载**；运维文档写明「不用 subPath」
- 一条判据：挂载形态是目录（而非 subPath），否则热更承诺是假的
