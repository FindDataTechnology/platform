#!/usr/bin/env python3
"""抽样历史 chunk，用本地权重重嵌入，与库内既有 1024 维向量比对 cosine 一致性。

task 2.1 验收脚本。真实存储为 Qdrant collection ``law_chunks_v2``（非 PG）：
既有向量 1024 维 Cosine，正文在 payload ``chunk_text``（plain chunk text）。

依赖：httpx（现役依赖）、numpy；本地编码走 ``fd_legal_search_mcp.embedding.LocalEmbedder``
（需可选依赖 ``embedding-local`` + 权重目录）。

用法：
    # 只读探针：只从库内抽样、回读既有向量维度与正文长度，不加载本地模型、不算 cosine。
    python verify_consistency_qdrant.py --fetch-only --sample-size 10

    # 正式一致性比对（权重 + CPU 运行时齐备后执行）：
    python verify_consistency_qdrant.py --sample-size 10 --threshold 0.99 \
        --report-out consistency-report.json

环境变量：
    FDLEX_QDRANT_URL / FDLEX_QDRANT_API_KEY / FDLEX_QDRANT_COLLECTION
    FDLEX_EMBED_LOCAL_DIR / FDLEX_EMBED_DIM

注意：2026-12-08 本机验收时权重与 torch/ST 运行时缺失，正式比对未执行；
本脚本不内置任何真实向量数值，阈值/均值须由真实运行产出后写入报告。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

import httpx
import numpy as np

# 允许从仓根直接运行：向上查找包含 fd_legal_search_mcp 包的目录加入 sys.path。
# 若包已安装（交付镜像内）可省略；本地运行用 PYTHONPATH=<repo root> 亦可。
for _parent in Path(__file__).resolve().parents:
    if (_parent / "fd_legal_search_mcp").is_dir():
        sys.path.insert(0, str(_parent))
        break


def _qclient() -> httpx.Client:
    url = os.environ.get("FDLEX_QDRANT_URL", "").rstrip("/")
    if not url:
        raise SystemExit("缺少 FDLEX_QDRANT_URL")
    headers = {"Api-Key": os.environ["FDLEX_QDRANT_API_KEY"]} if os.environ.get("FDLEX_QDRANT_API_KEY") else {}
    return httpx.Client(base_url=url, headers=headers, timeout=30)


def _scroll_sample(client: httpx.Client, collection: str, sample_size: int) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    offset: Any = None
    while len(points) < sample_size:
        body: dict[str, Any] = {
            "limit": min(64, sample_size - len(points)),
            "with_payload": ["law_id", "chunk_no", "chunk_text"],
            "with_vectors": True,
        }
        if offset is not None:
            body["offset"] = offset
        resp = client.post(f"/collections/{collection}/points/scroll", json=body)
        resp.raise_for_status()
        result = resp.json()["result"]
        batch = result["points"]
        if not batch:
            break
        points.extend(batch)
        offset = result.get("next_page_offset")
        if offset is None:
            break
    return points[:sample_size]


def _vector_len(vec: Any) -> int:
    if isinstance(vec, list):
        return len(vec)
    # 命名字段向量：{"default": [...]}
    if isinstance(vec, dict):
        only = next(iter(vec.values()))
        return len(only)
    return -1


def _cosine(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    if na == 0 or nb == 0:
        return -1.0
    return float(np.dot(a, b) / (na * nb))


def main() -> None:
    parser = argparse.ArgumentParser(description="Local-vs-Qdrant embedding consistency check")
    parser.add_argument("--sample-size", type=int, default=10)
    parser.add_argument("--threshold", type=float, default=0.99)
    parser.add_argument("--report-out")
    parser.add_argument("--fetch-only", action="store_true",
                        help="只回读库内既有向量，不加载本地模型、不算 cosine")
    args = parser.parse_args()

    collection = os.environ.get("FDLEX_QDRANT_COLLECTION", "law_chunks_v2")
    dim = int(os.environ.get("FDLEX_EMBED_DIM", "1024"))

    client = _qclient()
    sample = _scroll_sample(client, collection, args.sample_size)
    print(f"[fetch] collection={collection} sampled={len(sample)}")

    fetched: list[dict[str, Any]] = []
    for p in sample:
        payload = p.get("payload") or {}
        vec = p.get("vector")
        fetched.append({
            "point_id": p["id"],
            "law_id": payload.get("law_id"),
            "chunk_no": payload.get("chunk_no"),
            "text": payload.get("chunk_text") or "",
            "existing_vector_dim": _vector_len(vec),
            "existing_vector": vec if not args.fetch_only else None,
        })

    if args.fetch_only:
        for row in fetched:
            print(f"  id={row['point_id']} law_id={row['law_id']} chunk_no={row['chunk_no']} "
                  f"existing_dim={row['existing_vector_dim']} text_len={len(row['text'])}")
        dims = {r["existing_vector_dim"] for r in fetched}
        print(f"[fetch-only] distinct existing dims={sorted(dims)} (期望 {dim})；未加载本地模型。")
        return

    # 正式比对：依赖本地权重与 CPU 运行时。
    from fd_legal_search_mcp.embedding import LocalEmbedder

    embedder = LocalEmbedder(
        model_dir=os.environ.get("FDLEX_EMBED_LOCAL_DIR"),
        dim=dim,
        device=os.environ.get("FDLEX_EMBED_LOCAL_DEVICE", "cpu"),
    )

    results: list[dict[str, Any]] = []
    for row in fetched:
        old = np.asarray(row["existing_vector"], dtype=np.float32)
        new = np.asarray(embedder.embed([row["text"]])[0], dtype=np.float32)
        dim_match = old.shape == new.shape
        sim = _cosine(old, new) if dim_match else -1.0
        results.append({
            "point_id": row["point_id"],
            "law_id": row["law_id"],
            "chunk_no": row["chunk_no"],
            "existing_dim": int(old.shape[0]),
            "local_dim": int(new.shape[0]),
            "cosine_similarity": sim,
            "dimension_match": dim_match,
            "pass": dim_match and sim >= args.threshold,
        })

    sims = [r["cosine_similarity"] for r in results if r["dimension_match"]]
    summary = {
        "total_samples": len(results),
        "passed": sum(r["pass"] for r in results),
        "avg_cosine": float(np.mean(sims)) if sims else None,
        "min_cosine": float(np.min(sims)) if sims else None,
        "max_cosine": float(np.max(sims)) if sims else None,
        "threshold": args.threshold,
        "collection": collection,
        "model_dir": os.environ.get("FDLEX_EMBED_LOCAL_DIR"),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))

    if args.report_out:
        Path(args.report_out).write_text(
            json.dumps({"summary": summary, "details": results}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    sys.exit(0 if summary["passed"] == summary["total_samples"] else 1)


if __name__ == "__main__":
    main()
