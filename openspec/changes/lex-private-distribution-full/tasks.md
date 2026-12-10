# Tasks

> 承接归档件 `2026-10-12-lex-platform-v1` 的 5 个未勾项。括号内为归档件编号与移交标注。
> 台账纪律：前置门槛未满足的任务保持未勾；验收以隔离环境（无外网）实测为准，不得以云端在线环境代替。

## 0. 前置取证与门槛确认

- [x] 0.1 复核模型 lineage 出货门槛：以归档 `reports/1.5-model-lineage-audit.md` 与 `xingyan-research-line` 的 judge_c 输入侧重审结论（泄露 0%；verdict 侧机器自评未人工复核；丢弃子集非随机 fail 偏置）为基线，逐项确认 judge_c / drafter_a 现状：输入侧 provenance、verdict 标注质量、manifest 一致性。验证：复核记录落本 change `reports/0.1-lineage-gate-review.md`，未过项如实指名；任一产物未过门槛，第 1 组任务不启动。
- [ ] 0.2 确认重训前置：按归档正确次序，先在干净数据版上重训（单卡可训，原训练单卡约 14h），再谈量化；记录重训数据集来源、清洗口径、训练时长与产物 manifest。验证：重训产物 manifest 与 lineage 记录在册；未完成干净数据版重训前，1.1 不得进入量化步骤。【BLOCKED_ENV：干净数据版重训需 80GB 级单卡（原训 RTX6000D 86GB / 单卡 ~14h），本机 8GB 不可行；0.1 门槛未过（见 reports/0.1-lineage-gate-review.md）。解除条件：租 80GB+ GPU 实例 + clean 数据集实物 + 重训 manifest/lineage 在册。持有人：GPU 资源方 + 主窗口裁决。未解前 1.1 不得进入量化。】
- [ ] 0.3 确认量化资源与 box 可达性：落实 80GB+ GPU 实例（本机 8GB 内存不可行）；实测 box 连通性。验证：GPU 规格 / 租期与 box 连通记录写入 `notes/0.3-resource-and-box-check.md`；两项缺一，1.x 保持挂起并在记录中标明阻塞项。【BLOCKED_ENV：80GB+ GPU 实例与租期未落实，box（seetacloud）无地址/凭据不可达；本机 8GB 不可行。解除条件：GPU 规格/租期落 notes/0.3-resource-and-box-check.md + box 连通实测记录。持有人：GPU 资源方 + box 持有人。两项缺一，1.x 挂起。】**离线制品已落地：`offline-deliverables/0.3-resource-box/resource-box-check.md`（记录模板 + 自动化检查脚本），待 GPU/box 就绪填入。** **2026-12-10 代码侧：`offline-deliverables/0.3-resource-box/scripts/check-gpu-box.sh` 已从设计稿落成可跑件（PASS/FAIL/BLOCKED/SKIP 四分、bash 3.2 可用，修端口花括号、空数组、非法 query 字段等 5 处缺陷），6 条 shell 回归。仍未勾：本机无 GPU、无 box 凭据，未在真机跑出 READY。见 `reports/7.0-offline-code-kit-round2.md` §1.1。**
- [x] 0.4 供给收敛观察期取证：记录 business-mcp 法律域工具的存量客户、在册调用量与 lex 入口双跑现状；与 wire 线确认导流名单与下线窗口。验证：观察期读数与跨线协同结论落 `notes/0.4-convergence-watch.md`；未与 wire 协调一致前，4.1 不执行工具下线。【2026-12-07 取证完成：notes/0.4-convergence-watch.md——business-mcp 4 组/8 工具清单（tool-surface.json [码]）；lex 侧在册调用 218（直连 193+虚拟 25，2026-10-12~12-01，pod 内 metering_records 实测 [码]）；双跑现状属实。**business-mcp 自身在册调用量/存量客户名单/wire 导流名单/下线窗口四项无可读审计面，如实列缺项**。跨线协同未一致 ⇒ 4.1 保持挂起，工具不得下线；解除条件=wire 线出具会签的导流名单+下线窗口，持有人 wire 线主理人+主窗口。】

## 1. 模型量化产物试做（归档 1.6 / 移交 task 1.1·1.2）

- [ ] 1.1 对 0.2 重训后的干净数据版 adapter 产出 AWQ 与 GGUF 量化产物，打通 vLLM / llama.cpp 私有推理路径一次；模型产物经 lineage 门槛校验后方可入包（未审不出货，构建红用例指名缺失项）。验证：量化产物在私有推理路径可加载并返回结果；在构建器上挂接未审产物时收录测试为红并指名。【BLOCKED_ENV：AWQ/GGUF 量化需 80GB GPU + 0.2 重训 adapter；0.1 lineage 门槛未过，未审不出货。解除条件：0.2 完成 + GPU 到位 + lineage 审核通过。持有人：GPU 资源方 + 审计方。】**离线制品已落地：`offline-deliverables/1.1-quantization/quantization-design.md`（量化构建脚本骨架 AWQ/GGUF、构建器集成闸、A/B 评测报告模板、评测运行脚本骨架），待 GPU/0.2 解除后实测。** **2026-12-10 代码侧：准入闸已实做为 `fd-lex-bundle-builder/quantization_gate.py`（结构化 gate-verdict 判定、fail-closed、失败项带 code；18 单测），对**真实**台账跑出红并指名 `LINEAGE_VERDICT_NOT_PASS` + `AB_EVAL_REPORT_MISSING`（`reports/evidence/1.1-quantization-gate-real-tree.log`）。仍未勾：AWQ/GGUF 产物与 vLLM/llama.cpp 加载需 GPU + 0.2 重训 adapter，本机不可验。见 `reports/6.0-offline-code-kit.md`。**
- [ ] 1.2 出 A/B 对照评测报告：量化前后、量化版与基线在法律检索 - 生成任务上的质量对比，附指标、样本集、口径时间。验证：报告落本 change `reports/1.2-model-ab-eval.md`；质量不达标如实标注，不以「可用」呈现。【BLOCKED_ENV：A/B 评测依赖 1.1 量化产物（80GB GPU 私有推理路径）。解除条件：1.1 完成。】**离线制品已落地：同上（评测报告模板 + 运行脚本骨架），待 1.1 产物实测后填入。** **2026-12-10 代码侧：`scripts/run-ab-eval.py` 已实做（recall@k / MRR / NDCG、配对 bootstrap、阈值判定、缺口即 `NOT_MEASURED`；29 单测）。**只给检索指标时整体判定必为 `not_measured`（exit 3），不会冒充通过**（`reports/evidence/1.2-ab-eval-retrieval-only.log`）。仍未勾：四类任务指标一项未测，报告实物 `reports/1.2-model-ab-eval.md` 未产出。**

## 2. embedding 本地化（归档 6.6 / 移交 task 2.1）

- [ ] 2.1 将 `Qwen3-Embedding-0.6B` 权重随交付包提供，替换 SiliconFlow 外部 embedding API 依赖；本地权重与现役法律库向量口径对齐（1024 维、plain chunk text，沿用 `flk-incremental-embed` 已核实的模型与格式）。验证：在无外网环境法条语义检索返回结果；抽样历史 chunk 用本地权重重嵌入，与库内既有向量的一致性记录在案；切换 / 回退路径可操作。【BLOCKED_EXTERNAL，2026-12-08 实证见 reports/2.1-embedding-local-verification.md】权重 Qwen/Qwen3-Embedding-0.6B（model.safetensors 1,191,586,416 B≈1.11 GiB 及全套文件）在本机 HF 缓存、cheap 集群 law-rag/law-bench pod 与镜像、仓库均无副本；venv 无 torch/sentence-transformers，本机 8 GiB 内存、磁盘余 2.3 GiB 不可装；huggingface.co 超时、内网镜像不可达；本机无 GPU。库侧 Qdrant law_chunks_v2 已只读核实：366,048 点、1024 维 Cosine、payload 含 plain chunk_text，fetch-only 抽 10 条既有向量均 1024 维。已真做：LocalEmbedder 骨架 + api/local/回退工厂接线 + 10 项单测（含 6 个负例真红，10 passed）于 worktree feat/lex-local-embedding@dc24dd9；一致性脚本 --fetch-only 实测。解除条件：离线权重目录 + sha256 manifest 就位、CPU 机型装 embedding-local 依赖并通过 1024 探针、≥10 条跨法律抽样 cosine 一致性与断网检索实测落报告。持有人：模型/交付包构建方 + 内网镜像方、部署运行时环境方、主窗口裁决。**离线制品已落地：`offline-deliverables/2.1-embedding-local/embedding-local-design.md`。** **2026-12-10 代码侧（仅代码，不动权重/运行时）：权重离线校验器 `scripts/download_embedding_weights.py`（10 必需文件 + `model.safetensors` 字节数 + 名字参与指纹 + 惰性 HF 导入；19 测）、本地适配器 `fd_legal_search_mcp/embedding/local_adapter.py`（惰性 torch/ST、维度假定异常、零向量拒绝、query/document 分离；32 测）、一致性比对 `scripts/verify_embedding_consistency.py`（离线纯数学通道，空样本判失败）。测试 51 条全绿。**仍未勾且未编码任何一条法条**：权重实物、CPU 推理运行时、断网环境三缺未变，本报告不含任何 cosine 数值。见 `reports/6.0-offline-code-kit.md` §4。**

## 3. 全栈入包与升级演练（归档 6.4·6.5 / 移交 task 3.1·3.2）

- [ ] 3.1 全栈入包：壹座本地拓扑 + LawBench 应用栈 + legal MCP + 模型产物 + sidecars（PG / Qdrant / 对象存储等）进入版本化 bundle，单机 docker-compose 一键安装；组件镜像 digest 锁定，CI 守卫拒绝云端专属依赖并指名组件。验证：隔离环境（无外网）完成一键安装后，法条检索、类案检索、合同生成可用；provenance 三件套（来源库 / 稳定标识 / 口径时间）在离线环境仍返回；注入云专属依赖的构建用例为红。**本轮进展（2026-12-08）：`offline-deliverables/3.1-fullstack-bundle/` 已实体化 compose 模板、manifest schema、校验器、CI 守卫、构建/安装脚本与正/误样本；守卫绿/红、manifest 校验绿/红已本机真跑（证据 `reports/3.1-fullstack-bundle.md`、`reports/evidence/`）。BLOCKED_EXTERNAL：离线镜像 digest 锁定、本地模型产物(1.1)、本地 embedding 权重(2.1)、无外网隔离环境、集群容量、数据包实物六项未解除；全栈一键安装/离线检索生成/provenance 离线返回未实测，保持未勾。** **2026-12-10 代码侧：`scripts/validate-manifest.py` 加固（digest 非字符串不再静默放行、组件重名/空组件/子结构校验、诊断全走 stderr；19 单测），3.1 报告引用的那 4 行红由单测锁定未变（`reports/evidence/3.1-manifest-validate.log`）。仍未勾：离线镜像 digest、隔离环境一键安装未实测。** **2026-12-10 代码侧（第 3 轮）：拓扑三方对齐为 12 服务（kit 模板原仅 10、设计 12、TRIAGE 17 为初估）；compose 内云端 Logto 端点改 `{{LOGTO_ENDPOINT}}` 占位（离线默认空=关闭），守卫不再对自家模板报云依赖；新增 `scripts/render-compose.py`（`{{VAR}}` 缺一 exit2、失败不留半成品，替掉对 `{{}}` 无效的 envsubst）、`scripts/prepare-secrets.sh`（5 个 0600 secret，必填缺失/`changeme` exit1）、`prometheus.yml` 与静态资产打包；仓根 `docker-compose.lex-full.yaml` 为卡白名单指定产物，与模板逐字节一致（`tests/test_compose_topology.py` 16 测 + `test_render_compose.py` 15 测 + shell 9 断言）。全套 200 单测 + 23 shell 断言绿（`reports/evidence/8.0-*.log`）。仍未勾：离线镜像 digest、隔离环境一键安装未实测。见 `reports/8.0-offline-code-kit-round3.md`。**
- [ ] 3.2 重装式升级演练（版本 N→N+1）：在装有 N 版本且已积累客户数据（语料 / 生成物 / 配置）的实例上升级到 N+1。验证：升级后三类客户数据逐类对账完整保留；旧版本 bundle 可回退；升级过程记录落 `reports/3.2-upgrade-drill.md`。**本轮进展（2026-12-08）：`offline-deliverables/3.2-upgrade-drill/` 三类对账脚本、对比脚本、报告渲染器已落地并本机真跑（一致 PASS / 变更 FAIL 指名表与字段，合成样本）；报告 `reports/3.2-upgrade-drill.md`。BLOCKED_EXTERNAL：缺 N 版实例+客户数据、N+1 bundle(依赖 3.1)、可连 bundle PG 的 psql/隔离环境；回退对账未实测，保持未勾。** **2026-12-10 代码侧：`scripts/compare-audit.py` 修三缺陷（比对字段由闭集改全字段、缺 key/重复 key 按输入错误退出 2；14 单测），合成样本同版本 PASS / 变更 FAIL 并指名字段（`reports/evidence/3.2-compare-audit.log`）。仍未勾：真机 N→N+1 演练与回退对账未做。** **2026-12-10 代码侧：`render-report.py` 补回退渲染（缺回退对账 → BLOCKED/exit2，不用 0 冒充）、`upgrade-drill.sh` 补三条回退对比且任一步失败即停；新增 8 条单测（`reports/evidence/3.2-render-rollback.log`）。仍未勾：真机升级与回退演练未做。**

## 4. 法律域供给收敛（归档 7.2 / 移交 task 4.1）

- [ ] 4.1 观察期结束、wire 导流协调完成后：lex 入口成为法律域对外唯一推荐供给；business-mcp 法律域工具仅服务其存量客户，新客户不再经 business-mcp 法律工具开通；工具下线按协同窗口执行。验证：新开通路径只出现 lex 入口；business-mcp 法律工具在册调用仅剩存量客户；两侧工具标识与 provenance 对齐不回归。【BLOCKED_EXTERNAL，2026-12-08 基线核验见 reports/4.1-convergence-baseline.md】wire 导流名单 / 下线窗口会签缺失；存量法律客户与法律域调用量子集不可拆分；主窗口未 GO。registry wire-customer 面仍路由 8 法律工具至 business-mcp；lex 侧法律入口实测 408（直连 383 + 虚拟 25）；business-mcp 服务级计量 6369 条但 tool_name 6357 为 NULL、8 个法律工具名命中 0。解除条件：wire 线出具会签导流名单 + 下线窗口落 notes/，后端补齐法律域客户/调用量可拆分视图，主窗口裁决 GO。持有人：wire 线主理人 + 客户成功 + 主窗口。离线制品：offline-deliverables/4.1-convergence/convergence-execution-checklist.md（PRE 表 + 四阶段步骤 + 回滚预案 + 核对脚本）。 **2026-12-10 代码侧：`offline-deliverables/4.1-convergence/scripts/convergence_gate.py`（非交互 GO/NO-GO + provenance 对齐核对，30 单测）落地，对当前真实 NO-GO 样本跑出 28 项指名阻塞（`reports/evidence/4.1-convergence-gate.log`）；`wire-customer.yaml` 与 `tool-surface.*` 仍未动。**

## 5. 收口验收

- [ ] 5.1 隔离环境整机冒烟：无外网条件下跑通法条 / 类案 / 指导案例检索、合同生成、本地 embedding 语义检索、增量 / 离线包通道；逐工具记录离线可用性与失败项。验证：冒烟记录落 `reports/5.1-offline-smoke.md`，失败项如实列出。**本轮进展（2026-12-08）：22 项清单、运行脚本、离线增量包脚本已落地；坏包拒绝脚本级真跑通过（篡改 checksum 不符 exit1）；报告 `reports/5.1-offline-smoke.md`（核心 0/9、通道 1/3、基础设施 0/6、安全 0/4，余 BLOCKED/FAIL）。BLOCKED_EXTERNAL：依赖 3.1 隔离环境 + 2.1 权重 + 1.1 模型产物，未在无外网环境实测通过，保持未勾。** **2026-12-10 代码侧：SMK-12 不再硬编码 PASS（须 `--bad-package` 真跑出 exit1 才记 PASS）、SMK-20 密钥扫描假绿修复、`apply-offline-incremental.sh` 加 `--check-only` 且包内 parquet 无导入器即 exit2；8 条 shell 断言（`reports/evidence/5.1-incremental-smoke-hardening.log`）。仍未勾：隔离环境整机未跑。**
- [ ] 5.2 规格与台账收口：本 change 涉及的 `lex-model-assets` / `lex-private-distribution` / `lex-mcp-surface` / `fd-find-data-business-mcp` 边界注记更新为已交付；`openspec validate lex-private-distribution-full --strict` 通过；验收报告落本 change `reports/`。**离线制品已落地：`specs/*.delta.md` 4个 spec delta 已编写；`openspec validate --strict` 已通过（见 TRIAGE 记录）；待验收报告 `reports/5.2-acceptance.md` 落笔。**【2026-12-08 复核】4 份 delta 已按真实状态改为 BLOCKED_ENV / BLOCKED_EXTERNAL / PARTIAL_OFFLINE 注记，`reports/5.2-acceptance.md` 已落盘，`openspec validate lex-private-distribution-full --strict` 实跑 EXIT=0（INFO skip_specs）。但原文要求「边界注记更新为已交付」，其余 9 项均未交付，该条件不成立，故保持未勾；主 spec 注记须随各 task 解除实测后再同步为已交付。整 change 不可归档。
  - **2026-12-08 主窗口现状**：`reports/5.2-acceptance.md` 已落（2026-12-07 Lane EX16）；4 份边界注记 delta 在 `offline-deliverables/5.2-spec-deltas/`；`openspec validate --strict` 通过（`.openspec.yaml` skip_specs=true）。**未勾原因**：注记须随归档同步进主 spec，而本 change 其余 9 项 ENV/GPU/box 阻塞未解，尚不能归档。

## 复核证据（0.1）

复核记录：`reports/0.1-lineage-gate-review.md`（2026-12-06）。事实源 `law-bench-internal@9969d75`、
`law-bench(公开)@b3c99b7`、`openspec@7ab0f5e9`；基线为归档 `1.5-model-lineage-audit.md`（2026-10-05）
与 `xingyan-research-line/lineage-audit-report.md`（2026-10-18）。

**门槛判定：未通过 → 第 1 组（1.1/1.2）不启动。**

- judge_c 输入侧 provenance：**有条件通过**（管线级）。xingyan 5.2 实测 bootstrap 9134 行 body 100% 抄自 reasoning、
  reground 1969→1074（丢 895）、修后泄露 0%、join 93.4% vs 随机 42.6%；本次复核闸门代码仍在
  （`export_sft_dataset.py:278` 默认 grounded、`export_dataset.py:698` flywheel_gate）。残余：训练用 JSONL 实物未入库，逐行 provenance 仍不可复核。
- judge_c verdict：**未过**。`manifest.reviewer_breakdown={"ai_reviewer":2571}`，仓内无人工复核代码/回填，金标与判官同源。
- manifest/文档一致性：**未过**。`judge_c.total=2571` 与 `confidence_bands` 合计 1074 并存；
  `lengths.json` 停在 `7159a90` 的 1969 世代（p99 349）与 LEGS p99 2784 矛盾；`generated_at` 倒填；
  `docs/finetune-data.md:200`（1074「M2 实际训练用」）与 `微调说明.md:15`（2571=1074+1497）仍冲突。
- drafter_a：**未审**。2026-10-05 以来无重审/重训/评测记录（全 openspec 库仅命中归档与本台账）；
  395/526 synthetic 经 `slot_value_bank` 确定性实例化，母版兄弟行跨 split；val 3/55 chrF>90 仅 box 有据。
- 产物实物：**不可复核**。`git log --all -- data/finetune/adapters/*` 为空；adapters/box_rescue/eval_out 本地不存在；无 seetacloud 凭据。

**待裁决（A/B/C 三选一，本次均未执行）**：A=box 持有人登录核实并取回实物补审计；
B=生产 pod 重建数据集（生产库只读 + LLM 预算 + 86GB 级 GPU，drafter_a 需按母版分组切分重训）；C=维持「未审不出货」。
