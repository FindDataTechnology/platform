#!/usr/bin/env python3
"""
本地向量 vs 库内既有向量的一致性比对（task 2.1 验收口径）。

**与 `verify_consistency_qdrant.py` 的分工**（不是重复实现）：
- `verify_consistency_qdrant.py`：**在线**路径。直连 Qdrant `law_chunks_v2` 抽样、
  调本地模型编码、算 cosine。需要集群网络 + httpx/numpy + 权重 + torch。
- 本脚本：**离线**路径。吃一份导出的抽样 JSON（{id, text, 既有向量}）与一份候选向量
  JSON（{id, 向量}），只做纯数学比对与报告。无网络、无第三方依赖、可在验收机上跑，
  也可以在权重到位前先用「同一模型两次编码」自证管线（见 `--candidates`）。

判定口径：逐条 cosine ≥ threshold 且维度一致才算 pass；`--require-all-pass`（默认开）
时任何一条不过即退出码 1。样本为空是**失败**，不是「0% 通过」——空样本跑出 0 或 100
都是假绿。

阈值必须落在 (0, 1]：`--threshold 0` 让正交向量（cosine=0）全部通过、`--threshold -1`
让反向向量（cosine=-1）也通过、NaN 与任何比较都为假——三种都实测 exit 0 盖绿，
把一致性验收整条关掉。`--allow-partial` 只放宽「部分样本不过」，不放宽「0 条通过」：
全部样本不通过（含空样本）恒 exit 1。

用法：
    verify_embedding_consistency.py --samples samples.json \
        --candidates candidates.json --threshold 0.99 --report-out report.json

    # 直接调本地模型（需权重 + embedding-local 运行时）：
    verify_embedding_consistency.py --samples samples.json --model-dir /models/qwen3-embedding-0.6b
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import math
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

DEFAULT_THRESHOLD = 0.99
DEFAULT_DIMENSIONS = 1024

ID_KEYS = ("point_id", "id", "chunk_id", "key")
VECTOR_KEYS = ("existing_vector", "vector", "embedding")


def cosine(a: Sequence[float], b: Sequence[float]) -> Optional[float]:
    """余弦相似度。维度不一致 / 零向量 / 非有限值返回 None（不返回 -1/0/NaN 冒充数值）。

    先按最大绝对值缩放再求和：1e200 级向量直接平方会溢出成 inf，inf/inf 得 NaN，
    两个相同向量被判 FAIL（实测）。
    """
    if len(a) != len(b) or not a:
        return None
    fa = [float(x) for x in a]
    fb = [float(y) for y in b]
    if not all(math.isfinite(v) for v in fa) or not all(math.isfinite(v) for v in fb):
        return None
    scale = max(max(abs(v) for v in fa), max(abs(v) for v in fb))
    if scale <= 0.0:
        return None
    dot = 0.0
    norm_a = 0.0
    norm_b = 0.0
    for x, y in zip(fa, fb):
        sx, sy = x / scale, y / scale
        dot += sx * sy
        norm_a += sx * sx
        norm_b += sy * sy
    if norm_a <= 0.0 or norm_b <= 0.0:
        return None
    return dot / (math.sqrt(norm_a) * math.sqrt(norm_b))


def _pick(record: Dict[str, Any], keys: Iterable[str]) -> Any:
    for key in keys:
        if key in record:
            return record[key]
    return None


def _numeric_vector(vector: Any, context: str) -> List[float]:
    """向量元素必须是真数字：bool 是 int 子类（True→1.0），"0.5" 也能 float()——
    旧口径 `[float(x) for x in vector]` 把 `[true, false]` 收成 `[1.0, 0.0]`（实测），
    坏形状的样本能算出 cosine=1.0 盖绿。"""
    if not isinstance(vector, list):
        raise ValueError(f"{context} 必须是数字数组")
    out: List[float] = []
    for i, x in enumerate(vector):
        if isinstance(x, bool) or not isinstance(x, (int, float)):
            raise ValueError(f"{context}[{i}] 必须是数字（收到 {x!r}）")
        out.append(float(x))
    return out


def normalize_samples(raw: Any) -> List[Dict[str, Any]]:
    """接受 qdrant 导出格式或本脚本格式，统一成 {id, text, vector}。"""
    if not isinstance(raw, list):
        raise ValueError("samples 顶层必须是 array")
    samples: List[Dict[str, Any]] = []
    for index, record in enumerate(raw):
        if not isinstance(record, dict):
            raise ValueError(f"samples[{index}] 必须是 object")
        identifier = _pick(record, ID_KEYS)
        if identifier is None:
            raise ValueError(f"samples[{index}] 缺 id 字段（{list(ID_KEYS)} 之一）")
        vector = _pick(record, VECTOR_KEYS)
        if not isinstance(vector, list) or not vector:
            raise ValueError(f"samples[{index}] 缺既有向量（{list(VECTOR_KEYS)} 之一）")
        vector = _numeric_vector(vector, f"samples[{index}] 既有向量")
        # 字段优先级：`text` 出现了就用它（哪怕 0 / false / null 这类坏值），
        # 只有键缺失才看 `chunk_text`。旧口径用 `or` 串联，`text: 0` 会静默回退
        # 到同记录里的 chunk_text，坏字段被一份合法正文顶替、判据假绿。
        if "text" in record:
            text = record.get("text")
        else:
            text = record.get("chunk_text")
        text = "" if text is None else str(text)
        samples.append(
            {
                "id": str(identifier),
                "text": text,
                "vector": vector,
            }
        )
    return samples


def normalize_candidates(raw: Any) -> Dict[str, List[float]]:
    """接受 {id: [vec]} 或 [{id, vector}] 两种格式。"""
    if isinstance(raw, dict):
        return {
            str(k): _numeric_vector(v, f"candidates[{k}]") for k, v in raw.items()
        }
    if isinstance(raw, list):
        out: Dict[str, List[float]] = {}
        for index, record in enumerate(raw):
            if not isinstance(record, dict):
                raise ValueError(f"candidates[{index}] 必须是 object")
            identifier = _pick(record, ID_KEYS)
            vector = _pick(record, VECTOR_KEYS)
            if identifier is None or not isinstance(vector, list):
                raise ValueError(f"candidates[{index}] 缺 id 或 vector")
            out[str(identifier)] = _numeric_vector(vector, f"candidates[{index}].vector")
        return out
    raise ValueError("candidates 顶层必须是 object 或 array")


def threshold_problem(threshold: Any) -> Optional[str]:
    """阈值合法性：必须有限且落在 (0, 1]。

    0 让正交向量通过、负数让反向向量通过、NaN 与任何比较都为假——三者都让这条
    一致性判据在真实数据上不可能按预期红。返回 None 表示合法。
    """
    try:
        value = float(threshold)
    except (TypeError, ValueError):
        return f"threshold 不是数值: {threshold!r}"
    if not math.isfinite(value):
        return f"threshold 必须有限（收到 {threshold!r}）"
    if not 0.0 < value <= 1.0:
        return f"threshold 须在 (0, 1]（收到 {threshold!r}）"
    return None


def compare(
    samples: List[Dict[str, Any]],
    candidates: Dict[str, List[float]],
    threshold: float = DEFAULT_THRESHOLD,
    expected_dim: int = DEFAULT_DIMENSIONS,
) -> Dict[str, Any]:
    """逐条比对并汇总。空样本 → ok=False（不是通过）。"""
    details: List[Dict[str, Any]] = []
    no_evidence: List[Dict[str, Any]] = []
    for sample in samples:
        identifier = sample["id"]
        existing = sample["vector"]
        # 空正文没有可重嵌入的内容：用既有向量与候选向量比对只能证明「两个文件里
        # 抄了同一个向量」，不能证明「拿本地权重重嵌入这段 chunk 后仍一致」。
        # 真实形态里 payload.chunk_text 被清空 / 上游漏列时，旧口径照样 1/1 passed
        # exit 0（实测）——把「没证据」盖成「一致」。
        if not sample.get("text") or not str(sample["text"]).strip():
            no_evidence.append({"id": identifier, "reason": "chunk_text 为空，无法重嵌入"})
            details.append(
                {
                    "id": identifier,
                    "status": "NO_EVIDENCE",
                    "cosine": None,
                    "dim_match": False,
                    "pass": False,
                    "existing_dim": len(existing),
                    "candidate_dim": None,
                }
            )
            continue
        candidate = candidates.get(identifier)
        if candidate is None:
            details.append(
                {
                    "id": identifier,
                    "status": "MISSING_CANDIDATE",
                    "cosine": None,
                    "dim_match": False,
                    "pass": False,
                    "existing_dim": len(existing),
                    "candidate_dim": None,
                }
            )
            continue
        dim_match = len(existing) == len(candidate) == expected_dim
        similarity = cosine(existing, candidate)
        passed = bool(dim_match and similarity is not None and similarity >= threshold)
        details.append(
            {
                "id": identifier,
                "status": "OK" if passed else "FAIL",
                "cosine": similarity,
                "dim_match": dim_match,
                "pass": passed,
                "existing_dim": len(existing),
                "candidate_dim": len(candidate),
            }
        )

    total = len(details)
    passed = sum(1 for item in details if item["pass"])
    numeric = [item["cosine"] for item in details if item["cosine"] is not None]
    summary = {
        "total_samples": total,
        "passed": passed,
        "failed": total - passed,
        "pass_rate": (passed / total) if total else None,
        "threshold": threshold,
        "expected_dim": expected_dim,
        "avg_cosine": (sum(numeric) / len(numeric)) if numeric else None,
        "min_cosine": min(numeric) if numeric else None,
        "max_cosine": max(numeric) if numeric else None,
        "failed_ids": [item["id"] for item in details if not item["pass"]],
        "no_evidence": no_evidence,
        "ok": bool(total) and passed == total and not no_evidence,
    }
    if not total:
        summary["reason"] = "样本为空：空样本不得判通过"
    if no_evidence:
        summary["reason"] = "存在空 chunk_text 样本：无重嵌入证据，不得判通过"
    return {"summary": summary, "details": details}


def load_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _embed_with_model(samples: List[Dict[str, Any]], model_dir: str) -> Dict[str, List[float]]:
    """调本地适配器编码 document（plain text，与库内 chunk_text 口径一致）。"""
    adapter_dir = Path(__file__).resolve().parents[1] / "fd_legal_search_mcp"
    if str(adapter_dir) not in sys.path:
        sys.path.insert(0, str(adapter_dir))
    from embedding.local_adapter import LocalEmbeddingAdapter  # 惰性：无权重时不 import 也能用 --candidates

    adapter = LocalEmbeddingAdapter(model_dir)
    texts = [sample["text"] for sample in samples]
    if any(not text for text in texts):
        raise ValueError("存在空 text 样本，无法重嵌入")
    vectors = adapter.encode_documents(texts)
    return {sample["id"]: vector for sample, vector in zip(samples, vectors)}


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="本地 vs 库内既有向量 cosine 一致性比对")
    parser.add_argument("--samples", required=True, help="抽样 JSON（含既有向量）")
    parser.add_argument("--candidates", help="候选向量 JSON（离线；与 --model-dir 二选一）")
    parser.add_argument("--model-dir", help="本地权重目录（在线编码；需 embedding-local 运行时）")
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    parser.add_argument("--dim", type=int, default=DEFAULT_DIMENSIONS)
    parser.add_argument("--report-out", help="报告输出路径")
    parser.add_argument(
        "--allow-partial",
        action="store_true",
        help="允许部分不通过（默认任何一条不过即退出 1）",
    )
    args = parser.parse_args(argv)

    if not args.candidates and not args.model_dir:
        parser.error("需要 --candidates 或 --model-dir 之一")

    # --dim 与 --threshold 同属判据本身：`--dim 0` / 负数让 `len(...) == expected_dim`
    # 恒假（全部 FAIL，判据不可用）；非预期维度（比如 768）会被盖成「维度不符」的
    # 质量结论，而非参数错。这里只接受正整数，与 threshold_problem 同口径先挡在
    # 读输入之前。
    if not isinstance(args.dim, int) or isinstance(args.dim, bool) or args.dim < 1:
        print(f"[consistency][FAIL] --dim 必须是正整数（收到 {args.dim!r}）", file=sys.stderr)
        return 2

    problem = threshold_problem(args.threshold)
    if problem:
        print(f"[consistency][FAIL] {problem}", file=sys.stderr)
        return 2

    try:
        samples = normalize_samples(load_json(Path(args.samples)))
        if args.candidates:
            candidates = normalize_candidates(load_json(Path(args.candidates)))
        else:
            candidates = _embed_with_model(samples, args.model_dir)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"[consistency][FAIL] 输入无效: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # 适配器错误（缺权重/运行时/维度）原样指名
        print(f"[consistency][BLOCKED] {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2

    report = compare(samples, candidates, args.threshold, args.dim)
    report["generated_at"] = _dt.datetime.now(_dt.timezone.utc).isoformat()
    report["samples_path"] = str(args.samples)

    summary = report["summary"]
    print(
        "[consistency] total={total_samples} passed={passed} failed={failed} "
        "pass_rate={pass_rate} avg={avg_cosine} min={min_cosine} max={max_cosine} "
        "threshold={threshold}".format(**summary)
    )
    if summary.get("reason"):
        print(f"[consistency][FAIL] {summary['reason']}", file=sys.stderr)
    if summary["failed_ids"]:
        print(f"[consistency][FAIL] 不通过样本: {', '.join(summary['failed_ids'])}", file=sys.stderr)
    if summary.get("no_evidence"):
        names = ", ".join(str(item["id"]) for item in summary["no_evidence"])
        print(f"[consistency][FAIL] 空 chunk_text 样本（无重嵌入证据）: {names}", file=sys.stderr)

    if args.report_out:
        out = Path(args.report_out)
        try:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        except OSError as exc:
            print(f"[consistency][FAIL] 报告写入失败: {exc}", file=sys.stderr)
            return 2
        print(f"[consistency] 报告写入 {out}")

    if summary["ok"]:
        return 0
    # --allow-partial 允许「部分样本不过」，不允许「零证据」：空样本是失败，
    # 不是 0/0 的通过（实测 --allow-partial + [] 旧口径 exit 0）。
    if summary["total_samples"] == 0:
        return 1
    # 有记录但没有可重嵌入正文：这不是「质量不达标」，是「没有判据输入」；
    # 单独归因，别落进下面的「全部样本不通过」文案。
    if summary.get("no_evidence"):
        return 1
    # 同理不允许「0 条通过」：2/2 都不过不是「部分不通过」，整份证据全红时
    # --allow-partial 仍判 exit 0（实测），等于把全红报告盖成通过。
    if summary["passed"] == 0:
        print(
            f"[consistency][FAIL] 全部样本不通过（0/{summary['total_samples']}）；"
            "--allow-partial 只允许部分不通过",
            file=sys.stderr,
        )
        return 1
    return 0 if args.allow_partial else 1


if __name__ == "__main__":
    sys.exit(main())
