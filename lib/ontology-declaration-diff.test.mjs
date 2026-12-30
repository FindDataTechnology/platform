import assert from "node:assert/strict";
import test from "node:test";
import {
  OntologyDeclarationError,
  diffOntologyDeclarations,
  validateOntologyDeclaration,
} from "./ontology-declaration-diff.js";

const baseline = {
  entities: [
    { external_key: "law.statute", keys: ["law_id", "article_no"], display_columns: ["title", "article_no"], tier: "gold" },
    { external_key: "company.entity", keys: ["code"], display_columns: ["name_zh", "name_en"], tier: "silver" },
  ],
};

test("基准声明与当前声明一致时明确返回无差异", () => {
  const diff = diffOntologyDeclarations(baseline, JSON.parse(JSON.stringify(baseline)));
  assert.equal(diff.identical, true);
  assert.equal(diff.message, "无差异");
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.changed, []);
});

test("基准对照列出新增/删除/字段变更三类清单", () => {
  const current = {
    entities: [
      { external_key: "law.statute", keys: ["law_id", "article_no"], display_columns: ["title", "article_no", "validity"], tier: "gold" },
      { external_key: "policy.doc", keys: ["doc_id"], display_columns: ["title"], tier: "silver" },
    ],
  };
  const diff = diffOntologyDeclarations(baseline, current);
  assert.equal(diff.identical, false);
  assert.deepEqual(diff.added, ["policy.doc"]);
  assert.deepEqual(diff.removed, ["company.entity"]);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].external_key, "law.statute");
  assert.equal(diff.changed[0].fields[0].field, "display_columns");
  assert.deepEqual(diff.changed[0].fields[0].current, ["title", "article_no", "validity"]);
});

test("缺主键或显示列的声明在进入对照前被拒", () => {
  assert.throws(
    () => validateOntologyDeclaration({ external_key: "x", keys: [], display_columns: ["a"] }),
    (e) => e instanceof OntologyDeclarationError && e.code === "ONTOLOGY_DECLARATION_INVALID" && e.field === "keys",
  );
  assert.throws(
    () => validateOntologyDeclaration({ external_key: "x", keys: ["id"] }),
    (e) => e.code === "ONTOLOGY_DECLARATION_INVALID" && e.field === "display_columns",
  );
  assert.throws(
    () => diffOntologyDeclarations(baseline, { entities: [{ external_key: "x", keys: ["id"] }] }),
    (e) => e.code === "ONTOLOGY_DECLARATION_INVALID",
  );
});
