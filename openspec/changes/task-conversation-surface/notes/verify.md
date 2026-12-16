# Verifier evidence — bl-task-conversation-surface--4.1 (r2026-12-16, 基线 0d538de5d)

- verdict: **pass**
- byRole: verifier (deterministic tide-regate --role verifier)
- at: 2026-12-16T12:0x:00.000Z

## checks

- file-whitelist: pass — 探针与 notes 均在卡白名单内（scripts/probe-thread-fallback.mjs 已跟踪 + 本 notes 目录）
- ci: unknown — 基线 0d538de5d 在公开仓 FindDataTechnology/platform 无 CI run（见下固定动作真实返回 `[]`）
- acceptance: pass — probe-script-shape（`node --check scripts/probe-thread-fallback.mjs` rc=0）+ verify-notes（本文件含 verdict 行）
- openspec: pass — change 四件套 + spec delta 在盘（本轮 regate 复核）

## 真实判点

- `node --check scripts/probe-thread-fallback.mjs` → rc=0（探针落地、语法通过）
- `node scripts/probe-thread-fallback.mjs --base http://127.0.0.1:3156 --task bl-task-conversation-surface--4.1` → rc=2 ECONNREFUSED：本机无 3156 broker，真机回合判点留真机轮（env-gated）
- CI 固定动作：`gh run list --repo FindDataTechnology/platform --commit 0d538de5d30d3341d74a7c721197b40290b4cc6b --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（no-run，分支未进公开仓）
- 探针内嵌真实断言链（scripts/probe-thread-fallback.mjs:101-120）：sawAi / sawNoProvider / sawWorkMissing 三元判定，work_missing 行出现即 exit 1 判 fail —— 真机轮到 broker 上即可复跑

## reproduce

`node scripts/tide-regate.mjs bl-task-conversation-surface--4.1 --role verifier --db /Users/chengsishi/.facet/tide.db`