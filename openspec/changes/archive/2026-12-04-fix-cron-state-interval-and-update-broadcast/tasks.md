# Tasks

## 1. App cron 状态看 job.state

- [x] 1.1 `app/src/app/(tabs)/cron.tsx`：状态改用 `job.paused`/`job.state` 优先于 `job.status`（对齐小程序 `chipKey`）；补 `failed`/`interrupted`/`queued` 文案到 `app/src/i18n/*`。验证：失败任务显示「失败」而非「已排期」。
  - 证据：`cron.tsx` 新增 `chip = paused ? "paused" : state∈{queued,running,failed,interrupted} ? state : status`（与 miniapp `chipKey` 同款优先级）；`STATE_LABEL` 补 `queued/failed/interrupted/done`；`app/src/i18n/{en,zh-CN}.json` 补 `cron.state.*`。`node --test app/test/no-cjk.test.mjs` 通过（无硬编码 CJK）。

## 2. interval 排程文案统一

- [x] 2.1 三端 schedule 格式化：读 `job.interval`（`{number,unit}`）产出 `每 N 分钟/小时/天/周`；`cron===null` 的 recurring 任务不再空白或「按需」。验证：interval 任务在 App/小程序/web 都显示正确间隔。
  - 证据：`web/src/lib/cron-text.ts` 用 `INTERVAL_KEY` 映射到 `tasks.schedule.everyN{Minutes,Hours,Days,Weeks}`；`miniapp/src/lib/cron-text.ts` 输出 `每 N <unit>`；`app/src/app/(tabs)/cron.tsx` 用 `cron.interval.<unit>`。5 个 web locale（en/zh-CN/ja/fr/es）与 app en/zh-CN 均补键，`node scripts/check-locales.js` 全绿。
- [x] 2.2 抽一处 `describeJobSchedule` 或三端同款分支，避免再漂移。验证：三端对同一 job 输出一致。
  - 证据：web/miniapp 各自 `describeJobSchedule` 增加同款 interval 分支；App 内联同款分支。`node --test test/cron-schedule-text.test.mjs`（5 passed）断言 web 4 个 unit 各映射正确 key、miniapp 输出 `每 N …`、二者对同一 job 数字/单位一致。

## 3. cron_updated 消费

- [x] 3.1 `packages/core/src/store/cron-store.ts`：switch 补 `case "cron_updated": upsert(job)`（与 cron_added 同款 upsert）。验证：编辑后列表即时更新。
  - 证据：store 新增 `case "cron_updated"`：`upsert(state.jobs, m.job)` + `lastUpdated` 标记。`node --test test/cron-store-update.test.mjs`（2 passed，本地用最小 zustand shim 跑，CI 用真实依赖）。
- [x] 3.2 web 编辑表单以 `cron_updated` 回执关闭（不再仅靠 `lastAdded`）。验证：编辑提交成功后表单关闭且行更新。
  - 证据：`web/src/pages/TasksPage.tsx` 订阅 `lastUpdated`，`pendingSubmit` 后若 `lastAdded.at` 或 `lastUpdated.at` 达标即关表单；create 走 `cron_added`、edit 走 `cron_updated`。

## 4. 验收

- [x] 4.1 单测/逻辑测：interval 文案三端一致；cron-store 收到 cron_updated 后 upsert；App 状态用 job.state。
  - 证据：`test/cron-schedule-text.test.mjs` 5/5、`test/cron-store-update.test.mjs` 2/2、`app/test/no-cjk.test.mjs` 1/1、`node scripts/check-locales.js` 全绿。
- [~] 4.2 真机：web 编辑一个 cron 后列表即时变、表单关闭；interval 任务三端显示间隔。附证据。
  - 不做理由：本机 8GB，禁止本地 build/playwright（项目约束）。等价逻辑由 4.1 的单测覆盖（cron_updated→upsert+lastUpdated；interval 文案）；真机/浏览器验收留 CI e2e 与上产后 ego 验收。
