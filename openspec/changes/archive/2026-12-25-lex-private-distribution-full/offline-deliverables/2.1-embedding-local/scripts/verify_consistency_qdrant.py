#!/usr/bin/env python3
"""抽样历史 chunk，用本地权重重嵌入，与库内既有 1024 维向量比对 cosine 一致性。

task 2.1 验收脚本。真实存储为 Qdrant collection ``law_chunks_v2``（非 PG）：
既有向量 1024 维 Cosine，正文在 payload ``chunk_text``（plain chunk text）。

依赖：httpx（现役依赖）；本地编码走 ``fd_legal_search_mcp.embedding.LocalEmbeddingAdapter``
（需可选依赖 ``embedding-local`` + 权重目录）。**无 numpy 依赖**：cosine 与维度校验走
stdlib math，验机不必装 numpy。

用法：
    # 只读探针：只从库内抽样、回读既有向量维度与正文长度，不加载本地模型、不算 cosine。
    python verify_consistency_qdrant.py --fetch-only --sample-size 10

    # 正式一致性比对（权重 + CPU 运行时齐备后执行）：
    python verify_consistency_qdrant.py --sample-size 10 --threshold 0.99 \
        --report-out consistency-report.json

退出码：
    0 = 通过（fetch-only：抽样齐、维度与正文全对；正式比对：全部 cosine ≥ 阈值）
    1 = 判定不通过（抽样为空、维度/正文不符、cosine 不足）
    2 = 输入/BLOCKED（缺 QDRANT_URL、Qdrant 不可达、报告写不出、参数非法）

环境变量：
    FDLEX_QDRANT_URL / FDLEX_QDRANT_API_KEY / FDLEX_QDRANT_COLLECTION
    FDLEX_EMBED_LOCAL_DIR / FDLEX_EMBED_DIM

注意：2026-12-08 本机验收时权重与 torch/ST 运行时缺失，正式比对未执行；
本脚本不内置任何真实向量数值，阈值/均值须由真实运行产出后写入报告。
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple


class BlockedError(RuntimeError):
    """环境/输入不可用（exit 2），不是「一致性不通过」。"""


# ---------------------------------------------------------------------------
# 纯函数面（无网络、无第三方依赖，单测直接 import）
# ---------------------------------------------------------------------------


def vector_len(vec: Any) -> int:
    """向量维度；形状不认识返回 -1（调用方按「读不懂」处理，绝不当成通过）。

    命名字段向量 ``{"default": [...]}`` 是合法形状；空 dict 或多字段（无法判断
    该与哪一个比对）返回 -1。旧口径 ``next(iter({}.values()))`` 对空 dict 抛
    StopIteration 栈，对多字段静默取任意一个——两者都不该发生。
    """
    if isinstance(vec, list):
        return len(vec)
    if isinstance(vec, dict):
        if len(vec) != 1:
            return -1
        only = next(iter(vec.values()))
        return len(only) if isinstance(only, list) else -1
    return -1


def cosine(a: Sequence[float], b: Sequence[float]) -> Optional[float]:
    """余弦相似度；维度不符 / 零向量 / 非有限值返回 None（不返回 -1/NaN 冒充数值）。

    先按最大绝对值缩放再求平方和：1e200 级分量直接平方会溢出成 inf，inf/inf 得
    NaN，看起来「有数值」实则无法判定。
    """
    if len(a) != len(b) or not a:
        return None
    try:
        fa = [float(x) for x in a]
        fb = [float(y) for y in b]
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(v) for v in fa) or not all(math.isfinite(v) for v in fb):
        return None
    scale = max(max(abs(v) for v in fa), max(abs(v) for v in fb))
    if scale <= 0.0:
        return None
    dot = norm_a = norm_b = 0.0
    for x, y in zip(fa, fb):
        sx, sy = x / scale, y / scale
        dot += sx * sy
        norm_a += sx * sx
        norm_b += sy * sy
    if norm_a <= 0.0 or norm_b <= 0.0:
        return None
    return dot / (math.sqrt(norm_a) * math.sqrt(norm_b))


def assess_fetch(
    fetched: List[Dict[str, Any]], expected_dim: int, requested: Optional[int] = None
) -> List[str]:
    """--fetch-only 的判定：空抽样/抽样不足/维度不符/正文为空逐项指名，返回问题清单。

    旧口径无论结果如何都 exit 0 并打印「期望 1024」——抽样 0 条、维度 768、
    正文空串都盖绿，验机拿不到「库侧口径是不是 1024 维 plain chunk text」的答案。
    `requested`（命令行 `--sample-size`）给了就必须抽满：只抽到 1 条也判绿，
    等于把「库侧只有 1 条可读点/抽样被截断」当成「口径一致」。
    """
    problems: List[str] = []
    if not fetched:
        problems.append(f"抽样为空：0 条（连一条既有向量都没读到，不能判口径一致）")
        return problems
    if requested is not None and len(fetched) < requested:
        problems.append(
            f"抽样不足：只抽到 {len(fetched)} 条，请求 {requested} 条"
            "（不足即无证据，不能判口径一致）"
        )
    for row in fetched:
        point = row.get("point_id")
        dim = row.get("existing_vector_dim")
        if dim != expected_dim:
            problems.append(f"point_id={point} 既有向量维度 {dim} != 期望 {expected_dim}")
    empty_text = [str(r.get("point_id")) for r in fetched if not str(r.get("text") or "").strip()]
    if empty_text:
        problems.append(
            "payload.chunk_text 为空: point_id=" + ",".join(empty_text)
            + "（plain chunk text 口径无法重嵌入）"
        )
    return problems


def summarize(results: List[Dict[str, Any]], threshold: float) -> Dict[str, Any]:
    """正式比对的汇总。空结果 is not pass：total=0 时 ok=False。"""
    sims = [r["cosine_similarity"] for r in results
            if r.get("dimension_match") and r.get("cosine_similarity") is not None]
    total = len(results)
    passed = sum(1 for r in results if r.get("pass"))
    return {
        "total_samples": total,
        "passed": passed,
        "failed": total - passed,
        "avg_cosine": (sum(sims) / len(sims)) if sims else None,
        "min_cosine": min(sims) if sims else None,
        "max_cosine": max(sims) if sims else None,
        "threshold": threshold,
        "ok": bool(total) and passed == total,
    }


# ---------------------------------------------------------------------------
# IO 面
# ---------------------------------------------------------------------------


def qclient():
    # 先查配置再查依赖：缺 URL 是配置问题，报「缺 httpx」会把人引去装包。
    url = os.environ.get("FDLEX_QDRANT_URL", "").rstrip("/")
    if not url:
        raise BlockedError("缺少 FDLEX_QDRANT_URL")
    try:
        import httpx  # 惰性：--help / 单测不需要
    except ImportError as exc:  # pragma: no cover - 验机才走到
        raise BlockedError("缺 httpx（现役依赖），无法连 Qdrant") from exc
    headers = {"Api-Key": os.environ["FDLEX_QDRANT_API_KEY"]} if os.environ.get("FDLEX_QDRANT_API_KEY") else {}
    return httpx.Client(base_url=url, headers=headers, timeout=30)


def scroll_sample(client: Any, collection: str, sample_size: int) -> List[Dict[str, Any]]:
    """按 sample_size 抽样；client 只需实现 post(url, json=...)（单测用假 client）。"""
    points: List[Dict[str, Any]] = []
    offset: Any = None
    while len(points) < sample_size:
        body: Dict[str, Any] = {
            "limit": min(64, sample_size - len(points)),
            "with_payload": ["law_id", "chunk_no", "chunk_text"],
            "with_vectors": True,
        }
        if offset is not None:
            body["offset"] = offset
        resp = client.post(f"/collections/{collection}/points/scroll", json=body)
        resp.raise_for_status()
        result = resp.json()["result"]
        batch = result.get("points") or []
        if not batch:
            break
        points.extend(batch)
        offset = result.get("next_page_offset")
        if offset is None:
            break
    return points[:sample_size]


def _rows(points: List[Dict[str, Any]], keep_vectors: bool) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for p in points:
        payload = p.get("payload") or {}
        vec = p.get("vector")
        rows.append({
            "point_id": p.get("id"),
            "law_id": payload.get("law_id"),
            "chunk_no": payload.get("chunk_no"),
            "text": payload.get("chunk_text") or "",
            "existing_vector_dim": vector_len(vec),
            "existing_vector": vec if keep_vectors else None,
        })
    return rows


def _write_report(path: str, payload: Dict[str, Any]) -> None:
    try:
        Path(path).write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    except (OSError, TypeError, ValueError) as exc:
        raise BlockedError(f"报告写入失败 {path}: {type(exc).__name__}: {exc}") from exc


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Local-vs-Qdrant embedding consistency check")
    parser.add_argument("--sample-size", type=int, default=10)
    parser.add_argument("--threshold", type=float, default=0.99)
    parser.add_argument("--report-out")
    parser.add_argument("--fetch-only", action="store_true",
                        help="只回读库内既有向量，不加载本地模型、不算 cosine")
    args = parser.parse_args(argv)

    if args.sample_size < 1:
        print(f"[consistency][FAIL] --sample-size 必须 ≥ 1（收到 {args.sample_size}）", file=sys.stderr)
        return 2
    if not math.isfinite(args.threshold) or not 0.0 < args.threshold <= 1.0:
        print(f"[consistency][FAIL] --threshold 须在 (0, 1]（收到 {args.threshold}）", file=sys.stderr)
        return 2

    collection = os.environ.get("FDLEX_QDRANT_COLLECTION", "law_chunks_v2")
    try:
        dim = int(os.environ.get("FDLEX_EMBED_DIM", "1024"))
    except ValueError:
        print("[consistency][FAIL] FDLEX_EMBED_DIM 不是整数", file=sys.stderr)
        return 2

    try:
        client = qclient()
        sample = scroll_sample(client, collection, args.sample_size)
    except BlockedError as exc:
        print(f"[consistency][BLOCKED] {exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # 网络/HTTP/JSON 错误：BLOCKED，不是「不一致」
        print(f"[consistency][BLOCKED] Qdrant 抽样失败: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2

    fetched = _rows(sample, keep_vectors=not args.fetch_only)
    print(f"[fetch] collection={collection} sampled={len(fetched)}")

    if args.fetch_only:
        for row in fetched:
            print(f"  id={row['point_id']} law_id={row['law_id']} chunk_no={row['chunk_no']} "
                  f"existing_dim={row['existing_vector_dim']} text_len={len(row['text'])}")
        dims = sorted({r["existing_vector_dim"] for r in fetched})
        print(f"[fetch-only] distinct existing dims={dims} (期望 {dim})；未加载本地模型。")
        problems = assess_fetch(fetched, dim, requested=args.sample_size)
        for problem in problems:
            print(f"[fetch-only][FAIL] {problem}", file=sys.stderr)
        if args.report_out:
            # 旧口径 --fetch-only 接受 --report-out 却从不落盘：调用者以为拿到了证据，
            # 实际目录是空的，事后无从复核抽了哪几条、维度与正文长度各是多少。
            summary = {
                "total_samples": len(fetched),
                "requested": args.sample_size,
                "expected_dim": dim,
                "distinct_dims": dims,
                "problems": problems,
                "ok": not problems,
            }
            try:
                _write_report(
                    args.report_out,
                    {
                        "mode": "fetch-only",
                        "collection": collection,
                        "summary": summary,
                        "details": fetched,
                    },
                )
            except BlockedError as exc:
                print(f"[consistency][BLOCKED] {exc}", file=sys.stderr)
                return 2
        return 1 if problems else 0

    # 正式比对同样先过「样本形状」这一关：抽样不足 / 既有向量维度不符 / 正文为空
    # 都是「没有可判定的证据」。旧口径只在 --fetch-only 调 assess_fetch，正式通道
    # 1/10 条样本或空 chunk_text 经假编码器匹配后仍判 ok=True exit 0。
    problems = assess_fetch(fetched, dim, requested=args.sample_size)
    if problems:
        for problem in problems:
            print(f"[consistency][FAIL] {problem}", file=sys.stderr)
        if args.report_out:
            try:
                _write_report(
                    args.report_out,
                    {
                        "mode": "compare",
                        "collection": collection,
                        "summary": {
                            "total_samples": len(fetched),
                            "requested": args.sample_size,
                            "expected_dim": dim,
                            "problems": problems,
                            "ok": False,
                        },
                        "details": [
                            {k: v for k, v in row.items() if k != "existing_vector"}
                            for row in fetched
                        ],
                    },
                )
            except BlockedError as exc:
                print(f"[consistency][BLOCKED] {exc}", file=sys.stderr)
                return 2
        return 1

    try:
        adapter_dir = Path(__file__).resolve().parents[1] / "fd_legal_search_mcp"
        if str(adapter_dir) not in sys.path:
            sys.path.insert(0, str(adapter_dir))
        from embedding.local_adapter import LocalEmbeddingAdapter

        embedder = LocalEmbeddingAdapter(
            model_dir=os.environ.get("FDLEX_EMBED_LOCAL_DIR") or "",
            device=os.environ.get("FDLEX_EMBED_LOCAL_DEVICE", "cpu"),
            expected_dim=dim,
        )
    except Exception as exc:  # 缺权重/运行时：BLOCKED
        print(f"[consistency][BLOCKED] 本地编码器不可用: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2

    results: List[Dict[str, Any]] = []
    for row in fetched:
        old = row["existing_vector"]
        old_list = old.get("default") if isinstance(old, dict) and "default" in old else old
        try:
            new = list(embedder.encode_documents([row["text"]])[0])
        except Exception as exc:
            print(f"[consistency][BLOCKED] 重嵌入失败 point_id={row['point_id']}: "
                  f"{type(exc).__name__}: {exc}", file=sys.stderr)
            return 2
        old_vec = list(old_list or [])
        dim_match = len(old_vec) == len(new) == dim
        sim = cosine(old_vec, new) if dim_match else None
        results.append({
            "point_id": row["point_id"],
            "law_id": row["law_id"],
            "chunk_no": row["chunk_no"],
            "existing_dim": len(old_vec),
            "local_dim": len(new),
            "cosine_similarity": sim,
            "dimension_match": dim_match,
            "pass": bool(dim_match and sim is not None and sim >= args.threshold),
        })

    summary = summarize(results, args.threshold)
    summary.update({"collection": collection, "model_dir": os.environ.get("FDLEX_EMBED_LOCAL_DIR")})
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if not summary["total_samples"]:
        print("[consistency][FAIL] 抽样为空：0 条既有向量，不得判一致", file=sys.stderr)

    if args.report_out:
        try:
            _write_report(args.report_out, {"summary": summary, "details": results})
        except BlockedError as exc:
            print(f"[consistency][BLOCKED] {exc}", file=sys.stderr)
            return 2
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
