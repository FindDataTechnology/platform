---
story: none
story_exempt_reason: "ci 探针 remote 解析缺陷（F16）——机制面"
---
# Proposal: tide-ci-remote-slug

## Why（F16，b7 定位到行）

`server/tide-dispatch.js:327`：slug = githubSlugOf(repoLoc) ?? githubSlugOfRemote(repoLoc)。
两路双双 miss：①本地路径不含 github.com；②githubSlugOfRemote 只试 `git remote get-url github`，
而标准 clone 的 remote 名是 origin。→ **任何单 origin 仓 ci 永远 unknown**（fd-recruitment-mcp 实证）。
F11 的降级会让这些卡可收口，但「仓有 CI 却永远判不出」被掩盖。

## What Changes

githubSlugOfRemote 在 `remote get-url github` 失败后遍历全部 remote，取 URL 含 github.com 者
做 githubSlugOf。原语义保留：`github` 名存在时仍优先（gitee-pinned 工作区约定），origin 只是兜底。

## 判据

- fd-recruitment-mcp 的 gate ci 项从 "no source" 变为真实查询（查到 slug；无 run 时报 no-run）。
