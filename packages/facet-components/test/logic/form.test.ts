import assert from "node:assert/strict";
import { test } from "node:test";
import { createAsyncValidator } from "../../src/form-dialog/async-validate";
import {
  collectPayload,
  errorFor,
  isDirty,
  mapSchemaIssues,
  validateField,
  validateFields,
  validateWithSchema,
  type FieldDef,
} from "../../src/form-dialog/validate";

const FIELDS: FieldDef[] = [
  { key: "name", label: "名称", type: "text", required: true, validation: { minLength: 2 } },
  { key: "port", label: "端口", type: "number", validation: { min: 1, max: 65_535 } },
  { key: "tls", label: "TLS", type: "boolean" },
  { key: "notes", label: "备注", type: "text", visibleWhen: (values) => values.tls === true },
];

test("required, minLength and number range produce messages", () => {
  assert.equal(validateField(FIELDS[0] as FieldDef, "", {}), "名称不能为空");
  assert.equal(validateField(FIELDS[0] as FieldDef, "a", {}), "名称至少 2 个字符");
  assert.equal(validateField(FIELDS[1] as FieldDef, 70_000, {}), "端口不能大于 65535");
  assert.equal(validateField(FIELDS[1] as FieldDef, 0, {}), "端口不能小于 1");
  assert.equal(validateField(FIELDS[1] as FieldDef, "", {}), null, "optional empty is valid");
});

test("hidden fields are neither validated nor submitted", () => {
  const errors = validateFields(FIELDS, { name: "ok", tls: false, notes: "" });
  assert.deepEqual(errors, {});
  const payload = collectPayload(FIELDS, { name: "ok", tls: false, notes: "secret" });
  assert.deepEqual(payload, { name: "ok", tls: false });
});

test("visibleWhen reveals a field and its rules apply", () => {
  const field: FieldDef = {
    key: "reason",
    label: "原因",
    type: "text",
    required: true,
    visibleWhen: (values) => values.mode === "delete",
  };
  assert.equal(validateField(field, "", { mode: "edit" }), null);
  assert.equal(validateField(field, "", { mode: "delete" }), "原因不能为空");
});

test("array fields validate each item and key errors as field.index.sub", () => {
  const fields: FieldDef[] = [
    {
      key: "tags",
      label: "标签",
      type: "array",
      minItems: 1,
      fields: [{ key: "value", label: "值", type: "text", required: true }],
    },
  ];
  const errors = validateFields(fields, { tags: [{ value: "" }, { value: "ok" }] });
  assert.equal(errors["tags.0.value"], "值不能为空");
  assert.equal(errorFor(errors, "tags"), "值不能为空");
});

test("collectPayload coerces numbers, booleans and nested arrays", () => {
  const fields: FieldDef[] = [
    { key: "port", label: "端口", type: "number" },
    { key: "tls", label: "TLS", type: "boolean" },
    { key: "tags", label: "标签", type: "array", fields: [{ key: "value", label: "值", type: "text" }] },
    { key: "locked", label: "锁定", type: "text", disabled: true },
  ];
  const payload = collectPayload(fields, {
    port: "8080",
    tls: 1,
    tags: [{ value: "a" }],
    locked: "should-not-submit",
  });
  assert.deepEqual(payload, { port: 8080, tls: true, tags: [{ value: "a" }] });
});

test("collectPayload drops empty optional strings but keeps empty arrays", () => {
  const fields: FieldDef[] = [
    { key: "note", label: "备注", type: "text" },
    { key: "tags", label: "标签", type: "array" },
  ];
  assert.deepEqual(collectPayload(fields, { note: "", tags: [] }), { tags: [] });
});

test("isDirty compares serialised values", () => {
  assert.equal(isDirty({ a: 1 }, { a: 1 }), false);
  assert.equal(isDirty({ a: 1 }, { a: 2 }), true);
  assert.equal(isDirty({ a: [1] }, { a: [1, 2] }), true);
});

test("schema issues map to dotted field keys and first message wins", () => {
  const errors = mapSchemaIssues({
    issues: [
      { path: ["tags", 0, "value"], message: "太短" },
      { path: ["tags", 0, "value"], message: "重复" },
      { path: ["name"], message: "必填" },
      { message: "root only" },
    ],
  });
  assert.deepEqual(errors, { "tags.0.value": "太短", name: "必填" });
});

test("validateWithSchema returns parsed data or mapped errors", () => {
  const schema = {
    safeParse: (value: unknown) =>
      typeof value === "object" && value !== null && "name" in value
        ? { success: true as const, data: { ...(value as object), normalised: true } }
        : { success: false as const, error: { issues: [{ path: ["name"], message: "必填" }] } },
  };
  assert.deepEqual(validateWithSchema(schema, { name: "x" }).data, { name: "x", normalised: true });
  assert.deepEqual(validateWithSchema(schema, {}).errors, { name: "必填" });
  assert.deepEqual(validateWithSchema(undefined, {}), { valid: true, errors: {} });
});

test("async validator ignores a stale response that resolves after a newer run", async () => {
  const timers: Array<{ fn: () => void; cleared: boolean }> = [];
  const validator = createAsyncValidator({
    debounceMs: 10,
    setTimer: (fn) => {
      const entry = { fn, cleared: false };
      timers.push(entry);
      return timers.length - 1;
    },
    clearTimer: (handle) => {
      const entry = timers[handle as number];
      if (entry) entry.cleared = true;
    },
  });

  let resolveFirst: (value: string | null) => void = () => undefined;
  const first = new Promise<string | null>((resolve) => {
    resolveFirst = resolve;
  });
  validator.run("name", "a", {}, () => first);
  assert.equal(validator.get("name").pending, true);

  // Second keystroke supersedes the first before its response lands.
  validator.run("name", "ab", {}, async () => null);
  assert.equal(timers[0]?.cleared, true);

  // Even if the superseded request still fires and resolves late, it must lose.
  timers[0]?.fn();
  resolveFirst("stale error");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(validator.get("name"), { pending: true, error: null });

  timers[1]?.fn();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(validator.get("name"), { pending: false, error: null });
  assert.equal(validator.isBlocked(), false);
});

test("async validator reports errors and blocks submit", async () => {
  const validator = createAsyncValidator({
    debounceMs: 0,
    setTimer: (fn) => {
      fn();
      return 1;
    },
    clearTimer: () => undefined,
  });
  validator.run("slug", "taken", {}, async () => "已被占用");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(validator.get("slug"), { pending: false, error: "已被占用" });
  assert.equal(validator.isBlocked(), true);
  validator.reset();
  assert.equal(validator.isBlocked(), false);
  assert.deepEqual(validator.states(), {});
});
