# Baseline（2026-12-08）

- paas-tide `git rev-parse --short HEAD`：`3ea3e6f6e`（分支 `integrate/tide`）
- `node -v`：`v26.13.0`
- `node --test lib/wave-ledger.test.js`：tests 18 / pass 18 / fail 0
- `openspec validate tide-v2-task-lease-acp-workers --strict`：`Change 'tide-v2-task-lease-acp-workers' is valid`

复跑命令：

```bash
cd /Users/chengsishi/finddata/paas-tide && node --test lib/wave-ledger.test.js
cd /Users/chengsishi/finddata/openspec && openspec validate tide-v2-task-lease-acp-workers --strict
```
