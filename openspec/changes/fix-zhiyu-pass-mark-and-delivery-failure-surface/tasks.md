## 1. 非对话行：一份目录、一处判定

- [x] 1.1 新建 `web/src/lib/zhiyu-events.ts`：导出非对话行目录（`kind` 无关，按 `meta.event` 索引），把 `ZhiyuRoomPage` 的 `EVENT_LABEL_KEYS` 与 `ZhiyuEmbedPage` 的 `EVENT_LABEL` 两处现状键集合并去重；导出 `resolveNonChatRow(row, t)`：`kind` 为 `event`/`system` 时查目录，命中返回文案、未命中返回 `null`。验证：`npm --prefix web run typecheck` 绿；两处旧清单被删除、页面改用该函数。
- [x] 1.2 目录登记 `im_delivery_failed`（文案走 `t()`，不入硬编码）；其余同批事件（`guest_joined`/`guest_greeting`/`room_created`/`pass`/`all_passed` 等）确认已在目录内，漏的补上。验证：把本房间 19 条历史行的事件名逐个传入 `resolveNonChatRow` 均非 `null`（脚本或临时断言）。
- [x] 1.3 `ZhiyuRoomPage` 的可见性过滤改为 `resolveNonChatRow(row, t) !== null`，MUST NOT 再按 `kind === "event"` 单边过滤；`ZhiyuEmbedPage` 同样改用该函数。验证：新加一条测试——构造 `kind:"system", meta:{event:"未登记事件"}` 的行断言不可见；构造 `kind:"system", meta:{event:"im_delivery_failed"}` 断言可见且文案非裸键。
- [x] 1.4 五语补 `im_delivery_failed` 词条（zh-CN/en/ja/fr/es），措辞是人话摘要而非事件名。验证：`npm run check:locales` 绿。

## 2. 送达失败：人话内容 + 同因收敛

- [x] 2.1 `gateway/zhiyu/im-bridge.js` 的 `/delivery-failed` 落行改为：`content` 写入人话摘要（含平台与下一步），`meta.reason` 保留原始串但**不进 `content`**；摘要文案由调用方传入或在此处按平台生成。验证：`scripts/test-zhiyu-im-bridge.mjs` 增一例断言 `row.content` 含人话、且不含 `103.` 形态的地址与 `60020` 之类的原始码；`row.meta.reason` 仍含原串。
- [x] 2.2 网关侧幂等：同 `chatKey` + 同 `reason` 指纹在 60 秒内重复 POST 返回 200 但不落行。验证：测试里连发两次同 POST，断言 `zy_room_messages` 只增一行。
- [x] 2.3 `server/zhiyu-im-bridge.js` 新增 `failureRuns` 进程内收敛：同因失败按 `ZHIYU_IM_FAIL_COALESCE_MS`（默认 300000）窗口节流，`reason` 前缀带「已连续 N 条」；原因改变立即 POST 并重置计数。验证：`scripts/test-zhiyu-im-bridge.mjs` 两例——同因连败 5 次只 POST 2 次（首条 + 一条归并），原因改变时立刻多一次 POST。
- [x] 2.4 确认送达失败不影响房间内回答：`room-router` 与 `im-bridge` 的失败路径无交叉副作用。验证：既有 `test-zhiyu-im-bridge` 的端到端用例仍绿；代码检视 `tickBot` 失败分支只操作游标与收敛状态。

## 3. pass：判定与判据同源

- [x] 3.1 `gateway/zhiyu/room-router.js`：`PASS_MARK` 改为 `PASS_TOKEN = "过"`；新增 `normalizeForPass(text)`（去首尾空白 → 去成对包裹的 `「」『』（）()""''` → 去内部空白）；判定改为 `normalizeForPass(trimmed) === PASS_TOKEN`；提示词由同一常量插值，声明「仅回复：过」。验证：单测覆盖 `过` / `「过」` / `（过）` / `（ 过 ）` 均判 pass，`过一下这个` / `过去三个月的口径` 均判非 pass。
- [x] 3.2 `scripts/test-zhiyu-router.mjs` 5.2 的替身改为裸 `过`（保留原带括号例作第二例）。验证：两条都绿；红证——把 `normalizeForPass` 改成恒等函数，裸 `过` 那例必须红（提交说明里记录该红证）。
- [x] 3.3 pass 三后果收敛在既有分支内（不新增分支）：落 `kind:"event" meta:{event:"pass"}`、不进 `roomConsumeTurnBudget`、不调 `settleTurn`、`answered` 不自增。验证：测试断言 pass 回合后房间 `day_turns` 不变、无 `zyr-` 结算行、同一轮的后续座席仍能作答（cap=1 场景）。
- [x] 3.4 全员过时落 `all_passed` 事件（现状仅在无 @ 时触发；补断言）。验证：测试构造两座席全过，断言事件行存在且文案由目录渲染。

## 4. 词表覆盖门

- [x] 4.1 新增 `scripts/check-locale-coverage.mjs`：用 `web/node_modules/typescript` 的 AST 扫 `web/src/**/*.{ts,tsx}`，提取 `t("...")` 字面量键与可枚举模板字面量，断言其存在于 `web/src/locales/en/common.json`。失败输出「键 / 文件:行」。验证：伪造一处 `t("zhiyu.event.nonexistent")` 时脚本退出码非 0 并打印该键；移除后退出码 0。
- [x] 4.2 挂进 `package.json` 的 `web:build` 前置链（与 `check:locales` 串行）。验证：`npm run web:build` 在门红时不产出、门绿时正常产出。
- [x] 4.3 处理现存违规：跑一次脚本，对每个报出的缺失键决定「补词条」或「该调用点加显式 fallback」。验证：脚本在干净工作树退出码 0。

## 5. 验证与出片

- [x] 5.1 跑既有 zhiyu 套件（`node --test scripts/test-zhiyu-*.mjs`），逐项列出结果。验证：全绿，或差异有解释且不比 pristine HEAD 差。
- [x] 5.2 `npm run web:build`、`biome check .`、`npm run typecheck`、`check:locales`、新覆盖门全绿。验证：命令输出记录。
- [ ] 5.3 按 `fd-build-channel pick platform` 打印的真实脚本发四份同片镜像并滚 tag。验证：ArgoCD 同步后 `kubectl get deploy platform -o jsonpath='{.spec.template.spec.containers[0].image}'` 确认 tag 变更；pod 内 `grep normalizeForPass gateway/zhiyu/room-router.js` 命中（字面量级证据，不是函数名）。
- [ ] 5.4 生产验收三条（留时间 + 看到的内容）：①不 @ 任何座席发一条消息，房间内不出现「<座席名>：过」气泡、出现 pass 事件；②房间事件流中 `im_delivery_failed` 显示为人话，且 5 分钟内不再追加同类行；③历史 19 行裸 key 消失。验证：三条各一句实测记录。
- [ ] 5.5 运维动作（手工，非代码）：WeCom 企业可信 IP 加 `103.236.97.121`，并把「换节点/NAT 即失效」写进 `docs/wecom-kf-activate.md` 的可信 IP 段。验证：加白后一次真实群消息能在群里收到回答；文档段落存在。
