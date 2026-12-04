# Proposal

## Why

Cron 列表在三端（App/小程序/web）读的面与真实任务状态/间隔排程不一致，且编辑广播无人消费：

1. **App cron 只看 `status` 不看 `state`。** `app/src/app/(tabs)/cron.tsx:44` 用 `item.status` 取 `STATE_LABEL`，`failed`/`interrupted`/`queued` 无对应文案；一个上次运行失败的任务在 App 里仍显示「已排期」。小程序 `pages/cron/index.tsx` 的 `chipKey` 会显示失败/中断/排队。
2. **interval 任务三端排程文案皆错。** interval 任务 `type==="recurring"` 且 `cron===null`：App `cron.tsx:64` 渲染 `item.cron ?? ""` → 空白；小程序 `cron-text.ts` 对空串返回 `cron“”`；web `web/src/lib/cron-text.ts` 落 `onDemand`「按需」——三端都不读 `job.interval`，web 自建的 interval 任务在 web 自己列表里也显示「按需」。
3. **`cron_updated` 全端无人消费。** `server/ws.js:1130` 编辑后广播 `cron_updated`，但 `packages/core/src/store/cron-store.ts` 的 switch（`:38-76`）无该 case；web 编辑表单靠 `lastAdded`（只由 `cron_added` 产生）关表单。结果：编辑提交后列表不更新、表单也不按成功关闭，影响 web/小程序/App 三端。

## What Changes

- **App cron 状态**：改看 `job.paused`/`job.state` 优先于 `job.status`，与小程序 `chipKey` 同款；补 failed/interrupted/queued 文案。
- **interval 排程文案**：三端共用一处 `describeJobSchedule`（或各自补 interval 分支：`每 N 分钟/小时/天/周`）；空 `cron` 的 recurring 任务不再空白/「按需」误称。
- **`cron_updated` 消费**：`cron-store` 补 `case "cron_updated": upsert(job)`；web 编辑态以 `cron_updated` 回执关闭。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有 cron 列表/排程/广播实现，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `app/src/app/(tabs)/cron.tsx`、`miniapp/src/lib/cron-text.ts`、`web/src/lib/cron-text.ts`、`packages/core/src/store/cron-store.ts`、web 编辑表单。
- 影响人群：三端 cron 用户（状态误报、interval 显示错、编辑不刷新）。

**Non-goals**：不改 cron 调度/执行；不改 interval 的创建语义。
