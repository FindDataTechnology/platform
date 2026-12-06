# Tasks

本轮范围：根 change tasks 的 4.1 与 4.4；1–3、4.2、4.3 由根仓跟踪。

- [x] 4.1 为 `agent-fleet-core` / `agent-fleet-runs` 提交 delta：启动收敛、打断补记、启动路径判据三节（本 change `specs/`）。证据：`openspec validate rewire-fleet-boot-reconcile --strict` 通过。
- [x] 4.4 防复发 runbook：`docs/runbooks/boot-selfheal-and-large-cleanups.md`，引用 `44d551270` / `d202c3daa` 与 CI 闸 `scripts/check-boot-selfheals-wired.mjs`。
