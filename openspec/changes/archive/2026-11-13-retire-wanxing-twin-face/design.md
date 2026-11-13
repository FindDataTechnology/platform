# design — 摘除萬星旧替身

## 1. 删除的安全论证（必须先立住）

`gateway/wanxing/` 能不能删，只取决于一个问题：**本进程还 import 它吗？**

已核：

| 检查 | 结果 |
|---|---|
| `gateway/index.js` 是否 import | 否——`index.js:1034-1039` 注释与 :50-51 均写明唯一出面是萬星 facade |
| 其他 `.js` 是否 import | 只有 `scripts/` 下 4 个测试/基准脚本（`test-wanxing-facade.mjs:23-25,594,721`、`test-wanxing-bookkeeping.mjs:15-16`、`test-fleet-report.mjs:17`、`bench-wanxing-bookkeeping.mjs:11`） |
| e2e 是否引用 | 否（`e2e/` 里提 wanxing 的都是别的面：舰队、app-center、视觉走查） |
| web 是否引用 | 否（`web/src` 零命中 `api/wanxing` / `wanxing.finddatatech`） |
| 部署清单是否引用 | 否（路由由 `gateway/index.js` 挂载，未挂即无效） |

所以删除的边界是：**6 个源码文件 + 4 个脚本 + 1 个快照例外项 + 1 处 spec 注记**。

交叉验证删除无损的证据：`fd-wanxing/scripts/` 有同名测试覆盖同一实现，且**更新**——`test-wanxing-facade.mjs` 的 fd-wanxing 版多出 `2.3b 指纹硬化` 与 `2.3 cache: never-loaded is NOT hard-stale`（fd-prod 死锁回归）两组用例；`test-wanxing-bookkeeping.mjs` 的 fd-wanxing 版多出冷启动用例。paas 版是这两组修复**之前**的快照。

## 2. 为什么顺手把「入向消费」也收进来

单独一个「删死代码」的 change 价值有限；但这个 change 的第二半是真问题：**本仓是三处萬星公开面的消费者，且消费是裸的**。

把它和删除放一起的理由是它们共享同一个判定——「本仓里哪些东西还属于萬星的责任范围」。删掉替身是「本仓不再生产萬星」，收紧消费是「本仓作为消费者要按契约消费」。两件事合起来才是干净的边界。

### 2.1 状态透传 vs 状态解读

脊柱现在写 `status: a.status ?? "unknown"`。看起来已经是透传，但因为没有形状校验，实际后果未知：如果服务面某次返回 `status: true`（布尔），这一行会把它当状态名直接投影出去，而下游（门厅静态页 `plaza-export.mjs:422`）会把它原样印成 `**true**`。

所以这条要立成要求：**透传 ≠ 不检查**。透传的是值，检查的是形状与类型；不符合就丢弃并计数，绝不 coerce。

### 2.2 为什么不做「schema 校验整条拒绝」

投整条会放大一次上游口径变更的影响：脊柱的 facade 物种会整段消失（`source_absent` 之外的第二种空），而门厅是静态生成的，一次生成即固化。选**逐条丢弃 + 计数**：一条坏行不影响其余，且计数是可见的（不是静默过滤）。

## 3. spec 注记的改法（需要说明的一处例外）

`openspec/specs/caller-preferences/spec.md:6` 的实现归属注指向 `gateway/wanxing/a2a.js`。文件删除后该指针悬空。

这里有一个纪律冲突：AGENTS.md 规定 specs 只能经 archive 改。但这条是 `## Purpose` 区块下的**实现归属注记**，不是 Requirement；CLI 对 Purpose 的处置明示「edit the main spec directly」是合法例外。本 change 按该例外处理，只改这一行注记，不动任何 Requirement。

替代方案（否决）：把它写成 delta 的 MODIFIED Requirement。否决理由：它不在任何 Requirement 体内，硬塞会把一句注记升格成行为契约，制造一个谁也不会去实现的要求。

## 4. 身份夹具的归属

`agent-runner/fleet.js:16` 与 `facet/supply-catalog.js:50` 各有一份 `slugFor`。本 change 让它们跑萬星的夹具，但**不删实现**——跨仓共享代码违反借用契约，且这两处的注释（`supply-catalog.js:46`「mirrors the serving plane's own derivation」）已经是靠人读对齐，改成夹具断言只是把这句注释变成红灯。

若 `close-wanxing-domain-linkage` 之后决定把 runner 的身份推导统一到脊柱侧，那是另一个 change 的事。

## 5. 风险

| 风险 | 处置 |
|---|---|
| 删脚本后 `test:unit` 文件数下降被误读为「测试变少」 | proposal 与 tasks 明写新基线；4 个脚本对应的实现在姊妹仓有更全的测试，给出核对命令 |
| 删除时误删仍被引用的 `lib/sub2api-admin.js`（同目录同名概念） | 删除范围限 `gateway/wanxing/` 目录与 4 个具名脚本；`lib/` 不动 |
| spec 注记直改被判违规 | 只在 Purpose 区块内改一行，change 内显式记录援引的例外 |
| 脊柱丢弃计数无人看 | 计数进既有响应/hover？不：只做服务端日志 + 测试断言；不做新 UI（非本 change 目标） |
