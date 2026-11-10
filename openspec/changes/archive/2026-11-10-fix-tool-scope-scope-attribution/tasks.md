# Tasks — fix-tool-scope-scope-attribution

## 1. 定位（用最小验证，不靠推断）

- [x] 1.1 确认技能注册泄漏到别的 agent 的 roster
  - 实证：scope A 注册 `mcp__beta__scoped_tool` → `scope B.tools.schemas()` 含它
- [x] 1.2 排除 bridge 影子
  - 实证：**不装** `installMcpToolRegisterShadow` 时同样泄漏 ⇒ 源在上游注册语义
- [x] 1.3 定位到接收者归属
  - 实证：`scopeOf(capture.ctx)`={seam}、`capture.ctx.tools.ctx` 也是 {seam}，
    但 `register/restrict` 内部 `this.ctx` 是 root（`scopeOf(inst.ctx)` undefined）
- [x] 1.4 确认逃生口 `tools.restrict({deny})` 不可用
  - 实证：agent 作用域下抛 `tools.restrict() requires a scoped context (agent.ctx)`；
    deny 前后 roster 不变（这正是"最小验证"要求的结论：**不能**移除）
- [x] 1.5 版本对账
  - 实证：pin 与实装均为 `cordis 4.0.4` / `dsh-* 0.2.0-rc.2`；测试文件头 `0.1.1-rc.2` 是过期注释

## 2. 改断言（钉死现状，双向可逆）

- [x] 2.1 用例改名 + 保留"本作用域可见"
- [x] 2.2 断言"另一 agent 的 roster 看得见"（0.2.0 事实）
- [x] 2.3 断言 `tools.restrict({deny})` 抛 `requires a scoped context`
- [x] 2.4 落决定记录在用例内（为何不在本单改产品、两条恢复路线、回滚点）

## 3. 验

- [x] 3.1 该文件 3/3 绿
- [x] 3.2 反向验证 ×2（旧契约 / restrict 可用）各自变红，还原后绿
- [x] 3.3 `biome check` 无告警
- [x] 3.4 全量并发对账（`--test-concurrency=2 --test-timeout=180000`，`scripts/test-*.mjs`）
  - 结果：**4520 条 / 1 红**，唯一红与本单无关：
    `test-official-locale-gate.mjs:93` → `docs/fleet-templates/invest-trading-fleet.seed.json:
    i18n.en overlay missing`（属模板本地化方向，需补 seed 的 en overlay）
  - 本单两条（`fleet-report-lane`、`tool-scope-register-seam`）在全量里**不再出现**
  - **注意**：全量并非全绿，因此本单归档的前提是那 1 条另案处理；本单自身证据
    （泄漏复现 + 双向钉死 + 两次反向验证）不依赖全量结果
