# Proposal: schedule-mobile-heavy-legs

## Why

移动端的两条真模拟器验收腿——`app-e2e.yml` 的 Maestro Android 档、`app-build.yml` 的 iOS 模拟器档——今天都钉在 `if: github.event_name == 'workflow_dispatch'`，只有人手动点才会跑。钉住它们的那段注释写的理由是「私仓 2000 分钟/月额度出血」。

但这两条腿实际跑在公开仓 `FindDataTechnology/platform` 上——Actions 免费、公开仓 macOS runner 免费，`ios-macos-lane.yml` 自己的注释就写着「macOS runners are free on public repos」。也就是说：让真模拟器验收**永不自动执行**的理由已经过期，结果是一张从不触发的回归网——配对/聊天/图表/智语/附件这些真机行为只在有人想起时验一次。

## What Changes

- Maestro Android 档与 iOS 模拟器档从「仅 manual dispatch」改为「**定时 schedule + manual dispatch**」双触发。
- 定时触发的节奏选 nightly（每日一次），不进每次 push——单腿 30~170 分钟，每 push 跑会把反馈时间拖垮且违背单 run 并发预算。
- 两档在定时触发但环境/凭据不满足时，**显式报跳过**（`::notice` + 可见结论），不得静默绿。
- `docs/registry-maintenance.md`「非 web 端通道」节里「重腿仅手动/私仓额度」的过期理由被改正为「公开仓 nightly + dispatch」。

## Capabilities

### Modified Capabilities

- `ci-pipeline`: 把移动重腿的触发形态从「可排程但实际仅手动」改为「公开仓 nightly + 手动」；新增一条把「自动执行形态与仓库实际计费面一致」写死的约束。

## Impact

- `.github/workflows/app-e2e.yml`（`android` 档的 `if` 与 `on.schedule`）、`app-build.yml`（`ios-simulator` 档）。
- 可选：新增一个 nightly 调度 workflow 统一驱动两档（避免在每个 workflow 里各写一份 cron，也避免 paths 触发的档被 schedule 误带）。设计里二选一并在 design.md 记理由。
- `docs/registry-maintenance.md`：改正过期理由与实测分钟口径。
- 无代码/依赖/协议变更。
