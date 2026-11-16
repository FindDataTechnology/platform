## 1. 先证伪（红）

- [x] 1.1 新增用例（挂既有的 `scripts/test-tool-post-prompt-shape.mjs`——同一份 `if (tool)` 校验就在那里）：`addJob({ cron, preset: "websearch::web_search", prompt: "{}" })` 必须**抛错且不落作业**；接线前它必然创建成功（这就是今天的形态）
- [x] 1.2 同文件钉住反向：`tool` + JSON `prompt` 照常创建（`targetType: "tool"`）；普通 persona `preset: "policy-brief"` 与点号形式的 `user.preset-7` 照常创建
- [x] 1.3 反向自证：把判据临时改成恒不拒，1.1 必须转红
- [x] 1.4 **编辑面**同样先红：对一条健康的 persona 作业 `updateJob(id, { preset: "websearch::web_search" })` 必须抛错且记录不变；正确的改绑（传 `tool` + JSON `prompt`）必须生效

## 2. 接线

- [x] 2.1 `cron.js` 抽出 `assertPresetShape({ preset, tool })`：`tool === undefined && typeof preset === "string" && preset.includes("::")` ⇒ 抛带修法的错误（点名值、说明「传 tool 而不是 preset，prompt 是 JSON 参数」）
- [x] 2.2 同一函数在**两处**调用：`addJob` 的目标校验段、`updateJob` 的「最多一个目标」检查之后（判据只有一份，两面共用）
- [x] 2.3 判据只认 `::`，不引入第二套 persona 合法性判断（roster 的 `[a-z0-9-]` 规则仍归 `dsh-profile.js`）
- [x] 2.4 不碰 `tool` 路径的既有 JSON 校验、集群岗与 a2a 分支；被拒的改绑在写入前就返回，记录零改动

## 3. 回归

- [x] 3.1 与 cron 相关套件全绿（cron 面 9 套件 87/87；所有 import `cron.js` 的 28 套件 362/362）
- [x] 3.2 反向扫一遍「谁会传带 `::` 的 preset」：`grep -rn 'preset:.*::'` 在 `cron.js`、`server/`、`server.js`、`spiders/*/manifest.yaml` **零命中**（结论见 4.3——这条事实的解读已订正）
- [x] 3.3 `openspec validate fix-cron-preset-shape --strict` 通过

## 4. 交接

- [x] 4.1 已与 `fix-handoff-to-dead-post` 同批上产（2026-11-15，镜像 `sha-433fe02`，源 `fecfbf198`）：两者都是写入面拒绝，同一次滚片带上去；出片前跑的是 `check-snapshot-base-lineage.mjs --deployed-from-pod platform`（`check-deploy-lineage.mjs` 这个名字在仓里不存在），四份核心同片、`--live` 三个能力标记全 present。
- [x] 4.2 上产后按 cell 账本复核通过：`member_turn_events` 里 `source='cron' AND error LIKE '%Unknown agent preset%'` 全库 30 行，最后一条仍是 `2026-11-13T03:05:45.148Z`（`websearch::web_search`，属已修的池认领缺陷）；滚片时刻（`2026-11-14T20:29Z`）之后新增 **0** 行。
- [x] 4.3 **因果订正（2026-11-15）**：账本里那 12 条 `source=cron` 的 `websearch::web_search` 失败是**池认领工具任务**造成的（worker 按工具名 spawn ⇒ 运行期报 unknown preset），已由 `eb378d6e0`（2026-11-13T03:25Z，`fix(pool): 池不再认领工具目标`）修掉且该提交在在役基线 `9fa2f7cfe` 内；提交说明点名的正是 `job_1794224747477_wjg1rw` 与「累计 8 次 / 最后 2026-11-13T03:05:44Z」，与账本末条 03:05:45Z 对得上。另 18 条 persona 类是「目标已不在 roster」的 A 类（2026-11-04T22:35–22:38 一次集中爆发，此后零）。**本变更对应的 C 类（`preset` 带 `::` 而 `tool` 缺省）产线上一条都没有** ⇒ 它是**不变量守卫**，不是事故复盘；proposal 的 Why 已按此重写

## 实测记录（2026-11-15）

- 1.1/1.4 红：接守卫前 `node --test scripts/test-tool-post-prompt-shape.mjs` **7 过 1 红**（创建面那条）；编辑面那条在 1.4 补上后又单证一次。
- 1.2 反向三例同批钉住：正确的 `tool:` 写法照常（`targetType= "tool"`、`preset` 原样）、`policy-brief` 与 `user.preset-7` 不被 `::` 规则误伤。
  - 一处判据读法：`addJob` 回的是**客户端形状**（`getTask` → `clientShape`），`targetType` 被剥掉；断言要走 `engine.getTaskRecord(id)`（它对外的说明就是「给需要举证断言的测试」）。
- 1.3 红证：把判据临时改成 `if (false && ...)` ⇒ **1 红 7 绿**；恢复后 8/8、零红证残留。
- 1.4 红证（另一臂）：只删掉 `updateJob` 里那一处调用 ⇒ **1 红 8 绿**，红的正是编辑面那条 ⇒ 两臂各证一次，不共用一个红证。
- 3.1 回归：cron 相关 9 套件 **87/87**；所有 import `cron.js` 的 28 套件 **362/362**。
- 全套件终态：`scripts/test-tool-post-prompt-shape.mjs` **9/9**。
