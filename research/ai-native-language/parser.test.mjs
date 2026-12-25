import assert from "node:assert/strict";
import test from "node:test";
import { BOUND_MODES, MODALITY_CONSTRUCTS, ParseError, evaluateBound, parse } from "./parser.mjs";

test("valid sample parses into AST with text, explicit modality, bound and threshold", () => {
  const ast = parse(`# 个税速算表片段
clause tax.quick_deduction
  text "全年应纳税所得额超过36000元至144000元的部分，税率为10%，速算扣除数为2520元"
  modality permission
  bound bound_inclusive
  threshold 36000
end`);
  assert.equal(ast.kind, "ai-native-kernel-program");
  assert.equal(ast.clauses.length, 1);
  const c = ast.clauses[0];
  assert.equal(c.id, "tax.quick_deduction");
  assert.match(c.text.value, /36000元/);
  assert.equal(c.modality.kind, "explicit");
  assert.equal(c.modality.ambiguous, false);
  assert.equal(c.modality.construct, "permission");
  assert.deepEqual(c.modality.constructs, ["permission"]);
  assert.equal(c.bound.mode, "bound_inclusive");
  assert.equal(c.bound.declared, true);
  assert.equal(c.threshold.value, 36000);
  assert.equal(c.dialect, null);
  assert.ok(c.span.line >= 2);
});

test("mixed modality parses successfully but leaves candidate marking for checker", () => {
  const ast = parse(`clause tax.optional_calc
  text "纳税人可以依法选择按年或者按月计算"
  modality permission possibility
  bound bound_inclusive
  threshold 36000
end`);
  const c = ast.clauses[0];
  assert.equal(c.modality.kind, "ambiguous");
  assert.equal(c.modality.ambiguous, true);
  assert.deepEqual(c.modality.candidates, ["permission", "possibility"]);
  assert.equal(c.modality.candidateSpans.length, 2);
  assert.deepEqual(c.modality.candidateSpans.map((x) => x.construct), ["permission", "possibility"]);
  // parsed, not rejected at parse time
  assert.equal(c.modality.construct, null);
});

test("omitted bound is unspecified; explicit bound modes preserve declaration flag", () => {
  const ast = parse(`clause a
  text "plain"
  modality obligation
end
clause b
  text "plain"
  modality obligation
  bound bound_exclusive
  range 3 10
end`);
  assert.equal(ast.clauses[0].bound.mode, "unspecified");
  assert.equal(ast.clauses[0].bound.declared, false);
  assert.equal(ast.clauses[1].bound.mode, "bound_exclusive");
  assert.equal(ast.clauses[1].bound.declared, true);
  assert.deepEqual({ low: ast.clauses[1].range.low, high: ast.clauses[1].range.high }, { low: 3, high: 10 });
  assert.deepEqual([...MODALITY_CONSTRUCTS], ["permission", "possibility", "obligation"]);
  assert.deepEqual([...BOUND_MODES], ["bound_inclusive", "bound_exclusive", "unspecified"]);
});

test("evaluateBound uses explicit declaration: inclusive hits boundary, exclusive flips, unspecified is null", () => {
  const [inc, exc, unspec] = parse(`clause inc
  text "x"
  modality obligation
  bound bound_inclusive
  threshold 36000
end
clause exc
  text "x"
  modality obligation
  bound bound_exclusive
  threshold 36000
end
clause unspec
  text "x"
  modality obligation
  threshold 36000
end`).clauses;
  assert.equal(evaluateBound(inc, 36000), true);
  assert.equal(evaluateBound(inc, 35999), false);
  assert.equal(evaluateBound(exc, 36000), false);
  assert.equal(evaluateBound(exc, 36001), true);
  assert.equal(evaluateBound(unspec, 36000), null);
  const [rangeInc, rangeExc] = parse(`clause ri
  text "x"
  modality obligation
  bound bound_inclusive
  range 3 10
end
clause re
  text "x"
  modality obligation
  bound bound_exclusive
  range 3 10
end`).clauses;
  assert.equal(evaluateBound(rangeInc, 3), true);
  assert.equal(evaluateBound(rangeInc, 10), true);
  assert.equal(evaluateBound(rangeExc, 3), false);
  assert.equal(evaluateBound(rangeExc, 10), false);
  assert.equal(evaluateBound(rangeExc, 5), true);
});

test("malformed input throws ParseError with accurate line number and no guessed correction", () => {
  const cases = [
    { text: 'clause x\n  modality sometimes\nend', line: 2, code: "UNKNOWN_MODALITY" },
    { text: 'clause x\n  bound nope\nend', line: 2, code: "UNKNOWN_BOUND" },
    { text: 'clause x\n  text "unterminated\nend', line: 2, code: "UNTERMINATED_STRING" },
    { text: 'clause x\n  text "ok"\nclause y\n  text "y"\nend', line: 3, code: "UNCLOSED_CLAUSE" },
    { text: 'clause x\n  text "ok"\n  frobnicate 1\nend', line: 3, code: "UNKNOWN_FIELD" },
    { text: 'clause x\n  text "a"\n  text "b"\nend', line: 3, code: "PARSE_ERROR" },
    { text: 'clause x\n  range 10 3\nend', line: 2, code: "PARSE_ERROR" },
    { text: '  text "outside"\nclause x\nend', line: 1, code: "PARSE_ERROR" },
    { text: 'clause x\n  modality permission\n  text "open', line: 3, code: "UNTERMINATED_STRING" },
    { text: 'clause x\n  bound bound_inclusive\n', line: 2, code: "UNCLOSED_CLAUSE" },
  ];
  for (const c of cases) {
    assert.throws(
      () => parse(c.text),
      (err) => {
        assert.ok(err instanceof ParseError, `expected ParseError for ${JSON.stringify(c.text)}`);
        assert.equal(err.line, c.line, `line mismatch for ${JSON.stringify(c.text)}: ${err.message}`);
        assert.ok(err.column >= 1);
        assert.ok(err.message.includes(`line ${c.line}`), err.message);
        assert.ok(!/did you mean|perhaps|suggest/i.test(err.message), `must not guess correction: ${err.message}`);
        if (c.code) assert.equal(err.code, c.code, err.message);
        return true;
      },
    );
  }
});
