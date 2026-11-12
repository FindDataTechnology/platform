# Tasks — add-kf-attachment-text

## 1. 类型判定（不依赖文件名）

- [ ] 1.1 `server/archive/kf/extract.js`：`sniffAttachmentKind({buffer, fileNameHint})` —— 魔数 → CFB/ZIP/PDF/文本；ZIP 内搜 `xl/workbook.xml` / `word/document.xml` / `ppt/presentation.xml`
- [ ] 1.2 判不出时返回 `{kind:"unknown", reason}`，不猜类型
- [ ] 1.3 单测：无文件名的 xlsx/docx/pptx 各判对；后缀提示 xlsx 但内容非 ZIP 时以内容为准；二进制垃圾判 unknown

## 2. 文本抽取（上限 / 超时 / 降级）

- [ ] 2.1 `extractAttachment({buffer, kind, maxBytes, maxChars, timeoutMs})` —— 输入上限、输出截断、墙钟超时；返回 `{ok, text, chars, truncated, reason}` 而**从不抛**
- [ ] 2.2 动态 import `../../readers.js` 与 `pdf-parse`；缺失时返回 `no_extractor`
- [ ] 2.3 超时失败分支接 `.catch`（防未捕获拒绝带崩进程）
- [ ] 2.4 单测：真 xlsx 抽到单元格文本；超上限不进解析器；超字数截断且 `chars` 为截断前真实值；`readers.js` 不可用时 `no_extractor` 且不抛

## 3. 落库

- [ ] 3.1 `store.js`：`kf_media` 补 `kind` / `extract_state` / `extract_error`（走 `ensureKfColumn`）
- [ ] 3.2 `store.js`：新表 `kf_attachment_text(message_id PK, text, chars, truncated, kind, updated_at)`
- [ ] 3.3 `putKfAttachmentText` / `getKfAttachmentText` / `pendingKfExtractions` / `kfExtractionCompletion`
- [ ] 3.4 单测：老库（无新列）打开即补列；写入幂等；完成率在零附件时返回 `null`

## 4. 接进拉取轮次

- [ ] 4.1 `media.js`：文件写入成功后同轮抽取；抽取成败**不改** `state`
- [ ] 4.2 抽取异常/超时 → `extract_state='failed'` + 原因；依赖缺失 → `no_extractor`
- [ ] 4.3 单测：抽取抛错时附件仍 `done`、文件仍在、下一轮不重下；同一轮多个附件互不影响

## 5. 可读面

- [ ] 5.1 `ingest.js`：`kfAgentInput` 给 `peer` 消息带 `attachment {kind, chars, truncated, text}`，单条上限 4000；未抽到文本时带 `status`
- [ ] 5.2 `store.js`：`searchKfMessages` 联合 `kf_attachment_text` 命中，结果标 `matchedIn:"attachment"`
- [ ] 5.3 `routes.js`：`GET /api/archive/kf/attachment?messageId=` —— 纯查库，返回 `{kind, chars, truncated, text}` 或明确原因
- [ ] 5.4 单测：agent 输入带附件文本并按上限截断；未抽取时带 status 而非空正文；检索能命中附件正文；`/attachment` 对无记录返回明确原因

## 6. 回填与运维入口

- [ ] 6.1 `cli.mjs extract [--limit N]`：只选"有路径、无文本记录、且未判失败"的行
- [ ] 6.2 `cli.mjs show <messageId>`：打印该消息的附件文本（截断显示，附字符数）
- [ ] 6.3 单测：首次回填补抽存量；重复回填记录数不变；失败行不被反复抽

## 7. 文档

- [ ] 7.1 `docs/wecom-kf-activate.md` 增「客户发来的附件怎么读」：支持的类型、上限、`extract` 回填、`show` 查看、降级说明
- [ ] 7.2 在 sidecar 章节注明：纯 sidecar 无解析器 → `no_extractor`，要抽取请用平台形态

## 8. 验证

- [ ] 8.1 `node --test scripts/test-kf-attachment-text.mjs` 全绿
- [ ] 8.2 kf 既有用例回归全绿（`test-kf-*.mjs`）
- [ ] 8.3 反向注入：关掉抽取上限 → 用例必须红；去掉超时 `.catch` → 用例必须红
- [ ] 8.4 `openspec validate add-kf-attachment-text --strict` 通过
