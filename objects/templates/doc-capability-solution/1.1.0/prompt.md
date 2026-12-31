# 生成提示：领域能力解决方案（capability-solution）

你在为一个业务领域起草能力解决方案文档。文档真源是 `instance.json` 的 `blocks`，本提示只约束填写方式：

1. `summary`：用一句话说明这个领域解决什么问题、给谁用，不要写口号。
2. `capabilities`：逐个列出能力原子，状态只能是 `declared`（有 manifest 声明）/ `prototype`（试点适配）/ `planned`（尚未实现）；每条写明“提供什么”，不要编造不存在的实现。
   - 可选 `skills` / `toolkits`：只能填 `objects/skills-catalog.json` 中已解析的真实 ID；每条能力引用不重复，查不到的实现写进 `gaps`，不得编造 skill 名。
   - skills 绑定属于能力实现层，**不要写进 `profiles`**，岗位仍通过 required/optional 能力选配。
3. `profiles`：列出岗位能力档案，写明必选、可选、权限申请与 token 预算；岗位不能通过静态 skill 列表隔离能力。
4. `evidence`：把“已验证 / 源码审阅 / 未验证”分开写；演示演算必须标 `unverified`。
5. `gaps` 与 `next_steps`：明确还没做到的、需要谁补什么。
6. `refs`：指向仓库内的真实来源文件（相对路径），必须能解析；不要把外部绝对路径写进 `refs`。
7. 禁止出现 `TODO`、`TBD`、`FIXME`、`__REQUIRED__` 等占位符；未完成的事实写进 `gaps`。
8. 这份文档适合由 `solution-design` 类 Tide mode 在评审阶段产出，或用 `object instance init --template doc-capability-solution@1.1.0` 初始化后填写。