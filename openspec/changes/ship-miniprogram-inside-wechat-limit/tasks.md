# Tasks

## 1. 体积闸

- [ ] 1.1 新增 `scripts/verify-miniapp-size.mjs`：构建后度量 `dist/` 主包（排除 subPackages root）压缩前文件字节和，>2MB 判红并列出最大贡献文件；`--no-build` 复用既有构建。
- [ ] 1.2 接入 `miniapp-ci.yml`（与 zhiyu 产物闸共用一次构建）。
- [ ] 1.3 负例：人为让主包超 2MB（或把某大页塞回主包）时闸能红。

## 2. 分包拆分（先 ops 后铺开）

- [ ] 2.1 `app.config.ts` 为 `ops` 建 independent 分包；确认体积闸把其字节排除出主包、可达性闸通过。
- [ ] 2.2 铺 ue/se/sp/cp/entry 各自分包。
- [ ] 2.3 确认首屏核心页（chat/login/bind-guide/share/cron/resources/command/inbox/zhiyu）仍在主包。

## 3. 可达性（修「注册但到不了」）

> 顺序依赖：本组依赖 `wire-pageset-entries-and-mounting-gate` 先落地——那条补上页集从 drawer 的真实入口后，这里的「全注册页入站导航」闸才有真入口可判；否则会把本应无入口的页判红。先落那条，再接本闸。

- [ ] 3.1 扩 `verify-miniapp-zhiyu-pages.mjs` 的 doors 判据到全注册页（主包 + 分包）。
- [ ] 3.2 为 `ops`、`entry` 两个当前无门户的页集在真实入口（chat 门户/命令面板）补一条入站导航；或移除其注册（二选一并记 rationale）。
- [ ] 3.3 负例：把某页的入口删掉，可达性闸能红并点名该页。

## 4. 体验版上传

- [ ] 4.1 新增上传作业：`npx miniprogram-ci upload`（`WX_APPID` + 私钥 secret），产物上传体验版。
- [ ] 4.2 凭据缺失时 `::notice SKIPPED` + job summary「未上传/缺凭据」，不假绿。
- [ ] 4.3 `docs/` 记录私钥配置前提（用户在微信后台生成并配 secret）。

## 5. 验证链

- [ ] 5.1 `openspec validate ship-miniprogram-inside-wechat-limit --strict` 通过。
- [ ] 5.2 GitHub 公开仓：`miniapp-ci` 展示主包字节 + 可达性全绿；上传 step 在有 secret 时出体验版、无 secret 时可见跳过。
