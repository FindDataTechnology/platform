## 1. 先证伪（红）

- [x] 1.1 新增用例（挂 `scripts/test-cron-manual-target-shape.mjs` 或既有 cron 套件）：`addJob({ cron, preset: "websearch::web_search", prompt: "{}" })` 必须**抛错且不落作业**；接线前它必然创建成功（这就是今天的形态）
- [x] 1.2 同文件钉住反向：`tool` + JSON `prompt` 照常创建（`targetType: "tool"`）；普通 persona `preset: "policy-brief"` 照常创建
- [x] 1.3 反向自证：把判据临时改成恒不拒，1.1 必须转红

## 2. 接线

- [x] 2.1 `cron.js` 的 `addJob` 在校验段加入：`!tool && typeof preset === "string" && preset.includes("::")` ⇒ 抛带修法的错误（点名值、说明「传 tool 而不是 preset，prompt 是 JSON 参数」）
- [x] 2.2 判据只认 `::`，不引入第二套 persona 合法性判断（roster 的 `[a-z0-9-]` 规则仍归 `dsh-profile.js`）
- [x] 2.3 不碰 `tool` 路径的既有 JSON 校验、集群岗与 a2a 分支

## 3. 回归

- [x] 3.1 与 cron 相关套件（`scripts/test-cron-*.mjs`、`scripts/test-schedul*.mjs`、`scripts/test-agent-scheduling*.mjs`）全绿
- [x] 3.2 反向扫一遍「谁会传带 `::` 的 preset」：`grep -rn 'preset:.*::' --include='*.js'` 逐条确认都是本变更该拒的形态；`spiders/*/manifest.yaml` 这类声明面若存在该形态，SHALL 一并修形
- [x] 3.3 `openspec validate fix-cron-preset-shape --strict` 通过

## 4. 交接

- [ ] 4.1 与 `fix-handoff-to-dead-post` 同批上产（两者都是创建面拒绝，同一次滚片带上去代价最低）；上产前跑血缘闸 `node scripts/check-deploy-lineage.mjs --tag <新片>`
- [ ] 4.2 上产后按 cell 账本复核：`source=cron` 且 `error LIKE '%Unknown agent preset%'` 的行不再新增（11-13T03:05Z 那条是最后一条）

## 实测记录（2026-11-15）

- 1.1 红：新用例加在**既有的** `scripts/test-tool-post-prompt-shape.mjs`（同一份 `if (tool)` 校验所在的套件），接守卫前实跑 **7 过 1 红**——红的正是「`preset` 写成工具引用且没带 `tool`」，其余七条不动。
- 1.2 反向两条同批钉住：正确的 `tool:` 写法照常创建（`targetType= "tool"`、`preset` 原样），`policy-brief` 与 `user.preset-7` 两种正常 id 不被 `::` 规则误伤。
  - 一处判据读法：`addJob` 回的是**客户端形状**（`getTask` → `clientShape`），`targetType` 被剥掉；断言要走 `engine.getTaskRecord(id)`（它对外的说明就是「给需要举证断言的测试」）。
- 1.3 红证：把判据临时改成 `if (false && ...)` ⇒ **1 红 7 绿**（只有该拒那条转红）；恢复后 8/8，文件里零红证残留。
- 3.1 回归两条口径全绿：cron 相关 9 个套件 **87/87**；所有 import `cron.js` 的 28 个套件 **362/362**。
- 3.2 生产者普查：`grep -rn "preset:.*::"` 在 `cron.js`、`server/`、`server.js`、`spiders/*/manifest.yaml` **零命中** ⇒ 这 12 条产线记录来自仓库之外的调用方（`POST /api/cron/jobs` 直传 `req.body.preset`，或 WS `cron_add`）。因此修法只能在创建面，不能在某处调用点——这一条已写进 proposal 的 Why。
