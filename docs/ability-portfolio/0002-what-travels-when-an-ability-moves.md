# 0002 · 能力搬走时，搬走的是什么

- 时间：2027-01-02
- 脚本：`scripts/ability-portability-drill.mjs`（schema `ability-portability-drill/1`）
- 对象：`artifact-building@1.1.1`，云端 `https://facet.finddatatech.cloud`
- 结论：**声明可携带，实现不可携带。** 六步全过：A 机落 bundle → 复制到 B → B 重算摘要一致 → B 从零生成部署行（指向云端）→ 扫描无可执行物。

## 这篇要回答的问题

用户已经明确否决"重件能力承诺可导出搬走"。这条否决需要一个技术根据，不能只是"我们说不行"。根据是：**bundle 里根本没有能跑的东西。**

## 六步与真实返回

| 步骤 | 做了什么 | 真实结果 |
| --- | --- | --- |
| ① 公有态 | `GET /api/abilities/artifact-building` | `200`，摘要 `3920c16f…c141` |
| ② A 机落 bundle | `manifest.json` + 3 个内联 skill | `skills=3` |
| ③ 复制到 B | 整目录 `cp`（模拟换机器/换工作区） | 成功 |
| ④ B 重算摘要 | 内核 `abilityDigest(manifestB)` | 与云端**逐字节一致** |
| ⑤ B 生成部署行 | `planAbilitySet`+`applyAbilitySet` | `mode=self`，`url=https://facet.finddatatech.cloud` |
| ⑥ 扫描 bundle | 列出全部文件 + manifest 顶层键 | 4 个文件，**可执行物 0 个** |

第 ⑥ 步的实际产物：

```
files = [
  "manifest.json",
  "fleet-artifact-draft-discipline.md",
  "fleet-signal-triage.md",
  "wire-artifact-build.md",
]
executables = []
manifestKeys = [
  "contract", "description", "domain", "id", "mcpServers", "name",
  "owner", "permissions", "schema", "skills", "verification_policy", "version",
]
```

`contract` 里是输入/输出/边界/权限/验证器的**文字约定**；`mcpServers` 是**外部服务的地址声明**；`skills` 是给智能体看的**操作说明**。没有入口模块、没有 handler、没有二进制、没有镜像引用。

## 于是"能搬"与"不能搬"各自指什么

| 维度 | 轻件（声明型能力） | 重件（device / data / batch 服务面） |
| --- | --- | --- |
| 声明（manifest + skills） | 可搬：摘要不变，B 机重算仍一致 | 同样可搬，且同样只是声明 |
| 部署行（挂在哪） | 可重建：B 机一句话生成 | 可重建，但指向的仍是云端 |
| 行为（真正执行） | 在本机跑得起来：靠本机的运行面 + 已声明的外部服务 | **搬不走**：设备农场、只读大库、长时作业都在云端服务面 |
| 对外该怎么说 | "可导出、可在别处重建同一份" | "声明可带走，服务不跟随"——不承诺可导出搬走 |

第 ⑤ 步是关键：B 机"从零"生成的部署行，`url` 指的还是云端。也就是说搬走之后，这份能力**依然要通过云端才能跑**。这不是限制，是它的定义——重件的价值本来就在于"你本机没有这些东西"。

## 两种 bundle 的边界要说清

- **能力 bundle**（本篇）：`manifest + skills`，描述"这份能力是什么"。它是**声明包**，不是可执行包。
- **经验 bundle**（`experience-bundle/1`）：带 `contentHash`，用于把经验搬到另一个 Harness 继续复用。它也有 digest，但那是经验内容的完整性，不是能力可执行性。

两者都"有摘要、能校验"，容易被混为一谈。区别在**摘要保护的对象**：能力 bundle 保护的是"对外承诺的那份声明没被改"，经验 bundle 保护的是"这段经验没被改"。都不承诺"搬过去就能跑"。

## 复算

```bash
node scripts/ability-portability-drill.mjs \
  --base https://facet.finddatatech.cloud \
  --ability artifact-building \
  --out /tmp/ability-portability
```

换一个能力再跑一次，`files`/`executables`/`manifestKeys` 都会变；**`executables` 为空这一点应当保持**——如果哪天某个能力的 bundle 里出现了可执行物，说明打包口径被改过，需要重新审这一篇的结论。
