import assert from "node:assert/strict";
import test from "node:test";
import {
  DIAGNOSTIC_CODES,
  createDialectExtension,
  diagnose,
  evaluateBound,
  parse,
  registerDialectConstruct,
} from "./diagnose.mjs";

const KERNEL_SPEC = `# 内核层：不出现任何法律方言概念
clause tax.quick_deduction
  text "全年应纳税所得额超过36000元至144000元的部分，税率为10%，速算扣除数为2520元"
  modality permission
  bound bound_inclusive
  threshold 36000
end`;

test("modality: 许可与可能混用报 MODALITY_AMBIGUOUS，带 span 与全部候选定位；显式单一情态零诊断", () => {
  const mixed = `clause tax.optional_calc
  text "纳税人可以依法选择按年或者按月计算"
  modality permission possibility
  bound bound_inclusive
  threshold 36000
end`;
  const diags = diagnose(mixed);
  assert.equal(diags.length, 1, JSON.stringify(diags));
  const d = diags[0];
  assert.equal(d.code, "MODALITY_AMBIGUOUS");
  assert.deepEqual(d.candidates, ["permission", "possibility"]);
  assert.equal(d.candidateSpans.length, 2);
  assert.deepEqual(d.candidateSpans.map((c) => c.construct), ["permission", "possibility"]);
  assert.equal(d.span.line, 3);
  assert.ok(d.span.column >= 1);
  for (const c of d.candidateSpans) {
    assert.equal(c.span.line, 3);
    assert.ok(c.span.column >= 1);
  }
  // 负例：显式单一情态 → 零诊断
  assert.deepEqual(diagnose(mixed.replace("permission possibility", "permission")), []);
  assert.deepEqual(diagnose(mixed.replace("permission possibility", "possibility")), []);
  assert.deepEqual(diagnose(mixed.replace("permission possibility", "obligation")), []);
  assert.ok(DIAGNOSTIC_CODES.includes("MODALITY_AMBIGUOUS"));
});

test("explicit-modality-zero-diag: 单情态显式构造（即便 text 字面含「可以」）零诊断", () => {
  // 同形不同域：字面有「可以」，但语法上只有 permission 一种构造 → 不误报
  const sameSurface = `clause tax.optional_calc
  text "纳税人可以依法选择按年或者按月计算"
  modality permission
  bound bound_inclusive
  threshold 36000
end`;
  assert.deepEqual(diagnose(sameSurface), []);
  const ast = parse(sameSurface);
  assert.equal(ast.clauses[0].modality.construct, "permission");
  assert.equal(ast.clauses[0].modality.ambiguous, false);
});

test("bound-unspecified: 未声明边界口径报 BOUND_UNSPECIFIED；显式声明零诊断且边界样本命中翻转", () => {
  const unspecified = `clause tax.quick_deduction
  text "全年应纳税所得额超过36000元至144000元的部分"
  modality permission
  bound unspecified
  threshold 36000
end`;
  const diags = diagnose(unspecified);
  assert.equal(diags.length, 1, JSON.stringify(diags));
  const d = diags[0];
  assert.equal(d.code, "BOUND_UNSPECIFIED");
  assert.equal(d.span.line, 4);
  assert.deepEqual(d.candidates, ["bound_inclusive", "bound_exclusive"]);
  // 省略 bound 也报，位置指到阈值/文本
  const omitted = unspecified.replace("  bound unspecified\n", "");
  const dOmitted = diagnose(omitted);
  assert.equal(dOmitted.length, 1);
  assert.equal(dOmitted[0].code, "BOUND_UNSPECIFIED");
  assert.equal(dOmitted[0].span.line, 4);
  // 区间字面但无 threshold 也报
  const literalOnly = `clause tax.quick_deduction
  text "全年应纳税所得额超过36000元至144000元的部分"
  modality permission
end`;
  assert.deepEqual(diagnose(literalOnly).map((x) => x.code), ["BOUND_UNSPECIFIED"]);

  // 负例：显式声明后零诊断；边界值样本按声明真的翻转
  const inclusive = unspecified.replace("bound unspecified", "bound bound_inclusive");
  const exclusive = unspecified.replace("bound unspecified", "bound bound_exclusive");
  assert.deepEqual(diagnose(inclusive), []);
  assert.deepEqual(diagnose(exclusive), []);
  const incClause = parse(inclusive).clauses[0];
  const excClause = parse(exclusive).clauses[0];
  assert.equal(evaluateBound(incClause, 36000), true, "bound_inclusive 边界值命中");
  assert.equal(evaluateBound(excClause, 36000), false, "bound_exclusive 边界值不命中");
  assert.equal(evaluateBound(incClause, 35999.99), false);
  assert.equal(evaluateBound(excClause, 36000.01), true);
});

test("dialect-extension-zero-kernel-diff: 注册法律方言构造不触碰内核文本，内核与合法方言层零诊断", () => {
  const kernelBefore = KERNEL_SPEC;
  const dialect = createDialectExtension({
    name: "legal",
    constructs: [{ id: "legal.sentencing_tier", concepts: ["量刑档位", "sentencing_tier"] }],
  });
  registerDialectConstruct("legal.sentencing_tier", { concepts: ["量刑档位", "sentencing_tier"] });
  // 内核规格文本一字不改，内核检查零诊断
  assert.equal(kernelBefore, KERNEL_SPEC);
  assert.deepEqual(diagnose(KERNEL_SPEC, { dialect }), []);
  const dialectSpec = `clause legal.sentencing_tier.range
  dialect legal.sentencing_tier
  text "量刑档位：判处三年以上十年以下有期徒刑"
  modality obligation
  bound bound_inclusive
  threshold 3
end`;
  // 方言扩展点允许该构造：解析成功、方言层零诊断
  const ast = parse(dialectSpec, { dialect });
  assert.equal(ast.clauses[0].dialect.constructId, "legal.sentencing_tier");
  assert.deepEqual(diagnose(dialectSpec, { dialect }), []);
  // 未注册/未允许时同一段就是泄漏（方言不是靠改内核白名单进来的）
  const withoutDialect = diagnose(dialectSpec);
  assert.ok(withoutDialect.some((d) => d.code === "DIALECT_LEAK" && d.concept === "legal.sentencing_tier"));
});

test("dialect-leak: 方言构造/概念写进内核层报 DIALECT_LEAK，指出概念与位置；合法方言层零诊断", () => {
  const dialect = createDialectExtension({
    name: "legal",
    constructs: [{ id: "legal.sentencing_tier", concepts: ["量刑档位", "sentencing_tier"] }],
  });
  registerDialectConstruct("legal.sentencing_tier", { concepts: ["量刑档位", "sentencing_tier"] });
  const leak = `clause sentencing.range
  dialect legal.sentencing_tier
  text "量刑档位：判处三年以上十年以下有期徒刑"
  modality obligation
  bound bound_inclusive
  threshold 3
end`;
  const diags = diagnose(leak); // 内核层无方言许可
  const leakByConstruct = diags.find((d) => d.code === "DIALECT_LEAK" && d.concept === "legal.sentencing_tier");
  const leakByConcept = diags.find((d) => d.code === "DIALECT_LEAK" && d.concept === "量刑档位");
  assert.ok(leakByConstruct, JSON.stringify(diags));
  assert.equal(leakByConstruct.span.line, 2);
  assert.ok(leakByConstruct.span.column >= 1);
  assert.ok(leakByConcept, JSON.stringify(diags));
  assert.equal(leakByConcept.span.line, 3);
  assert.ok(leakByConcept.span.column >= 1);
  // 负例：方言概念不出现在内核子句；干净内核零诊断
  assert.deepEqual(diagnose(KERNEL_SPEC, { dialect }), []);
  // 合法方言层（允许该方言构造）零诊断，证明确实按 extension 判定而非恒红
  assert.deepEqual(diagnose(leak, { dialect }), []);
  // 方言概念混进无 dialect 字段的内核子句也红
  const conceptOnly = `clause kernel.sneak
  text "量刑档位：三年以上"
  modality obligation
  bound bound_inclusive
  threshold 3
end`;
  const leak2 = diagnose(conceptOnly, { dialect });
  assert.equal(leak2.length, 1, JSON.stringify(leak2));
  assert.equal(leak2[0].code, "DIALECT_LEAK");
  assert.equal(leak2[0].concept, "量刑档位");
  assert.equal(leak2[0].span.line, 2);
});
