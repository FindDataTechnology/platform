## Why

客户在微信里发来的报价单、营业执照、清单，正文其实全在附件里；而这些附件对系统当前是**不可见**的。
两个原因叠加：

1. 微信客服的 `file` 消息**只带 `media_id`，不带文件名**（`server/archive/kf/parse.js` 里明写着
   "不要假装有"），落盘后扩展名只能是 `.bin`，靠后缀连"这是不是一张 Excel"都判断不了；
2. `filterForAgentInput` 只按 `origin` 过滤、不看消息类型，`file` 行的 `text` 是空串，
   于是"客户发了一份表"进到 agent 眼里就变成一条**空消息**。

结果是：附件被下载、被计了字节数、状态 `done`，但**内容谁都读不到**——检索搜不到、
agent 看不到、运维翻会话也只看到一行空白。这正是客户问「能不能收 Excel」时还缺的那一半
（发出去那一半已在 `add-kf-file-reply` 交付）。

## What Changes

- 新增附件**文本化**：附件落盘成功后抽取纯文本，存进独立表 `kf_attachment_text`（不塞进
  `kf_media`，避免 `SELECT *` 拖大行）；抽取状态与文件状态**分开**，抽取失败不改文件状态、不重试下载。
- 新增**类型判定**：kf 不提供文件名，所以按头部魔数 + ZIP 内条目名判定（`xl/workbook.xml` →
  xlsx、`word/document.xml` → docx、`ppt/presentation.xml` → pptx），并处理 CFB 老格式与 PDF/CSV/TXT。
- 新增**上限与超时**：单文件 ≤ 20MB、抽取结果按字符截断（默认 20000）、抽取有墙钟超时；
  超时记 `failed` 并保留原因，**不得把拉取轮次挂住**。
- 新增**降级**：抽取依赖（officeparser / pdf-parse / `readers.js`）在纯 sidecar 形态可能不存在，
  此时动态 import 失败 → 记 `no_extractor`，附件与消息一切照旧，进程不崩。
- 修改 agent 输入：`kfAgentInput` 对 `peer` 的附件消息带上定长摘要与全文（有界），
  让"客户发来的表"不再是空消息。
- 修改检索：`searchKfMessages` 同时命中附件正文，命中时标出命中的是哪个附件。
- 修改只读 HTTP 面：新增 `GET /api/archive/kf/attachment?messageId=`，取单条附件的抽取文本（有界）。
- 新增回填入口：`cli.mjs extract` 处理"文件已在盘上、但还没抽过"的历史行——
  首批部署升级时存量附件不必重下。

非目标：不做 OCR（扫描件 PDF/图片不抽）、不做附件内容的模型理解、不改上传/发送通道。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `wecom-kf`: 附件补取多一步"文本化"；agent 输入与检索必须能读到附件正文；只读面多一条取附件正文的入口

## Impact

- 代码：新增 `server/archive/kf/extract.js`；改 `server/archive/kf/media.js`（落盘后抽取）、
  `store.js`（新表 + 补列 + 检索联合）、`ingest.js`（`kfAgentInput` 带附件）、
  `routes.js`（`/attachment`）、`cli.mjs`（`extract` / `show`）
- 数据：`kf_media` 补三列（`kind` / `extract_state` / `extract_error`），新表 `kf_attachment_text`；
  全部走 `ensureKfColumn` / `CREATE TABLE IF NOT EXISTS`，老库原地升级
- 依赖：`officeparser`、`pdf-parse`、`@llamaindex/readers`（均已在 `package.json` 的 dependencies，
  镜像内存在）；sidecar 形态缺依赖时降级为不抽取
- 文档：`docs/wecom-kf-activate.md` 补"客户发来的附件怎么读"
- 不影响：拉取窗口、48 小时回复窗口、出站上传/发送、只读面"不承载对外动作"这条约束
