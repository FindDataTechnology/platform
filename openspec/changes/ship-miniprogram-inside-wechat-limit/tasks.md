# Tasks

## 1. 体积闸

- [x] 1.1 新增 `scripts/verify-miniapp-size.mjs`：构建后度量 `dist/` 主包（排除 `dist/app.json` 声明的 subPackages root）原始文件字节和，>2MB 判红并列出最大贡献文件；`--no-build` 复用既有构建，`--dist` 可指 fixture。
- [x] 1.2 接入 `miniapp-ci.yml`（与 zhiyu/可达产物闸共用一次构建：产物闸 build → 体积闸 `--no-build`）。
- [x] 1.3 负例：`scripts/test-miniapp-gates.mjs` 造超限主包与分包大文件，验证「超限判红并点名最大文件」「分包字节不计入主包」。

## 2. 分包拆分（先 ops 后铺开）

- [x] 2.1 `app.config.ts` 为 `ops` 建分包；体积闸把其字节排除出主包、可达性闸覆盖。**实现口径**：普通分包（`root: "pages/ops"`），不是 `independent: true`——独立分包不能引用主包 js/组件，而每个页集页都依赖主包 `PageHeader`/`pagesets/guard`/`lib/*`，标独立分包会在真机上报模块不存在；2 MB 是每包各自额度，普通分包同样把页集字节移出主包（理由见 design D1 修正与 `app.config.ts` 头注释）。
- [x] 2.2 铺 ue/se/sp/cp/entry 各自分包（六套 root 合计 48 页）。
- [x] 2.3 首屏核心页（chat/login/bind-guide/share/cron/resources/command/inbox/zhiyu）仍在主包；`CORE_ROUTES` 机器断言主包越界/核心页缺失即红。

## 3. 可达性（修「注册但到不了」）

> 顺序依赖：本组依赖 `wire-pageset-entries-and-mounting-gate`。该条未落地时，本组以**指挥台「业务台」入口**（`pages/command/index.tsx`，一条 `useVisiblePagesets()` 枚举 + 每条 `navigateTo("/" + def.homePath)`）作为六套页集首页的真实入口；drawer 门户（`pagesets/portal.ts`）落地后是第二条入口，二者不冲突。

- [x] 3.1 扩 `verify-miniapp-zhiyu-pages.mjs`：产物侧逐页查 `dist/app.json` 与 `.js/.json/.wxml`；源码侧路由图覆盖主包 + 分包全注册页。
- [x] 3.2 补门户：`pages/command/index.tsx` 增「业务台」段，`useVisiblePagesets()` 逐套 `navigateTo` 到首页；不依赖 `command-summary` 端点（老 cell 上 summary 缺席时仍可进业务台）。ops/entry 与 ue/se/sp/cp 共用这一入口。
- [x] 3.3 负例：删除门户后六首页判红点名；`navigateBack({fail})` 兜底不算入口；表格驱动 LINKS 页算入口；真实树 58 页零不可达断言。

## 4. 体验版上传

- [x] 4.1 新增 `scripts/upload-miniapp-preview.mjs`：stage 自包含 project + `npx miniprogram-ci upload`（`WX_APPID` + `WX_UPLOAD_PRIVATE_KEY`）；`miniapp-ci.yml` 增加 Preview upload step（main push / workflow_dispatch；PR 不传，避免每 PR 一个体验版）。
- [x] 4.2 凭据缺失 → `::notice SKIPPED` + job summary「未上传体验版：缺 …」，exit 0；上传失败 → exit 1。无假绿。
- [x] 4.3 `docs/miniapp-release-preview.md` 记录私钥生成/secret/IP 白名单前提，以及「upload 产物是开发版本、体验版是后台一键选定」的平台事实。

## 5. 验证链

- [x] 5.1 `openspec validate ship-miniprogram-inside-wechat-limit --strict` 通过。
- [ ] 5.2 GitHub 公开仓：`miniapp-ci` 展示主包字节 + 可达性全绿；上传 step 有 secret 时出体验版、无 secret 时可见跳过。（本地无真实上传私钥、也不跑远端 CI；本地等价证据：产物/体积双闸 `--no-build` 全绿 + upload `--dry-run` 与缺凭据分支。）

## 验证记录（本 worktree，2026-12-09）

- 产物闸 `node scripts/verify-miniapp-zhiyu-pages.mjs --no-build`：**58 registered pages ship（主包 10 / 分包 48，6 个 subPackages）**，zhiyu 两页 13 个 marker，**every route reachable from pages/chat/index / pages/share/index**（含指挥台业务台门户与六套首页网格）。
- 体积闸 `node scripts/verify-miniapp-size.mjs --no-build`：**主包 531,735 B（519.3 KB，25.4% of 2 MB）**，gzip 142,979 B；分包 ue 52.9 KB / se 76.3 KB / sp 53.9 KB / cp 57.3 KB / ops 29.7 KB / entry 24.1 KB。
- `node --test scripts/test-miniapp-gates.mjs`：**13 条通过**（体积越界、分包字节不计主包、兜底不算门、表格入口、页集网格、指挥台门户、真实树分区==registry 且零不可达）。
- `node --test miniapp/src/pagesets/mounting.test.mjs`：**6 条通过**（分包解析器把 `root + "/" + 页名` 还原成完整路径）。
- 上传通道：`--dry-run` 打印 stage 路径与完整 `miniprogram-ci upload` 命令、exit 0；缺凭据分支输出 `::notice SKIPPED … 缺 WX_APPID`、exit 0。
- 说明：现存 `miniapp/dist`（2026-12-09 13:20 构建，含指挥台「业务台」与 `mini.optimizeMainPackage`）就是上面 531,735 B 的来源；CI 会重建后复跑同一批闸，字节以重建为准（Taro 版本与缓存差异可能带来小幅漂移）。
