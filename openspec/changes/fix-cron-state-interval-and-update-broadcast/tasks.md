# Tasks

## 1. App cron 状态看 job.state

- [ ] 1.1 `app/src/app/(tabs)/cron.tsx`：状态改用 `job.paused`/`job.state` 优先于 `job.status`（对齐小程序 `chipKey`）；补 `failed`/`interrupted`/`queued` 文案到 `app/src/i18n/*`。验证：失败任务显示「失败」而非「已排期」。

## 2. interval 排程文案统一

- [ ] 2.1 三端 schedule 格式化：读 `job.interval`（`{number,unit}`）产出 `每 N 分钟/小时/天/周`；`cron===null` 的 recurring 任务不再空白或「按需」。验证：interval 任务在 App/小程序/web 都显示正确间隔。
- [ ] 2.2 抽一处 `describeJobSchedule` 或三端同款分支，避免再漂移。验证：三端对同一 job 输出一致。

## 3. cron_updated 消费

- [ ] 3.1 `packages/core/src/store/cron-store.ts`：switch 补 `case "cron_updated": upsert(job)`（与 cron_added 同款 upsert）。验证：编辑后列表即时更新。
- [ ] 3.2 web 编辑表单以 `cron_updated` 回执关闭（不再仅靠 `lastAdded`）。验证：编辑提交成功后表单关闭且行更新。

## 4. 验收

- [ ] 4.1 单测/逻辑测：interval 文案三端一致；cron-store 收到 cron_updated 后 upsert；App 状态用 job.state。
- [ ] 4.2 真机：web 编辑一个 cron 后列表即时变、表单关闭；interval 任务三端显示间隔。附证据。
