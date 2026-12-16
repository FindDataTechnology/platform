# Verifier evidence — bl-task-conversation-surface--4.1

- verdict: **pass**
- byRole: verifier (deterministic tide-regate --role verifier)
- at: 2026-12-16T11:43:00.000Z

## checks

- file-whitelist: pass — 探针与 notes 均在卡白名单内
- ci: unknown — 基线 24aa8cf3a 在公开仓 FindDataTechnology/platform 无 CI run（`gh run list` 返回 `[]`）
- acceptance: pass — probe-script-shape（`node --check scripts/probe-thread-fallback.mjs` rc=0）+ verify-notes（本文件含 verdict 行）
- openspec: pass — `openspec validate "task-conversation-surface" --strict` rc=0

## 真实判点

- `node --check scripts/probe-thread-fallback.mjs` → rc=0（探针落地、语法通过）
- `node scripts/probe-thread-fallback.mjs --base http://127.0.0.1:3156 --task bl-task-conversation-surface--4.1` → rc=2 ECONNREFUSED：本机无 3156 broker，真机回合判点留真机轮（env-gated）
- CI 固定动作：`gh run list --repo FindDataTechnology/platform --commit 24aa8cf3a4928a95c1936a08d63db9dad1b69761 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`
- 前置卡 1.1/1.2 回归：`node --test facet/task-thread-replier.test.mjs` → 0 fail（全绿）

## reproduce

`node scripts/tide-regate.mjs bl-task-conversation-surface--4.1 --role verifier --db /Users/chengsishi/.facet/tide.db`