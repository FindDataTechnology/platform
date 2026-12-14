# Proposal

## Why

`server/auth.js` 的豁免前缀表有硬承诺（:22-24）：

> Paths exempt from the identity requirement … **Each exempt path MUST carry its own authentication — this list is not a public-route escape hatch.**

这个「MUST 自带鉴权」是**整个会话闸安全性的支点**——一旦某条豁免路径忘了自己验凭据，它就变成**匿名可打的公开路由**（会话闸已放行、路由又没验 → 任何人可访问）。`scripts/test-auth-trust-boundary.mjs` 号称「keeps them honest」，但它**只检查了周边、没检查这条核心不变量**：

- test 1：spec 的豁免前缀表 == `AUTH_EXEMPT_PREFIXES`（集合相等）；
- test 2：spec 每行有非空的「credential / fail-posture」**文本单元格**（`cells[2].length >= 3`）——只证明**文档写了**一句话，不证明**代码做了**；
- test 3（另一条）：route 模块里没有用 `===`/`!==` 比较 `Bearer ${…}`（防时序泄漏）。
- **缺口**：没有任何测试验证「每个豁免前缀下，实际路由真的执行了鉴权」。新加一个豁免前缀（或某路由删了 `secretMatches` 分支），三个测试全绿，裸路由照样上线。

即「守卫的判据域比其名声窄」（`judge-domain-must-not-narrow-beneath-its-name`）：门叫「trust-boundary ledger check」，实际只校验**账本的文字**，不校验**门的锁**。真机抽查：`/api/ops/pack-usage` 当前**确实**自带 `secretMatches` + 401 + inert（代码没问题）；但这是**人肉保证**，不是门禁保证——同类里有 14+ 条豁免路径，靠逐个人记得对，迟早漏一条。

## What Changes

给 trust-boundary 门禁补一条**行为级**断言：每个 `AUTH_EXEMPT_PREFIXES` 前缀，都必须在 `server/routes/**`（及 gateway 等价面）里对应到**至少一处标明自带鉴权的处理**。

实现二选一（优先 A）：

- **A. 结构断言（推荐，纯静态、无运行时）**：
  - 对每个前缀，找到注册该路径的 route 源码（`app.get("/api/ops/…` 等），断言其处理体内出现「自带鉴权」的可识别证据：`secretMatches(` / `secretMatches`（常量时间比较）/ 或对 `x-facet-token`/`bearer`+401 的组合 / 平台唯一的 `*_TOKEN` 校验；并且**inert 无凭据→拒**（`if (!token) return 40x/503`）。
  - 前缀找不到任何注册路由 → 报红（豁免了却没人注册 = 死豁免，或路径写错）。
  - 前缀对应路由全无鉴权证据 → 报红并指名 file:line。
- **B. 运行时探针**（更真但有成本）：对每个前缀发一个无凭据请求，断言**非 2xx**（401/403/503），而不是 200。作为 A 的补充，可只对 loopback 可打的几条做。

配套：
- spec 的豁免表每行「credential / fail-posture」与代码证据**绑定**（test 2 从「有字」升级为「有字且路由有对应证据」）。
- 对确属「公开库文件」（如 `/chart-assets/`、`/api/knowledge/public/`）这类**真匿名无凭据**的项，账本显式标 `public: true` 并说明「设计上公开、无数据」，门禁对它们**只要求懒 401 之外不误报**——把它们从「自带鉴权」语义里摘出来，避免用同一把尺子量两种东西（这正是当前混淆的根源：公开资源 vs 自鉴权机器门混在一张表里）。

## 附带发现（同类：INTERNAL_BRIDGES 记账 vs 代码）

`INTERNAL_BRIDGES`（auth.js:223）给 `/api/debug/tool-registry` 登记了 `registry-bridge@internal` 桥（:236）。但该路由 `server.js:655` 的处理体第一步是 `ctx.requireAdmin(req, res)`，而：
- 桥应用（auth.js:564-566）把 `req.user = { email: "registry-bridge@internal", internal: true }`——**无 `roleAdmin`、无 groups、不过 `withRoles`**；
- `requireAdmin → isAdminUser → composeAdmin`（roles.js:239）**只认 `assignment.admin===true` 或 group 命中**，**没有 internal→admin 捷径**（全仓 `grep` 无此特判）。

结论：在 `authEnabled` 的部署（forward_auth/logto）里，`registry-bridge@internal` 打 `/api/debug/tool-registry` 会被 `requireAdmin` **403**——这条 INTERNAL_BRIDGE 在该路径上**无效**（仅在 auth 关闭时因 `requireAdmin` 放行才「碰巧」有效）。即「内部桥账本」也犯了「写了桥、路由却不认」的同类毛病：要么该路由应让内部桥通过（改 `requireAdmin` 认 internal、或该端点改用别的守卫），要么账本登记是误导、应删。

→ 本 change 的校验器应把这条也覆盖：**登记在 `INTERNAL_BRIDGES` 的路径，其 route 守卫必须真的接受该 internal 身份**（同类断言，负例：登记桥但路由 `requireAdmin` 拒 internal → 判红）。

## Impact

- 能力：`auth` 信任边界账本门禁、`server/auth.js` 豁免表语义。
- 文件：`scripts/test-auth-trust-boundary.mjs`（+ 行为/结构断言）、可能的 `openspec/specs/auth/spec.md`（豁免表行加「公开资源 vs 自鉴权」区分列）、`server/auth.js`（注释说明分类，可能加 `AUTH_EXEMPT_PUBLIC` 子集）。
- 真源：不改任何路由鉴权逻辑（除非门禁先暴露某条真缺鉴权——那才是真 bug，另行修）。
- 风险：低—中——纯测试/门禁强化。要回归：现有 14+ 豁免路径**全部**能被门禁正确归类（自鉴权类找到证据、公开类标明 public），门禁绿；新加一条无鉴权豁免 → 判红。
- 负例自证：临时加一个 `AUTH_EXEMPT_PREFIXES.push("/api/evil/")` 且不注册路由 / 注册但无 secretMatches → 门禁判红指名；恢复后绿。真机 `/api/ops/pack-usage` 无 token → 401（现有行为，门禁应把它归为「自鉴权」而非误报）。
