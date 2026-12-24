# account-scoped-pack-install — Tasks

## 1. 数据面

- [x] 1.1 pack_installs 表 + 迁移（installed_packs → builtin 层投影）+ 双读优先级。
  > 判据：迁移后老 read 路径行为不变（builtin 全可见）；新表按 owner 查询正确；唯一键冲突幂等（负例）。
  > 验证：`bash -c 'grep -q "pack_installs" db.js && node --test test/account-pack-install.test.mjs'` rc=0，10/10。
  > db.js v156 建表 + 回填投影（OR IGNORE，压实账本无表则跳过）；upsertInstalledPack/deleteInstalledPack 同步投影（migrationTableExists 守卫）；
  > 新读面 listEffectiveInstalledPacks = builtin ∪ 账号层、同 pack id 账号层胜。五处变异各红：去 ON CONFLICT / builtin 反胜 / 列表忽略 owner / 放行空 owner / 去回填 / 去压实守卫。

- [x] 1.2 物化引用入库 + 按行重放的物化器（pod 重建后安装不丢）。
  > 判据：清空本地物化目录后按库重放，装集合完整恢复；换目录重放结果字节等价。
  > 验证：`node --test test/account-pack-install.test.mjs` rc=0，14/14（新增 4 条 1.2）。物化引用 = pack_installs/installed_packs 行里的 manifest + report.dashboard.files[].sha256/aggregate hash（1.1 已入库，本卡只补重放与对拍）。
  > pack-store.js `rematerializeInstalledPacks({ baseDir, rows })`：技能走 rebuildFromDb（默认根）/ writeSkillTree（自定义根），dashboard 走 plan+materialize；重放后逐文件 sha256 对照行里记录，不一致进 `drifted`/`mismatched`（不静默）。五处变异各恰红：恒 ok / 跳技能重放 / 不写盘 / 忽略调用方 rows / 技能写空。相邻面复跑：lib/pack-dashboard-spec 14/14、test-pack-skill-install 5/5、test-pack-upgrade-prune 6/6、test-pack-cell 23/23、test-pack-install-atomicity 2/2。
  > 白名单外缺口（报回调度岗）：server.js 启动路径未调 rematerializeInstalledPacks（技能已有 boot rebuild；dashboard 树目前只有本函数能重放），"pod 重建后不丢"要在生产成立需在 boot 接一行，但 server.js 不在本卡白名单、也不在任何后续卡（2.1 routes / 2.2 agent-session）的文件表里。

## 2. 身份面

- [x] 2.1 安装/卸载/升级端点按请求身份定 owner + admin 代装审计。
  > 判据：A 身份安装后 B 身份列出不可见（负例）；无身份请求被拒（builtin 除外）；admin 代装落审计事件。
  > 验证：`node --test test/account-pack-install.test.mjs` rc=0，18/18（新增 4 条 2.1，真起 express + 真迁移库）。
  > server/routes/extensions.js 加 `/api/extensions/packs`（GET 列出 = builtin ∪ 本人）、`POST /api/extensions/packs/install`（GET 与写共用同一身份源 ownerKey；无身份 401）、`DELETE /api/extensions/packs/:packId`（只删本人行）；写面只动 pack_installs 账号层，不碰全局 installed_packs。
  > 共享安装规则导出为 `accountPackInstall`（manifest 校验 + 降级闸 + dashboard 披露），admin 代装同一规则不另写一份。
  > server/routes/admin.js 加 `POST /api/admin/pack-installs`（isAdmin 门 + ownerEmail 规范化 + 写 action_audit：args_digest 只存摘要、executor_info 记操作者）。
  > 五处变异各恰红 1：账号装也写全局层（B 会看见）/ 无身份放行 / 不写审计 / 卸载不按 owner 判 / admin 门移除。相邻面复跑：config-double-entry-parity 7/7、capability-route-fail-closed 1/1。
  > 白名单外缺口（报回调度岗）：市场购买闸与 manifest 拉取走 ctx.localPackMarket / facet 通道，2.1 的安装面已同源复用；但「升级」在账号层是同一 POST 的 version 递增（无独立端点），如要页面按 UI 语义拆升级面需前端卡。

- [x] 2.2 会话装配（工具面/技能/persona）按「builtin ∪ 身份已装」。
  > 判据：A 装插件后其会话工具面出现新工具、B 的会话不出现（负例双测）；升级后工具面换代。
  > 验证：`node --test test/account-pack-install.test.mjs` rc=0，23/23（新增 5 条 2.2：纯函数去重 / full-surface 阀 / 真 roster 双负例 / 升级卸载换代 / fail-open）。biome check 三文件 0 错。
  > `lib/full-mode-tool-scope.js` 增 `assembleSessionPacks(packs, {fullSurfaceServers})`：按 pack id 去重（账号层胜）、产出 `{packs, packIds, toolFace}`，toolFace 复用 `deriveFullModeToolScope`（undeclared 引用抬 null 的阀不变）。
  > `server/agent-session.js`：`switchableAgents(user)` 对带 packId 的 roster 条目按「该身份的 effective 集合」过滤（无身份 = 机器主人不过滤；读失败 fail-open 保持原 roster，配一条专门钉测）；新增 `sessionPackAssembly(email)` 走 `db.listEffectiveInstalledPacks(ownerKey(email))`，不缓存、每次装配重derive；以 `ctx.sessionPackAssembly` 暴露。
  > 五处变异各恰红：工具面读全局层（2 红）/ roster 去 pack 闸（2 红）/ 去重优先级反转（1 红）/ 去无身份分支（1 红）/ 去 fail-open（先 0 红→补钉测后恰 1 红）。
  > 生产接线：`server/ws.js:345,455,1061` 以 `ws.user` 调 `ctx.switchableAgents`，roster 一侧真实生效（`server/context.js:179` ctx.db 就绪）。
  > 白名单外缺口（报回调度岗）：真正 spawn dsh 的 MCP 工具面在 `dsh-profile.js::fullModeToolInputs()`（读全局 `db.listInstalledPacks()`），本卡只把「会话装配纯函数 + roster」按身份接通；`dsh-profile.js` 不在任何卡的文件表里。技能轴同理（skill 树装配在 dsh-profile/skill-materialize 侧）。多账号共用一个进程的部署下，那两条轴仍是全局层。

## 3. 验收

- [ ] 3.1 端到端：镜像不变前提下 A 装/升级/卸载全链 + pod 重建后状态保持（verify 岗实测）。
