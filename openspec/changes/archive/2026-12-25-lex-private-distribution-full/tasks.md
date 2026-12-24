# Tasks

> 承接归档件 `2026-10-12-lex-platform-v1` 的 5 个未勾项。括号内为归档件编号与移交标注。
> 台账纪律：前置门槛未满足的任务保持未勾；验收以隔离环境（无外网）实测为准，不得以云端在线环境代替。

## 0. 前置取证与门槛确认

- [x] 0.1 复核模型 lineage 出货门槛：以归档 `reports/1.5-model-lineage-audit.md` 与 `xingyan-research-line` 的 judge_c 输入侧重审结论（泄露 0%；verdict 侧机器自评未人工复核；丢弃子集非随机 fail 偏置）为基线，逐项确认 judge_c / drafter_a 现状：输入侧 provenance、verdict 标注质量、manifest 一致性。验证：复核记录以**入库台账** `notes/0.1-lineage-gate-verdict.md` 为准（机器可读 gate-verdict 块 + 未过四项逐条点名），人类可读全文 `reports/0.1-lineage-gate-review.md` 是本地非入库证据（`.gitignore:171` 忽略，干净检出不存在，不作为可复核指针）；未过项如实指名；任一产物未过门槛，第 1 组任务不启动。**机器可读判定台账：`notes/0.1-lineage-gate-verdict.md`（1.1 准入闸的判定输入；`reports/` 被 `.gitignore` 忽略，干净检出/CI 只读台账）。**
- [ ] 0.2 确认重训前置：按归档正确次序，先在干净数据版上重训（单卡可训，原训练单卡约 14h），再谈量化；记录重训数据集来源、清洗口径、训练时长与产物 manifest。验证：重训产物 manifest 与 lineage 记录在册；未完成干净数据版重训前，1.1 不得进入量化步骤。【BLOCKED_ENV：干净数据版重训需 80GB 级单卡（原训 RTX6000D 86GB / 单卡 ~14h），本机 8GB 不可行；0.1 门槛未过（见入库台账 notes/0.1-lineage-gate-verdict.md）。解除条件：租 80GB+ GPU 实例 + clean 数据集实物 + 重训 manifest/lineage 在册。持有人：GPU 资源方 + 主窗口裁决。未解前 1.1 不得进入量化。】
- [ ] 0.3 确认量化资源与 box 可达性：落实 80GB+ GPU 实例（本机 8GB 内存不可行）；实测 box 连通性。验证：GPU 规格 / 租期与 box 连通记录写入 `notes/0.3-resource-and-box-check.md`；两项缺一，1.x 保持挂起并在记录中标明阻塞项。【BLOCKED_ENV：80GB+ GPU 实例与租期未落实，box（seetacloud）无地址/凭据不可达；本机 8GB 不可行。解除条件：GPU 规格/租期落 notes/0.3-resource-and-box-check.md + box 连通实测记录。持有人：GPU 资源方 + box 持有人。两项缺一，1.x 挂起。】**离线制品已落地：`offline-deliverables/0.3-resource-box/resource-box-check.md`（记录模板 + 自动化检查脚本），待 GPU/box 就绪填入。** **2026-12-10 代码侧：`offline-deliverables/0.3-resource-box/scripts/check-gpu-box.sh` 已从设计稿落成可跑件（PASS/FAIL/BLOCKED/SKIP 四分、bash 3.2 可用，修端口花括号、空数组、非法 query 字段等 5 处缺陷），6 条 shell 回归。仍未勾：本机无 GPU、无 box 凭据，未在真机跑出 READY。见 `reports/7.0-offline-code-kit-round2.md` §1.1。** **2026-12-14 代码侧（第 7 轮）：探测脚本三处收口——①CUDA 12.0（要求 ≥ 12.1）旧口径只看主版本记 PASS，现比到次版本；②本机无 ssh 且 Box 可达时 BOX-03 旧口径 FAIL（工具缺失当目标失败），现与 BOX-02 同口径 BLOCKED；③最小 PATH（无 awk）下 `count_status` 返回空串、四个 `-gt` 全不命中盖出 **READY**（缺工具被当成全绿，本轮新发现），现纯 bash 计数 + 计数非数字即 `BLOCKED_ENV` exit 2。6→8 断言（旧口径 2F 真红）。仍未勾：本机无 GPU、无 box 凭据，未在真机跑出 READY。见 `notes/11.0-offline-code-kit-round7.md`。**
- [x] 0.4 供给收敛观察期取证：记录 business-mcp 法律域工具的存量客户、在册调用量与 lex 入口双跑现状；与 wire 线确认导流名单与下线窗口。验证：观察期读数与跨线协同结论落 `notes/0.4-convergence-watch.md`；未与 wire 协调一致前，4.1 不执行工具下线。【2026-12-07 取证完成：notes/0.4-convergence-watch.md——business-mcp 4 组/8 工具清单（tool-surface.json [码]）；lex 侧在册调用 218（直连 193+虚拟 25，2026-10-12~12-01，pod 内 metering_records 实测 [码]）；双跑现状属实。**business-mcp 自身在册调用量/存量客户名单/wire 导流名单/下线窗口四项无可读审计面，如实列缺项**。跨线协同未一致 ⇒ 4.1 保持挂起，工具不得下线；解除条件=wire 线出具会签的导流名单+下线窗口，持有人 wire 线主理人+主窗口。】

## 1. 模型量化产物试做（归档 1.6 / 移交 task 1.1·1.2）

- [ ] 1.1 对 0.2 重训后的干净数据版 adapter 产出 AWQ 与 GGUF 量化产物，打通 vLLM / llama.cpp 私有推理路径一次；模型产物经 lineage 门槛校验后方可入包（未审不出货，构建红用例指名缺失项）。验证：量化产物在私有推理路径可加载并返回结果；在构建器上挂接未审产物时收录测试为红并指名。【BLOCKED_ENV：AWQ/GGUF 量化需 80GB GPU + 0.2 重训 adapter；0.1 lineage 门槛未过，未审不出货。解除条件：0.2 完成 + GPU 到位 + lineage 审核通过。持有人：GPU 资源方 + 审计方。】**离线制品已落地：`offline-deliverables/1.1-quantization/quantization-design.md`（量化构建脚本骨架 AWQ/GGUF、构建器集成闸、A/B 评测报告模板、评测运行脚本骨架），待 GPU/0.2 解除后实测。** **2026-12-10 代码侧：准入闸已实做为 `fd-lex-bundle-builder/quantization_gate.py`（结构化 gate-verdict 判定、fail-closed、失败项带 code；18 单测），对**真实**台账跑出红并指名 `LINEAGE_VERDICT_NOT_PASS` + `AB_EVAL_REPORT_MISSING`（`reports/evidence/1.1-quantization-gate-real-tree.log`）。仍未勾：AWQ/GGUF 产物与 vLLM/llama.cpp 加载需 GPU + 0.2 重训 adapter，本机不可验。见 `reports/6.0-offline-code-kit.md`。** **2026-12-12 代码侧（第 4 轮）：闸的判定输入改为入库台账 `notes/0.1-lineage-gate-verdict.md` 优先、`reports/` 报告回退——`reports/` 被 `.gitignore` 忽略，干净检出/CI 读不到，原口径下「lineage=pass」在构建面永远无法表达。真实台账仍判红并指名 `LINEAGE_VERDICT_NOT_PASS`+`AB_EVAL_REPORT_MISSING`；该套件当时 22 测（含 4 条台账优先级/缺件负例）由红转绿。仍未勾：GPU/0.2 未解。见 `notes/9.0-offline-code-kit-round4.md`。** **2026-12-12 代码侧（第 6 轮）：按审核 should-fix/nice-to-have 加固——①`pass` 判定必须带非空 `reviewed_at`，缺失报 `*_REVIEWED_AT_MISSING` 且审计时间随结果回传（旧口径无日期也放行）；②manifest 为目录/非 UTF-8 时折叠为 `QUANT_MANIFEST_UNPARSEABLE`（旧口径抛 `IsADirectoryError` 栈、无稳定 code）；③套件 oracle 改按闸的 `_first_existing` 单次取源，台账坏块不再回落 reports/ 假红。该套件 32 测（红绿对照：旧闸下 5 条新负例真红 3F+2E，新闸全绿）。仍未勾：GPU/0.2 未解。见 `notes/10.0-offline-code-kit-round6.md`。** **2026-12-14 代码侧（第 7 轮）：fail-open 清剿——①台账末块未闭合（撤销追加漏写 `-->`）旧口径跳过它取上一条 pass，现 fail-closed；②台账不可读（权限/ELOOP）改报 `LINEAGE_REPORT_UNREADABLE`，不再抛栈也不回落旧 pass 报告；③`_first_existing` 对 stat 不可读的候选按「存在但不可读」返回。该套件 34 测（旧闸下 1F+1E 真红）。仍未勾：GPU/0.2 未解。见 `notes/11.0-offline-code-kit-round7.md`。**
- [ ] 1.2 出 A/B 对照评测报告：量化前后、量化版与基线在法律检索 - 生成任务上的质量对比，附指标、样本集、口径时间。验证：报告落本 change `reports/1.2-model-ab-eval.md`；质量不达标如实标注，不以「可用」呈现。【BLOCKED_ENV：A/B 评测依赖 1.1 量化产物（80GB GPU 私有推理路径）。解除条件：1.1 完成。】**离线制品已落地：同上（评测报告模板 + 运行脚本骨架），待 1.1 产物实测后填入。** **2026-12-10 代码侧：`scripts/run-ab-eval.py` 已实做（recall@k / MRR / NDCG、配对 bootstrap、阈值判定、缺口即 `NOT_MEASURED`；29 单测）。**只给检索指标时整体判定必为 `not_measured`（exit 3），不会冒充通过**（`reports/evidence/1.2-ab-eval-retrieval-only.log`）。仍未勾：四类任务指标一项未测，报告实物 `reports/1.2-model-ab-eval.md` 未产出。** **2026-12-14 代码侧（第 7 轮）：A/B 脚本三处 fail-open 收口——①`1e999`（inf）分数旧口径 `inf>=inf` 判 PASS，现非有限值一律 `NOT_MEASURED`；②`provenance_completeness` 旧口径按「基线 - tolerance」判（0.9 vs 0.9 也 PASS），与模板「= 100%」相悖，现按目标值 1.0 判；③单侧记录被跨样本配对，现只收两侧俱全者。另把形状错误折叠为 exit 2（旧口径栈）。该套件 35 测（旧口径 5F+1E 真红）。仍未勾：指标未测。见 `notes/11.0-offline-code-kit-round7.md`。**

## 2. embedding 本地化（归档 6.6 / 移交 task 2.1）

- [ ] 2.1 将 `Qwen3-Embedding-0.6B` 权重随交付包提供，替换 SiliconFlow 外部 embedding API 依赖；本地权重与现役法律库向量口径对齐（1024 维、plain chunk text，沿用 `flk-incremental-embed` 已核实的模型与格式）。验证：在无外网环境法条语义检索返回结果；抽样历史 chunk 用本地权重重嵌入，与库内既有向量的一致性记录在案；切换 / 回退路径可操作。【BLOCKED_EXTERNAL，2026-12-08 实证见 reports/2.1-embedding-local-verification.md】权重 Qwen/Qwen3-Embedding-0.6B（model.safetensors 1,191,586,416 B≈1.11 GiB 及全套文件）在本机 HF 缓存、cheap 集群 law-rag/law-bench pod 与镜像、仓库均无副本；venv 无 torch/sentence-transformers，本机 8 GiB 内存、磁盘余 2.3 GiB 不可装；huggingface.co 超时、内网镜像不可达；本机无 GPU。库侧 Qdrant law_chunks_v2 已只读核实：366,048 点、1024 维 Cosine、payload 含 plain chunk_text，fetch-only 抽 10 条既有向量均 1024 维。已真做：LocalEmbedder 骨架 + api/local/回退工厂接线 + 10 项单测（含 6 个负例真红，10 passed）于 worktree feat/lex-local-embedding@dc24dd9；一致性脚本 --fetch-only 实测。解除条件：离线权重目录 + sha256 manifest 就位、CPU 机型装 embedding-local 依赖并通过 1024 探针、≥10 条跨法律抽样 cosine 一致性与断网检索实测落报告。持有人：模型/交付包构建方 + 内网镜像方、部署运行时环境方、主窗口裁决。**离线制品已落地：`offline-deliverables/2.1-embedding-local/embedding-local-design.md`。** **2026-12-10 代码侧（仅代码，不动权重/运行时）：权重离线校验器 `scripts/download_embedding_weights.py`（10 必需文件 + `model.safetensors` 字节数 + 名字参与指纹 + 惰性 HF 导入；19 测）、本地适配器 `fd_legal_search_mcp/embedding/local_adapter.py`（惰性 torch/ST、维度假定异常、零向量拒绝、query/document 分离；32 测）、一致性比对 `scripts/verify_embedding_consistency.py`（离线纯数学通道，空样本判失败）。测试 51 条全绿。**仍未勾且未编码任何一条法条**：权重实物、CPU 推理运行时、断网环境三缺未变，本报告不含任何 cosine 数值。见 `reports/6.0-offline-code-kit.md` §4。** **2026-12-14 代码侧（第 7 轮）：三处 fail-open/抛栈收口——①`--manifest {}` 空对象旧口径 `[verify] OK` exit 0，篡改过的权重目录可被盖绿章（手工复现），现要求非空 `files`+`directory_sha256`；②manifest/config.json 坏 JSON/错形状/缺失从 traceback 改为具名 `[verify][FAIL]`；③一致性脚本空样本 + `--allow-partial` 旧口径 exit 0，现恒 exit 1；④`cosine`/`l2_normalize` 对 1e200 级向量溢出成 NaN/全零（零向量保护被绕过），改先缩放，非有限值拒绝。测试 26+38 测（旧口径 3F+4E / 5F+1E 真红）。仍未勾：权重实物三缺未变。见 `notes/11.0-offline-code-kit-round7.md`。**

## 3. 全栈入包与升级演练（归档 6.4·6.5 / 移交 task 3.1·3.2）

- [ ] 3.1 全栈入包：壹座本地拓扑 + LawBench 应用栈 + legal MCP + 模型产物 + sidecars（PG / Qdrant / 对象存储等）进入版本化 bundle，单机 docker-compose 一键安装；组件镜像 digest 锁定，CI 守卫拒绝云端专属依赖并指名组件。验证：隔离环境（无外网）完成一键安装后，法条检索、类案检索、合同生成可用；provenance 三件套（来源库 / 稳定标识 / 口径时间）在离线环境仍返回；注入云专属依赖的构建用例为红。**本轮进展（2026-12-08）：`offline-deliverables/3.1-fullstack-bundle/` 已实体化 compose 模板、manifest schema、校验器、CI 守卫、构建/安装脚本与正/误样本；守卫绿/红、manifest 校验绿/红已本机真跑（证据 `reports/3.1-fullstack-bundle.md`、`reports/evidence/`）。BLOCKED_EXTERNAL：离线镜像 digest 锁定、本地模型产物(1.1)、本地 embedding 权重(2.1)、无外网隔离环境、集群容量、数据包实物六项未解除；全栈一键安装/离线检索生成/provenance 离线返回未实测，保持未勾。** **2026-12-10 代码侧：`scripts/validate-manifest.py` 加固（digest 非字符串不再静默放行、组件重名/空组件/子结构校验、诊断全走 stderr；19 单测），3.1 报告引用的那 4 行红由单测锁定未变（`reports/evidence/3.1-manifest-validate.log`）。仍未勾：离线镜像 digest、隔离环境一键安装未实测。** **2026-12-10 代码侧（第 3 轮）：拓扑三方对齐为 12 服务（kit 模板原仅 10、设计 12、TRIAGE 17 为初估）；compose 内云端 Logto 端点改 `{{LOGTO_ENDPOINT}}` 占位（离线默认空=关闭），守卫不再对自家模板报云依赖；新增 `scripts/render-compose.py`（`{{VAR}}` 缺一 exit2、失败不留半成品，替掉对 `{{}}` 无效的 envsubst）、`scripts/prepare-secrets.sh`（5 个 0600 secret，必填缺失/`changeme` exit1）、`prometheus.yml` 与静态资产打包；仓根 `docker-compose.lex-full.yaml` 为卡白名单指定产物，与模板逐字节一致（`tests/test_compose_topology.py` 16 测 + `test_render_compose.py` 15 测 + shell 9 断言）。全套 200 单测 + 23 shell 断言绿（`reports/evidence/8.0-*.log`）。仍未勾：离线镜像 digest、隔离环境一键安装未实测。见 `reports/8.0-offline-code-kit-round3.md`。** **2026-12-12 代码侧（第 4 轮）：仓根 `docker-compose.lex-full.yaml` 副本在本 worktree 缺失（`test_compose_topology.py` 真红：仓根缺少该文件），已按模板逐字节补回（sha256 `fab0f7eb5aa9…` 两侧一致），拓扑套件 16 测由红转绿。全 kit 当时 204 单测 + 23 shell 断言绿（第 6 轮复跑读数 214 单测 + 23 断言，见 `notes/10.0-offline-code-kit-round6.md`）。仍未勾：离线镜像 digest、隔离环境一键安装未实测。见 `notes/9.0-offline-code-kit-round4.md`。** **2026-12-14 代码侧（第 7 轮）：CI 守卫两洞收口——①旧口径大小写敏感 `grep -F` 且清单无 Logto，注入 `RDS.AMAZONAWS.COM` / `tenant.logto.io` 后守卫 PASS（对 clean 样本实测），现 `grep -niF` 并补 `logto.io`/`logto.app`；②`VERSION_RE` 的 `\d` 认阿拉伯-印度数字 `١.٢.٣`，现改 `[0-9]`（与 schema 一致）；③`prepare-secrets` 带尾随空白的 `changeme ` 旧口径绕过占位检查被写成真密码，现剥离尾空。拓扑套件 17 测 + secrets 10 断言（旧口径 2F+1F 真红）。仍未勾：离线镜像 digest、隔离环境一键安装未实测。见 `notes/11.0-offline-code-kit-round7.md`。** **2026-12-15 代码侧（第 9 轮，消化审核 must-fix）：`ci-guards.sh` 明文密钥扫描收口——旧口径 `grep -nE | grep -vE` 整行过滤，同一 compose 行既有字面量密钥又有 `OTHER_PASSWORD_FILE` 引用时整行被豁免、真密钥盖绿（审核复现 PASS，must-fix）。现 `grep -hoE` 只取正则命中片段再按片段过滤豁免（同 `run-offline-smoke.sh` SMK-20 口径），值首字符排除 `$ {` 防模板占位误报；新增 `tests/test_ci_guards.sh`（7 断言：干净模板/样本应 PASS、同行明文+`_FILE` 应 FAIL、单独明文应 FAIL、仅 `_FILE` 应 PASS、`${VAR}`/`{{VAR}}` 占位应 PASS、含空格口令应 FAIL），进 `run-offline-shell-tests.sh` 车道。审核探针对照：旧码同探针不报明文（假绿），新码报 `PASSWORD: l` 真红。另收口第 8 轮遗留两条：`build-bundle.sh` 校验从未生成过的 `bundle-manifest.json`——现由 `*_IMAGE`/`*_DIGEST` 构建环境对生成（digest 缺失/非法或零组件即具名 exit 1，不冒充「没生成」绿）；`env.bundle.template` 资产落位（守卫按 assets 逐文件列举，缺资产即脚本红；原名 `.env.bundle.template` 被 `.gitignore:16` 的 `.env.*` 吞掉、不可入库，故改名入库）。单文件对照：旧 `ci-guards.sh` 跑新测试 1F、新码 7/7 绿；生成器实测好样本校验 OK、缺 digest 具名失败。全 kit 读数 255 单测 + 49 shell 断言绿。仍未勾：隔离环境一键安装未实测（环境门）。见本轮 verify 证据。**
- [ ] 3.2 重装式升级演练（版本 N→N+1）：在装有 N 版本且已积累客户数据（语料 / 生成物 / 配置）的实例上升级到 N+1。验证：升级后三类客户数据逐类对账完整保留；旧版本 bundle 可回退；升级过程记录落 `reports/3.2-upgrade-drill.md`。**本轮进展（2026-12-08）：`offline-deliverables/3.2-upgrade-drill/` 三类对账脚本、对比脚本、报告渲染器已落地并本机真跑（一致 PASS / 变更 FAIL 指名表与字段，合成样本）；报告 `reports/3.2-upgrade-drill.md`。BLOCKED_EXTERNAL：缺 N 版实例+客户数据、N+1 bundle(依赖 3.1)、可连 bundle PG 的 psql/隔离环境；回退对账未实测，保持未勾。** **2026-12-10 代码侧：`scripts/compare-audit.py` 修三缺陷（比对字段由闭集改全字段、缺 key/重复 key 按输入错误退出 2；14 单测），合成样本同版本 PASS / 变更 FAIL 并指名字段（`reports/evidence/3.2-compare-audit.log`）。仍未勾：真机 N→N+1 演练与回退对账未做。** **2026-12-10 代码侧：`render-report.py` 补回退渲染（缺回退对账 → BLOCKED/exit2，不用 0 冒充）、`upgrade-drill.sh` 补三条回退对比且任一步失败即停；新增 8 条单测（`reports/evidence/3.2-render-rollback.log`）。仍未勾：真机升级与回退演练未做。** **2026-12-14 代码侧（第 7 轮）：两处收口——①`run_step` 把所有非 0 当失败，而 compare-audit 的 **exit 1 是「有差异」的合法判定**，旧口径在真差异上中止演练、走不到回退验证与报告；现 `run_step` 收「允许退出码集合」，六处 compare 声明 `0,1`（并显式 `return 0`，旧函数尾 `[[ ]]` 返回值也不稳）。②空对账 `[]` 与错形状对账旧口径分别「10→0 行仍 PASS exit 0」与 `AttributeError` 栈，现一律 BLOCKED+`missing`（`no_evidence`），`row_count` 形状不对返回 None。render 10 测 + 新增 `test_upgrade_drill.sh` 7 断言（旧口径 1F+1E / 3F 真红）。仍未勾：真机 N→N+1 与回退演练未做。见 `notes/11.0-offline-code-kit-round7.md`。** **2026-12-15 代码侧（第 9 轮，口径统一）：`compare-audit.py` 空对账 `[] vs []` 旧口径判 PASS exit 0，与渲染器 `no_evidence`→BLOCKED（空审计=没抓到证据）口径分叉——演练链路上比对器说「一致」、渲染器说「无证据」，同一输入两副判词。现空基线/空 current 一律具名 `[audit][FAIL] 对账输入为空` exit 2（与渲染器同口径），新增 2 条 CLI 负例（`test_compare_audit.py` 14→16 测；旧码实测 `verdict: PASS` exit 0、新码 exit 2 真红）。仍未勾：真机 N→N+1 与回退演练未做（环境门）。**

## 4. 法律域供给收敛（归档 7.2 / 移交 task 4.1）

- [ ] 4.1 观察期结束、wire 导流协调完成后：lex 入口成为法律域对外唯一推荐供给；business-mcp 法律域工具仅服务其存量客户，新客户不再经 business-mcp 法律工具开通；工具下线按协同窗口执行。验证：新开通路径只出现 lex 入口；business-mcp 法律工具在册调用仅剩存量客户；两侧工具标识与 provenance 对齐不回归。【BLOCKED_EXTERNAL，2026-12-08 基线核验见 reports/4.1-convergence-baseline.md】wire 导流名单 / 下线窗口会签缺失；存量法律客户与法律域调用量子集不可拆分；主窗口未 GO。registry wire-customer 面仍路由 8 法律工具至 business-mcp；lex 侧法律入口实测 408（直连 383 + 虚拟 25）；business-mcp 服务级计量 6369 条但 tool_name 6357 为 NULL、8 个法律工具名命中 0。解除条件：wire 线出具会签导流名单 + 下线窗口落 notes/，后端补齐法律域客户/调用量可拆分视图，主窗口裁决 GO。持有人：wire 线主理人 + 客户成功 + 主窗口。离线制品：offline-deliverables/4.1-convergence/convergence-execution-checklist.md（PRE 表 + 四阶段步骤 + 回滚预案 + 核对脚本）。 **2026-12-10 代码侧：`offline-deliverables/4.1-convergence/scripts/convergence_gate.py`（非交互 GO/NO-GO + provenance 对齐核对，30 单测）落地，对当前真实 NO-GO 样本跑出 28 项指名阻塞（`reports/evidence/4.1-convergence-gate.log`）；`wire-customer.yaml` 与 `tool-surface.*` 仍未动。** **2026-12-14 代码侧（第 7 轮）：三处 fail-open/抛栈收口——①记录顶层是数组旧口径 `AttributeError` 栈，现 exit 2；②provenance 报告 `{"ok": true}` 单键旧口径直接 GO，现自称 ok 时要求 `sample_count:int`+`errors:list` 否则 `PROVENANCE_REPORT_INVALID`（旧口径真 GO 实测）；③`as_of` 晚 12 小时旧口径给 24h 宽限判 ok，与 checklist「晚于当前时间即 FAIL」相悖，现判 `parsed > now`。该套件 33 测（旧口径 2F+1E 真红）。仍未动 `wire-customer.yaml`。见 `notes/11.0-offline-code-kit-round7.md`。**

## 5. 收口验收

- [ ] 5.1 隔离环境整机冒烟：无外网条件下跑通法条 / 类案 / 指导案例检索、合同生成、本地 embedding 语义检索、增量 / 离线包通道；逐工具记录离线可用性与失败项。验证：冒烟记录落 `reports/5.1-offline-smoke.md`，失败项如实列出。**本轮进展（2026-12-08）：22 项清单、运行脚本、离线增量包脚本已落地；坏包拒绝脚本级真跑通过（篡改 checksum 不符 exit1）；报告 `reports/5.1-offline-smoke.md`（核心 0/9、通道 1/3、基础设施 0/6、安全 0/4，余 BLOCKED/FAIL）。BLOCKED_EXTERNAL：依赖 3.1 隔离环境 + 2.1 权重 + 1.1 模型产物，未在无外网环境实测通过，保持未勾。** **2026-12-10 代码侧：SMK-12 不再硬编码 PASS（须 `--bad-package` 真跑出 exit1 才记 PASS）、SMK-20 密钥扫描假绿修复、`apply-offline-incremental.sh` 加 `--check-only` 且包内 parquet 无导入器即 exit2；8 条 shell 断言（`reports/evidence/5.1-incremental-smoke-hardening.log`）。仍未勾：隔离环境整机未跑。** **2026-12-14 代码侧（第 7 轮）：四处 fail-open 收口——①只有 manifest.json 的空包（sha=空输入哈希）旧口径「完整性校验通过 exit 0」，现先数数据文件为 0 即拒；②含 parquet 的包 `--check-only` 旧口径 exit 0（导入器检查在早退之后），现前移恒 exit 2；③SMK-20 只扫 compose、漏 `.env` 明文密钥，现同扫 `.env`/`compose/.env`；④SMK-09 任何非空 body（含 404 错误页）旧口径 PASS，现要求 HTTP 2xx+JSON object；provenance 三件套空串旧口径 `jq` 判真值放行，现判非空字符串。该套件 12 断言（旧口径 4F 真红）。仍未勾：隔离环境整机未跑。见 `notes/11.0-offline-code-kit-round7.md`。**
- [ ] 5.2 规格与台账收口：本 change 涉及的 `lex-model-assets` / `lex-private-distribution` / `lex-mcp-surface` / `fd-find-data-business-mcp` 边界注记更新为已交付；`openspec validate lex-private-distribution-full --strict` 通过；验收报告落本 change `reports/`。**离线制品已落地：`specs/*.delta.md` 4个 spec delta 已编写；`openspec validate --strict` 已通过（见 TRIAGE 记录）；待验收报告 `reports/5.2-acceptance.md` 落笔。**【2026-12-08 复核】4 份 delta 已按真实状态改为 BLOCKED_ENV / BLOCKED_EXTERNAL / PARTIAL_OFFLINE 注记，`reports/5.2-acceptance.md` 已落盘，`openspec validate lex-private-distribution-full --strict` 实跑 EXIT=0（INFO skip_specs）。但原文要求「边界注记更新为已交付」，其余 9 项均未交付，该条件不成立，故保持未勾；主 spec 注记须随各 task 解除实测后再同步为已交付。整 change 不可归档。
  - **2026-12-08 主窗口现状**：`reports/5.2-acceptance.md` 已落（2026-12-07 Lane EX16）；4 份边界注记 delta 在 `offline-deliverables/5.2-spec-deltas/`；`openspec validate --strict` 通过（`.openspec.yaml` skip_specs=true）。**未勾原因**：注记须随归档同步进主 spec，而本 change 其余 9 项 ENV/GPU/box 阻塞未解，尚不能归档。

## 本轮复跑与收口（2026-12-15，波次 backlog-1797281148146-k0kipd，基线 7f7daf8e2）

**代码侧本轮（第 10 轮）**：

- 全 kit 复跑绿：`bash offline-deliverables/run-offline-tests.sh` → `suites=10 failed=0 tests=255`；`bash offline-deliverables/run-offline-shell-tests.sh` → `shell_suites=5 failed=0 assertions=49`。各套件计数与上轮台账（255/49）一致，无退化。
- 审核 must-fix（ci-guards.sh 明文密钥整行豁免掩盖真密钥）已消化并经 `3.1-fullstack-bundle/tests/test_ci_guards.sh` 7 断言复验（`tests/test_ci_guards.sh:73-75` 即审核复现用例：同行明文 + `_FILE` 引用必须 FAIL）。
- `openspec validate lex-private-distribution-full --strict` EXIT=0（`[INFO] skip_specs`，本 change 无 spec delta）。
- 新增 CI 工作流 `.github/workflows/lex-offline-kit-tests.yml`：push/PR 命中本 change 目录（`openspec/changes/lex-private-distribution-full/**` 与仓根 `docker-compose.lex-full.yaml`）时跑上述两套套件——消除「CI 结构性 no-run」的判据缺口（审核 should-fix 1）。工作流 YAML 经 js-yaml 与 PyYAML 解析通过，与本仓既有 workflow 同式。**注意：本机不推公开仓，CI 实际出 run 须由分支推送到有 Actions 的公开仓后验证。**
- 环境门任务（0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 的实测项）全部保持未勾，阻塞项与解除条件不变，如实报 BLOCKED（needs-environment）。

## 本轮复跑（2026-12-15，波次 backlog-1797287552587-h7cb1u，基线 0fc791efa）

**代码侧本轮（第 11 轮，复现轮）**：`git diff 0fc791efa -- . ':!openspec'` 为空——零 diff，不重写交付物。全 kit 复跑绿：单测 `suites=10 failed=0 tests=255`、shell `shell_suites=5 failed=0 assertions=49`；strict EXIT=0；仓根 compose 与模板 sha256 逐字节一致（`fab0f7eb5aa9…`）。`.github/workflows/lex-offline-kit-tests.yml` 本轮已入白名单（`.github/workflows/`），待 gate 收录；收录前 CI 判据仍结构性 no-run。证据：`notes/verify-20261215-r11-reenact.md`。环境门任务全部保持未勾，阻塞与解除条件不变。

## 本轮复跑（2026-12-17，波次 backlog-1797484692751-yg9uht，基线 6c6813b05）

**代码侧本轮（第 12 轮，两处结构缺口收口，非复跑）**：

- **CI workflow 实体重建**：上轮记为「工作树 untracked、待收录」的 `.github/workflows/lex-offline-kit-tests.yml` 在本轮核查中**既不在工作树也不在历史**（`git log --all` 空、`ls` 无此文件）——工作树重建中丢失。已重建实体（4 step，`paths` 两处含自身路径，PyYAML OK）。CI 判据仍结构性 no-run（分支未推公开仓），解除=真机轮推送后首个覆盖 run。
- **跑批器 fail-open 收口**：`run-offline-tests.sh` / `run-offline-shell-tests.sh` 旧口径在套件 exit 0 但没打出 `Ran N tests` / `shell_assertions=` 行时打 `PASS … unknown` 并以 0 计数——静默早退的套件整条盖绿。现 exit 0 且计数缺失/为 0 一律判红；另修 `Ran 1 test` 单数匹配。钉测 `offline-deliverables/tests/test_runner_fail_closed.sh`：对 HEAD 旧跑批器 `failed=3` EXIT=1，对新跑批器 `failed=0` EXIT=0（真红绿对照，钉测经 workflow 第 4 步进 CI）。
- 读数：单测 `suites=10 failed=0 tests=255`；shell `shell_suites=5 failed=0 assertions=49`；跑批器钉测 `shell_assertions=4 failed=0`；strict EXIT=0；compose 双侧 `fab0f7eb5aa9…` 一致。见 `notes/12.1-runner-fail-closed-and-workflow-restore.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2）全部保持未勾，如实报 BLOCKED(needs-environment)，解除条件不变。

## 本轮复跑（2026-12-18，波次 backlog-1797570698176-byrxw9，基线 144276ecb）

**代码侧本轮（第 13 轮，套件车道覆盖缺口收口）**：

- **新测试落进车道**：上轮清了跑批器「零收集仍记绿」，但反过来「测试文件不在 SUITES 数组里」仍是盲区——新写的 `tests/test_*.py|sh` 落地即静默不跑，两个跑批器照打绿（与仓级 `scripts/test-unit-shard-coverage.mjs` 盯的是同一类缺口，但本 kit 的 Python/shell 套件不在那条车道）。新增钉测 `tests/test_suite_coverage.sh`：kit 下每个 `test_*.py` / `test_*.sh` 必须出现在对应跑批器的 SUITES，或具名 EXEMPT（仅跑批器自身钉测）；含假 kit 自检两断言（插未登记套件必红、全登记必绿）。钉测自身已进 `run-offline-shell-tests.sh` 的 SUITES，经既有 CI workflow 的 shell suites 步骤自动进车道，无需改 workflow。
- **红绿对照（真跑）**：对 HEAD 旧 `run-offline-shell-tests.sh`（无本钉测条目）跑新钉测 → `shell_assertions=4 failed=2` EXIT=1（真红，点名 `tests/test_suite_coverage.sh` 缺道）；对新跑批器 → `failed=0` EXIT=0。
- 读数：单测 `suites=10 failed=0 tests=255`；shell `shell_suites=6 failed=0 assertions=53`（+1 套件 +4 断言）；跑批器钉测 `shell_assertions=4 failed=0`；strict EXIT=0；仓根 compose 与模板 sha256 `fab0f7eb5aa9…` 仍逐字节一致。
- 环境门任务（0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2）全部保持未勾，如实报 BLOCKED(needs-environment)，阻塞项与解除条件不变。CI 判据仍结构性 no-run（分支未推公开仓）。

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

## 本轮复跑（2026-12-19，波次 backlog-1797672969762-vhqkv0，基线 a513c58b7）

**代码侧本轮（第 20 轮，四处入口坏输入 / 截断权重收口）**：

- **2.1 `--write-manifest` 截断权重照发 manifest（fail-open）**：旧口径只查 `missing`，128 B 的
  截断 `model.safetensors`（期望 1,191,586,416 B）实测 **exit 0** 并写目录指纹；现查
  `size_mismatch` 逐项指名 `尺寸不符` exit 1 且不落文件；`--ignore-size-check` 对
  `--write-manifest` 同样生效（合成夹具显式豁免，正式验收不带）。
- **1.1 `run-ab-eval.py` 坏模板/写失败抛栈落成 exit 1（= quality fail 判定）**：实测目录/缺模板/
  非 UTF-8 模板、`--output` 是目录、`--summary-out` 是目录全部 `Traceback` exit 1——而 exit 1
  在本脚本是 `overall_verdict=fail` 的质量判定；现具名 `模板读取失败/报告写入失败/摘要写入失败`
  exit 2，不落半成品。
- **3.1 `validate-manifest.py` 目录/非 UTF-8 manifest 裸栈 exit 1** → 具名 `无法读取` exit 2
  （与文档 `2=输入错误` 对齐）。
- **3.1 `render-compose.py` 非 UTF-8 模板/env 文件裸栈 exit 1**（该码是「写输出失败 IO」）→
  具名 `模板读取失败` / `env 文件读取失败` exit 2。
- 新增钉测 9 条（2.1 +1、1.1 +4、3.1 校验 +2、3.1 渲染 +2），对 HEAD 旧脚本真红
  （1F / 4E / 2E / 2F），新码全绿。读数：单测 `suites=11 failed=0 tests=291`（上轮 282）；
  shell `shell_suites=9 failed=0 assertions=86`；strict EXIT=0。见
  `notes/20.0-bad-input-and-truncated-weights-fail-closed.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2）全部保持未勾，如实报
  BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。
  CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-22，波次 backlog-1797948751006-pi09r4，基线 0f1bf8752）

**代码侧本轮（第 21 轮，四处 fail-open / 装不上路径收口，非复跑）**：

- **3.1 一键安装链**：`prepare-secrets.sh` 引号口令被 `#` 截断（实测 `"quoted pass # phrase"` → `quoted pass `，exit 0）改为先按引号截取；`install.sh` 坏 tarball 被 `|| true` 吞成「已安装」改为具名 exit 1，缺 `docker-compose.yaml` 同样红；新增运行时模板 `env.install.template`（旧口径拷从未随包的 `.env.bundle.template`，首次安装生不出 `.env`），`build-bundle.sh` 静态资产清单改打包它。
- **5.1 冒烟退出码**：设计文档写「有失败返回 1」，实脚本恒 exit 0（实测 4 条 FAIL 仍 0）改为 FAIL→1 / 仅 BLOCKED→2 / 全 PASS→0；外网探针可 `OFFLINE_PROBE_URL` 覆盖；SMK-09 的 `000`+空 body 按「不可达」记 BLOCKED（与脚本自身口径一致）。
- **3.2 演练前置**：删对账步骤的字面 `FD_OPEN_DATA_MCP_DATABASE_URL=…`（U+2026 会传给 psql）；前置点名缺 `FD_OPEN_DATA_MCP_DATABASE_URL` 与 `${N1_BUNDLE}/scripts/run-migrations.sh`；所有 `scripts/...` 调用改 `${SCRIPT_DIR}`。
- **2.1 Qdrant 一致性探针**：`--fetch-only` 对零抽样、768 维旧口径恒 exit 0（对 HEAD 实测），现空样本/维度不符/正文为空 → exit 1，缺 URL/连不上/报告写不出 → exit 2；拆纯函数、去 numpy 依赖、依赖惰性导入；空 dict 向量不再抛 `StopIteration`。
- 读数：单测 `suites=10 failed=0 tests=284`（上轮 269）；shell `shell_suites=6 failed=0 assertions=66`（上轮 53）；`openspec validate lex-private-distribution-full --strict` EXIT=0（INFO skip_specs）。新增钉测对 HEAD 旧件真红（3.1 5F、3.2 2F、5.1 3F、2.1 零抽样/768 维实测 exit 0）。见 `notes/21.0-install-chain-and-smoke-exit-fail-closed.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报 BLOCKED(needs-environment)，阻塞项与解除条件不变。CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-23，波次 backlog-1797958411525-zs206h，基线 ab32bcee0）

**代码侧本轮（第 22 轮，三类 fail-open / 落盘失败码收口，非复跑；5.1 两处只报不修）**：

- **2.1 一致性判据的阈值其本身没被判定**：`verify_embedding_consistency.py` 实测 `--threshold 0` 让正交向量 2/2 通过 **exit 0**、`--threshold -1` 让反向向量通过、NaN 不可判；`--allow-partial` 对「0 条通过」仍 exit 0（上轮只修了空样本）。修：纯函数 `threshold_problem()` 限 `0 < t <= 1` 且有限（读输入前 exit 2）；`passed == 0` 恒 exit 1。新增 4 测（旧码 4F 真红）。
- **4.1 抽样下限可被参数关掉**：`--min-samples 0` / 负数让 `unique < min_samples` 恒假（实测 1 条样本 ok=true exit 0）。修：`check_provenance` 对非正下限抛 `ValueError`（纯函数面同挡），CLI 具名 exit 2；`--out`/`--markdown` 落盘失败从裸栈改为具名 exit 2。新增 4 测（旧码 4F）。
- **2.1 / 3.2 落盘失败裸栈落成判定码**：`--manifest-out` 是目录（2.1）、报告输出是目录/父路径是文件（3.2）旧口径 exit 1——分别与「权重不完整」「任一项 FAIL」同码。修：具名「写入失败」exit 2。新增 4 测（旧码 4E）。
- **只报不修（越出白名单，按硬约束报回调度岗）**：`offline-deliverables/5.1-offline-smoke/` 不在本卡允许改的文件清单内，两处实测缺口不落地——① `run-offline-smoke.sh` 汇总六处依赖 `awk`，最小 PATH 无 awk 时计数全空 → 报告空判定 + **exit 0**（BLOCKED/FAIL 被当全绿）；② `apply-offline-incremental.sh` 缺 awk 把**好包**判 exit 1，冒烟器 SMK-12 因此对好包记「坏包拒绝 PASS」。两处均已在临时树验证过修法与钉测（2F / 1F 真红 → 全绿）后整体还原。解除：下一卡白名单纳入 `5.1-offline-smoke/`。证据与复现命令见 `notes/22.0-md-verdict-and-consistency-threshold-fail-closed.md` §2。
- 读数：单测 `suites=10 failed=0 tests=299`（上轮 287）；shell `shell_suites=6 failed=0 assertions=69`（与上轮持平）；跑批器钉测 `shell_assertions=4 failed=0`；`openspec validate lex-private-distribution-full --strict` EXIT=0（INFO skip_specs）。见 `notes/22.0-md-verdict-and-consistency-threshold-fail-closed.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报 BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-23，波次 backlog-1797968976381-x1bteb，基线 ffe3b3e155）

**代码侧本轮（第 23 轮，`--require-artifacts` 产物完整性 fail-open 收口）**：

- **1.1 量化闸**：旧口径 `--require-artifacts` 只判 `path.exists()`，`quantization.<fmt>.sha256`
  只校验格式、从不与实物比对。实测「空 awq 目录 + 内容任意 gguf + 两个错摘要」仍
  `passed: true`、exit 0（3 条钉测对旧闸真红）。修：产物须非空（0 B 文件 / 无文件目录报
  `QUANT_ARTIFACT_EMPTY`）；声明了 `sha256` 就与实物比对（文件整文件 sha256，目录按
  `sha256  relpath\n` 排序聚合，与 2.1 权重 manifest 同口径；不一致报
  `QUANT_ARTIFACT_DIGEST_MISMATCH`）；读取失败稳定 code `QUANT_ARTIFACT_UNREADABLE`。
  未声明 `sha256` 不因此判红，但实物仍须非空（新增正向钉测 1 条）。
- 单文件红绿对照：`python3 -m unittest tests.test_quantization_gate -v` 旧闸 3F；
  新闸 `Ran 45 tests ... OK`。全 kit 复跑：单测 `suites=10 failed=0 tests=313`；
  shell `shell_suites=6 failed=0 assertions=77`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/
  4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报
  BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。
  CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-23，波次 backlog-1797970855071-c4mne8，基线 6f05f5ebf）

**代码侧本轮（第 24 轮，清单类型/规模、digest 锁定、小写密钥、缺表 0 五类 fail-open 收口）**：

- **3.1 `validate-manifest.py` 只查字段存在、不查 schema 类型/闭集/格式**：实测
  `build_timestamp=""`/`"not a timestamp"`、组件 `name`/`image` 空串、`[123]` 能力名、
  `host_deltas.cloud: "managed"`、`source_repos: [123]`、空 `build_command`、
  `reference.included=true` 配空 `components` 全部 `ok: true`。现按 design §2 schema
  逐项判：ISO 8601 时间、非空 name/image、能力项非空字符串、`host_deltas.*` 为字符串
  array、`source_repos` 每项 `{name,url,commit}` 非空、reference 组件闭集且不空。
  钉测 10 条对 HEAD 旧件 **10F** 真红，新件 32 测全绿。
- **3.1 `ci-guards.sh` 的「已锁 digest」只认出现过 `@sha256:`**：`@sha256:zzz` 让业务镜像
  判 PASS（实测），基础镜像则落 WARN 且默认运行 exit 0。现锁 = `@sha256:`+64hex；
  带 `@sha256:` 但值非法 → FAIL（基础/业务同判）。
- **3.1 / 5.1 明文密钥扫描大小写敏感**：design SMK-20 的 grep 是 `(password|secret|key)`，
  旧口径只认大写，`password: hunter2` 在守卫与 SMK-20 都判 PASS（实测）。现 `-i` 同口径。
- **5.1 SMK-21 只数 `@sha256:` 出现次数**：12 个 `@sha256:zzz` 旧口径判「12 个 digest PASS」
  （实测）。现只计合法 `sha256:64hex`，非法 digest 具名 FAIL。
- **3.2 `render-report.py` 指定表缺行被当 0**：`row_count(rows, "contracts")` 旧口径
  `return 0`，生成物 contracts 47→缺席渲染成「47 → 0 PASS」、整体 exit 0（实测）。
  现缺目标表返回 None → BLOCKED（与 `no_evidence` 同口径），钉测对 HEAD **1F** 真红。
- **2.1 `download_embedding_weights.py` 清单自述规模不验**：篡改 manifest 的
  `file_count`/`total_bytes` 仍 `[verify] OK` exit 0（实测）。现与磁盘实数比对，不符报
  「清单规模不符」exit 1；钉测对 HEAD **2F** 真红。
- 单文件红绿对照（旧件 → 新件）：validate-manifest 10F→OK、ci-guards 3F→10/10、
  smoke 2F→26/26、render-report 1F→OK、download-weights 2F→OK。
  全 kit 复跑：单测 `suites=10 failed=0 tests=326`（上轮 313）；shell
  `shell_suites=6 failed=0 assertions=82`（上轮 77；含新增 2 条守卫断言 + 2 条冒烟断言，
  计数为 10/22/10/26/4/10 六套合计）；`openspec validate
  lex-private-distribution-full --strict` EXIT=0（INFO skip_specs）。见
  `notes/24.0-manifest-schema-and-digest-fail-closed.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/
  4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报
  BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。
  CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-23，波次 backlog-1797975541932-988ar6，基线 adb922ae4f）

**代码侧本轮（第 25 轮，2.1 离线一致性通道空 chunk_text 假绿收口）**：

- **2.1 `verify_embedding_consistency.py`**：`--candidates` 离线通道对空 `chunk_text`
  旧口径不做判定——实测 `samples=[{"id":"a","text":"","existing_vector":[1,0]}]` +
  `candidates={"a":[1,0]}` + `--dim 2` 输出 `total=1 passed=1 failed=0 …` 且 **exit 0**，
  把「没有可重嵌入正文」盖成「向量口径一致」。现：`compare()` 记
  `status=NO_EVIDENCE` + `summary.no_evidence`、`ok=False`，CLI 具名点名并 exit 1
  （坏输入仍 exit 2；`--report-out` 报告同带 `no_evidence`）；正文取值改为「`text`
  键在就用它，只有键缺失才取 `chunk_text`」——旧口径 `or` 串联让 `text: 0` 被同记录
  `chunk_text` 顶替（实测旧件 normalize 后 text='正文'）。新增 3 条钉测，
  单文件 61 测全绿；旧件对同一探针 rc=0（真红对照）。
- 全 kit 复跑：单测 `suites=10 failed=0 tests=329`（上轮 326）；shell
  `shell_suites=6 failed=0 assertions=82`（与上轮持平）；`openspec validate
  lex-private-distribution-full --strict` EXIT=0（INFO skip_specs）。
  见 `notes/25.0-empty-chunk-text-no-evidence.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/
  4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报
  BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。
  CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-23，波次 backlog-1797978184169-muu7lf，基线 900b222d2）

**代码侧本轮（第 26 轮，3.1 manifest 必填 null + 5.1 digest inventory 两类 fail-open 收口）**：

- **3.1 `validate-manifest.py`**：必填 string 字段为 `null` 时静默跳过——实测
  `build_timestamp: null` + `builder_version: null` 的清单仍 `[manifest] OK`、exit 0
  （schema 要求 string）。现两字段显式判 `null` 为红；钉测 1 条覆盖 2 个字段，
  旧件实跑 `FAILED (failures=1)` 真红，新件 33 测全绿。
- **5.1 `run-offline-smoke.sh` SMK-21**：旧口径只数合法 `@sha256:64hex` 的**个数**，
  10 个已锁镜像 + 1 个 `:latest` 判 `PASS | 10 个 digest`（实测 exit 2 只因其它项
  BLOCKED，digest 判据本身看不懂浮动 tag）。现按 inventory 口径：每条 `image:` 行都
  必须带合法 `@sha256:64hex`，否则 FAIL 并指名未锁镜像；钉测 1 条（旧件 1F 真红，
  新件 27/27 绿）。
- 读数：单测 `suites=10 failed=0 tests=330`（上轮 329）；shell
  `shell_suites=6 failed=0 assertions=83`（上轮 82）；跑批器钉测
  `shell_assertions=4 failed=0`；`openspec validate lex-private-distribution-full --strict`
  为 valid（`[INFO] skip_specs`）。见 `notes/26.0-manifest-null-and-digest-inventory-fail-closed.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/
  4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报
  BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。
  CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-23，波次 backlog-1798016334323-hxxvro，基线 1f9de5433b）

**代码侧本轮（第 27 轮，flow 镜像清单 / 密钥键名族 / 顶层 secret / 空校验和 四类 fail-open 收口）**：

- **3.1 `ci-guards.sh`**：①镜像清单旧口径只读行首 `image:`，flow 风格
  `db: {image: "evil:latest"}` 一条都抽不到，业务镜像不锁 digest / 不在私有仓库仍
  `PASSED` exit 0（实测）；现按 compose 文本抽（`tr '{},'` 展开 flow + 去注释），
  `{{VAR}}` 占位先换哨兵再展开、抽完还原（中间坏版本实测 12 条占位全部丢失、守卫
  仍 PASSED 且 0 WARN，已加钉测）。②密钥扫描键名族按 design `(password|secret|key)`
  补全：`SECRET_KEY` / `PRIVATE_KEY` / `apikey` 旧口径判 PASS，现抓。③必需 secret
  只认顶层 `secrets:` 段（`^  <name>:`）：`environment: {pg_password: ...}` 顶替
  实测 PASSED，现红。④CRLF 编排文件 `@sha256:64hex\r` 旧口径判「digest 非法」，
  干净文件在 Windows 检出必红；现抽行前 `tr -d '\r'`。
- **3.2 `compare-audit.py`**：`content_checksum: ""` 与 `row_count: true` 旧口径
  对账判 `PASS` exit 0（字段名进了 `compared_fields`，内容从未可比）。现 `verdict_of`
  在给 PASS 前做两侧记录形状判定：校验和须非空字符串、行数须非布尔整数，否则按
  输入错误 exit 2（design §5 的「校验和一致」是必判项）。
- **5.1 `run-offline-smoke.sh`**：SMK-20 同上补键名族与 CRLF；SMK-21 旧口径只读
  行首 `image:`（flow 镜像漏看：11 锁 + 1 flow `:latest` 判 `PASS | 11 个 digest`）
  且固定要求 `N_DIGEST >= 10`（单镜像全锁判 `FAIL 1 < 10`）。现 inventory 按文本抽、
  判据改为「每条 image 都锁」、空 inventory 单独判 FAIL。
- 红绿对照（旧件实跑）：`test_ci_guards.sh` 旧守卫 **6F**（21 条中）→ 新 21/21；
  `test_compare_audit.py` 旧件 **1F+2E** → 新 23/23；`test_offline_package.sh`
  旧冒烟 **5F**（34 条中）→ 新 34/34。读数：单测 `suites=10 failed=0 tests=375`（上轮 372）；
  shell `shell_suites=7 failed=0 assertions=108`（上轮 95）；跑批器钉测 4 绿；
  仓根 `docker-compose.lex-full.yaml` 守卫 `Failures: 0, Warnings: 12` PASSED；
  `openspec validate lex-private-distribution-full --strict` 为 valid（`[INFO] skip_specs`）。
  见 `notes/27.0-flow-image-secret-shape-and-empty-checksum-fail-closed.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/
  4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报
  BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。
  CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-24，波次 backlog-1798106822637-c251h6，基线 01f87e4d83）

**代码侧本轮（第 28 轮，JSON 尾锚换行 / 空 namespaces / 未来 measured_at / 清单逐文件 size / 空镜像 inventory 五类 fail-open 收口）**：

- **3.1 `validate-manifest.py`**：`DIGEST_RE` / `VERSION_RE` / `TIMESTAMP_RE` 尾锚是
  `$`——Python 的 `$` 也匹配末尾换行符之前，实测 `digest="sha256:<64hex>\n"`、
  `bundle_version="1.0.0\n"`、`build_timestamp="2026-12-10T00:00:00Z\n"` 全部
  `ok=True`（旧件 3F 真红）。现三处改 `\Z`，只认串尾。
- **4.1 `convergence_gate.py`**：`provenance_report_problem` 放过 `namespaces: []`；
  实测全绿记录 + ok=true 空 namespaces 报告 → verdict GO。真实 `check_provenance`
  对 ok 样本必产出至少一个命名空间（空数组形状不可能）。现判 `PROVENANCE_REPORT_INVALID`。
- **1.1 `run-ab-eval.py`**：`effective_verdict` 只解析 `measured_at` 不比时间；实测
  `measured_at="2999-01-01T00:00:00Z"` + 12 指标全 pass → `overall=pass` exit 0，
  而 `quantization_gate._future_date_problem` 对同一报告已判「晚于当前日期不成立」。
  现同口径比较 UTC 日期，未来即 `not_measured`（exit 3）。
- **2.1 `download_embedding_weights.py`**：manifest `files[*].size` 只查 int 类型、
  不与磁盘比对：实测 `config.json.size=999999`（sha/total_bytes/file_count/目录指纹
  全对）判 `ok=True`。现不等即记 `manifest_count_mismatch`（`files[<rel>].size`）。
- **5.1 `run-offline-smoke.sh`**：SMK-21 的 `UNLOCKED_IMAGES` 把
  `printf '%s\n' ""` 的空行当未锁镜像，`services: {}` 实测报
  `FAIL | 未锁 digest 的镜像:  `，上轮说的空 inventory 专判分支不可达。现先
  `grep -v '^$'`，空清单走 `FAIL | 未从 compose 抽到任何 image`。
- **3.1 `ci-guards.sh`**：零镜像 compose（`services: {}` + 顶层 secrets）实测
  `PASSED` exit 0（镜像循环 0 次）。现 `IMAGE_LINES` 为空判
  `FAIL | 未从 compose 抽到任何 image，无法证明镜像已锁`。
- 红绿对照（旧件实跑）：`test_validate_manifest.py` **3F**→44/44；
  `test_download_embedding_weights.py` **1F**→36/36；`test_convergence_gate.py`
  **1F**→55/55；`test_run_ab_eval.py` **1F**→51/51；`test_ci_guards.sh` **1F**
  （22 条中）→23/23；`test_offline_package.sh` **1F**（36 条中）→37/37。
  读数：单测 `suites=10 failed=0 tests=384`（上轮 378）；shell
  `shell_suites=7 failed=0 assertions=113`（上轮 111）；仓根
  `docker-compose.lex-full.yaml` 与模板守卫均 `Failures: 0, Warnings: 12` PASSED；
  `openspec validate lex-private-distribution-full --strict` 为 valid（`[INFO] skip_specs`）。
  见 `notes/28.0-json-tail-newline-empty-namespaces-future-time-per-file-size-fail-closed.md`。
- 环境门任务（0.2/0.3/1.1/1.2/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1/
  4.1 wire 会签/5.1 整机冒烟/5.2 主 spec 注记）全部保持未勾，如实报
  BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动权重/实例/推理路径。
  CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-24，波次 backlog-1798110496427-h3e2pc，基线 d3f3899a71）

**代码侧本轮（第 29 轮，不可存在日期时间 / manifest 缺声明字段 / 字符串 gold_ids / 空 key 与负行数 / 重复 table_name / 嵌套 parquet / 私有仓同名基础镜像 / 布尔向量 八类 fail-open 收口）**：

- **3.1 `validate-manifest.py`**：`TIMESTAMP_RE` 只查位宽；实测
  `build_timestamp="2026-13-45T25:99:99Z"` 返回 `ok=True`。现正则后过
  `datetime.fromisoformat` 做日历校验，`2026-02-30T00:00:00Z` / `+25:00` 同拒。
- **2.1 `download_embedding_weights.py`**：旧口径 `if declared is not None` 与
  `if "size" in expected` 让删掉 `dimensions`/`chunk_format`/`file_count`/`total_bytes`
  或 `files[*].size` 的清单直接 `ok=True`（实测）——口径对齐判据被字段缺席绕过。现
  缺席即 `manifest_invalid`。
- **1.1 `run-ab-eval.py`**：`gold_ids: "g"` / `*_ranked: "g"` 被逐字符迭代，实测
  `recall@1={'baseline':[1.0],'candidate':[1.0]}`。现形状闸要求数组，否则 `ValueError`
  （CLI exit 2）。
- **3.2 `compare-audit.py`**：`table_name: null` 被 `str()` 成 `"None"`、两侧空 key
  判 `PASS`；`row_count: -5` 两侧相同也 `PASS`（实测）。现 key 必须非空字符串、
  `row_count` 不得为负，违者 `AuditInputError`。
- **3.2 `render-report.py`**：缺 `table_name` 的行全写进 `"None"` 键、后行覆盖前行，
  实测第一行 `content_checksum` 改成 `"CHANGED"` 两份签名仍相等并渲染 PASS。现
  `row_count` 要求每行 `table_name` 非空字符串且唯一，违者 `None`（BLOCKED）。
- **5.1 `apply-offline-incremental.sh`**：parquet 检测只 `compgen data/*.parquet` 与
  根 `*.parquet`，实测 `data/part-1/x.parquet` 包 `--check-only` 报「完整性校验通过」
  exit 0。现 `find "${PKG_DIR}" -type f -name '*.parquet'` 全包计数，非 0 即
  BLOCKED_ENV exit 2。
- **3.1 `ci-guards.sh`**：`PUBLIC_REGISTRY_RE` 把 ccr / registry.local 算作公共仓库，
  实测 `ccr.ccs.tencentyun.com/finddata/postgres:16`（无 digest）只 WARN → `PASSED`
  exit 0。现去掉两个私有仓（CCR 基础镜像仍可走「已锁合法 digest」分支）。
- **2.1 `verify_embedding_consistency.py`**：`[float(x) for x in vector]` 把
  `[true, false]` 收成 `[1.0, 0.0]`（实测），现 `_numeric_vector` 拒绝 bool/非数字元素。
- 红绿对照（旧件实跑）：`test_validate_manifest.py` 2 新断言→46/46；
  `test_download_embedding_weights.py` 2 新断言→38/38；`test_run_ab_eval.py`
  1 新断言→52/52；`test_compare_audit.py` 2 新断言→25/25；`test_render_report.py`
  1 新断言→24/24；`test_embedding_local.py` 1 新断言→70/70；`test_ci_guards.sh`
  23→24/24；`test_offline_package.sh` 37→38/38。读数：单测
  `suites=10 failed=0 tests=393`（上轮 384）；shell `shell_suites=7 failed=0 assertions=115`
  （上轮 113）。见
  `notes/29.0-impossible-timestamp-missing-manifest-fields-string-gold-empty-key-dup-table-nested-parquet-ccr-infra-bool-vector.md`。
- 环境门任务（0.3/1.1 GPU/2.1 权重与断网实测/3.1 隔离环境一键安装/3.2 真机 N→N+1）
  全部保持未勾，如实报 BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动
  权重/实例/推理路径。CI 判据仍结构性 no-run（分支未推公开仓）。

## 本轮收口（2026-12-25，波次 backlog-1798132845045-lj1kaz，基线 25774b3b41）

**代码侧本轮（第 30 轮：compose secrets 引用漏判 / 对账缺 row_count 仍 PASS / 空 source_repos / 前导空白 changeme / 选项缺值死循环 五类 fail-open 与挂起收口）**：

- **3.1 `ci-guards.sh`**：服务级 `secrets:` 引用旧口径只认块列表裸 `- name`，实测
  `secrets: [logto_secret]`（flow 列表）、`- source: logto_secret`（long syntax）、
  `- "logto_secret"`、`- logto_secret # note` 引用未声明 secret 均 `PASSED` exit 0。
  现必需项与引用核对共用纯 bash 解析的 `DECLARED_SECRETS`（认块映射/顶层 flow 映射/
  段头行尾注释/CRLF），引用侧剥行尾注释并按缩进基准结束段，覆盖 flow 列表、引号短写、
  long syntax `- source:`、`- {source: ...}`。钉测 22–26：`test_ci_guards.sh` 29/29 绿。
- **3.2 `compare-audit.py`**：checksum-only 记录（缺 `row_count`）旧口径判
  `verdict=PASS` exit 0，与 `render-report.py` 判 BLOCKED 两副判词（实测）。现
  `verdict_of` 逐记录要求 `row_count` 在场，缺则 `AuditInputError` exit 2。
  `test_compare_audit.py` +2 条 → 27/27 绿。
- **3.1 `validate-manifest.py` + `build-bundle.sh`**：`source_repos: []` 旧口径
  `[manifest] OK` exit 0，且构建器生成 manifest 硬编码空数组（实测）。现校验器拒空并
  具名；构建器按 design 填 fd-lex（本次构建提交号）/ fd-legal-search-mcp / law-bench
  三条（后两条可用 `FD_LEGAL_SEARCH_MCP_SHA` / `LAW_BENCH_SHA` 覆盖，缺省 TBD）。
  `test_validate_manifest.py` +1 条 → 47/47 绿；`test_build_bundle.sh` 6/6 绿。
- **3.1 `prepare-secrets.sh`**：`PG_PASSWORD=" changeme"` 旧口径只剥尾部空白 → exit 0
  并写出占位口令；`LOGTO_APP_SECRET=" changeme"` 同型。现 `trim_ws` 两端 trim 后判占位
  （实际写入值不裁剪）。`test_prepare_secrets.sh` +2 条 → 25/25 绿。
- **0.3 `check-gpu-box.sh` / 5.1 `run-offline-smoke.sh`**：选项缺值（`--output` /
  `--box-host` / `--report-out` 等）旧口径 `shift 2` 原地死循环，实测 `timeout 2` rc=124。
  现 `need_value()` 立即报 `Missing value for <opt>` + 用法并 exit 2。两份套件各 +1 条：
  `test_check_gpu_box.sh` 11/11、`test_offline_package.sh` 39/39 绿。
- 红绿对照（旧件 `git show HEAD:` 在 /tmp 实跑）：旧 `ci-guards` flow 列表 rc=0 PASSED；
  旧 compare-audit rc=0 PASS；旧 validate rc=0 OK；旧 prepare-secrets rc=0 写出
  `[ changeme]`；旧两份脚本缺值 rc=124。新件对应 rc=1 / 2 / 1 / 1(不落盘) / 2 / 2。
  读数：单测 `suites=10 failed=0 tests=396`（上轮 393）；shell
  `shell_suites=7 failed=0 assertions=124`（上轮 115）；`openspec validate
  lex-private-distribution-full --strict` 见本轮验证记录。见
  `notes/30.0-secret-ref-flow-long-order-row-count-empty-source-repos-leading-space-changeme-missing-arg-hang.md`。
- 环境门任务（0.3 GPU/box、2.1 权重与断网实测、3.1 隔离环境一键安装、3.2 真机 N→N+1）
  全部保持未勾，如实报 BLOCKED(needs-environment)，阻塞项与解除条件不变；本轮未动
  权重/实例/推理路径、未 build、未 commit、未合并 main。CI 判据仍结构性 no-run。
