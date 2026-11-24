# 凭据体系技术债台账

> 2026-11-24，`add-user-supplied-credentials` 归档后清点。每条都写"现在什么样 / 缺口在哪 / 什么时候值得做"。
> 不写"future work"式的空话——每条都能直接开工。

## 1. 两套凭据链并存（结构性）

```
新链  lib/credential-resolve.js      tool > server > user > none     统一、加密
旧链  credential-refs.js（12 个 ref）  各自模块各自存储                各自演进
```

**现状**：新链服务 L1/L3/L4（个人 provider、MCP 端点、工具级）；旧链服务六条线
（词元、connector、wire/lex、paper-trading、facet-market、chatwoot）。

**缺口**：两条链的"失效→重连→降级"语义是各写各的。旧链有 `markInvalid`/`renewOn401`/
`degraded`，新链只有"读不到就当没有"。一个新服务若需要"401 后自动续"，得自己再写一遍。

**什么时候做**：当有新服务需要新链的级联 **且** 需要旧链的失效恢复语义时——把
`markInvalid`/`renewOn401` 抽象进 `credential-resolve.js` 的返回形状。
现在做是给不存在的需求造抽象。

## 2. 旧链的 `credential-refs.js` 表可以数据驱动化

**现状**：`REFS = new Map([...])` 本来就是数据驱动的（12 个条目手写），
`scripts/test-credential-ref-table.mjs` 7 条钉住"行为逐字节不变"。

**缺口**：新增第三方要改三处——注册表一行、一张 DB 表、一段 UI。

**为什么不做**（2026-11-24 判断）：12 个 ref 生命周期各不相同（服务端铸 key /
浏览器 PKCE 换 ID token / 粘贴 PAT），把差异压进一张配置表会把"不一样"写成"看起来一样"。
收益只是开发体验，风险是六条线的凭据链。**等真有大批新增第三方时再做**，
届时验收口径是那 7 条测试不变。

## 3. L3/L4 没有扩展页 UI

**现状**：后端 API 与契约齐备（`GET/PUT /api/extensions/mcp/:name/endpoint`、
`.../tool-credentials`），Models 页的 L1 已做。

**缺口**：扩展页没有入口，用户只能调 API。

**开工条件**：API 契约在归档 change 的 `tasks.md`「已落地的 API 契约」段，
照着做即可。**必须如实标注**：`supported:false` 的服务显示"不支持按工具配置"，
不要给出会被 403 拒绝的表单——"配了以为生效"是本仓反复出现的缺陷形态。

## 4. `endpointOverridable` / `credentialScopes` 零采用

**现状**：全仓没有一个 server 声明这两项，等于功能全关。

**缺口**：没有真实用例验证过"声明之后整条链真的通"。

**注意**：一旦某 server 声明 `endpointOverridable`，`reconcile_mcp_registry.py`
的守卫会立刻报红点名"必须先改判据"（这是有意的——旧等式对它的用户不再成立）。

## 5. LLM provider 的 URL 白名单是硬编码

**现状**：`KNOWN_LLM_UPSTREAMS` 三个（deepseek / openai / ciyuan），前端
`KNOWN_UPSTREAM_PRESETS` 两处必须手工同步。

**缺口**：新增上游要改两个文件（后端 + 前端）。两处不同步时，UI 会给出 API 会拒的
URL——正是"配了以为生效"。

**修法**：后端把白名单暴露成只读端点（`GET /api/llm/upstreams`），前端从它取。
小改动，但需要一次出片验证。

## 6. 旧凭据表的加密没有"写入即升级"的强制回填

**现状**：读侧兼容明文（`readCredentialMaybeEncryptedSync`），新写入加密。
生产 29 行存量明文行会一直在，直到各自被覆盖写一次。

**缺口**：库文件里仍存有明文 token（数量有限、且在测试 cell）。

**什么时候做**：一次性的 backfill 脚本（读→解密→重写）。风险低但需要停机窗口，
当前不划算。**若哪天有真实客户数据，这条优先级会跳到最前。**

---

## 判据备忘

- 本台账每条都不是"应该做"，而是"什么条件下值得做"。
- 上一轮（`stabilize-mcp-lifecycle`）的经验：**不做也是一种决定**，
  但要写清理由和重启条件，否则下次有人会当成遗漏重做一遍。
