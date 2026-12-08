# Tasks

## 1. 触发改造

- [ ] 1.1 `app-e2e.yml`：`android` 档 `if:` 改为 `workflow_dispatch || schedule`；在 `on:` 加 nightly cron（与 iOS 错开分钟）。
- [ ] 1.2 `app-build.yml`：`ios-simulator` 档同样加 nightly cron + 允许 schedule 触发。
- [ ] 1.3 保留 `apk`（app-e2e）与 `gates` 档的现有触发不变，确认重腿 schedule 不会误带 paths 触发的轻腿。

## 2. 跳过语义

- [ ] 2.1 定时触发但环境不可用（无 KVM / 模拟器起不来）时，`::notice` 输出 `SKIPPED: <原因>`，job summary 写明「未执行 / 原因」。
- [ ] 2.2 断言跳过不会让 job 变绿冒充「通过」：一个 failed→skipped 的负例演练或注释说明。

## 3. 文档与台账

- [ ] 3.1 `docs/registry-maintenance.md`「非 web 端通道」节：改写「重腿仅手动/私仓额度」为「公开仓 nightly + dispatch」。
- [ ] 3.2 记录 nightly 预计月分钟（供 `fd-build-channel` 台账口径）。

## 4. 验证链

- [ ] 4.1 `openspec validate schedule-mobile-heavy-legs --strict` 通过。
- [ ] 4.2 以 GitHub 公开仓 CI 结论为判据：手动 dispatch 一次确认腿仍可跑；nightly 到点后 run 结论（绿/跳过/红）可读。
