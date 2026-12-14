# Qwen3-Embedding-0.6B 本地化分发机制设计

> 随交付包提供 embedding 模型权重，替换 SiliconFlow 外部 API 依赖。
> 现役口径：1024 维、plain chunk text、沿用 `flk-incremental-embed` 核实模型与格式。

---

## 1. 模型资产 Manifest 字段（集成到 `lex-private-distribution` bundle manifest）

```json
{
  "model_assets": {
    "embedding": {
      "qwen3_embedding_0_6b": {
        "source": "huggingface",
        "repo_id": "Qwen/Qwen3-Embedding-0.6B",
        "revision": "v1.0.0",
        "sha256": "TBD_AT_BUILD_TIME",
        "size_bytes": 1234567890,
        "format": "safetensors",
        "dimensions": 1024,
        "chunk_format": "plain_text",
        "license": "Apache-2.0",
        "model_card_url": "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B",
        "verification": {
          "method": "sha256",
          "expected": "TBD_AT_BUILD_TIME"
        },
        "offline_mirror": {
          "primary": "https://hf-mirror.finddatatech.cloud/Qwen/Qwen3-Embedding-0.6B",
          "fallback": ["https://huggingface.co/Qwen/Qwen3-Embedding-0.6B"]
        }
      }
    }
  }
}
```

---

## 2. pyproject.toml 可选依赖（`fd-legal-search-mcp` / 交付包构建器）

```toml
[project.optional-dependencies]
embedding-local = [
    "sentence-transformers>=3.0.0",
    "torch>=2.3.0",
    "accelerate>=0.30.0",
    "huggingface-hub>=0.23.0",
    "safetensors>=0.4.0",
]

# 现有依赖保持不变
# embedding-remote = ["httpx>=0.27.0"]  # SiliconFlow HTTP 客户端
```

---

## 3. 权重下载/校验脚本

**文件**: `scripts/download_embedding_weights.py`

```python
#!/usr/bin/env python3
"""
下载并校验 Qwen3-Embedding-0.6B 权重，用于离线交付包构建。
支持断点续传、多镜像源回退、sha256 校验。
"""
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Optional

from huggingface_hub import snapshot_download, HfFolder
from huggingface_hub.utils import HfHubHTTPError


MANIFEST = {
    "repo_id": "Qwen/Qwen3-Embedding-0.6B",
    "revision": "v1.0.0",
    "expected_sha256": None,  # 构建时填入
    "target_dir": "models/qwen3-embedding-0.6b",
    "mirrors": [
        "https://hf-mirror.finddatatech.cloud",
        "https://huggingface.co",
    ],
    "required_files": [
        "model.safetensors",
        "config.json",
        "tokenizer.json",
        "tokenizer_config.json",
        "special_tokens_map.json",
    ],
}


def compute_dir_sha256(path: Path) -> str:
    """计算目录下所有文件的合并 sha256（按文件名排序确保确定性）"""
    hasher = hashlib.sha256()
    for f in sorted(path.rglob("*")):
        if f.is_file():
            hasher.update(f.read_bytes())
    return hasher.hexdigest()


def download_with_mirrors(
    repo_id: str,
    revision: str,
    target_dir: Path,
    mirrors: list[str],
    token: Optional[str] = None,
) -> bool:
    """尝试多镜像源下载，成功返回 True"""
    for mirror in mirrors:
        print(f"[download] Trying mirror: {mirror}")
        try:
            snapshot_download(
                repo_id=repo_id,
                revision=revision,
                local_dir=target_dir,
                local_dir_use_symlinks=False,
                endpoint=mirror,
                token=token,
                resume_download=True,
            )
            print(f"[download] Success from {mirror}")
            return True
        except HfHubHTTPError as e:
            print(f"[download] Mirror {mirror} failed: {e}")
            continue
    return False


def verify_files(target_dir: Path, required_files: list[str]) -> tuple[bool, list[str]]:
    """校验必需文件是否存在"""
    missing = []
    for f in required_files:
        if not (target_dir / f).exists():
            missing.append(f)
    return len(missing) == 0, missing


def verify_sha256(target_dir: Path, expected: str) -> bool:
    """校验目录合并 sha256"""
    actual = compute_dir_sha256(target_dir)
    print(f"[verify] Expected: {expected}")
    print(f"[verify] Actual:   {actual}")
    return actual == expected


def main():
    import argparse

    parser = argparse.ArgumentParser(description="Download Qwen3-Embedding-0.6B weights")
    parser.add_argument("--target-dir", default=MANIFEST["target_dir"], help="Target directory")
    parser.add_argument("--expected-sha256", help="Expected merged sha256")
    parser.add_argument("--hf-token", help="Hugging Face token (optional)")
    parser.add_argument("--manifest-out", help="Write manifest with actual sha256 to file")
    args = parser.parse_args()

    target_dir = Path(args.target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    # 下载
    if not download_with_mirrors(
        MANIFEST["repo_id"],
        MANIFEST["revision"],
        target_dir,
        MANIFEST["mirrors"],
        args.hf_token,
    ):
        print("[ERROR] All mirrors failed", file=sys.stderr)
        sys.exit(1)

    # 文件存在性校验
    ok, missing = verify_files(target_dir, MANIFEST["required_files"])
    if not ok:
        print(f"[ERROR] Missing files: {missing}", file=sys.stderr)
        sys.exit(1)

    # sha256 校验
    expected = args.expected_sha256 or MANIFEST["expected_sha256"]
    if expected:
        if not verify_sha256(target_dir, expected):
            print("[ERROR] sha256 mismatch", file=sys.stderr)
            sys.exit(1)
    else:
        actual = compute_dir_sha256(target_dir)
        print(f"[INFO] Computed sha256 (record in manifest): {actual}")

    # 输出 manifest
    if args.manifest_out:
        manifest = {
            **MANIFEST,
            "actual_sha256": compute_dir_sha256(target_dir),
            "downloaded_at": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        }
        Path(args.manifest_out).write_text(json.dumps(manifest, indent=2))
        print(f"[INFO] Manifest written to {args.manifest_out}")

    print("[SUCCESS] Embedding weights ready")


if __name__ == "__main__":
    main()
```

---

## 4. 本地 Embedding 适配器骨架（替换 SiliconFlow HTTP 调用）

**文件**: `fd_legal_search_mcp/embedding/local_adapter.py`

```python
"""
本地 Qwen3-Embedding-0.6B 适配器，替换 SiliconFlow HTTP API。
接口与现有 remote adapter 保持一致，便于切换/回退。
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import List, Optional

import torch
from sentence_transformers import SentenceTransformer


class LocalEmbeddingAdapter:
    """
    本地 embedding 适配器。
    - 加载模型权重（支持离线目录）
    - 提供 encode 接口：输入 plain text list，返回 1024 维向量 list
    - 支持 batch 处理、GPU/CPU 自动回退
    """

    def __init__(
        self,
        model_dir: str | Path,
        device: Optional[str] = None,
        batch_size: int = 32,
        max_length: int = 512,
    ):
        self.model_dir = Path(model_dir)
        self.batch_size = batch_size
        self.max_length = max_length

        # 设备选择：显式指定 > CUDA > CPU
        if device:
            self.device = device
        elif torch.cuda.is_available():
            self.device = "cuda"
        else:
            self.device = "cpu"

        # 加载模型
        self.model = SentenceTransformer(
            str(self.model_dir),
            device=self.device,
            trust_remote_code=True,
        )
        self.model.max_seq_length = max_length

        # 验证维度
        test_emb = self.model.encode(["test"], normalize_embeddings=True)
        assert test_emb.shape[1] == 1024, f"Expected 1024 dim, got {test_emb.shape[1]}"

    def encode(self, texts: List[str], normalize: bool = True) -> List[List[float]]:
        """
        编码文本列表为向量。
        返回: List[List[float]]，每个内层长度 1024
        """
        if not texts:
            return []

        embeddings = self.model.encode(
            texts,
            batch_size=self.batch_size,
            normalize_embeddings=normalize,
            show_progress_bar=False,
            convert_to_numpy=True,
        )
        return embeddings.tolist()

    def encode_single(self, text: str, normalize: bool = True) -> List[float]:
        """单文本编码便捷方法"""
        return self.encode([text], normalize=normalize)[0]


class EmbeddingAdapterFactory:
    """工厂：根据环境变量决定使用本地或远程 adapter"""

    @staticmethod
    def create() -> "EmbeddingAdapter":
        """
        返回统一接口的 adapter。
        环境变量控制：
        - FD_EMBEDDING_MODE=local|remote (default: remote for backward compat)
        - FD_EMBEDDING_LOCAL_DIR=模型权重目录 (local 模式必需)
        - FD_EMBEDDING_DEVICE=cpu|cuda|auto (default: auto)
        """
        mode = os.getenv("FD_EMBEDDING_MODE", "remote")

        if mode == "local":
            model_dir = os.getenv("FD_EMBEDDING_LOCAL_DIR")
            if not model_dir:
                raise RuntimeError("FD_EMBEDDING_MODE=local requires FD_EMBEDDING_LOCAL_DIR")
            device = os.getenv("FD_EMBEDDING_DEVICE", "auto")
            return LocalEmbeddingAdapter(model_dir, device=None if device == "auto" else device)
        else:
            # 现有 SiliconFlow 远程 adapter
            from .remote_adapter import RemoteEmbeddingAdapter
            return RemoteEmbeddingAdapter()


# 统一接口协议（供类型检查用）
class EmbeddingAdapter:
    def encode(self, texts: List[str], normalize: bool = True) -> List[List[float]]: ...
    def encode_single(self, text: str, normalize: bool = True) -> List[float]: ...
```

---

## 5. 向量一致性校验脚本

**文件**: `scripts/verify_embedding_consistency.py`

```python
#!/usr/bin/env python3
"""
抽样历史 chunk 用本地权重重嵌入，与库内既有向量对比一致性。
用于 task 2.1 验收：记录一致性指标，建立切换/回退基线。
"""
import os
import json
import argparse
from pathlib import Path
from typing import List, Tuple

import numpy as np
import psycopg2
from psycopg2.extras import RealDictCursor

# 复用上述 LocalEmbeddingAdapter
sys.path.insert(0, str(Path(__file__).parent.parent))
from fd_legal_search_mcp.embedding.local_adapter import LocalEmbeddingAdapter


def fetch_sample_chunks(
    dsn: str,
    table: str,
    chunk_column: str,
    id_column: str,
    embedding_column: str,
    sample_size: int = 100,
    seed: int = 42,
) -> List[dict]:
    """从数据库抽样 chunk 及其既有向量"""
    sql = f"""
        SELECT {id_column}, {chunk_column}, {embedding_column}
        FROM {table}
        WHERE {embedding_column} IS NOT NULL
        ORDER BY RANDOM()
        LIMIT %s
    """
    with psycopg2.connect(dsn, cursor_factory=RealDictCursor) as conn:
        with conn.cursor() as cur:
            cur.execute(sql, (sample_size,))
            return cur.fetchall()


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b)))


def main():
    parser = argparse.ArgumentParser(description="Verify local embedding consistency with existing vectors")
    parser.add_argument("--dsn", required=True, help="PostgreSQL DSN (FD_OPEN_DATA_MCP_DATABASE_URL)")
    parser.add_argument("--table", default="law_chunks", help="Chunk table name")
    parser.add_argument("--chunk-column", default="content", help="Text column")
    parser.add_argument("--id-column", default="chunk_id", help="ID column")
    parser.add_argument("--embedding-column", default="embedding", help="Vector column")
    parser.add_argument("--model-dir", required=True, help="Local model directory")
    parser.add_argument("--sample-size", type=int, default=100, help="Sample size")
    parser.add_argument("--threshold", type=float, default=0.99, help="Cosine similarity threshold for PASS")
    parser.add_argument("--report-out", help="Write JSON report to file")
    args = parser.parse_args()

    # 加载本地 adapter
    adapter = LocalEmbeddingAdapter(args.model_dir)

    # 抽样
    print(f"[INFO] Fetching {args.sample_size} samples from {args.table}...")
    samples = fetch_sample_chunks(
        args.dsn, args.table, args.chunk_column, args.id_column, args.embedding_column, args.sample_size
    )
    print(f"[INFO] Got {len(samples)} samples")

    if not samples:
        print("[WARN] No samples found")
        return

    # 重嵌入
    texts = [s[args.chunk_column] for s in samples]
    print("[INFO] Re-embedding with local model...")
    new_embeddings = adapter.encode(texts, normalize=True)

    # 对比
    results = []
    passed = 0
    for i, (sample, new_emb) in enumerate(zip(samples, new_embeddings)):
        old_emb = np.array(sample[args.embedding_column], dtype=np.float32)
        new_emb_arr = np.array(new_emb, dtype=np.float32)

        # 维度检查
        if old_emb.shape != new_emb_arr.shape:
            sim = -1.0
            dim_match = False
        else:
            sim = cosine_similarity(old_emb, new_emb_arr)
            dim_match = True

        is_pass = dim_match and sim >= args.threshold
        if is_pass:
            passed += 1

        results.append({
            "chunk_id": sample[args.id_column],
            "cosine_similarity": sim,
            "dimension_match": dim_match,
            "old_dim": int(old_emb.shape[0]),
            "new_dim": int(new_emb_arr.shape[0]),
            "pass": is_pass,
        })

    # 汇总
    total = len(results)
    pass_rate = passed / total if total > 0 else 0.0
    similarities = [r["cosine_similarity"] for r in results if r["dimension_match"]]
    avg_sim = float(np.mean(similarities)) if similarities else 0.0
    min_sim = float(np.min(similarities)) if similarities else 0.0
    max_sim = float(np.max(similarities)) if similarities else 0.0

    summary = {
        "total_samples": total,
        "passed": passed,
        "pass_rate": pass_rate,
        "avg_cosine_similarity": avg_sim,
        "min_cosine_similarity": min_sim,
        "max_cosine_similarity": max_sim,
        "threshold": args.threshold,
        "model_dir": args.model_dir,
        "table": args.table,
    }

    print(f"\n[SUMMARY]")
    print(f"  Total:      {total}")
    print(f"  Passed:     {passed} ({pass_rate:.2%})")
    print(f"  Avg Sim:    {avg_sim:.6f}")
    print(f"  Min Sim:    {min_sim:.6f}")
    print(f"  Max Sim:    {max_sim:.6f}")
    print(f"  Threshold:  {args.threshold}")

    if args.report_out:
        report = {"summary": summary, "details": results}
        Path(args.report_out).write_text(json.dumps(report, indent=2))
        print(f"[INFO] Report written to {args.report_out}")

    # 退出码：全通过返回 0，否则 1
    sys.exit(0 if passed == total else 1)


if __name__ == "__main__":
    import sys
    main()
```

---

## 6. 切换/回退操作清单

| 步骤 | 动作 | 验证 |
|---|---|---|
| 1 | 设置 `FD_EMBEDDING_MODE=local` `FD_EMBEDDING_LOCAL_DIR=/path/to/weights` | 服务启动无报错 |
| 2 | 调用语义检索工具，确认返回结果 | 结果非空、结构正确 |
| 3 | 跑 `verify_embedding_consistency.py`，确认 pass_rate ≥ 99% | 报告 PASS |
| 4 | 如需回退：设置 `FD_EMBEDDING_MODE=remote` 重启服务 | 服务恢复远程调用 |
| 5 | 记录切换时间、版本、一致性报告到运维日志 | 可追溯 |

---

## 7. 集成点提示

- `fd-legal-search-mcp` 入口：`tools/semantic_search.py` → 注入 `EmbeddingAdapterFactory.create()`
- 交付包构建器：构建时运行 `download_embedding_weights.py --manifest-out bundle/embedding-manifest.json`
- docker-compose：`embedding-local` extra 依赖打入镜像，权重随 bundle 提供或运行时下载
