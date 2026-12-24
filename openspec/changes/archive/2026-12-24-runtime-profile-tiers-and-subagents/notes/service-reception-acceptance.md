# Service reception — real-machine acceptance (7.1)

**状态：BLOCKED_EXTERNAL**。本机无可用 LLM 凭据、8GB 内存，无法在真机 runner 上部署 `packs/finddata-facade` 并跑接待回合；本条目待新片 provisioned runner 回填。

## 已落地（声明层）

- `packs/finddata-facade/manifest.json` 接待角色 `reception` 的 `serving.runtimeProfile = "service-reception"`。
- 发布门校验：档位在册 + 所需旋钮在执行 harness 的 `runtimeKnobs` 内（dsh 四轴齐全）；未知档 `RUNTIME_PROFILE_UNKNOWN`、缺旋钮 `RUNTIME_KNOB_UNAVAILABLE`。
- 物化：chat 面 + core-only MCP 启动集 + 子代理槽位 0 + fork/二级派生禁断（见 tasks 4.x / 6.x 证据）。

## 待真机核对项（解除条件）

在带凭据的部署环境把该 pack 部署到 runner，各跑 ≥2 轮，回填：

1. **工具面清单**：接待角色子代理/bash/pwsh/fs/fs-search/web/workflow/goal/team 行均不可见（对照 `service-reception` 的 `compositionDisabledRows`）。
2. **MCP 启动集**：启动只挂核心集（`MCP_STARTUP_CORE` 配置 + builtin 核心集），deferred server 不在本进程挂载（4.3b 后挂载由新 proposal 承接）。
3. **内存与就绪分段**：RSS、profile/spawn/handshake 分段耗时对照第 1 组 `standard` 基线；数字回填到本文件与 `runtime-profile-measurement.md`。
4. **读面**：服务配置面与 pack 详情可见生效档位名 + 来源标签（声明 / 部署覆盖）。

## 判据回退

若真机上接待档工具面仍泄漏 bash/fs/web 或子代理行，先查物化 disable 表是否被上游新行绕过；若 RSS 相对 `standard` 降幅 <60MB 且就绪无改善，按 1.2 判据撤回组合缩减轴、只留子代理轴，并回改 proposal/design。
