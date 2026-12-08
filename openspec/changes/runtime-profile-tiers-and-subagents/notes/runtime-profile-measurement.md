# 档位真机对照测量（1.2）

状态：**BLOCKED_ENV**（本机无可用 LLM 凭据、8GB 内存，无法常驻父 + 子进程跑真 turn；离线产物指纹与脚本接缝已由 1.1 单测覆盖）。

## 测量口径（新片上照此跑）

脚本：`scripts/measure-runtime-profile.mjs`，报告 schema `runtime-profile-measurement/v1`。

- 同一 pack / agent / 模型，`standard` 与候选 minimal 各至少 2 轮；
- 每轮采集：RSS（就绪后水位，MB）、就绪分段耗时（profile / spawn / handshake，ms）、启动 MCP server 数；
- 复跑命令（provisioned runner，带有效凭据）：

```bash
node scripts/measure-runtime-profile.mjs --tier standard --runs 2 --json
node scripts/measure-runtime-profile.mjs --tier service-minimal --runs 2 --json
node --test scripts/test-measure-runtime-profile.mjs
```

## 判据与撤回条件

- 若 minimal 相对 standard 的 RSS 降幅 **< 60MB**，或就绪耗时无改善 → 停下，回 proposal 重定范围：撤回组合缩减轴（composition/toolFace/mcpStartup），只保留子代理（subagents）轴。
- 达标后把两档各 ≥2 轮的实际数字（RSS、三段耗时、MCP 数、样本时间、机器负载）回填本文件，并附报告 JSON 摘要。

## 阻塞条件

- 本机缺有效 LLM provider 凭据，sub2api mint 通道在测试环境不可用；内存余量不足以常驻父子多进程。
- 解除：在带凭据的部署环境跑完对照，回填真实数值；测量前确认机器空闲（参照 `scripts/measure-boot.mjs` 的 spread 纪律：同机同会话两档对比）。
