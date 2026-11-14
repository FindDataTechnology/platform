## 1. 断环

- [x] 1.1 新增叶子模块 `lib/retry-policy.js`（不 import 任何东西），承载 `RETRY_POLICY` 定义与死锁机理说明
- [x] 1.2 `dsh-profile.js` 改为从叶子 import 并 re-export（`dshProfile.RETRY_POLICY` 对调用方不变）——验证：`scripts/test-llm-retry.mjs` 绿
- [x] 1.3 `llm-providers.js` 改为从叶子 import，删掉"懒加载所以安全"的错误注释，写清 async 入口为何会死锁
- [x] 1.4 `node dsh-profile.js` 在原位跑通至 `exit 0`（此前 HEAD 与工作树均 `exit 13`）

## 2. 让闸能红

- [x] 2.1 自检的 19 条 `console.assert` 全改为 `check()`（抛错）
- [x] 2.2 新增 `scripts/test-dsh-profile-self-check.mjs`：spawn 入口 + 隔离 `$DSH_HOME`，断言 `exit 0`、各段 OK 标记、产物不残留
- [x] 2.3 注入对照：路由级 `reasoning: high` → 红；恢复 `llm-providers → dsh-profile` 静态边 → 红；两者均按哈希还原

## 3. 自检残留

- [x] 3.1 删掉 `rmSync(presetDir, …)`（0.1.1 遗留），改为从 `.agent-presets.defs.json` 移除自检 agent
- [x] 3.2 清理之后补 `writePresetsPatch()`，使 `presets.patch.yml` 不再留 `preset-scope-selfcheck-agent`

## 4. 校验

- [x] 4.1 `node --test` 这批全绿：self-check 2/2、llm-retry 11/11、llm-providers 13/13、effort-per-model 9/9；出片树内 133/133 的聚焦批也绿
- [x] 4.2 `openspec validate fix-dsh-profile-self-check --strict` 通过
- [x] 4.3 上线后在 pod 内跑一次 `node dsh-profile.js`（隔离 `DSH_HOME=/tmp/sc/dsh`、`LLM_API_KEY` 强制给值以确保 volces 路由存在、不跳断言）：`SELFCHECK_EXIT=0`、`OK reasoning effort round-trips` 出现、`self-check FAILED` 计数 0
