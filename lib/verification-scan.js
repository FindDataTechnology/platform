// 验证脚手架 · 领域四问扫描（D5）
// 四问：有没有可执行校验器 / 覆盖到哪 / 单次校验成本 / 目标能否降成可测指标。
// 两个死法提前判死：校验器拿不到 → 分层标注（L3 只有文献）；目标不可测 → blocked 并要求签指标契约。

const SOURCE_GRADE = { local: "L1", delegated: "L2", literature: "L3" };

export function scan(spec) {
  const s = spec ?? {};
  const source = String(s.verifier_source ?? "literature");
  const grade = SOURCE_GRADE[source] ?? "L3";

  const q1_verifier = {
    source,
    executable: source !== "literature",
    grade,
  };
  const q2_coverage = {
    value: s.coverage ?? null,
    note: s.coverage_note ?? "用户估计，来源需标注",
  };
  const cost = s.cost_per_run;
  const q3_cost = cost && typeof cost.value === "number" ? { status: "known", value: cost.value, unit: cost.unit ?? "min" } : { status: "unknown" };

  const target = s.target ?? {};
  const q4_measurable = {
    measurable: target.measurable === true,
    metric: target.metric ?? null,
    unit: target.unit ?? null,
    tolerance: typeof target.tolerance === "number" ? target.tolerance : null,
  };

  const base = {
    schema: "verification-scan/1",
    domain: s.name ?? s.domain ?? null,
    q1_verifier,
    q2_coverage,
    q3_cost,
    q4_measurable,
    grade,
  };

  if (!q4_measurable.measurable) {
    return {
      ...base,
      verdict: "blocked",
      templateGenerated: false,
      next: {
        action: "先签指标契约，再生成 ability 样板",
        requiresContractSignature: true,
        contractFields: ["metric", "unit", "tolerance", "owner"],
      },
    };
  }

  const verdict = q3_cost.status === "unknown" ? "draft" : "ready";
  return {
    ...base,
    verdict,
    templateGenerated: false,
    next: {
      action: verdict === "draft" ? "补单次校验成本估计后再生成样板" : "用 ability-init 生成样板并接判定核",
      requiresContractSignature: false,
      kernel: "lib/verification-kernel.js",
    },
  };
}
