# Design

## Context

- `miniapp/src/app.config.ts`：58 个页面单主包；页集注册顺序 = `pages/<surface>/...`，与 `miniapp/src/pagesets/registry.ts` 一一对应。
- 源体积（实测本 worktree）：ue 132K / se 144K / sp 84K / cp 92K / ops 40K / entry 24K；lib 192K / components 120K / pagesets 196K；`src` 合计 ~1.2MB，`miniapp` 全量 4.3MB（含 lockfile 等）。
- 编译后体积会因框架/Taro 运行时膨胀，但页集 TSX 总量（~516K 源）是主包膨胀的主要来源之一；拆走后主包只留核心页 + 共享。存在既有构建产物 `miniapp/dist`（约 1.1MB 含 12 个已物化页面），但那是历史产物、不是当前 58 页配置的完整结果——体积闸必须自己构建后度量，不能读旧 dist。
- 可达性：`verify-miniapp-zhiyu-pages.mjs` 已有「产物里有入站 `navigateTo`」纪律，只覆盖 zhiyu 两页。实测 ue/se/sp/cp 四套首页有页集内部入口，但 **ops/entry 两套首页从核心入口（chat/command/首页）无任何入站**——纯注册无门户。

## Goals / Non-Goals

**Goals:**
- 主包 ≤2MB 在 CI 红绿可见；业务页集拆出主包。
- 所有注册页有真实入口可达。
- 体验版上传机检通道（凭据就绪即传，缺失显式跳过）。

**Non-Goals:**
- 不做微信「正式版提审上架」（需人工审核，不可 CI 自动化）；只到体验版。
- 不改页集业务逻辑/协议。
- 不引入运行期依赖（`miniprogram-ci` 只在 CI `npx`）。

## Decisions

### D1. 分包划分：按页集 surface 拆分包

`app.config.ts` 增加 `subPackages`，每套页集一个 `root: "pages/ue"`、`root: "pages/se"` …，`pages` 为该 root 下的相对路径。首屏启动链（chat/登录/绑定/分享/定时/资源/命令/待办/智语）留主包。

**先单页试拆再铺开**：先在 `ops`（40K，最小且当前无门户）上验证分包配置 + 体积闸 + 可达性闸三件事成立，再铺 ue/se/sp/cp/entry。降低「Taro 分包配置错让页面进错包」的回归面。

**实现修正（2026-12-09，落地时）**：六个 root 用**普通分包**，没有 `independent: true`。微信的独立分包不能引用主包的任何 js/template/wxss/组件，而每个页集页都 import 主包的 `PageHeader`、`pagesets/guard`、`lib/*`——标独立分包会在真机上报「模块不存在」，直接违背本 change 的「分包可被拉取」scenario。2 MB 是每个包各自的额度，普通分包同样把页集字节移出主包。理由同时写在 `miniapp/src/app.config.ts` 头注释。

### D2. 体积闸：构建后度量 `dist/`，主包边界=非 subPackages 目录

新脚本 `scripts/verify-miniapp-size.mjs`：跑 `taro build --type weapp`，读 `dist/`，把 subPackages 各 root 目录排除后统计主包文件（限 `.js/.json/.wxml/.wxss` 等包内文件）的压缩后字节（gzip 或微信使用的体积口径；至少用文件字节和并注释口径），超 `2*1024*1024` 判红并列出最大贡献文件。与现有 `verify-miniapp-zhiyu-pages.mjs` 复用构建（避免构建两次：合并成一个构建 → 两个断言，或让体积闸 `--no-build` 复用）。

**实现口径**：红绿线用**原始文件字节和**（比平台压缩口径更保守的上界；这里过了不会被平台拒），gzip 估算只打印、不判红。脚本读构建产物 `dist/app.json` 的 `subPackages` root 定主包边界，不维护第二份手写清单。

### D3. 可达性闸扩展为全注册页

扩 `verify-miniapp-zhiyu-pages.mjs` 的「doors」逻辑：对 `dist/app.json` 的每个 page（主包 + 各分包），断言存在某 bundle（非该页自身、非纯 route table）含指向它的导航串。`ops`/`entry` 当前不满足——本 change 要**在真实入口补门户**（或移除注册），两者都是合法收口，但补门户优先（它们是已实现的能力）。

**实现修正（2026-12-09，落地时）**：doors 判据落在**源码路由图**，不是产物 bundle 字符串搜查——Taro 把 `pagesets/registry.ts` 提升进共享 chunk，按「某个 bundle 含该路由串」会把注册表本身当成门，六套页集会在**没有任何入口**时全绿（正是本闸要抓的形态）。图里只计入真实导航：字面量/模板 URL 的 `navigateTo/redirectTo/reLaunch/switchTab`、渲染链接的表格字面量（ops home 的 `LINKS`）、页集首页用 `useVisiblePagesets()` 的 `"/" + page.path` 网格、以及**非首页面上基于 `def.homePath` 生成行的业务台门户**（指挥台 `pages/command/index.tsx`；drawer 门户 `pagesets/portal.ts` 落地后同样计入）。`navigateBack({ fail: () => reLaunch(...) })` 在 forward 与字面量表两处都排除：兜底不是入口。产物侧仍逐页查 `dist/app.json` 与 `.js/.json/.wxml`，所以「源码有门、产物缺页」照样红。

### D4. 上传：`miniprogram-ci` + 上传私钥 secret

CI step：`npx miniprogram-ci upload --pp ./dist --pkp <privateKeyPath> --appid $WX_APPID --uv <version> --ud <desc>`。私钥经 secret 落到临时文件。缺 secret → `::notice SKIPPED` + job summary 标「未上传」。产出体验版不做「假绿」。

## Risks / Trade-offs

- **分包配置回归**：Taro 分包语法错会让页进错包。缓解：D1 先拆 ops 单页集验证。
- **体积口径**：微信的 2MB 限是对上传包（含压缩）的口径，本地用文件字节和可能偏大/偏小。缓解：闸取偏保守口径（文件字节和），并在注释注明与微信实际口径的差异；真口径以 `miniprogram-ci upload` 被接受为准（上传成功即证在限内）。
- **补门户牵动 UI**：给 ops/entry 加首页入口要动 chat 或某门户页。缓解：最小入口——在现有门户/命令面板加一条导航，不新建页面。
- **外部前提**：上传私钥需用户一次性在微信后台生成。缺失时上传 step 跳过，其余（分包/体积闸/可达闸）独立可交付。
