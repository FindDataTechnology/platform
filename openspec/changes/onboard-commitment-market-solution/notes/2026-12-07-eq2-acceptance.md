# §1.5 / §4.3 / §5.1 验收 notes（Lane EQ2，2026-12-07）

## 状态：BLOCKED_DEPLOY（§1.5 / §4.3 线上部分），§5.1 validate 已跑通

### §1.5 workspace 演示 — 脚本自检已补，真跑待 v13 上产

- `fd-infra-deploy/tools/verify_commitment_workspace_demo.py` 原在 `github/em5/demo-acceptance@830fb4c0`，只有 `--write` / `--dry-run`，无 `--self-test`。本轮在 `lane-eq2/commitment-acceptance` 加 `--self-test`（断言包 ID、两个种子、7 步清单与末步「不被提交」），从当前 `github/main`（`10a72fb9`）拉出独立 worktree。
- 实测：`python3 -I tools/verify_commitment_workspace_demo.py --self-test` → **rc=0**，输出 `self-test OK: pack=..., seeds=cm-seed20261206/v-seed20261206, steps=7`；`--dry-run` → rc=0（7 步清单）。
- 脚本自检只校验常量/步骤，不依赖上产或登录态；真实首试仍需 BLOCKED_DEPLOY 解除。

**v13 上产后如何跑（命令说明）**：

```bash
# 0) 确认 v13 镜像已上产（8 处 tag 见 §4.3），并确认 cheap 集群 facet/platform pod 已滚到 sha-c5833a3
kubectl --context cheap get deploy -n fd-prod -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.spec.template.spec.containers[*].image}{"\n"}{end}' | grep sha-c5833a3

# 1) 脚本自检（无登录态、无上产依赖）—— 本机可跑
python3 -I fd-infra-deploy/tools/verify_commitment_workspace_demo.py --self-test

# 2) 打印首试步骤清单，供主窗口 ego-browser 按序执行
python3 -I fd-infra-deploy/tools/verify_commitment_workspace_demo.py --dry-run

# 3) 主窗口用 ego-browser（aloadtree@gmail.com 登录态）按 7 步跑真实首试：
#    方案页 #/domains/commitment-market → 需求方套装 → 只读 get_commitment(cm-seed20261206)
#    + get_verdict(v-seed20261206)（state=pass / stale=true）→ 生成不写入的草稿 → 不点写入。

# 4) 首试成功后，手动补证据行（脚本 --write 仅提示、不自动落库）：
#    tools/domain-demo-channels.json 的 commitment-market.workspace.verified_at / evidence
python3 -I fd-infra-deploy/tools/check_demo_channels.py   # 期望 rc=0

# 5) 目录 demo 块（prompt/prompt_en/agent/steps/expected/sample/channels/entry）随真跑证据一起落，
#    再跑 check_domain_catalog.py 确认不报「无可执行通道」「缺 source/as_of」「缺真实样例」。
```

- 未做（BLOCKED_DEPLOY）：真实首试、`domain-demo-channels.json` 证据行、目录 `demo` 块。解除条件：v13（sha-c5833a3）已上产 + 主窗口登录态会话。不勾 1.5。

### §4.3 出片验收 — bump 位置清单已核实，待办 note

核实基准：`fd-infra-deploy@github/main 10a72fb9`（远端真源；用户给的 `2f09b177` 是本地同名分支，已落后）。

| 服务 | 文件:行 | 镜像 tag | 与 sha-c5833a3 一致 |
|---|---|---|---|
| facet | `all-services/prod/facet.yaml:116` | `platform:sha-c5833a3` | ✅ |
| platform | `all-services/prod/platform.yaml:95` | `platform:sha-c5833a3` | ✅ |
| platform | `all-services/prod/platform.yaml:1103` | `platform:sha-c5833a3` | ✅ |
| official-web | `all-services/fd-web/values.yaml:10` | `official-web:sha-6acc873` | ✅（官网独立镜像，EM5 notes 同） |

- `git grep -c sha-c5833a3 -- all-services/**` 共 **8 处**：agent-runner-c.yaml:58,83 / agent-runner-serving.yaml:77,114 / facet.yaml:116 / platform-demo.yaml:102 / platform.yaml:95,1103。
- **待办（v13 上产后由主窗口执行，本 lane 不 bump、不快照）**：
  1. 上述 8 处 tag 已由主窗口 bump 到 `sha-c5833a3`（官网 official-web 仍 `sha-6acc873`）——确认 ArgoCD sync 完成、in-pod 版本已生效。
  2. in-pod 验证 `#/domains/commitment-market`、五个套装链接、种子三态块、雇主三态块。
  3. 跑 `commitment_market_probe.py`，期望 rc=0（11/11）；线上 URL 200；记录镜像 sha/tag/URL/HTML 片段或截图。
  4. 本 lane 未做线上验收（BLOCKED_DEPLOY），不勾 4.3。

### §5.1 spec review — validate strict 通过，不 archive

- worktree `/tmp/osp-eq2` from `gitee/main ff38aa05`（EP2 已推），`ln -s . openspec` 认根。
- `openspec validate onboard-commitment-market-solution --strict` → **rc=0**：`Change 'onboard-commitment-market-solution' is valid`。
- 按指令**不 archive**；4.3 线上验收通过后由主窗口同步四个 spec 并归档，故 5.1 整条不勾（validate 子步已绿，已留证据）。
