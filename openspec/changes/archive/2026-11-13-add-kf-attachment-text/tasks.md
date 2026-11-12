# Tasks — add-kf-attachment-text

## 1. 类型判定（不依赖文件名）

- [x] 1.1 `server/archive/kf/extract.js`：`sniffAttachmentKind({buffer, fileNameHint})` —— 魔数 → CFB/ZIP/PDF/文本；ZIP 内搜 `xl/workbook.xml` / `word/document.xml` / `ppt/presentation.xml`
- [x] 1.2 判不出时返回 `{kind:"unknown", reason}`，不猜类型
- [x] 1.3 单测：无文件名的 xlsx/docx/pptx 各判对；后缀提示 xlsx 但内容非 ZIP 时以内容为准；二进制垃圾判 unknown

## 2. 文本抽取（上限 / 超时 / 降级）

- [x] 2.1 `extractAttachment({buffer, kind, maxBytes, maxChars, timeoutMs})` —— 输入上限、输出截断、墙钟超时；返回 `{ok, text, chars, truncated, reason}` 而**从不抛**
- [x] 2.2 解析器改**动态 import officeparser / pdf-parse**；缺失时返回 `no_extractor`。**不走 `readers.js`** —— 实测它在这一版 officeparser 上是坏的（v7 回调给的是对象、它按字符串 `.trim()`，抛 `text.trim is not a function`；且 `parseOffice` 报错后还会再抛，那条被丢弃的 promise 变成 unhandledRejection）。详见下方「发现」
- [x] 2.3 超时失败分支接 `.catch`（防未捕获拒绝带崩进程）；定时器不 `unref`，靠 `finally` 清理
- [x] 2.4 单测：**真 xlsx 抽出 118 字符含「毛利率」**；超上限不进解析器；超字数截断且 `chars` 为截断前真实值；把 `extract.js` 单独拷到 `/tmp`（向上无 node_modules）跑真 import → `no_extractor` 且不崩

## 3. 落库

- [x] 3.1 `store.js`：`kf_media` 补 `kind` / `extract_state` / `extract_error`（走 `ensureKfColumn`）
- [x] 3.2 `store.js`：新表 `kf_attachment_text(message_id PK, text, chars, truncated, kind, updated_at)`
- [x] 3.3 `putKfAttachmentText` / `getKfAttachmentText` / `markKfExtract` / `getKfMediaExtractState` / `pendingKfExtractions` / `kfExtractionCompletion`
- [x] 3.4 单测：写入幂等（重复写只有一行）；完成率在零附件时 `ratio=null`；待抽队列排除已判失败的行

## 4. 接进拉取轮次

- [x] 4.1 `media.js`：`extractAndRecord` 在文件写入成功后同轮调用；抽取成败**不改** `state`
- [x] 4.2 抽取异常/超时 → `extract_state=code` + 原因；依赖缺失 → `no_extractor`
- [x] 4.3 单测：抽取失败时 `state` 仍 `done`（反向注入：改成打回 `pending` → 该用例红）、下一轮 `attempted=0`（不重下）；缺解析器时同轮另一份附件仍抽成功

## 5. 可读面

- [x] 5.1 `ingest.js`：`kfAgentInput` 给 `peer` 消息带 `attachment {status, kind, chars, truncated, text}`，单条上限 `AGENT_ATTACHMENT_MAX_CHARS=4000`；未抽到文本时带 `status` + `reason`
- [x] 5.2 `store.js`：`searchKfMessages` 联合 `kf_attachment_text` 命中，结果标 `matchedIn:"attachment"`；正文命中的不误标
- [x] 5.3 `routes.js`：`GET /api/archive/kf/attachment?messageId=` —— 纯查库；`/media` 附带 `extraction` 口径
- [x] 5.4 单测：agent 带附件正文并按上限截断且保留原文 `chars`；未抽取时带状态而非空正文；检索命中附件；`/attachment` 三种情形（有正文 / 未抽取带原因 / 无附件 404 / 缺参 400）

## 6. 回填与运维入口

- [x] 6.1 `cli.mjs extract [--limit N]`：只选"有路径、无文本记录、且未判失败"的行
- [x] 6.2 `cli.mjs show <messageId> [--chars N]`：打印附件正文与字符数
- [x] 6.3 单测：首次回填补抽存量（`attempted=1, extracted=1`）；重复回填 `attempted=0`；文件已丢记 `skipped` 而不是 `failed`。**真机 CLI 冒烟**：用真 xlsx 落 `.bin` → `extract` 抽出 118 字符 → `show --chars 60` 正确截断

## 7. 文档

- [x] 7.1 `docs/wecom-kf-activate.md` 新增 §4.2「客户发来的附件怎么读」：类型判定依据、三项上限表、四条读法、抽取状态表
- [x] 7.2 §4.2 末尾注明纯 sidecar 无解析器 → `no_extractor`，txt/csv 仍可读，要读 Excel/PDF 用平台形态

## 8. 验证

- [x] 8.1 `node --test scripts/test-kf-attachment-text.mjs` —— **31/31 绿**
- [x] 8.2 kf 既有用例回归全绿（12 个文件、193 条，含新增 31 条）
- [x] 8.3 反向注入三处，各自证明能红且还原后 `diff` 为空：
  - 截断判定恒 `false` → 「文本超上限」红
  - 抽取失败把下载状态打回 `pending` → 「下载状态不动，且下一轮不重下」红
  - 落盘后根本不抽 → 一次红 7 条
- [x] 8.4 `openspec validate add-kf-attachment-text --strict` 通过

## 发现（本变更顺手查出的既有缺陷，未在本变更内修）

`readers.js` 的 `extractText` 对 officeparser v7 **已失效**，而 `documents.js` 的 xlsx/docx/pptx
抽取正是走它：

```
$ node -e 'import("./readers.js").then(m=>m.extractText("xlsx", fs.readFileSync("<真 xlsx>")))'
FAIL: officeparser failed for xlsx: Error: [OfficeParser]: text.trim is not a function
UNHANDLED: [OfficeParser]: text.trim is not a function      ← 被丢弃的 promise，默认会杀进程
```

根因：v7 的 `parseOffice(buf, cb)` 回调给的是 `result` 对象（文本在 `.toText()`），`readers.js`
仍当字符串用；且 `parseOffice` 在回调报错之后**还会再抛**，那条 promise 没人接。

影响面：走「文档库上传 xlsx/docx/pptx」的路径会抽不出文本；未捕获拒绝在 Node 默认策略下
会让进程退出（取决于是否设了全局 handler，本仓 grep 未见）。

未在此变更内修的理由：修它会改变 documents 通道的行为，属于另一条能力，需单独提案 + 回归。
