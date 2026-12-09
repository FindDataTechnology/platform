# Design

## Context

- `app-e2e.yml` 有四档：`gates`（每 push）、`apk`（dispatch）、`android`（dispatch，Maestro 真模拟器）、`ios-nightly`（dispatch，macOS Maestro）。`android`/`apk` 都钉 `if: github.event_name == 'workflow_dispatch'`。
- `app-build.yml` 有 `apk`（每 push，出 APK）与 `ios-simulator`（dispatch，macOS 编译）。
- 实测分钟（`docs/registry-maintenance.md` 台账）：app 全腿 ≈ 32 分钟/次（gates 2.3 + apk 23.7 + Maestro android 5.5）；iOS macOS 腿另计。
- 仓库实际跑在 `FindDataTechnology/platform`（public）。

## Goals / Non-Goals

**Goals:**
- 真模拟器验收有定时回归，不再只在手动时出现。
- 保留按需手动 dispatch。
- 让「是否自动」与「是否免费」在文档与 spec 里一致，消除过期理由。

**Non-Goals:**
- 不改任何腿的内容/断言（对象是触发时机，不是测试逻辑）。
- 不引入私有配额消耗；不在公开仓之外新增池仓依赖。
- 不做每次 push 跑重腿（会拖垮反馈与并发预算）。

## Decisions

### D1. 双触发：nightly schedule + workflow_dispatch

两份 workflow 各加 `schedule: cron`（错开时间，避免同一分钟抢并发槽），并把重腿 `if:` 从「仅 dispatch」改为「dispatch 或 schedule」。选 nightly 而非每次 push：单腿耗时高、与 gates 日常门无关、且 `ci-pipeline` 有「单 run job 数与并发占用受控」约束——每 push 跑重腿会让并行会话互相排队。

**备选**：新增一个独立 `mobile-nightly.yml` 用 `gh workflow run` 串起两档。否决：多一跳、仍需在两处维护 `if`，收益不抵复杂度；直接在各 workflow 加 schedule 更小。

### D2. 跳过语义用 `::notice` + 显式结论，不用「红」

定时档常见的「环境暂不可用」（如 runner 无 KVM、私钥未配）不应把整条链判红（那会训练人忽略红），但也不能判绿冒充足迹。用 `::notice` 输出「SKIPPED: <原因>」，并在 job summary 写明「未执行 / 原因」，与 `ci-pipeline`「红门不得以跳过换绿」的既有精神一致（跳过是可见的第三态，不是绿）。

### D3. 文档按实测计费面改正

`docs/registry-maintenance.md`「非 web 端通道」节改为「公开仓 nightly + dispatch」，并记录 nightly 的预计月分钟（供 `fd-build-channel` 台账口径参考）。

## Risks / Trade-offs

- **nightly flake**：软件渲染模拟器历史上有 KVM/ANR/驱动慢问题。缓解：沿用现有 API 30 + KVM udev + 300s driver timeout；nightly 失败不阻塞日常 gates，只在运行结论里红。
- **定时档空跑**：若环境长期不可用，nightly 会持续「跳过」。缓解：job summary 记录连续跳过次数，超过阈值提示维护者（可选后续）。
- **并发槽**：两档错开 cron 分钟；iOS 腿单次较长，排在 android 之后。
