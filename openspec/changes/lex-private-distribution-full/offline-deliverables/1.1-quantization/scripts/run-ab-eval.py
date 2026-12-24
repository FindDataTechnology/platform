#!/usr/bin/env python3
"""
模型量化 A/B 对照评测运行器（task 1.2）。

与 `quantization-design.md` §4 骨架（纯 TODO 桩）的差异：这里把**能离线做的部分**做实——
检索类指标、配对差值的 bootstrap 置信区间、阈值判定、模板渲染与「不许编数」的渲染规则；
模型加载与生成仍然只有真机（80GB GPU + 1.1 产物）能做，脚本在该路径上**如实报 BLOCKED**，
不假装跑过。

核心纪律（对应 task 1.2「质量不达标如实标注，不以『可用』呈现」）：

- 模板里任何 `{{PLACEHOLDER}}` 没有实测值 → 渲染成 `NOT_MEASURED`，绝不填 0。
- 有阈值规则的指标（`METRIC_RULES`）缺一项 → 整体判定 `not_measured`，
  该判定写进报告的 gate-verdict 块，构建闸据此拒绝「评测没跑就入包」。
- 指标未定义（gold 为空、无配对样本）→ `None`，不是 0。
- **判定必须指向真实测量产物**：`--predictions` / `--scores` 只给指标时，整体判定最高为
  `not_measured`（只有检索/生成分数，缺硬件/数据集/量化产物元数据，等于没跑完整评测）；
  要拿到 `pass` / `fail`，必须同时给 `--provenance` 元数据（GPU/数据集/基线/候选产物
  与测量时间）。gate-verdict 块写 `evidence_ref`（输入文件路径 + sha256 + 测量时间），
  准入闸据此拒绝「没有证据的 pass」。

用法：
    # 1) 从逐样本预测算检索指标并渲染报告
    run-ab-eval.py --predictions preds.json --template templates/model-ab-eval.md.template \
        --output reports/1.2-model-ab-eval.md --summary-out ab-summary.json

    # 2) 只有逐样本分数（生成类指标）时：直接给 scores.json
    run-ab-eval.py --scores scores.json --template ... --output ...

    # 3) 记录真实生成结果（需要 GPU）：本脚本只校验产物存在，不在此实现推理
    run-ab-eval.py --check-artifacts /models/quantized

    # 4) 真实评测：指标 + 测量元数据（GPU/数据集/产物/测量时间）一起给
    run-ab-eval.py --scores scores.json --provenance provenance.json --template ... --output ...

preds.json 结构：
    [{"task": "statute_retrieval", "id": "s1",
      "gold_ids": ["law-1#2"], "baseline_ranked": ["x", "law-1#2"], "candidate_ranked": ["law-1#2", "x"]}]
scores.json 结构：
    {"recall@1": {"baseline": [0.4, 0.5], "candidate": [0.42, 0.5]}, ...}
provenance.json 结构（真实评测必填；任何字段缺失/非字符串、或填的是 `NOT_MEASURED`
这类占位值 → 整体 `not_measured`）：
    {"gpu_spec": "...", "cuda_version": "...", "dataset_version": "...",
     "baseline_model": "...", "candidate_model": "...", "measured_at": "2026-12-22T...Z"}
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import math
import random
import re
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

PLACEHOLDER_RE = re.compile(r"\{\{([A-Z0-9_]+)\}\}")
NOT_MEASURED = "NOT_MEASURED"

# 阈值规则来自报告模板 §3.1–§3.4：direction=min 表示「不得低于基线」，
# tolerance 为相对基线允许的退化比例；基线为 0 时退化为绝对容差。
METRIC_RULES: Dict[str, Dict[str, Any]] = {
    "recall@1": {"direction": "min", "tolerance": 0.02},
    "recall@5": {"direction": "min", "tolerance": 0.02},
    "mrr": {"direction": "min", "tolerance": 0.03},
    "case_recall@1": {"direction": "min", "tolerance": 0.03},
    "ndcg@10": {"direction": "min", "tolerance": 0.03},
    "bleu": {"direction": "min", "tolerance": 0.05},
    "rouge_l": {"direction": "min", "tolerance": 0.05},
    "citation_accuracy": {"direction": "min", "tolerance": 0.02},
    "hallucination_rate": {"direction": "max", "tolerance": 0.02},
    "review_accuracy": {"direction": "min", "tolerance": 0.03},
    "review_recall": {"direction": "min", "tolerance": 0.03},
    # 模板门槛是「= 100%」（model-ab-eval.md.template:43），不是「基线 - tolerance」：
    # 旧口径 0.9 vs 0.9 判 PASS，与模板相悖（实测）。
    "provenance_completeness": {"direction": "min", "target": 1.0, "tolerance": 0.0},
}

RETRIEVAL_METRICS = ("recall@1", "recall@5", "mrr", "ndcg@10")

# 渲染器/模板的未测量占位值：出现在 provenance 里说明元数据是抄占位、不是实测。
PLACEHOLDER_VALUES = frozenset({"NOT_MEASURED", "NOT MEASURED", "TBD", "N/A", "UNKNOWN"})

# 真实测量元数据：缺任何一项都意味着「评测没有在真机跑完」，判定只能是 NOT_MEASURED。
PROVENANCE_FIELDS = (
    "gpu_spec",
    "cuda_version",
    "dataset_version",
    "baseline_model",
    "candidate_model",
    "measured_at",
)



def provenance_problem(meta: Any) -> Optional[str]:
    """返回元数据问题；None = 齐备。

    「齐备」必须是真的测量值：渲染器/模板用 `NOT_MEASURED` 占位，一份六个字段全填
    `NOT_MEASURED` 的 provenance 长得像完整元数据——旧口径照给 pass（实测 12 指标全
    pass、exit 0 并写出 gate-verdict pass 块）。占位值不是测量证据，单列出来报。
    """
    if meta is None:
        return "缺少 --provenance（真实评测的 GPU/数据集/产物/测量时间元数据）"
    if not isinstance(meta, dict):
        return f"provenance 顶层必须是 object，实际 {type(meta).__name__}"
    missing = [k for k in PROVENANCE_FIELDS if not isinstance(meta.get(k), str) or not meta[k].strip()]
    if missing:
        return "provenance 缺字段或非字符串: " + ", ".join(missing)
    placeholders = [
        k for k in PROVENANCE_FIELDS if meta[k].strip().upper() in PLACEHOLDER_VALUES
    ]
    if placeholders:
        return (
            "provenance 字段是未测量占位值（不是测量证据）: " + ", ".join(placeholders)
        )
    return None


def parse_measured_at(value: Any) -> Optional[_dt.datetime]:
    if not isinstance(value, str) or not value.strip():
        return None
    raw = value.strip().replace("Z", "+00:00")
    try:
        parsed = _dt.datetime.fromisoformat(raw)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_dt.timezone.utc)
    return parsed


def evidence_ref(path: Path, measured_at: str) -> Dict[str, str]:
    """输入文件路径 + sha256 + 测量时间：闸据此证明报告不是凭空造的。"""
    try:
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError as exc:
        raise ValueError(f"读取输入文件失败 {path}: {type(exc).__name__}: {exc}") from exc
    return {"path": str(path), "sha256": digest, "measured_at": measured_at}


def effective_verdict(input_kind: str, metric_verdict: str, meta: Any) -> Tuple[str, List[str]]:
    """指标判定 × 证据级别 → 最终判定。返回 (verdict, reasons)。

    判据只认真实测量元数据：有完整 provenance（GPU/数据集/基线/候选产物/measured_at）
    时，分数才是「真机跑出来的」证据，pass/fail 可表达；缺任一项一律降到 not_measured。
    这样既挡住「自报全绿、GPU=NOT_MEASURED 也写 pass」的假绿，也保证正向分支在真机上
    能触发（否则判据永远无法为绿，等于失效）。
    """
    reasons: List[str] = []
    problem = provenance_problem(meta)
    if problem:
        reasons.append(problem)
    else:
        measured = parse_measured_at(meta.get("measured_at"))
        if measured is None:
            reasons.append(
                f"provenance.measured_at 不是可解析的 ISO 8601 时间: {meta.get('measured_at')!r}"
            )
        elif measured.astimezone(_dt.timezone.utc).date() > _dt.datetime.now(_dt.timezone.utc).date():
            # 与 quantization_gate._future_date_problem 同口径：晚于当前日期即口径时间
            # 造假/时区错，pass 不成立（旧口径实测 measured_at=2999 给 pass + exit 0）。
            reasons.append(
                f"provenance.measured_at 晚于当前日期（审计时间不可信）: {meta.get('measured_at')!r}"
            )
    if reasons:
        return "not_measured", reasons
    return metric_verdict, []



# --------------------------------------------------------------------------- #
# 指标（全纯函数）
# --------------------------------------------------------------------------- #

def recall_at_k(ranked: Sequence[str], gold: Iterable[str], k: int) -> Optional[float]:
    gold_set = {str(g) for g in gold}
    if not gold_set:
        return None  # 无金标 = 指标未定义，不是 0
    hits = len(set(map(str, ranked[:k])) & gold_set)
    return hits / len(gold_set)


def reciprocal_rank(ranked: Sequence[str], gold: Iterable[str]) -> Optional[float]:
    gold_set = {str(g) for g in gold}
    if not gold_set:
        return None
    for position, item in enumerate(ranked, start=1):
        if str(item) in gold_set:
            return 1.0 / position
    return 0.0


def ndcg_at_k(ranked: Sequence[str], gold: Iterable[str], k: int) -> Optional[float]:
    gold_set = {str(g) for g in gold}
    if not gold_set:
        return None
    dcg = 0.0
    for position, item in enumerate(ranked[:k], start=1):
        if str(item) in gold_set:
            dcg += 1.0 / math.log2(position + 1)
    ideal_hits = min(len(gold_set), k)
    idcg = sum(1.0 / math.log2(position + 1) for position in range(1, ideal_hits + 1))
    return dcg / idcg if idcg else None


def score_retrieval(ranked: Sequence[str], gold: Iterable[str]) -> Dict[str, Optional[float]]:
    return {
        "recall@1": recall_at_k(ranked, gold, 1),
        "recall@5": recall_at_k(ranked, gold, 5),
        "mrr": reciprocal_rank(ranked, gold),
        "ndcg@10": ndcg_at_k(ranked, gold, 10),
    }


def mean(values: Iterable[Optional[float]]) -> Optional[float]:
    numeric = [float(v) for v in values if v is not None]
    return sum(numeric) / len(numeric) if numeric else None


def _require_number(value: Any, context: str) -> Optional[float]:
    """逐样本分数的形状闸：只收 bool 以外的有限实数。

    实测旧口径把 `[true, true]` 读成均值 1.0（Python 里 bool 是 int 子类），配齐
    provenance 后 11 个指标全 PASS、整体 pass exit 0；`["1.0"]` 的字符串分数同样
    float() 成功并被当真测量。布尔 / 字符串 / 嵌套列表都不是测量值，一律拒绝。
    返回 None 表示该样本无值（调用方的配对规则会跳过它）。
    """
    if value is None:
        return None
    if isinstance(value, bool):
        raise ValueError(f"{context} 分数不得是布尔: {value!r}")
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str):
        raise ValueError(f"{context} 分数不得是字符串: {value!r}")
    else:
        raise ValueError(
            f"{context} 分数必须是数字，实际 {type(value).__name__}: {value!r}"
        )
    if not math.isfinite(number):
        raise ValueError(f"{context} 分数必须是有限值: {value!r}")
    return number


def paired_deltas(
    baseline: Sequence[Optional[float]], candidate: Sequence[Optional[float]]
) -> List[float]:
    """逐样本配对差值；任一侧 None 的样本跳过（不按 0 补）。"""
    if len(baseline) != len(candidate):
        raise ValueError(
            f"baseline/candidate 样本数不一致: {len(baseline)} vs {len(candidate)}"
        )
    deltas = [
        _require_number(c, "candidate") - _require_number(b, "baseline")  # type: ignore[operator]
        for b, c in zip(baseline, candidate)
        if b is not None and c is not None
    ]
    if not deltas:
        raise ValueError("没有可配对样本（两侧均非 None）")
    return deltas


def bootstrap_ci(
    deltas: Sequence[float],
    iterations: int = 2000,
    seed: int = 42,
    alpha: float = 0.05,
) -> Tuple[float, float]:
    """配对 bootstrap 的百分位置信区间。固定 seed → 结果可复现。"""
    if not deltas:
        raise ValueError("空差值序列无法做 bootstrap")
    rng = random.Random(seed)
    n = len(deltas)
    means = []
    for _ in range(iterations):
        total = 0.0
        for _ in range(n):
            total += deltas[rng.randrange(n)]
        means.append(total / n)
    means.sort()
    lower_index = int((alpha / 2) * (len(means) - 1))
    upper_index = int((1 - alpha / 2) * (len(means) - 1))
    return means[lower_index], means[upper_index]


def judge(metric: str, baseline: Optional[float], candidate: Optional[float]) -> Dict[str, Any]:
    """按 METRIC_RULES 判定。未知指标 / 缺值 → RECORD_ONLY / NOT_MEASURED。"""
    rule = METRIC_RULES.get(metric)
    if rule is None:
        return {"metric": metric, "verdict": "RECORD_ONLY", "rule": None}
    if baseline is None or candidate is None:
        return {
            "metric": metric,
            "verdict": "NOT_MEASURED",
            "rule": rule,
            "baseline": baseline,
            "candidate": candidate,
        }
    # 非有限测量值（JSON 1e999 解析为 inf）不可判：inf/inf 的阈值比较恒真，
    # 旧口径给全 inf 的 12 指标判 pass（实测 exit 0）。
    if not (math.isfinite(baseline) and math.isfinite(candidate)):
        return {
            "metric": metric,
            "verdict": "NOT_MEASURED",
            "rule": rule,
            "baseline": baseline,
            "candidate": candidate,
            "reason": "非有限测量值，不可判定",
        }
    direction = rule["direction"]
    tolerance = rule["tolerance"]
    if direction == "min" and rule.get("target") is not None:
        # provenance 类：模板写「= 100%」，不是「基线 - tolerance」
        threshold = float(rule["target"])
        passed = candidate >= threshold
        description = f"candidate >= {threshold}（目标值）"
    elif direction == "min":
        threshold = baseline * (1 - tolerance) if baseline > 0 else baseline - tolerance
        passed = candidate >= threshold
        description = f"candidate >= baseline*(1-{tolerance}) = {threshold:.6f}"
    elif direction == "max":
        threshold = baseline * (1 + tolerance) if baseline > 0 else baseline + tolerance
        passed = candidate <= threshold
        description = f"candidate <= baseline*(1+{tolerance}) = {threshold:.6f}"
    elif direction == "min_abs":
        threshold = baseline - tolerance
        passed = candidate >= threshold
        description = f"candidate >= baseline - {tolerance} = {threshold:.6f}"
    else:  # pragma: no cover - 规则表写错时 fail-closed
        return {"metric": metric, "verdict": "NOT_MEASURED", "rule": rule}
    return {
        "metric": metric,
        "verdict": "PASS" if passed else "FAIL",
        "rule": rule,
        "baseline": baseline,
        "candidate": candidate,
        "delta": candidate - baseline,
        "threshold": threshold,
        "description": description,
    }


def summarize_scores(
    scores: Dict[str, Dict[str, Sequence[float]]],
    iterations: int = 2000,
    required_metrics: Optional[Iterable[str]] = None,
) -> Dict[str, Any]:
    """汇总 + 判定。`required_metrics` 缺省 = 规则表全集：
    缺任何一类任务指标，整体判定只能是 `not_measured`（1.2 要求四类任务全覆盖）。"""
    required = tuple(METRIC_RULES) if required_metrics is None else tuple(required_metrics)
    metrics: Dict[str, Any] = {}
    for metric, groups in scores.items():
        if not isinstance(groups, dict) or "baseline" not in groups or "candidate" not in groups:
            raise ValueError(f"指标 {metric} 必须含 baseline / candidate 两组")
        baseline = list(groups["baseline"])
        candidate = list(groups["candidate"])
        # 均值也必须走同一形状闸：旧口径 mean() 对字符串/布尔直接 float()，
        # 逐样本闸只挡了 paired_deltas 的话，分数仍能被字符串/布尔喂进判定。
        baseline_numeric = [_require_number(v, f"{metric}.baseline") for v in baseline]
        candidate_numeric = [_require_number(v, f"{metric}.candidate") for v in candidate]
        deltas = paired_deltas(baseline, candidate)
        entry: Dict[str, Any] = {
            "baseline_mean": mean(baseline_numeric),
            "candidate_mean": mean(candidate_numeric),
            "paired_n": len(deltas),
            "mean_delta": mean(deltas),
            "wins": sum(1 for d in deltas if d > 0),
            "ties": sum(1 for d in deltas if d == 0),
            "losses": sum(1 for d in deltas if d < 0),
        }
        if len(deltas) >= 2:
            entry["ci95"] = list(bootstrap_ci(deltas, iterations=iterations))
        else:
            entry["ci95"] = None
        entry.update(judge(metric, entry["baseline_mean"], entry["candidate_mean"]))
        metrics[metric] = entry

    missing_required = [metric for metric in required if metric not in metrics]
    rule_verdicts = [
        entry["verdict"] for metric, entry in metrics.items() if metric in required
    ]
    if not rule_verdicts or missing_required:
        overall = "not_measured"
    elif any(verdict == "NOT_MEASURED" for verdict in rule_verdicts):
        overall = "not_measured"
    elif all(verdict == "PASS" for verdict in rule_verdicts):
        overall = "pass"
    else:
        overall = "fail"

    return {
        "metrics": metrics,
        "overall_verdict": overall,
        "failed_metrics": [m["metric"] for m in metrics.values() if m["verdict"] == "FAIL"],
        "missing_required_metrics": sorted(missing_required),
        "unmeasured_rule_metrics": sorted(
            metric
            for metric, entry in metrics.items()
            if entry.get("rule") and entry["verdict"] == "NOT_MEASURED"
        ),
    }


def compute_from_predictions(predictions: List[Dict[str, Any]]) -> Dict[str, Any]:
    """把逐样本 ranked 列表折算成 {metric: {baseline[], candidate[]}}。"""
    scores: Dict[str, Dict[str, List[Optional[float]]]] = {
        metric: {"baseline": [], "candidate": []} for metric in RETRIEVAL_METRICS
    }
    for index, record in enumerate(predictions):
        if not isinstance(record, dict):
            raise ValueError(f"predictions[{index}] 必须是 object")
        if "gold_ids" not in record:
            raise ValueError(f"predictions[{index}] 缺 gold_ids")
        gold_ids = record["gold_ids"]
        if not isinstance(gold_ids, list):
            # 字符串会被逐字符迭代成 gold 集合：`gold_ids: "g"` + `ranked: "g"` 旧口径
            # 算出 recall@1=1.0（实测），形状坏的输入被静默当成满分测量。
            raise ValueError(
                f"predictions[{index}].gold_ids 必须是数组，实际 "
                f"{type(gold_ids).__name__}: {gold_ids!r}"
            )
        # 配对必须是同一条样本的两侧：只出现一侧的记录不进分数（旧口径把样本 0 的
        # baseline 与样本 1 的 candidate 凑成一对，paired_n=1 且判 PASS）。
        if record.get("baseline_ranked") is None or record.get("candidate_ranked") is None:
            continue
        for side in ("baseline", "candidate"):
            ranked = record[f"{side}_ranked"]
            if not isinstance(ranked, list):
                # 同型：字符串 ranked 的 `ranked[:k]` 是逐字符切分，静默算出伪指标。
                raise ValueError(
                    f"predictions[{index}].{side}_ranked 必须是数组，实际 "
                    f"{type(ranked).__name__}: {ranked!r}"
                )
            per_metric = score_retrieval(ranked, gold_ids)
            for metric, value in per_metric.items():
                scores[metric][side].append(value)
    # 只有一侧有数据的指标直接丢弃（不能拿 0 补）
    return {
        metric: groups
        for metric, groups in scores.items()
        if groups["baseline"] and groups["candidate"]
    }


# --------------------------------------------------------------------------- #
# 渲染
# --------------------------------------------------------------------------- #

def render_report(template: str, values: Dict[str, Any]) -> Dict[str, Any]:
    """替换 {{KEY}}；缺值写 NOT_MEASURED 并记录，绝不填 0。"""
    placeholders = sorted(set(PLACEHOLDER_RE.findall(template)))
    missing = [key for key in placeholders if values.get(key) in (None, "")]
    rendered = {key: values.get(key) for key in placeholders}
    for key in missing:
        rendered[key] = NOT_MEASURED

    def substitute(match: "re.Match[str]") -> str:
        value = rendered[match.group(1)]
        if isinstance(value, float):
            return f"{value:.6f}"
        return str(value)

    return {
        "text": PLACEHOLDER_RE.sub(substitute, template),
        "placeholders": placeholders,
        "missing": missing,
        "rendered": len(placeholders),
    }


def gate_block(verdict: str, measured_at: Optional[str] = None,
               ref: Optional[Dict[str, str]] = None) -> str:
    """gate-verdict 块：reviewed_at 只写证据上的测量时间，绝不写「现在」。

    旧口径直接写 `_now()`：一份只含自报分数、GPU/数据集都是 NOT_MEASURED 的报告，
    也能生成 `ab_eval_verdict=pass, reviewed_at=<今天>` 的块被准入闸接受（实测）。
    """
    payload: Dict[str, Any] = {"ab_eval_verdict": verdict}
    if measured_at:
        payload["reviewed_at"] = measured_at
    if ref:
        payload["evidence_ref"] = ref
    return (
        "\n---\n\n机器可读判定（供 `quantization_gate.py` 读取）：\n\n"
        f"<!-- gate-verdict: {json.dumps(payload, ensure_ascii=False)} -->\n"
    )


def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_values(summary: Dict[str, Any], provenance: Optional[Dict[str, Any]] = None,
                 evaluated_at: Optional[str] = None) -> Dict[str, Any]:
    values: Dict[str, Any] = {"EVAL_TIMESTAMP": evaluated_at or NOT_MEASURED}
    if provenance:
        values["BASE_MODEL"] = provenance.get("baseline_model")
        values["CANDIDATE_MODEL"] = provenance.get("candidate_model")
        values["DATASET_VERSION"] = provenance.get("dataset_version")
        values["GPU_SPEC"] = provenance.get("gpu_spec")
        values["CUDA_VERSION"] = provenance.get("cuda_version")
    for metric, entry in summary["metrics"].items():
        upper = metric.upper().replace("@", "_AT_")
        values[f"{upper}_A"] = entry["baseline_mean"]
        values[f"{upper}_B1"] = entry["candidate_mean"]
        values[f"DELTA_{upper}"] = entry.get("delta")
        values[f"VERDICT_{upper}"] = entry["verdict"]
    values["OVERALL_VERDICT"] = summary["overall_verdict"].upper()
    return values


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #

def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="量化模型 A/B 评测运行器")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--predictions", help="逐样本 ranked 预测 JSON")
    source.add_argument("--scores", help="逐样本分数 JSON")
    source.add_argument(
        "--check-artifacts",
        metavar="DIR",
        help="只校验量化产物目录（GPU 生成路径的前置检查）",
    )
    parser.add_argument("--template", help="报告模板路径")
    parser.add_argument("--output", help="报告输出路径")
    parser.add_argument("--summary-out", help="机器可读摘要输出路径")
    parser.add_argument(
        "--provenance",
        help="真实测量元数据 JSON（GPU/数据集/基线/候选产物/measured_at）；缺它判定只能是 not_measured",
    )
    parser.add_argument("--iterations", type=int, default=2000)
    args = parser.parse_args(argv)

    if args.iterations < 1:
        # 0 次重采样 = 空 means → IndexError 栈（实测）
        print("[eval][FAIL] --iterations 必须 >= 1", file=sys.stderr)
        return 2

    if args.check_artifacts:
        root = Path(args.check_artifacts)
        if not root.is_dir():
            print(f"[eval][BLOCKED_ENV] 产物目录不存在: {root}", file=sys.stderr)
            return 2
        found = sorted(p.name for p in root.iterdir())
        print(f"[eval][INFO] 产物目录 {root} 含 {len(found)} 项: {', '.join(found[:8])}")
        print(
            "[eval][BLOCKED_ENV] 真实 A/B 推理需 80GB GPU + 1.1 量化产物；"
            "本机只做目录前置检查，未运行任何模型。",
            file=sys.stderr,
        )
        return 2

    try:
        provenance = None
        if args.provenance:
            provenance = json.loads(Path(args.provenance).read_text(encoding="utf-8"))
        input_kind = "predictions" if args.predictions else "scores"
        input_meta = json.loads(Path(args.predictions or args.scores).read_text(encoding="utf-8"))
        if isinstance(input_meta, dict) and input_meta.get("input_kind") == "measured":
            input_kind = "measured"
        if args.predictions:
            scores = compute_from_predictions(input_meta)
        else:
            scores = input_meta
        summary = summarize_scores(scores, iterations=args.iterations)
        verdict, reasons = effective_verdict(input_kind, summary["overall_verdict"], provenance)
        summary["metric_verdict"] = summary["overall_verdict"]
        summary["overall_verdict"] = verdict
        summary["verdict_reasons"] = reasons
        summary["input_kind"] = input_kind
    except (OSError, ValueError, json.JSONDecodeError, RecursionError) as exc:
        print(f"[eval][FAIL] 输入无效: {exc}", file=sys.stderr)
        return 2
    except (AttributeError, TypeError, OverflowError) as exc:
        # JSON 形状错误（顶层数组 / 分数是 float / gold_ids 是字符串 / 超大整数）
        # 旧口径直接抛栈；折叠为可判的输入错误，exit 2。
        print(f"[eval][FAIL] 输入无效（形状）: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2

    for metric, entry in summary["metrics"].items():
        print(
            f"[eval] {metric:24s} base={entry['baseline_mean']} cand={entry['candidate_mean']} "
            f"delta={entry.get('delta')} verdict={entry['verdict']}"
        )
    print(f"[eval] overall_verdict={summary['overall_verdict']}")

    evidence: Optional[Dict[str, str]] = None
    measured_at: Optional[str] = None
    if provenance is not None and provenance_problem(provenance) is None:
        measured_at = str(provenance["measured_at"])
        try:
            evidence = evidence_ref(Path(args.predictions or args.scores), measured_at)
        except ValueError as exc:
            print(f"[eval][FAIL] {exc}", file=sys.stderr)
            return 2

    if args.output:
        if not args.template:
            print("[eval][FAIL] --output 需要 --template", file=sys.stderr)
            return 2
        # 模板读不到不是「评测不达标」：exit 1 在本脚本是 overall_verdict=fail 的
        # 质量判定，坏模板抛栈落成 exit 1 会被读成模型退化（与 compare-audit 的
        # exit 1=有差异 同类）。输入/IO 错误一律具名 exit 2，且不落半成品报告。
        try:
            template = Path(args.template).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            print(
                f"[eval][FAIL] 模板读取失败: {type(exc).__name__}: {exc}",
                file=sys.stderr,
            )
            return 2
        rendered = render_report(template, build_values(summary, provenance, measured_at))
        text = rendered["text"] + gate_block(summary["overall_verdict"], measured_at, evidence)
        output = Path(args.output)
        try:
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(text, encoding="utf-8")
        except OSError as exc:
            print(
                f"[eval][FAIL] 报告写入失败: {type(exc).__name__}: {exc}",
                file=sys.stderr,
            )
            return 2
        print(f"[eval] 报告写入 {output}")
        if rendered["missing"]:
            print(
                f"[eval][WARN] {len(rendered['missing'])} 个占位符无实测值，已写 {NOT_MEASURED}: "
                f"{', '.join(rendered['missing'][:8])}",
                file=sys.stderr,
            )

    if args.summary_out:
        payload = dict(summary)
        payload["generated_at"] = measured_at or _now()
        payload["evidence_ref"] = evidence
        try:
            Path(args.summary_out).write_text(
                json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
        except OSError as exc:
            print(
                f"[eval][FAIL] 摘要写入失败: {type(exc).__name__}: {exc}",
                file=sys.stderr,
            )
            return 2
        print(f"[eval] 摘要写入 {args.summary_out}")

    # 退出码：pass=0；fail=1；not_measured=3（未跑，不许当通过）
    return {"pass": 0, "fail": 1}.get(summary["overall_verdict"], 3)


if __name__ == "__main__":
    sys.exit(main())
