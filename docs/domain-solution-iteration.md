# 领域方案文档自迭代（deterministic patrol → Tide → solution-design）

领域能力解决方案文档（`objects/instances/<domain>-solution/instance.json`，模板 `doc-capability-solution@1.1.0`）
不是一次性写完就结束的静态文档。这里把它接成一个**确定性巡检 + 有缺口才入 Tide**的闭环：
巡检本身不调用模型、不消耗 token；只有确实存在缺口（missing / invalid / template_mismatch）
的领域才会生成一个活跃 change 进入 Tide 待办，由 Tide 按正常 sprint 门禁执行与集成。

## 闭环步骤

1. **确定性巡检**（无 LLM）：
   ```sh
   node scripts/domain-docs-patrol.mjs            # 人读摘要，gaps=0 即健康
   node scripts/domain-docs-patrol.mjs --json     # 机器可读（schema domain-docs-patrol/1）
   node scripts/domain-docs-patrol.mjs --strict   # 有缺口时退出码 1（适合 CI/监控）
   ```
   它读取 `web/public/domains.json` / `facet/web/public/domains.json` + `objects/` 对象库，
   复用 `facet/object-routes.js` 的 `solution-design` coverage，逐域核对 canonical
   capability-solution 实例是否存在、模板 pin 是否匹配当前 `doc-capability-solution@1.1.0`
   摘要、实例结构/引用/技能校验是否通过；并对 `skillRuntime`（本地实际安装的包/技能/MCP）
   给出观测数据，但**不把本机未安装环境当成文档缺口**（避免无意义入队）。
2. **有缺口才入 Tide**：
   ```sh
   node scripts/domain-docs-patrol.mjs --enqueue --dry-run   # 先看会生成哪些 change
   node scripts/domain-docs-patrol.mjs --enqueue             # 每个缺口领域生成一个 change
   ```
   只为缺口领域写 `openspec/changes/domain-docs-<domain>/proposal.md`（frontmatter `domain: <domain>`）
   与 `tasks.md`（未勾选任务明确指向 `objects/instances/<domain>-solution/instance.json`、
   `check-domain-documents` 与 patrol 复验）。生成是幂等的：已有同名 change 不会重写；
   文档已经健康时零输出、不产生任何 change。
3. **Tide 规划与执行**：Tide 的实时 gap scanner（`lib/goal-loop-scanner.js`）把活跃 change
   扫成 `change:domain-docs-<domain>` 候选，并从 proposal frontmatter 读取 `domain` 元数据。
   - 专用评审 sprint：`facet mode use solution-design --repo .`（或 `facet sprint plan --mode solution-design`）
     只扫描活跃 changes，工作包文档路径解析为 `objects/instances/{domain}-solution`，
     固定模板 pin `doc-capability-solution@1.1.0`，`solution-docs`（documents-required）与
     `integration`（integration-verify）门禁通过后自动集成/落地。
   - 默认 `fast-sprint` 也可以消费这些 change 候选（任务文本已指向 canonical 实例与校验命令）。
4. **复验与收口**：会话结束前运行 `node scripts/check-domain-documents.mjs` 与
   `node scripts/domain-docs-patrol.mjs`；门禁校验对象实例（模板 pin、blocks schema、占位符、
   refs、skills、review/approved 状态）。领域恢复 `ok` 后巡检不再生成该域 change，
   已存在的 change 由正常 Tide 收口/归档流程处理（patrol 不删除已有 change，避免抢跑在途工作包）。
5. **触发方式**：确定性巡检适合每天/每次领域变更后跑一次（例如 cron：
   `0 3 * * * cd <repo> && node scripts/domain-docs-patrol.mjs --enqueue >> /tmp/domain-docs-patrol.log 2>&1`），
   或由 CI/监控以 `--strict` 检查静态覆盖；是否接入自动触发留作部署配置，不引入新的常驻模型会话。

## 边界与诚实性

- patrol 是确定性静态检查：不发模型请求、不改对象实例内容、不乱删 change。
- `skillRuntime` 观测到的 `ready/missing` 反映当前运行环境已安装能力，不等于文档错误；
  能力声明是否已实现/已验证由工作包对照真实目录与代码更新，未验证只能标 `declared`/`planned` 或写入 `gaps`。
- 文档内容质量（方案是否合理、能力边界是否准确）仍由 Tide 工作包（执行会话 + 对象模板校验 + 正常评审/收口）
  负责；`solution-design` 的自动门禁是结构与模板门禁，不等同于人工内容评审。
