# Tasks: execution-plane-decoupling（P0 镜像拆薄 + P1 会话级能力挂载）

## 1. P0 运行时镜像按 harness 拆薄

- [ ] 1.1 `Dockerfile`（或 `docker/` 下分目标 Dockerfile）：拆出 `base-runtime` / `runtime-acp-claude-code` / `runtime-acp-opencode` / `runtime-dsh` / `tool-browser` / `tool-doc-parse` / `platform-api` 七个构建目标，共用 base；harness 依赖各装各的（claude-code 运行时去掉 `@google`/`@qwen-code`/`@oven`；opencode 只留一个平台二进制；browser 只留单份 Chromium 以 `--headless=new` 运行）
- [ ] 1.2 `scripts/image-size-budget.mjs`：读压缩后镜像大小（skopeo / docker 均可）对照预算表（base ≤200MB、claude-code ≤450MB、opencode ≤350MB、dsh ≤550MB、browser ≤450MB、doc-parse ≤250MB、platform-api ≤350MB），超阈非零退出并点名
- [ ] 1.3 `.github/workflows/image-build-check.yml`：每个目标镜像构建后跑 1.2 的闸门并把体积写进 step summary；任一目标超阈 fail
- [ ] 1.4 `scripts/test-image-size-budget.mjs`：闸门自身回归（超阈/达标/缺读数三态；缺读数必须 fail 不 skip）

## 2. P1 会话级能力挂载（Overlay Loader）

- [ ] 2.1 `agent-runner/session-workspace.js`（新）：`openSessionWorkspace({sessionId, ability, cacheDir}) → {cwd, skills:[{name,digest}], dispose}`；skills 只读硬链自内容寻址缓存、`CLAUDE.md` 合成（含 memory preface）、`.mcp.json` 由 manifest 生成、`.facet-skills.json` 写 `{name,digest}`；digest 不匹配显式抛错
- [ ] 2.2 `agent-runner/harness/acp.js`：`#ensureSession(sessionId, cwdOverride)` 接 Overlay Loader（`AGENT_RUNNER_SESSION_ABILITY=1` 时按会话 cwd 调 `session/new`），同进程多会话各挂各的 ability，进程不重启；开关关闭时逐字节走旧路径
- [ ] 2.3 `agent-runner/manager.js`：开关开启时不再在 spawn 时把 skills 物化进 `/data/ws/<key>/.claude/skills`（保留旧路径做回退），会话打开时传 ability digest
- [ ] 2.4 `scripts/test-acp-session-ability.mjs`（新）：同 pid 两个会话挂 A/B 两个 ability digest，断言两会话 skills 的 `.facet-skills.json` 与落盘 SKILL.md 各自匹配、pid 不变、dispose 后会话目录清理且缓存仍在；再跑一个 ACP fake agent 回归旧路径

## 3. 证据与验收

- [ ] 3.1 `scripts/test-wanxing-runtime-stories.mjs`：登记 `us-wxr-exec-plane-decouple.A1`（同 pid 两会话挂不同 ability）与 `A2`（镜像体积预算 + 层内容不含其它 harness/浏览器/OCR）两条场景真跑判据
- [ ] 3.2 `acceptance.yaml`：两条 scenario 绑定 `command-succeeds`
- [ ] 3.3 真跑证据（本机/生产）写入 `evidence.md`：A1 的 pid 与 digest 输出、A2 的逐镜像压缩体积与层内容清单

## 收口

- [ ] `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-exec-plane-decouple --scenario A1` 与 `--scenario A2` 均 pass
- [ ] `node scripts/check-story-acceptance-decl.mjs execution-plane-decoupling` 通过
- [ ] `openspec validate execution-plane-decoupling --strict` 通过
