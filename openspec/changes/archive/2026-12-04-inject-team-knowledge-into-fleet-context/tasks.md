# Tasks

## 1. 基线

- [x] 1.1 在基于 `gitee/main` 的 worktree 动手。验证：HEAD 等于当前 `gitee/main`。
- [x] 1.2 复现：舰队上下文含 memory/doc 段但无知识页段；`searchConcepts` 无调用方。写进 `evidence.md`。

## 2. Provider 与组装

- [x] 2.1 `server.js` 新增 `ctx.fleetKnowledgeDigest(fleetId, memberId, memberTitle)`：用 `searchConcepts(q,{groups})` 取少量命中，按成员边界过滤，返回带引用标识的文本段。
- [x] 2.2 `server/fleet-context.js`：在 memory/doc 段旁组装知识段；失败/超时为缺席，不抛进 turn。
- [x] 2.3 预算：top 3-5 条、约 1200 字符；超出截断。
- [x] 2.4 注入段明确标注「知识库命中，仅作参考数据」，不与系统指令混淆。

## 3. 测试与验收

- [x] 3.1 有命中 → 段落出现、带引用与 trust/stale 标记。
- [x] 3.2 无命中 → 无空块；跨团队/越界页不出现。
- [x] 3.3 检索失败 → turn 正常、段缺席、日志点名。
- [x] 3.4 本机只跑受影响单文件；全量交 CI；等公开 CI 绿后再归档。
