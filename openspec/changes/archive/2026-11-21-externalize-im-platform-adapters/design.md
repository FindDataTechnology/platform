## Context

见 `proposal.md` 的 Why。实现所需的事实（2026-11-19 实读）：

- `server/zhiyu-im-bridge.js` 的 `SYSTEM_SAY` 是一张硬编码表（事件名 → 群文案，
  部分条目是函数）。`gateway/zhiyu/im-bridge.js` 的 `ECHO_EVENTS` 是一个硬编码 Set。
- `server/bots/wecom.js` 的 `sendText` 里 `isGroup = /^wr.../.test(chatKey)` 决定走
  `appchat/send` 还是 `message/send`——这条分流规则是纯数据，却写死在协议代码里。
- 适配器契约（`adapter.js` 头注释）已经要求每个平台导出
  `credentialFields / verifyWebhook / parseMessage / sendText / qr`。这是一份**协议**契约，
  合理；问题在于业务数据被塞进了同一批文件。
- 同仓有 `lib/caas-forms.json` + `lib/caas-envelope.js` 的数据驱动先例，但它
  `readFileSync` 从模块目录读——**打进镜像**，所以仍然躲不开出片。
- 部署侧：平台 pod 挂 5 个 ConfigMap。其中 `registry-groups` / `mcp-config` /
  `erp-identities` 用 `subPath` 挂单文件（k8s 已知不热更）；只有 `line-manifests`
  是整目录挂载（`/etc/line-manifests`），那种形态能被 kubelet 原子替换。
- 没有任何现成的文件监听先例（`fs.watch`/`chokidar` 全仓零命中）。

## Goals / Non-Goals

Goals：
- 改文案/白名单/超时/分流规则：**不出片、不重启**。
- 加平台：只写一个适配器模块，业务层零改动。
- 配置坏了也不能让通道挂掉。

Non-Goals：
- 不做「零代码接新平台」。验签与加解密是协议代码，配置化只会造出一门 DSL，比代码更难维护。
- 不把这份配置做成管理界面可编辑（那是下一步；先把数据层与热更做对）。
- 不动 i18n 词表（Web 端文案走既有的 `web/src/locales` 链，与本配置无关）。

## Decisions

**D1：两份配置，不是一个。**

- 随包默认值：`gateway/zhiyu/im-lanes.json`（**打进镜像**，保证任何时候都能跑）
- 运行时覆盖：`<IM_LANES_DIR>/im-lanes.json`（**整目录挂载**，通常 `/etc/im-lanes`）

为什么两份：单一来源在部署上只有两种选择，要么打进镜像（改不了），要么纯外部
（环境没配就跑不起来）。两份让「没配置 = 用默认」成为结构保证，而不是靠运维记得配。

**D2：热更靠「按需重读 + mtime 比对」，不用 `fs.watch`。**

```
readLaneConfig():
  if (!dir) return DEFAULTS
  stat = statSync(path)          // 不存在 → DEFAULTS
  if (stat.mtimeMs === cached.mtime) return cached.value
  parse + merge → cache
```

- 为什么不用 `fs.watch`：ConfigMap 的更新是**符号链接原子替换**，`fs.watch` 在
  `subPath` 下根本不触发、在整目录挂载下行为也随 kubelet 版本漂。按需重读是
  「下一次回合就生效」，与规格一致，且没有监听器生命周期要管。
- 代价：每次回合多一次 `statSync`（微秒级）。可接受。
- 在 ConfigMap 的 `..data` 符号链接语义下，`statSync` 跟随符号链接，拿到的是**新文件**
  的 mtime——这正是我们要的。

**D3：合并是「逐字段覆盖」，不是整体替换。**

外部配置里有哪个字段就用哪个，缺的回退到默认。理由：一份只写了两句文案的覆盖文件，
不应该把其余二十个默认值全部抹掉。

校验按字段：类型不对的字段单独回退并记录，**其余合法字段照常生效**（规格要求）。

**D4：适配器保留「出厂默认值」，业务层只读配置。**

适配器可以导出 `defaults: { copy: {...}, dispatch: {...} }`，但它**不直接使用**它们——
`lane-config.js` 把它们当作默认层的一部分。这样：
- 加平台的人在自己文件里写默认文案（就近，不容易忘），
- 业务层永远只问配置要数据，不认识任何平台名。

**D5：热更承诺由一条判据守住，而不是靠文档提醒。**

部署侧必须整目录挂载。这条会写成一个可执行判据（读 Deployment 的 volumeMounts，看到
`subPath` 就红），并在运维文档里给出出处。理由：`subPath` 不热更是 k8s 的**静默**行为，
不会报错，只会让人以为「改了没生效是 bug」——今天三个 ConfigMap 已经是这个状态。

## Risks / Trade-offs

- **[配置成为新的故障面]** → D3 的逐字段回退 + 「坏配置降级为默认」是硬要求，且降级要
  留痕。永不因配置拒绝启动。
- **[两份配置用久了会分叉]** → 外部覆盖只写差异（D3 已经保证），并在管理面区分「默认」
  与「已覆盖」。不做双向同步——那会造出第二个真相。
- **[每次回合 statSync]** → 微秒级，且只在有 IM 出流时发生。若日后证明有影响，
  再加 mtime 的进程内 TTL（默认 0）。
- **[平台默认文案写在适配器里仍然要出片]** → 是的，但那只是「首次接平台」的成本；
  之后改文案走配置。这是本 change 想要的边界，写进 design 以免被误读为没解决问题。

## Migration Plan

1. 先落 `lane-config.js` + 默认 JSON，**行为与今天逐字节一致**（默认值就是今天的硬编码值）。
2. 再让三处消费点改读配置（`ECHO_EVENTS`、`SYSTEM_SAY`、`isGroup`）。
3. 部署侧加 ConfigMap + 整目录挂载；先挂空配置（等价于默认），确认无变化。
4. 再用一份只改一句话的覆盖文件验证热更（不出片、不重启）。
5. 回滚：删掉挂载即回到默认；代码路径对「无配置」是默认分支。

## Open Questions

- 覆盖文件是否需要支持多平台分文件（`/etc/im-lanes/wecom.json`）？——**本次不做**。
  单文件够用，且分文件会让「哪份生效」变复杂。若平台数超十个再议。
- 是否给这配置加一个只读的展示端点（管理面看当前生效值）？——**本次不做**，
  但 design 里留了「区分默认与覆盖」的要求，为它留位。
