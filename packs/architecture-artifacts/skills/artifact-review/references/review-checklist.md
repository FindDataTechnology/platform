# Artifact 评审检查表

> 复制到评审 note 或逐项勾选；任一项不满足时用 `request_change` / `reject`，不要 `approve`。

## 必查项

- [ ] **对象正确**：评审的是 `<id>` 的当前 `version / revision`（页面上与 `show` 返回一致）。
- [ ] **读者匹配**：`kind` / `audience` 与内容一致；对人可读（summary 说清给谁看、回答什么）。
- [ ] **新鲜度**：`freshness.state = ok` 或 `external`（external 需在 note 说明）；`modified` / `missing` 必须退回修。
- [ ] **来源可追溯**：`sources` 指向目标契约 / 蓝图 / 规范 / 源文件，不是空泛口号。
- [ ] **证据可核验**：`evidence` 有真实截图/日志/证据包；没有证据的强结论要降级措辞或补证。
- [ ] **预览可见**：`/artifacts#artifact=<id>` 能正常渲染（HTML 可滚动、Markdown 可读、SVG/图可见、链接可打开）。
- [ ] **红线**：无密钥、隐私、内网敏感地址；对外材料已确认可脱敏。
- [ ] **版本纪律**：知道内容一改就会 revision+1 并使本次通过失效。

## 常见退回原因与意见写法

- 新鲜度缺失 → “文件在登记后被改动：请同 id 重新 `facet artifact register` 后重审。”
- 缺证据 → “结论缺少证据，请补 SVG/截图或测试日志到 `--evidence`，再送审。”
- 读者错位 → “这是给外部客户看的，请去掉内部术语并补一段价值主张 summary。”
- 图不明 → “Context 图混入了内部服务，请拆成 Context（外）与 Container（内）两张。”
- 旧审批复用 → “内容已是 r2，r1 的通过无效，需对 r2 重新评审。”

## 发布后

- 发布成功状态为 `published`，记录 `publishedAt` 与事件。
- 被后续版本取代后执行 `facet artifact archive <id>`；归档后不可再发布。