# lex-private-distribution-full — GPU 前置清单与解除顺序（Lane ER27, 2026-12-07）

> 只供主窗口决策，不改 tasks.md、不写代码。覆盖 10 项未勾中 6 项 GPU/环境阻塞项及其串行链。
> 事实源：`changes/lex-private-distribution-full/tasks.md` @ gitee/main、`notes/TRIAGE-2026-12-07.md`、`reports/0.1-lineage-gate-review.md`、`offline-deliverables/*`。

## 一、一句话结论

- **可租（GPU 算力）**：0.2 重训、0.3 的 GPU 位、1.1 量化、1.2 评测推理、2.1 向量对齐校验、3.1/5.1 的模型推理 sidecar —— 全部是 80GB+ 单卡或更小的按需实例，云上按小时租即可，**不需要自建机房**。
- **必须自建/自持（数据与离线环境，租不到）**：0.3 的 **seetacloud box**（现网干净数据、adapter、box_rescue、eval_out 实物都在其上；无地址/凭据）、3.2 的 **N 版实例 + 已积累客户数据**、3.1/5.1 要求的**无外网隔离环境**。这三样是物理前置，租 GPU 解决不了。
- **真正的第一瓶颈不是 GPU，是 box + 0.1 裁决**：0.2 的干净数据实物在 box 上，1.1 又卡在 0.1 lineage 门槛未过。GPU 随时可租，但租了也开不了工，先解这两项。

## 二、链式依赖（严格串行，不可并行抢跑）

```
[0.1 lineage 门槛] ──未过──> 主窗口裁决 A/B/C ──┐
                                                ├──> [0.2 干净数据重训] ──> [1.1 AWQ/GGUF 量化] ──> [1.2 A/B 评测]
[0.3 box 连通: 取回 clean 数据/ adapter] ─────────┘          │                       │
                                                            └── 需 80GB GPU(租) ────┘
[0.3 GPU 规格/租期(租)] ── 供给 0.2/1.1/1.2 的算力

[2.1 embedding 权重随包] ──离线可写骨架──> 需 GPU(小卡,可租) 做向量对齐 → 供 3.1/5.1 的本地语义检索
[3.1 全栈 bundle] ──离线可写 compose/manifest──> 需镜像构建 + 无外网隔离环境(自建)
[3.2 升级演练] ──需 N 版实例 + 客户数据(自建 box) + 上一步的 bundle
[5.1 整机冒烟] ──最后跑──> 需 3.1 隔离环境 + 2.1 本地权重 + 1.1 模型产物全就位
```

硬约束：0.1 未过 ⇒ 1.1 不得进入量化（tasks.md 原文）；0.2 未完成 ⇒ 1.1 不得进入量化；1.1 未出产物 ⇒ 1.2 无被测对象。5.1 是收口冒烟，必须等前面都通了才有意义。

## 三、逐项前置清单

| 任务 | 硬前置 | 所需资源 | 持有人 | 可租? | 离线制品现状 |
|---|---|---|---|---|---|
| **0.2** 干净数据重训 | 0.1 裁决 + box 取回 clean 数据 | 80GB+ 单卡（原 RTX6000D 86GB，单卡 ~14h）、clean 数据集实物、重训 manifest/lineage | GPU 资源方（租）+ box 持有人（给数据）+ 主窗口（A/B/C 裁决） | GPU **可租**；数据**不可租** | 无离线件（物理前置，不可模拟） |
| **0.3** GPU + box 可达 | 无 | GPU 规格/租期；box(seetacloud) 地址 + 凭据 + 目标目录可写 | GPU 资源方 + box 持有人 | GPU **可租**；box **必须自持** | 已落 `0.3-resource-box/resource-box-check.md`（模板 + `check-gpu-box.sh`），待填实测 |
| **1.1** AWQ/GGUF 量化 | 0.1 通过 + 0.2 完成 + 0.3 GPU 位 | 80GB GPU、0.2 adapter、vLLM/llama.cpp 私有推理路径、lineage 审核 | GPU 资源方 + 审计方 | GPU **可租** | 已落 `1.1-quantization/quantization-design.md`（量化脚本骨架 + 构建闸 + 报告模板） |
| **1.2** A/B 评测 | 1.1 量化产物 | 私有推理 GPU（中小卡即可）、样本集 + 口径时间 | 本 lane 可先写模板，实测随 1.1 | GPU **可租** | 同 1.1 目录（报告模板 + `run-ab-eval.py` 骨架） |
| **2.1** embedding 本地化 | 无（可与 GPU 链并行起骨架） | Qwen3-Embedding-0.6B 权重（随包分发，小）、小卡 GPU 做向量对齐（1024 维 / plain chunk text） | 本 lane（骨架）+ GPU 资源方（对齐实测） | 对齐 GPU **可租**（16GB 级足够） | 已落 `2.1-embedding-local/embedding-local-design.md`（manifest/下载校验/适配器/一致性脚本骨架） |
| **3.1** 全栈入包 | 2.1 本地权重可分发、1.1 模型产物（完整交付时） | docker-compose 全拓扑 + bundle manifest、镜像 digest、无外网隔离环境 | 本 lane（骨架）+ 集群/box 持有人（构建+隔离环境） | 隔离环境**不可租，须自建**；模型卡可租 | 已落 `3.1-fullstack-bundle/fullstack-bundle-design.md`（17 服务 compose + schema + CI 守卫 + install 骨架） |
| **3.2** 升级演练 | 3.1 有 N 版 bundle | N 版实例 + 已积累客户数据（语料/生成物/配置） | box 持有人（实例+数据）+ 本 lane（脚本） | 实例+数据**不可租，须自建/自持** | 已落 `3.2-upgrade-drill/upgrade-drill-design.md`（对账/对比/报告骨架） |
| **5.1** 整机冒烟 | 3.1 隔离环境 + 2.1 权重 + 1.1 产物 | 无外网隔离环境 + 本地推理 GPU | 集群/box 持有人（环境）+ 本 lane（清单/脚本） | 环境**不可租，须自建**；推理卡可租 | 已落 `5.1-offline-smoke/offline-smoke-design.md`（22 项清单 + 脚本骨架） |

## 四、解除顺序（按此串行，先解卡点再租卡）

1. **第 0 步 — 主窗口裁决 0.1（无依赖，立即）**：`reports/0.1-lineage-gate-review.md` 给 A/B/C 三选一 —— A=box 持有人登录取回实物补审计；B=生产 pod 重建数据集（需 86GB GPU + LLM 预算 + 按母版分组切分重训 drafter_a）；C=维持「未审不出货」。**选 A 或 B 才可能解 1.1；选 C 则 1.1/1.2 永久挂起**。这是整个 GPU 链的闸门，不裁决后面全停。
2. **第 1 步 — 0.3 box 连通（与裁决并行）**：向 box 持有人要到 seetacloud 地址/凭据，填 `notes/0.3-resource-and-box-check.md` 并跑 `check-gpu-box.sh` 实测 SSH/目录可写/网速。**这一步决定 0.2 的干净数据能不能拿到** —— 比租 GPU 更优先。
3. **第 2 步 — 租 GPU + 填 0.3 规格栏**：租 80GB+ 单卡（A800 80GB / RTX6000D 86GB 级），租期至少覆盖 14h 重训 + 量化 + 评测（预留 2~3 天），填 GPU 规格/租期/环境就绪检查。同时租一张小卡给 2.1 向量对齐（可与大卡分开、后租）。
4. **第 3 步 — 0.2 重训**：clean 数据就位 + GPU 就位后启动，单卡 ~14h，产物 manifest + lineage 入册。**此时 1.1 才解锁**。
5. **第 4 步 — 1.1 量化 → 1.2 评测**：在 0.1 已裁 A/B 且审核通过前提下，用 0.2 adapter 产 AWQ/GGUF，打通 vLLM/llama.cpp 一次；再用产物出 A/B 报告（质量不达标如实标注）。
6. **第 5 步 — 2.1 本地化（可与第 1~4 步并行起骨架）**：权重随包 + manifest/pyproject/下载校验脚本离线写完；等小卡 GPU 到位做历史 chunk 重嵌入一致性校验。
7. **第 6 步 — 3.1 全栈 bundle**：compose/manifest/CI 守卫骨架已就位；接下来需自建无外网隔离环境做镜像构建、digest 锁定、一键安装实测。
8. **第 7 步 — 3.2 升级演练**：在自建 N 版实例上灌客户数据，升级 N→N+1 做三类数据对账 + 回退验证。
9. **第 8 步 — 5.1 整机冒烟（收口）**：上述全通后，在隔离环境跑 22 项清单，逐工具记录离线可用性；最后 5.2 收口验收。

## 五、风险与裁决点

- **box 是隐性关键路径**：现网 adapter / box_rescue / eval_out / clean 数据实物全在 seetacloud，仓库 `git log --all -- data/finetune/adapters/*` 为空，本机不存在 —— 租再多 GPU 也替不掉 box 持有人那一步（对应裁决 A）。
- **租期要算总账**：0.2 单卡就 14h，加量化 + 评测 + 可能的重跑，按小时租要预留 2~3 天连续窗口，竞价实例可能被回收导致 14h 白跑，建议按量付费。
- **0.1 选 C 的损失**：1.1/1.2 deadline 无限期挂起；2.1/3.1/3.2/5.1 骨架仍可完成但整机冒烟缺模型产物，5.1 无法全绿。
- **未审不出货是硬线**：即便量化产物跑通，lineage 未过不得入包（tasks.md 1.1 原文：构建红用例指名缺失项）。
- **可并行的只有骨架与 2.1**：其余严格串行，别在未解锁前抢跑导致返工。
