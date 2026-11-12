## 上下文

- `server/archive/kf/parse.js` 明确写着 kf 的 `file` 消息**只有 `media_id`**，没有文件名。
  落盘器 `safeMediaName` 因此按 `mediaType` 映射扩展名（`file` → `.bin`）。
- 现有解析能力在仓里已经有两套：根目录 `readers.js`（officeparser 解 xlsx/pptx，
  `@llamaindex/readers` 解 docx/csv/html/json）与 `documents.js` 里的 `pdf-parse`。
  两者都是**顶层 import**，且 `readers.js` 还带一串 llamaindex 依赖。
- `media.js` 的既有纪律：媒体失败不回滚正文、先写文件后标 done、`attempts` 与 `state` 分离。
- kf 有**两种部署形态**：平台内（依赖齐全）与纯 sidecar（文档声明"依赖只有 Node 标准库"）。

## 目标与非目标

目标：客户发来的附件内容能被检索、被 agent 读到、被运维打开看；
实现不得让"附件抽取"成为新的单点（不阻断拉取、不阻断消息、不因缺依赖崩溃）。

非目标：OCR（扫描件不抽）、附件内容的模型理解、出站上传/发送改动、读路径现场解析文件。

## 决策

### 决策 1：抽取在落盘之后、同一轮内做，而不是读时懒抽

理由：kf 附件只有 3 天可取，落盘是一次性窗口。读到才抽意味着每次读都要重解析
（xlsx 解析是几十毫秒到秒级），且一旦文件被清理就永久读不到。抽取结果落库后是稳定资产。

代价：拉取轮次变重。用两个上限约束——输入 20MB、输出字符上限——并把单次抽取放进墙钟超时里。

### 决策 2：文本单独放表，不塞进 `kf_media` 的新列

`kf_media` 是"下载状态机"表，会被 `SELECT *` 整行取（`pendingKfMedia` 就是这么取的）。
把 20000 字符的正文塞进去，会让每轮待取查询拖着所有历史正文。

所以：`kf_media` 只补**轻量状态列**（`kind`、`extract_state`、`extract_error`），
正文进 `kf_attachment_text(message_id TEXT PRIMARY KEY, text, chars, truncated, kind, updated_at)`。
主键用 `message_id` 而不是 `kf_media.id`：一条消息对应一个附件是 kf 的常态，
而检索与取正文都是按消息定位的。

### 决策 3：类型判定按内容，三级依据

kf 不给文件名，所以"看后缀"这条路整体不可用。判定顺序：

1. **魔数**：`%PDF` → pdf；`D0 CF 11 E0 A1 B1 1A E1` → CFB（老 doc/xls）；`PK\x03\x04` → ZIP 容器；
   前 8KB 无 `0x00` → 文本（csv/txt）。
2. **ZIP 内条目名**：ZIP 的本地文件头里条目名是**明文**，直接在字节里搜
   `xl/workbook.xml` / `word/document.xml` / `ppt/presentation.xml` 即可区分
   xlsx / docx / pptx，不需要解压、不需要增量解压库。
3. **扩展名只作提示**：与内容不符时以内容为准（与出站闸门 `upload-guard` 的
   "扩展名 + 魔数双校验，不一致即拒"同一哲学，但这里方向相反：不从名字推类型）。

CFB 家族的 doc/xls 不做二级区分（要在 OLE 目录里找 `WordDocument` / `Workbook` 流）。
`officeparser` 对两者都能处理，所以按 `xls` 交给它；抽不出来就记失败并保留原因。

### 决策 4：解析器用动态 import，缺依赖即降级

`readers.js` / `pdf-parse` 都是重依赖，且仓里已有顶层 import。kf 侧不能顶层 import 它们：

```js
const mod = await import("../../readers.js").catch(() => null);
```

- 平台形态：import 成功，正常抽取；
- sidecar 形态（只拷了 stdlib 文件）：import 失败 → `extract_state = 'no_extractor'`，
  附件与消息状态一切照旧。

这条把"可选能力"做成了显式的、可观测的状态，而不是 try/catch 吞掉。

### 决策 5：读路径零 I/O

`GET /attachment` 只查 `kf_attachment_text`。不下载、不重新解析、不读文件。
理由与"只读面不承载对外动作"同源：读接口应当是纯查询，能承受高频调用且不会因为
磁盘/网络状态改变行为。

### 决策 6：agent 输入有界且自描述

`kfAgentInput` 每条消息最多带 `AGENT_ATTACHMENT_MAX_CHARS`（4000）字符，
超出标 `truncated: true` 并保留 `chars`（截断前真实字符数）。
抽取未完成时带 `status: 'not_extracted' | 'failed' | 'no_extractor'`，
**不伪装成空正文**——空正文会让 agent 认为客户只发了空气。

## 风险与权衡

| 风险 | 处置 |
|---|---|
| 恶意/畸形文件让解析器挂住 | 墙钟超时 + 输入上限；超时记失败，`Promise.race` 的失败分支必须接 `.catch`，否则未捕获拒绝会带崩进程 |
| 抽取拖慢一轮拉取（20 个附件 × 秒级） | 单轮上限已有（`limit`）；超时兜底；抽取失败不影响消息入库 |
| officeparser 把整表摊成几十万字符 | 输出字符上限 + `truncated` 标记；字符数记截断前的值 |
| 老库升级 | `CREATE TABLE IF NOT EXISTS` + `ensureKfColumn`，不重建表、不丢游标 |
| 回填把已失败的又抽一遍 | 回填只选"有路径且无文本记录"的行；失败行不选（避免无限重试同一坏文件） |

## 迁移

无数据迁移。升级后新到的附件自动抽；存量附件由 `cli.mjs extract` 显式回填一次。
