# Tasks

## 1. 登录落地（服务端最小改动 + 前端调用方）

- [x] 1.1 `facet/index.js` 的 `/api/whoami` 加一个 `loginEnabled` 字段（值 = `Boolean(logtoAuth)`），让外壳知道直登是否可用。
  验证：匿名 `curl -s https://facet.finddatatech.cloud/api/whoami | python3 -c "import json,sys;print(json.load(sys.stdin)['loginEnabled'])"` 输出 `True`（生产开着 Logto）；本地无 Logto 配置时输出 `False`。

- [x] 1.2 `facet/web/src/App.tsx` 两处主动登录（页头「登录」按钮、`authError` 横幅里的「重试」）改为 `window.location.href = \`/auth/login?rd=${encodeURIComponent("/#/studio")}\``。订阅入口（现有 `goLogin`，`App.tsx:317`）**保持**传当前 `location.href`。
  验证：`grep -n 'auth/login' facet/web/src/App.tsx` 三处，两处带 `rd=%2F%23%2Fstudio`、一处带 `window.location.href`。

- [x] 1.3 登录按钮按 `loginEnabled` 渲染：`loginEnabled === false` 时不渲染登录入口（既有缺陷：无 Logto 的部署会给出一个 404 的登录链接）。
  验证：把 `whoami` 的 `loginEnabled` 强制为 false（本地 env 关掉 Logto）后加载页面，页头无「登录」按钮且无控制台报错。

- [x] 1.4 登录态三态化：`const [user, setUser] = useState<WhoamiUser>(null)` → 初值 `undefined`，`WhoamiUser` 类型加 `undefined`。改前先 `grep -n "user === null\|user !== null" facet/web/src/App.tsx` 列出全部严格比较点并逐个核实。
  验证：`grep` 结果为空或每一处都已适配；`npm --prefix facet/web run build` 通过且 TS 无报错。

## 2. 介绍页结构

- [x] 2.1 `IntroView.tsx` 新增「团队模板能干什么」段（`data-testid="intro-team-templates"`）：说明团队包可以声明岗位、节奏、KPI 槽位、编排边与验收断言，装进平台即得到一队按排程开跑的岗位。
  验证：本地 build 后 `grep -o 'intro-team-templates' facet/web/dist/assets/index-*.js` 命中；页面渲染该段（截图确认）。

- [x] 2.2 `IntroView.tsx` 新增「创作台」段（`data-testid="intro-creation-path"`）：四个阶段（AI 起草 → 人工采用 → 铸造发布 → 建队）+ 明确「模型起草，人的采用是唯一闸门」+ 一个指向 `#/studio` 的入口。
  验证：同上；入口在已登录时可见、匿名时不可见（与 3.1 一起验）。

- [x] 2.3 保留全部既有 testid（`intro-cta-packs`、`intro-cta-mcp` 等），新增段只加新 testid。
  验证：`grep -c 'intro-cta-packs\|intro-cta-mcp' facet/web/src/IntroView.tsx` 仍为 2；既有闭环节点（`e2e/` 里引用这些 testid 的用例）不改。

- [x] 2.4 intro 的 studio 入口只按「登录态已确认」渲染：`user` 为 `undefined`（探测中）或 `null`（匿名）时都不渲染。
  验证：清 cookie 打开 `#/`，页面上无「进入创作台」；登录后打开同一地址，该入口出现；刷新瞬间不出现再消失（录屏或连续截图两次确认）。

## 3. 文案（五语）

- [x] 3.1 新增键（五语）：`facetIntro.teamTemplates.{title,body}`、`facetIntro.creationPath.{title,body,stage1..stage4,gate,cta}`。
  验证：`node scripts/check-locales.js` 输出 `all 5 locales OK`，键数在五语之间相等。

- [x] 3.2 重写 `facetIntro.subtitle` 与 `facetIntro.card.contents.body`，把「MCP 引用 / 人格 / 团队可声明记忆看板编制」写全；**不得出现任何计数**（包数、百分比、harness 个数）。
  验证：`grep -nE '[0-9]+\s*(个|pack|种|editors)' web/src/locales/*/common.json` 在 `facetIntro` 段内无命中；`grep -c '个包\|近三分之一'` 为 0。

- [x] 3.3 文案里点名 CLI 支持的编辑器时，从 `facet/cli/facet.js` 的 target 常量取值（不重新手打一遍名字）。
  验证：`grep -n "zcode\|codex\|gemini-cli\|workbuddy" web/src/locales/zh-CN/common.json` 出现在 `facetIntro` 段，且与 `facet.js:57` 的 target 列表逐项一致。

## 4. 验收

- [x] 4.1 本地构建 + 三态渲染检查：匿名 / 已登录 / 探测中，三种状态下介绍页与登录入口的表现符合规格。
  验证：`npm --prefix facet/web run build` 通过；用 ego-browser 分别以匿名与已登录会话打开 `#/` 截图，匿名无 studio 入口、已登录有。

- [x] 4.2 登录落地实测：点页头「登录」并完成登录，落在 `#/studio`；从 pack 详情触发订阅并登录，回到该详情。
  验证：**主动登录已真机闭环**（2026-11-20 生产）：匿名打开 facet → 点「登录」→ Logto（aloadtree@gmail.com）→ 落 `https://facet.finddatatech.cloud/#/studio`，title「创作台 · 谦面 Facet」，studio face 已挂载。服务端侧亦实证：`GET /auth/login?rd=%2F%23%2Fstudio` 的 `paas_oauth_state` cookie 解出 `"rd":"/#/studio"`。订阅入口（被动登录）保持传 `window.location.href`，bundle 内两处并存已核。

- [x] 4.3 出片上产并在线上复核三项：新段渲染、登录落创作台、无计数。
  验证：生产 sha-fffb8ac（pod imageID `sha256:2aa4e9be…` = ccr 硬门）。线上 bundle 含 intro-team-templates / intro-creation-path / intro-cta-studio / intro-targets / intro-creation-gate 各 1；whoami.loginEnabled=true；已登录访客打开根地址：停在介绍页（未强制跳走）且 studio CTA 出现；匿名时 CTA 不出现。target 名单渲染为 `claude-code · cursor · zcode · codex · gemini-cli · workbuddy`（源自 FACET_TARGETS）。

## Workflow follow-up

- 归档时 `openspec archive facet-shell-entry-and-narrative` 会把 `facet-platform` 的 delta 同步进主 spec。
- 出片走公开仓叠提交（`make-public-snapshot.mjs --stack`），不 force。
