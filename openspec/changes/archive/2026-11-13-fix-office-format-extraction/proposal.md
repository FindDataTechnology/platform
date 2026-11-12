## Why

`document-management` 已声明"上传的文档要在本地抽出文本（含 office 格式）"，但**这条现在是坏的**：
`readers.js` 的 officeparser 分支仍按 v6 的回调签名写（把回调第一参当字符串），而装的
`officeparser@7.8.0` 给的是 `ParsedOffice` 对象、文本要 `.toText()`。实测一份真 xlsx：

```
$ node -e 'import("./readers.js").then(m => m.extractText("xlsx", readFileSync("<真 xlsx>")))'
FAIL: officeparser failed for xlsx: Error: [OfficeParser]: text.trim is not a function
UNHANDLED: [OfficeParser]: text.trim is not a function
```

两件事同时发生：

1. **抽不出来**——用户往文档库传 Excel/PPT，得到 `error` 行，而不是文本；
2. **第二条更严重**：`parseOffice` 在回调里报错后**还会再抛一次**，而 `readers.js` 不接它的
   返回值，那条 promise 没人处理 → `unhandledRejection`。Node 的默认策略是**结束进程**。
   也就是说，一份坏文件就可能把服务带走，而表面症状只是"文档导入失败"。

为什么现在修：刚交付的 kf 附件抽取绕开了 `readers.js`（自己调 v7 接口），所以 kf 那条路是好的；
但文档库这条老路仍然是坏的，同一份依赖在两个地方有两种用法，迟早再次踩到。

## What Changes

- `readers.js` 的 officeparser 分支改为 **await v7 的 `parseOffice(buffer)`**，从返回值的
  `.toText()` 取文本，并兼容"直接返回字符串"的旧形态。
- 等待 promise 本身就是修复的一半：解析错误现在由 `await` 接收到，不再变成无人处理的拒绝。
- 增加用例：真 xlsx 抽得到已知表头；坏文件报错但**不产生未捕获拒绝**；空文本判失败。
- 不改：CSV/DOCX/HTML/JSON 走 llamaindex 的分支（那条没坏）；不改文档入库的状态机。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

（无 requirement 变更 —— `document-management` 已要求"office 格式必须抽出文本"，
本条修复是让实现回到该要求，不新增/改写 requirement）

> 注：本 change 的 `.openspec.yaml` 置 `skip_specs: true`。

## Impact

- 代码：`readers.js`（一处分支）
- 行为：文档库上传 xlsx/pptx 由"必失败"变"能抽文本"；解析失败不再可能触发进程退出
- 依赖：不变（仍是 `officeparser@^7.5.1`）；影响面限于 office 家族
- 与 kf 附件抽取的关系：那边已独立实现（不走 `readers.js`），本修复不改变它的行为
