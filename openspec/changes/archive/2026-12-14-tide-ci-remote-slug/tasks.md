# 任务：tide-ci-remote-slug

- [x] 1.1 githubSlugOfRemote 遍历 remote 兜底 origin（保留 github 名优先） — **verify**: fd-recruitment-mcp gate ci 项变真实查询
  - 验证：`node --test scripts/test-tide-ci-bridge.mjs` → 12/12 pass（新增 4 条：single origin→slug、https origin→slug、github 名优先的负例、多 remote 遍历；改前 3 条红）
  - 验证：`node --test server/tide-gate.test.js` → 11/11 pass；`server/tide-dispatch.test.js` 13/13、`server/tide-gate-ci-not-applicable.test.js` 17/17、`scripts/test-tide-gate-wire.mjs` 9/9
  - 真数据：`githubSlugOfRemote("/Users/chengsishi/finddata/fd-recruitment-mcp")` = `FindDataTechnology/fd-recruitment-mcp`（旧路径 `git remote get-url github` 该仓 exit=2）；`gateProbesOf` 装配出 `githubCiProbe`，verdict = `unknown / "no CI run for commit … yet"`（旧的 "no CI predicate source" 消失）
