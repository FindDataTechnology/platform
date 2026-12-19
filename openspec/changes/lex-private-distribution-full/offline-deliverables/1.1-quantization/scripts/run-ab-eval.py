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

用法：
    # 1) 从逐样本预测算检索指标并渲染报告
    run-ab-eval.py --predictions preds.json --template templates/model-ab-eval.md.template \
        --output reports/1.2-model-ab-eval.md --summary-out ab-summary.json

    # 2) 只有逐样本分数（生成类指标）时：直接给 scores.json
    run-ab-eval.py --scores scores.json --template ... --output ...

    # 3) 记录真实生成结果（需要 GPU）：本脚本只校验产物存在与指纹，不在此实现推理
    run-ab-eval.py --check-artifacts /models/quantized --output-artifacts-only

preds.json 结构：
    [{"task": "statute_retrieval", "id": "s1",
      "gold_ids": ["law-1#2"], "baseline_ranked": ["x", "law-1#2"], "candidate_ranked": ["law-1#2", "x"]}]
scores.json 结构：
    {"recall@1": {"baseline": [0.4, 0.5], "candidate": [0.42, 0.5]}, ...}
"""
from __future__ import annotations

import argparse
import datetime as _dt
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


def paired_deltas(
    baseline: Sequence[Optional[float]], candidate: Sequence[Optional[float]]
) -> List[float]:
    """逐样本配对差值；任一侧 None 的样本跳过（不按 0 补）。"""
    if len(baseline) != len(candidate):
        raise ValueError(
            f"baseline/candidate 样本数不一致: {len(baseline)} vs {len(candidate)}"
        )
    deltas = [
        float(c) - float(b)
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
        deltas = paired_deltas(baseline, candidate)
        entry: Dict[str, Any] = {
            "baseline_mean": mean(baseline),
            "candidate_mean": mean(candidate),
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
        # 配对必须是同一条样本的两侧：只出现一侧的记录不进分数（旧口径把样本 0 的
        # baseline 与样本 1 的 candidate 凑成一对，paired_n=1 且判 PASS）。
        if record.get("baseline_ranked") is None or record.get("candidate_ranked") is None:
            continue
        for side in ("baseline", "candidate"):
            ranked = record[f"{side}_ranked"]
            per_metric = score_retrieval(ranked, record["gold_ids"])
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


def gate_block(verdict: str) -> str:
    payload = {"ab_eval_verdict": verdict, "reviewed_at": _now()}
    return (
        "\n---\n\n机器可读判定（供 `quantization_gate.py` 读取）：\n\n"
        f"<!-- gate-verdict: {json.dumps(payload, ensure_ascii=False)} -->\n"
    )


def _now() -> str:
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_values(summary: Dict[str, Any]) -> Dict[str, Any]:
    values: Dict[str, Any] = {"EVAL_TIMESTAMP": _now()}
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
        if args.predictions:
            predictions = json.loads(Path(args.predictions).read_text(encoding="utf-8"))
            scores = compute_from_predictions(predictions)
        else:
            scores = json.loads(Path(args.scores).read_text(encoding="utf-8"))
        summary = summarize_scores(scores, iterations=args.iterations)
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
        rendered = render_report(template, build_values(summary))
        text = rendered["text"] + gate_block(summary["overall_verdict"])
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
        payload["generated_at"] = _now()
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
