# Tasks

## 1. 判据先行

- [x] 1.1 `scripts/check-i18n-split.mjs`：读**构建产物**（`web/dist/index.html` 引用的本地入口 chunk），用每语种唯一的探针串断言「只含活动 locale + en」。

  **实现中修掉的两个自身缺陷**（都记在这里，因为它们是判据能不能用的前提）：
  - 把 `index.html` 里的跨域脚本（`https://wanxing.../copilot.js`）当成同源入口去读文件 → ENOENT。改为只取同源 `./` / `/` 开头的资源。
  - 探针选择用了 `[^\x00-\x7F]`，biome 判为控制字符类。改为 `\u0080-￿`。

- [x] 1.2 **红证**：`evidence/red-before-split.txt`。判据在改前的产物上跑出「5 语种全在入口」，entry 1,624 KB raw / **590 KB gzip**。

  **取证方式**：本机构建不可行（对端会话提醒这台机 8 GB，我的 vite build 已把 swap 打满、整机卡死）。改用主仓已存在的预分割产物（早上量的同一个 `index-DVTekT_Y.js`），零构建。

- [x] 1.3 探针唯一性：每个语种取最长的、且不出现在其它四份 JSON 里的叶子串；`scripts/test-i18n-split.mjs` 断言 5 个探针两两不同、且不存在于其它语种文件。

## 2. 首屏只带活动 locale + en

- [x] 2.1 `web/src/i18n/index.ts`：`en` 静态 import；其余四个用**静态 specifier 的 thunk 映射**（`() => import("@/locales/<l>/common.json")`），保证 Vite 能切 chunk。
- [x] 2.2 活动 locale 的 bundle **并入 `init({ resources })`**，而不是先 `addResourceBundle` 再 init——`i18n.init` 会替换 resource store，先加的那份会被静默丢掉（中文用户首屏英文）。这是我实现时的第一版 bug，已修。
- [x] 2.3 `web/src/main.tsx`：`Promise.all([initI18n(), loadAppConfig()])` 并行，二者都完成才 `createRoot`（不串行相加）。
- [x] 2.4 幂等：`initI18n()` 二次调用直接返回。

## 3. 切换语言

- [x] 3.1 `web/src/i18n/useLanguage.ts`：`changeLocale` 改为 async —— `loadLocale(code)`（失败即抛，不动任何状态）→ `changeLanguage` → 才写 `localStorage`。
- [x] 3.2 两个调用点（`GeneralSection`、`LoginPage`）接住 Promise：设置页失败弹 toast，登录页静默保持原语言。
- [x] 3.3 新键 `common.languageLoadFailed` 五语种齐（`check-locales` 绿，4,217 键）。

## 4. 接入 CI（本地不构建）

- [x] 4.1 `.github/workflows/ci.yml` 的 gates job：在 `Build web (e2e seam)` 之后加 `node scripts/check-i18n-split.mjs`。这是唯一有构建产物的作业；unit 车道保持零构建。
- [x] 4.2 推送后看 CI：i18n 闸**绿**，入口 chunk 从 1,624 KB 降到 1,019 KB raw。
  （run 45280578382 gates job：`[i18n-split] ✓ 1 locale(s) in the entry chunk (en), 1019 KB raw`；Vite 确实切出了独立语种 chunk，design D1 的退路没用上）
- [x] 4.3 e2e `i18n.spec.js` 两条用例在 CI 的 e2e 车道 **passed**（`switching locale re-renders visible strings` 1835ms / `locale choice persists across reload` 2032ms，run 45280578382 shard 2/4）。

## 5. 收口

- [x] 5.1 `npm run check:locales` 绿；`biome check` 全绿；web `tsc --noEmit` 绿。
- [x] 5.2 数值对比（CI 实测，同一个 gates job 的构建产物）：

  ```
  改前  5 语种全在入口   1,624 KB raw / 590 KB gzip   （evidence/red-before-split.txt）
  改后  1 语种（en）     1,019 KB raw                  （CI: [i18n-split] ✓ 1 locale(s) in the entry chunk (en), 1019 KB raw）
  ```

  入口 chunk 减 **605 KB raw（约 37%）**。CI 环境活动 locale 是 `en`（无 localStorage，navigator 为 en-US），所以入口只带 en；真实用户为 zh-CN 时入口带 en + zh-CN，其余三个仍按需加载。
- [ ] 5.3 出片后在真浏览器确认：活动 locale 为 ja 时第一帧即日文（不是先英文再切）。

---

归档豁免：2026-11-25 5.3 出片后在真浏览器确认活动 locale 为 ja 时第一帧即日文——需真浏览器 + 切到 ja locale 的人工走查；构建侧判据已绿（`check-i18n-split` ✓ 1 locale in entry chunk, 1021 KB raw；入口比改前减 605 KB）。
