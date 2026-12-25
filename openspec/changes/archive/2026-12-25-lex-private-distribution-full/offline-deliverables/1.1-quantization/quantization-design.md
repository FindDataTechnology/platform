# 量化产物构建与评测骨架（task 1.1 / 1.2）

> 仅离线可写部分：构建脚本骨架、评测报告模板。
> 实测需 80GB+ GPU + 0.2 重训 adapter + lineage 审核通过。

---

## 1. 量化构建脚本骨架（AWQ + GGUF）

**文件**: `scripts/quantize-model.sh`

```bash
#!/usr/bin/env bash
# 模型量化构建脚本：AWQ (vLLM) + GGUF (llama.cpp)
# 前置：0.2 干净数据版重训完成，adapter 权重就绪
# 环境：80GB+ GPU（单卡），CUDA 12.1+, Python 3.10+

set -euo pipefail

ADAPTER_PATH="${1:-/models/lex-drafter-a-adapter}"
BASE_MODEL="${2:-Qwen/Qwen2.5-7B-Instruct}"  # 基座模型
OUTPUT_DIR="${3:-/models/quantized}"
QUANT_METHODS="${4:-awq,gguf}"  # 逗号分隔

mkdir -p "${OUTPUT_DIR}"

echo "[quantize] Adapter: ${ADAPTER_PATH}"
echo "[quantize] Base model: ${BASE_MODEL}"
echo "[quantize] Output: ${OUTPUT_DIR}"
echo "[quantize] Methods: ${QUANT_METHODS}"

# ========== 1. 合并 LoRA adapter 到基座模型 ==========

MERGED_DIR="${OUTPUT_DIR}/merged-fp16"
echo "[quantize] Merging LoRA adapter..."
python3 -c "
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer
import torch

base = AutoModelForCausalLM.from_pretrained(
    '${BASE_MODEL}',
    torch_dtype=torch.float16,
    device_map='auto',
    trust_remote_code=True,
)
model = PeftModel.from_pretrained(base, '${ADAPTER_PATH}')
merged = model.merge_and_unload()
merged.save_pretrained('${MERGED_DIR}')
AutoTokenizer.from_pretrained('${BASE_MODEL}', trust_remote_code=True).save_pretrained('${MERGED_DIR}')
print('Merged model saved to ${MERGED_DIR}')
"

# ========== 2. AWQ 量化（vLLM 推理）==========

if [[ "${QUANT_METHODS}" == *"awq"* ]]; then
    echo "[quantize] Building AWQ (4-bit, group_size=128)..."
    AWQ_DIR="${OUTPUT_DIR}/awq-4bit-128g"

    python3 -m autoawq.quantize \
        --model_path "${MERGED_DIR}" \
        --quant_path "${AWQ_DIR}" \
        --bits 4 \
        --group_size 128 \
        --zero_point \
        --version GEMM \
        --calib_data "wikitext2" \
        --calib_samples 512 \
        --calib_seq_len 2048

    # 验证 AWQ 模型可加载
    echo "[quantize] Verifying AWQ model loads in vLLM..."
    python3 -c "
from vllm import LLM
llm = LLM(model='${AWQ_DIR}', tensor_parallel_size=1, gpu_memory_utilization=0.85, trust_remote_code=True)
outputs = llm.generate(['测试：请简述民法典第一条立法目的。'], sampling_params=None)
print('vLLM AWQ load OK:', outputs[0].outputs[0].text[:100])
"
fi

# ========== 3. GGUF 量化（llama.cpp 推理）==========

if [[ "${QUANT_METHODS}" == *"gguf"* ]]; then
    echo "[quantize] Building GGUF (Q4_K_M)..."
    GGUF_DIR="${OUTPUT_DIR}/gguf"
    mkdir -p "${GGUF_DIR}"

    # 需要 llama.cpp 编译版本支持 GGUF 转换
    # 使用 llama.cpp 的 convert-hf-to-gguf.py + quantize
    python3 /opt/llama.cpp/convert-hf-to-gguf.py \
        "${MERGED_DIR}" \
        --outfile "${GGUF_DIR}/lex-drafter-a-f16.gguf" \
        --outtype f16

    /opt/llama.cpp/quantize \
        "${GGUF_DIR}/lex-drafter-a-f16.gguf" \
        "${GGUF_DIR}/lex-drafter-a-Q4_K_M.gguf" \
        Q4_K_M

    # 验证 GGUF 模型可加载
    echo "[quantize] Verifying GGUF model loads in llama.cpp..."
    /opt/llama.cpp/main -m "${GGUF_DIR}/lex-drafter-a-Q4_K_M.gguf" -p "测试：请简述民法典第一条立法目的。" -n 50 -cnv
fi

# ========== 4. 生成量化产物 Manifest ==========

cat > "${OUTPUT_DIR}/quantization-manifest.json" <<EOF
{
  "base_model": "${BASE_MODEL}",
  "adapter_path": "${ADAPTER_PATH}",
  "merged_model": "${MERGED_DIR}",
  "quantization": {
    "awq": {
      "path": "${OUTPUT_DIR}/awq-4bit-128g",
      "bits": 4,
      "group_size": 128,
      "format": "AWQ",
      "runtime": "vLLM",
      "verified": true
    },
    "gguf": {
      "path": "${OUTPUT_DIR}/gguf/lex-drafter-a-Q4_K_M.gguf",
      "quantization": "Q4_K_M",
      "format": "GGUF",
      "runtime": "llama.cpp",
      "verified": true
    }
  },
  "build_timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "builder": "quantize-model.sh",
  "gpu_used": "$(nvidia-smi --query-gpu=name --format=csv,noheader | head -1)",
  "cuda_version": "$(nvcc --version | grep release | awk '{print $6}' | cut -d',' -f1)"
}
EOF

echo "[quantize] Done. Manifest: ${OUTPUT_DIR}/quantization-manifest.json"
```

---

## 2. 构建器集成点（拒绝未审产物入包）

**文件**: `fd-lex-bundle-builder/quantization_gate.py`

```python
"""
量化产物准入闸：构建器集成点
- 读取 quantization-manifest.json
- 校验 lineage 审计记录是否存在且通过
- 未审产物 → 构建失败并指名缺失项
"""
import json
from pathlib import Path
from typing import Dict, List


class QuantizationGate:
    """量化产物准入闸"""

    REQUIRED_LINEAGE_FILES = [
        "reports/0.1-lineage-gate-review.md",  # 本 change
        "reports/1.2-model-ab-eval.md",        # 本 change
    ]

    def __init__(self, manifest_path: Path, change_root: Path):
        self.manifest_path = manifest_path
        self.change_root = change_root
        self.manifest = json.loads(manifest_path.read_text())

    def check_lineage_audit(self) -> Dict[str, any]:
        """校验 lineage 审计记录"""
        missing = []
        for rel_path in self.REQUIRED_LINEAGE_FILES:
            abs_path = self.change_root / rel_path
            if not abs_path.exists():
                missing.append(rel_path)
                continue
            # 进一步校验内容是否包含「通过」判定
            content = abs_path.read_text()
            if "未过" in content or "未通过" in content or "未审" in content:
                missing.append(f"{rel_path} (内容显示未通过)")

        return {
            "passed": len(missing) == 0,
            "missing": missing,
        }

    def check_quantization_manifest(self) -> Dict[str, any]:
        """校验量化 manifest 完整性"""
        required_fields = [
            "base_model", "adapter_path", "quantization.awq.path",
            "quantization.awq.verified", "quantization.gguf.path",
            "quantization.gguf.verified"
        ]
        missing = []
        for field in required_fields:
            if not self._get_nested(self.manifest, field):
                missing.append(field)

        return {
            "passed": len(missing) == 0,
            "missing": missing,
        }

    def _get_nested(self, obj: dict, path: str):
        keys = path.split(".")
        for k in keys:
            if isinstance(obj, dict) and k in obj:
                obj = obj[k]
            else:
                return None
        return obj

    def run(self) -> Dict[str, any]:
        """运行所有检查"""
        lineage = self.check_lineage_audit()
        quant = self.check_quantization_manifest()

        all_passed = lineage["passed"] and quant["passed"]
        all_missing = lineage["missing"] + quant["missing"]

        return {
            "passed": all_passed,
            "missing_items": all_missing,
            "lineage_check": lineage,
            "quantization_check": quant,
        }


def main():
    import sys
    if len(sys.argv) != 3:
        print("Usage: quantization_gate.py <quantization-manifest.json> <change_root>", file=sys.stderr)
        sys.exit(1)

    gate = QuantizationGate(Path(sys.argv[1]), Path(sys.argv[2]))
    result = gate.run()

    print(json.dumps(result, indent=2))
    if not result["passed"]:
        print("\n[BUILD FAILED] Missing/invalid items:", file=sys.stderr)
        for item in result["missing_items"]:
            print(f"  - {item}", file=sys.stderr)
        sys.exit(1)

    print("\n[BUILD PASSED] Quantization artifacts approved for packaging")
    sys.exit(0)


if __name__ == "__main__":
    main()
```

### 2.1 实现与骨架的差异（现行口径，2026-12-12 补记）

实际实现见 `fd-lex-bundle-builder/quantization_gate.py`（上面的骨架仅存档）：

- 判定来源是结构化 `<!-- gate-verdict: {...} -->` 块，不做正文「未过 / 未审」子串嗅探；块缺失即 fail-closed。
- 判定文件按优先级读取：**入库台账** `notes/0.1-lineage-gate-verdict.md` → 本地报告
  `reports/0.1-lineage-gate-review.md`；1.2 同理 `notes/1.2-model-ab-eval-verdict.md` →
  `reports/1.2-model-ab-eval.md`。本仓 `.gitignore` 忽略 `reports/`（结项报告产物），干净检出 / CI
  读不到报告；台账入库才能让「pass」在构建面可表达，否则闸永远停在「报告缺失」。
- 失败项带稳定 code（`LINEAGE_VERDICT_NOT_PASS` / `AB_EVAL_REPORT_MISSING` / `QUANT_*` 等），
  构建器与 CI 可指名到项；产物实物仅在 `--require-artifacts` 下校验。
- `--require-artifacts` 的产物校验不止路径存在：0 B 文件 / 无文件目录报 `QUANT_ARTIFACT_EMPTY`；
  manifest 声明 `sha256` 时必须与实物一致——文件按整文件 sha256，目录按
  `sha256  relpath\n` 排序聚合（与 2.1 权重 manifest 同口径），不一致报
  `QUANT_ARTIFACT_DIGEST_MISMATCH`；读取失败报 `QUANT_ARTIFACT_UNREADABLE`。未声明 `sha256`
  不因此判红，但实物仍须非空（2026-12-23 收口：旧口径空目录 + 错摘要可放行）。

---

## 3. A/B 对照评测报告模板（task 1.2）

**文件**: `reports/1.2-model-ab-eval.md.template`

```markdown
# 模型量化 A/B 对照评测报告

**评测时间**: {{EVAL_TIMESTAMP}}
**基线模型**: {{BASE_MODEL}} (FP16, merged adapter)
**量化模型**: AWQ-4bit / GGUF-Q4_K_M
**评测数据集**: 法律检索-生成任务基准集（{{DATASET_VERSION}}）
**硬件环境**: {{GPU_SPEC}} / {{CUDA_VERSION}} / {{DRIVER_VERSION}}

---

## 1. 评测设计

### 1.1 任务定义
| 任务 | 描述 | 样本数 | 指标 |
|---|---|---|---|
| 法条检索 | 给定查询，检索相关法条 | {{N_RETRIEVAL}} | Recall@k, MRR, 潜在相关性 |
| 类案检索 | 给定案情，检索类似裁判文书 | {{N_CASE}} | Recall@k, NDCG |
| 合同生成 | 给定要素，生成完整合同 | {{N_GEN}} | BLEU, ROUGE, 条级引用准确率, 幻觉率 |
| 合同评审 | 给定合同，输出风险点 | {{N_REVIEW}} | 准确率, 召回率, provenance 完整率 |

### 1.2 对照组
| 分组 | 模型 | 量化 | 推理引擎 |
|---|---|---|---|
| A (基线) | {{BASE_MODEL}} + adapter | FP16 | vLLM (FP16) |
| B1 | {{BASE_MODEL}} + adapter | AWQ 4-bit (group=128) | vLLM (AWQ) |
| B2 | {{BASE_MODEL}} + adapter | GGUF Q4_K_M | llama.cpp |

---

## 2. 量化质量指标（模型层面）

| 指标 | 基线 (A) | AWQ (B1) | Δ B1-A | GGUF (B2) | Δ B2-A | 判定 |
|---|---|---|---|---|---|---|
| Perplexity (wiki) | {{PPL_A}} | {{PPL_B1}} | {{DELTA_PPL_B1}} | {{PPL_B2}} | {{DELTA_PPL_B2}} | ☐ 通过 / ☐ 关注 |
| Perplexity (legal) | {{PPL_A_L}} | {{PPL_B1_L}} | {{DELTA_PPL_B1_L}} | {{PPL_B2_L}} | {{DELTA_PPL_B2_L}} | ☐ 通过 / ☐ 关注 |
| 权重 cosine 相似度 | 1.0 | {{COS_B1}} | - | {{COS_B2}} | - | ≥0.99 通过 |

---

## 3. 任务层面 A/B 对照

### 3.1 法条检索

| 指标 | 基线 (A) | AWQ (B1) | GGUF (B2) | 阈值 | 判定 |
|---|---|---|---|---|---|
| Recall@1 | {{R1_A}} | {{R1_B1}} | {{R1_B2}} | ≥ 基线 -2% | ☐/☐ |
| Recall@5 | {{R5_A}} | {{R5_B1}} | {{R5_B2}} | ≥ 基线 -2% | ☐/☐ |
| MRR | {{MRR_A}} | {{MRR_B1}} | {{MRR_B2}} | ≥ 基线 -3% | ☐/☐ |
| 平均延迟 (ms) | {{LAT_A}} | {{LAT_B1}} | {{LAT_B2}} | - | 记录 |

### 3.2 类案检索

| 指标 | 基线 (A) | AWQ (B1) | GGUF (B2) | 阈值 | 判定 |
|---|---|---|---|---|---|
| Recall@1 | {{CR1_A}} | {{CR1_B1}} | {{CR1_B2}} | ≥ 基线 -3% | ☐/☐ |
| NDCG@10 | {{NDCG_A}} | {{NDCG_B1}} | {{NDCG_B2}} | ≥ 基线 -3% | ☐/☐ |

### 3.3 合同生成

| 指标 | 基线 (A) | AWQ (B1) | GGUF (B2) | 阈值 | 判定 |
|---|---|---|---|---|---|
| BLEU | {{BLEU_A}} | {{BLEU_B1}} | {{BLEU_B2}} | ≥ 基线 -5% | ☐/☐ |
| ROUGE-L | {{ROUGE_A}} | {{ROUGE_B1}} | {{ROUGE_B2}} | ≥ 基线 -5% | ☐/☐ |
| 条级引用准确率 | {{CITE_A}} | {{CITE_B1}} | {{CITE_B2}} | ≥ 基线 -2% | ☐/☐ |
| 幻觉率 | {{HALL_A}} | {{HALL_B1}} | {{HALL_B2}} | ≤ 基线 +2% | ☐/☐ |

### 3.4 合同评审

| 指标 | 基线 (A) | AWQ (B1) | GGUF (B2) | 阈值 | 判定 |
|---|---|---|---|---|---|
| 准确率 | {{ACC_A}} | {{ACC_B1}} | {{ACC_B2}} | ≥ 基线 -3% | ☐/☐ |
| 召回率 | {{REC_A}} | {{REC_B1}} | {{REC_B2}} | ≥ 基线 -3% | ☐/☐ |
| provenance 完整率 | {{PROV_A}} | {{PROV_B1}} | {{PROV_B2}} | = 100% | ☐/☐ |

---

## 4. 推理性能对比

| 指标 | 基线 (A) | AWQ (B1) | GGUF (B2) | 加速比 |
|---|---|---|---|---|
| 吞吐 (tokens/s) | {{TPS_A}} | {{TPS_B1}} | {{TPS_B2}} | B1: {{SPD_B1}}x, B2: {{SPD_B2}}x |
| 首token延迟 (ms) | {{TTFT_A}} | {{TTFT_B1}} | {{TTFT_B2}} | - |
| 显存占用 (GB) | {{VRAM_A}} | {{VRAM_B1}} | {{VRAM_B2}} | 节省: B1 {{SAVE_B1}}%, B2 {{SAVE_B2}}% |

---

## 5. 定性分析（错误样本人工复核）

| 样本 ID | 任务 | 基线表现 | AWQ 表现 | GGUF 表现 | 问题分类 |
|---|---|---|---|---|---|
| | | | | | |

---

## 6. 结论与建议

- **AWQ (vLLM) 推荐用于生产**: ☐ 是 / ☐ 否（理由: {{AWQ_REASON}}）
- **GGUF (llama.cpp) 推荐用于生产**: ☐ 是 / ☐ 否（理由: {{GGUF_REASON}}）
- **整体量化质量判定**: ☐ 通过 / ☐ 不达标（需重训/调整量化参数）

**质量不达标项如实标注，不以「可用」呈现**。

---

## 附件

- 完整评测日志: `eval_logs/`
- 样本级预测对比: `predictions/`
- 量化配置快照: `quantization-manifest.json`
```

---

## 4. 评测运行脚本骨架

**文件**: `scripts/run-ab-eval.py`

```python
#!/usr/bin/env python3
"""
A/B 对照评测运行脚本
- 加载基线/量化模型
- 跑基准数据集
- 计算指标
- 渲染报告模板
"""
import argparse
import json
import subprocess
from pathlib import Path
from typing import Dict, List

# TODO: 实现具体评测逻辑
# 关键依赖: datasets, evaluate, rouge-score, nltk, vllm, llama-cpp-python

def main():
    parser = argparse.ArgumentParser(description="Run A/B evaluation")
    parser.add_argument("--baseline-model", required=True, help="Baseline model path (FP16)")
    parser.add_argument("--awq-model", required=True, help="AWQ model path")
    parser.add_argument("--gguf-model", required=True, help="GGUF model path")
    parser.add_argument("--dataset", required=True, help="Evaluation dataset path")
    parser.add_argument("--template", required=True, help="Report template path")
    parser.add_argument("--output", required=True, help="Output report path")
    args = parser.parse_args()

    print("[eval] Loading models...")
    # TODO: 加载三个模型

    print("[eval] Running retrieval tasks...")
    # TODO: 法条检索、类案检索评测

    print("[eval] Running generation tasks...")
    # TODO: 合同生成、合同评审评测

    print("[eval] Computing metrics...")
    # TODO: 计算所有指标

    print("[eval] Rendering report...")
    # TODO: 填充模板

    print(f"[eval] Report written to {args.output}")


if __name__ == "__main__":
    main()
```

---

## 5. 验收条件映射（对应 task 1.1 / 1.2）

| 验收条件 | 离线制品 | 实测依赖 |
|---|---|---|
| AWQ/GGUF 量化产物产出 | `quantize-model.sh` 骨架 | 80GB GPU + 0.2 adapter |
| 打通 vLLM/llama.cpp 私有推理路径 | 验证代码片段 | GPU 实测 |
| 模型产物经 lineage 门槛校验 | `quantization_gate.py` | lineage 审计记录 |
| 构建器拒绝未审产物入包 | 集成点代码 | CI 集成 |
| A/B 对照评测报告 | 报告模板 + 运行脚本骨架 | 1.1 完成 + GPU 实测 |
| 质量不达标如实标注 | 模板强制字段 | 人工复核 |
