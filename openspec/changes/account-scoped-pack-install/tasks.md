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

- [ ] 2.1 安装/卸载/升级端点按请求身份定 owner + admin 代装审计。
  > 判据：A 身份安装后 B 身份列出不可见（负例）；无身份请求被拒（builtin 除外）；admin 代装落审计事件。

- [ ] 2.2 会话装配（工具面/技能/persona）按「builtin ∪ 身份已装」。
  > 判据：A 装插件后其会话工具面出现新工具、B 的会话不出现（负例双测）；升级后工具面换代。

## 3. 验收

- [ ] 3.1 端到端：镜像不变前提下 A 装/升级/卸载全链 + pod 重建后状态保持（verify 岗实测）。
