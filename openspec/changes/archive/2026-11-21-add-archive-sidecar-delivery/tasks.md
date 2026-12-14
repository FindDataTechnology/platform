## 1. 打包边界

- [ ] 1.1 镜像构建不 COPY SDK 二进制与私钥 —— **部分完成**：Dockerfile 是 `COPY . .`（非白名单），已改由 `.dockerignore` 兜底（`**/libWeWorkFinanceSdk*`、`*.pem`、`*.key`、`private_key*`、`apiclient_key*`），并用同一份规则建最小上下文实测：`COPY . /ctx/` 后 `find` 出来只有正常文件，`.so/.dylib/.dll` 与 `*.pem/*.key` 全部不出现。**仍缺**：真镜像的 `docker run --rm <img> find / -name 'libWeWorkFinanceSdk*'`（要等真镜像构建）
- [x] 1.2 SDK 挂载点与校验：`/opt/wecom-sdk/libWeWorkFinanceSdk_C.so` + sha256 期望值位，验证=校验值不符时启动即拒（`verifySdkFile` + `sdk_sha256_mismatch` blocker，四态可辨）
- [x] 1.3 私钥只读挂载，未挂载时通道进入"未配置"而非崩溃，验证=不挂载时 `activate --check` 退出码 1 且 blocker 为 `private_key_missing`
- [x] 1.4 依赖审计：`npm ls` / `pip show` 中不存在把官方 SDK 打进包内的封装，验证=审计脚本对两份依赖树断言为空
- [x] 1.5 源仓库审计脚本 `scripts/audit-archive-packaging.mjs`：**四查**（2026-11-12 补第四项）SDK 二进制 / 私钥 / 打包型依赖 / 构建上下文排除，验证=各例注入变红后恢复通过（既有三例 + 新增缺 SDK 规则、缺私钥规则、有 Dockerfile 无 .dockerignore、无 Dockerfile 不要求，共 5 条）
- [ ] 1.6 镜像层扫描仍待做（本机无 docker；已用 cheap3 的 docker 建最小上下文验证 .dockerignore 语义，但真镜像的 `find /` 仍需在构建环境执行）

## 2. 激活清单

- [x] 2.1a 五项逐项校验 `runDoctor` 的 `checks` + `blockers`：archive_not_enabled / private_key_missing / secret_* / sdk_unavailable / egress_ip_mismatch / seat_scope_unset，验证=`test-archive-media-doctor.mjs` 逐项注入缺失各断言一次
- [x] 2.1b CLI 子命令 `archive activate --check` 包装（`server/archive/cli.mjs`），验证=未配置时退出码 1 且逐项点名
- [ ] 2.2 secret 类型错误可识别：普通应用 secret 被配置时报"凭据类型不匹配"，验证=用两枚不同来源 secret 各跑一次
- [x] 2.3 未就绪时拒绝启动拉取循环，验证=缺任一项时 `activate --check` 退出码非 0（部署脚本据此不启动循环）

## 3. 就绪自检

- [x] 3.1 `runDoctor`：五项状态 + 出口 IP + 生效/购买席位 gap + 上次成功 + 滞后 + 单一结论 + `doctorLine` 一行摘要，验证=`test-archive-media-doctor.mjs` 五个场景（齐备/缺私钥/有接口零数据/滞后不可补偿/出口不一致）
- [x] 3.2 出口 IP 取 helper ping 的实测值（不回填配置），验证=配置 1.2.3.4、实际 9.9.9.9 时 `egress_ip_mismatch` 且 `checks.actualEgressIp` 为实测值
- [x] 3.3 滞后 >5 天 → `history_unrecoverable` blocker + `lag.level=lost`，验证=时间旅行桩用例

## 4. 交付验收

- [x] 4.1 验收报告产出四实数（生效席位 / 会话数 / 同意占比 / 滞后曲线），验证=同一份数据同一时刻两次生成完全一致（幂等，`buildAcceptanceReport`）
- [x] 4.1b `cli.mjs acceptance [--out]`：判定为未通过时退出码 1，零数据不放过
- [x] 4.2 "就绪但零数据"判未通过且分流，验证=`test-archive-media-doctor.mjs` 断言 `ok=false` 且 verdict 为「已就绪但零数据」
- [x] 4.3 同意占比与拒绝数并列：`coverageReport.conversations.consentRatio` + `coverageReasons` 四类归因，验证=`test-archive-query.mjs` 未覆盖原因三类可分

## 5. 数据归属

- [x] 5.1 库为标准 SQLite，验证=`PRAGMA integrity_check` 为 ok 且无需我方工具即可读（`cli.mjs integrity`）
- [x] 5.2 导出命令产出开放格式 JSONL，验证=导回空库后五类条数一致、附件凭据保留
- [x] 5.2b 导出幂等：两次导出的数据文件逐字节一致，清单计数与文件摘要一致
- [x] 5.3 停用后数据留存：卸载流程不断言删除，验证=停用脚本执行后库文件仍在且可读（`cli.mjs deactivate` 出收据、零删除路径）

## 6. 交付文档

- [x] 6.1 `docs/archive-sidecar-activate.md` 五项清单面向客户管理员写，验证=按文档从零走一遍能起通道（真租户自测待 8.x）
- [x] 6.2 明确写"席位由客户直付、私钥不出客户环境、我们不承接数据处理者身份"，验证=法务口径复核（文档 §0 表内）
- [x] 6.3 写清 SDK 下载指引与不可转发约束，验证=文档包含官方获取路径与"不得随包分发"原文（文档 §2）

## 归档豁免

归档豁免：2026-11-21 1.1/1.6 已由 docs/archive-sidecar-activate.md §7.1 的镜像层扫描闭环（片 sha-240c595，38 层 / 85,244 条目全扫 SDK 零命中，pod 内 find = 0），仅未回勾
归档豁免：2026-11-21 2.2 未做——server/archive/doctor.js:36 只有 secret.length < 32 的长度校验，没有凭据类型判别；需真实两枚不同来源 secret，留待客户侧首次激活时验
