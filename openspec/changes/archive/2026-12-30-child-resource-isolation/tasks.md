# Tasks

## 1. 实现（us-wxr-child-isolation）

- [x] 1.1 `agent-runner/compose.js`：新增 `resolveChildIsolationPolicy(config)`（默认 off，启用时解析 memoryMb/cpuPercent/pollMs/backend/cgroupRoot）
- [x] 1.2 `agent-runner/config.js`：新增 opt-in 环境变量 `AGENT_RUNNER_CHILD_ISOLATION`、`_MEMORY_MB`、`_CPU_PERCENT`、`_POLL_MS`、`_BACKEND`、`_CGROUP_ROOT`
- [x] 1.3 `agent-runner/child.js`：per-child 资源边界（Linux cgroup v2 `memory.max`/`cpu.max`/`cgroup.procs` + `memory.events` 监控；portable 逐 child RSS/CPU watchdog；超限只杀本 child；stop/restart/exit 清理；降级事件）
- [x] 1.4 `agent-runner/manager.js`：三种 child 构造点（solo dsh / ACP / pod）传入策略与事件回调；`child_isolation` / `child_resource_exceeded` 经 fleet 事件 sink 落盘；只移除被处置 child

## 2. 测试与场景探针

- [x] 2.1 新增 `agent-runner/test/child-isolation.test.mjs`（7 用例：A1 真跑双 child 单杀 + 兄弟继续服务、A2 默认 off 逐字节兼容、env 解析、cgroup-v2 夹具、降级 portable、CPU 超限真实 busy 进程、采样器解析）
- [x] 2.2 `scripts/test-wanxing-runtime-stories.mjs` 新增 `us-wxr-child-isolation.A1` / `.A2` 探针
- [x] 2.3 `openspec/changes/child-resource-isolation/acceptance.yaml` 登记 A1/A2 两条 `command-succeeds` 场景
- [x] 2.4 `docs/adr/0036-child-resource-isolation.md` 记录架构决策与边界；`docs/tide/sprints/sprint-1798605728980/pkt-012-architecture-impact/instance.json` 补架构规格

## 3. 验证（2026-12-30 本 worktree 实测）

- [x] 3.1 `node --test agent-runner/test/child-isolation.test.mjs` → tests 7 / pass 7 / fail 0
- [x] 3.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation --scenario A1` → `pass us-wxr-child-isolation.A1`
- [x] 3.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-child-isolation --scenario A2` → `pass us-wxr-child-isolation.A2`
- [x] 3.4 `node scripts/test-agent-runner.mjs` → tests 77 / pass 77 / fail 0
- [x] 3.5 `node agent-runner/test/workspace.test.mjs` → 28 passed / 0 failed
- [x] 3.6 `node agent-runner/test/acp-public-facing.test.mjs` → 11 passed / 0 failed
- [x] 3.7 `node --test test/mcp-deferred-mount.test.mjs agent-runner/test/storage-pass-ops.test.mjs agent-runner/test/shared-claim-lifecycle.test.mjs agent-runner/test/listener.test.mjs agent-runner/test/flotilla-manager-route.test.mjs` → tests 28 / pass 27 / fail 0 / skipped 1
- [x] 3.8 `node scripts/check-story-acceptance-decl.mjs child-resource-isolation` → `2 scenario declaration(s) valid`
- [x] 3.9 `openspec validate child-resource-isolation --strict` → `Change 'child-resource-isolation' is valid`
- [x] 3.10 `git diff --check` → exit 0

## Workflow follow-up

- Windows 原生 Job Object 后端未接线：win32 走 portable watchdog（行为等价：只杀超限 child）；后续单独立项 native Job Object helper。
- 归档时将 `specs/child-resource-isolation/spec.md` 合入 `openspec/specs/`；故事 `status` 由 Tide gate/verdict 依证据判定，不手改蓝图。