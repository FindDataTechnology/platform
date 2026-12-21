---
story: none
story_exempt_reason: "一次性事故修复：判官修复面派生（tide-ci-reader 自动，skip_specs）"
---

# Proposal: fix-judge-fix-package-test-faces

## Why

judge-fix 自动生成的 fix-ci 卡片 whitelist 用四个**顶层**目录面
（`.github/workflows/`、`e2e/`、`scripts/`、`test/`，scripts/lib/judge-fix.mjs
模板）。但 monorepo 的包内测试目录不匹配任何面：`whitelistMatches("test/",
"fd-payments/test/x.mjs")` = false。

实证（12-15，run 49508400227）：fix-ci-ci-20261215-4 的 worker 正确诊断
`fd-payments/test/credential-boundary.test.mjs` 读 shim 的缺陷并改了文件，
collector 判 `outside_whitelist` 静默 skip——修复丢失，交付 commit 只带
notes/tasks（954291a9c 的 skip 行为证据）。最终由协调岗 CI-triage 通道补齐
（03672ba0e）。这是 fix-ci-ci-20261213 家族（63 次 outside_whitelist）的
残留变体：面从"漏 test 树"收窄到"顶层 test 树"后，包内 test 树仍漏。

## What Changes

1. judge-fix 模板从 CI `--log-failed` 输出提取真实失败测试文件路径
   （node --test 失败行 / 断言错误的 file:/// URL），对其**父目录**派生
   额外面，追加进 `files:`。
2. 提取不到路径时（日志噪音/非测试红），回退 `fix.path`（现状）。
3. collector 的 outside_whitelist skip 从静默改为在卡上记 note（修复丢失
   时至少有 grep 可见的痕迹）。

## Impact

- files: scripts/lib/judge-fix.mjs（+test）、scripts/tide-run-backlog.mjs（skip note）
- 风险面零：只是把面放宽 + skip 加痕；whitelistMatches 本体不动。
