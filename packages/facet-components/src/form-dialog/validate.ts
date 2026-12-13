/**
 * Form validation, visibility and payload shaping — the parts of FormDialog
 * that are worth testing without a DOM.
 *
 * The component stays dumb and asks these functions two questions: "which of
 * these fields are visible right now?" and "what exactly will be submitted?".
 * Hidden fields are dropped from both validation and payload, which is the rule
 * that makes `visibleWhen` safe rather than cosmetic.
 */

import type { ReactNode } from "react";

export type FieldType =
  | "text"
  | "textarea"
  | "select"
  | "number"
  | "date"
  | "boolean"
  | "file"
  | "array";

export interface FieldOption {
  label: ReactNode;
  value: string;
  disabled?: boolean;
}

export interface FieldValidation {
  pattern?: string | RegExp;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  /** Overrides the generated message for the first failing rule. */
  message?: string;
}

export interface FieldDef {
  key: string;
  label: ReactNode;
  type: FieldType;
  placeholder?: string;
  help?: ReactNode;
  required?: boolean;
  validation?: FieldValidation;
  options?: FieldOption[];
  visibleWhen?: (values: FormValues) => boolean;
  asyncValidate?: (value: unknown, values: FormValues) => Promise<string | null>;
  /** `type: "array"` — the shape of one repeatable item. */
  fields?: FieldDef[];
  itemLabel?: (index: number) => ReactNode;
  addLabel?: ReactNode;
  minItems?: number;
  maxItems?: number;
  disabled?: boolean;
  colSpan?: 1 | 2;
  testId?: string;
}

export type FormValues = Record<string, unknown>;
export type FormErrors = Record<string, string>;

/** One issue as Zod (and friends) report it. */
export interface SchemaIssue {
  path?: Array<string | number>;
  message?: string;
}

export interface SchemaError {
  issues?: SchemaIssue[];
}

/** Minimal structural slice of a Zod schema — no import, no version lock. */
export interface SchemaLike {
  safeParse: (value: unknown) => {
    success: boolean;
    data?: unknown;
    error?: SchemaError;
  };
}

export function labelText(field: FieldDef): string {
  return typeof field.label === "string" ? field.label : field.key;
}

export function isFieldVisible(field: FieldDef, values: FormValues): boolean {
  return field.visibleWhen ? field.visibleWhen(values) : true;
}

/** Visible fields, in declaration order; recursion stops at hidden parents. */
export function visibleFields(fields: readonly FieldDef[], values: FormValues): FieldDef[] {
  return fields.filter((field) => isFieldVisible(field, values));
}

/** Values for every declared field (arrays start empty), used for new forms. */
export function emptyValues(fields: readonly FieldDef[]): FormValues {
  const out: FormValues = {};
  for (const field of fields) {
    switch (field.type) {
      case "boolean":
        out[field.key] = false;
        break;
      case "array":
        out[field.key] = [];
        break;
      case "number":
        out[field.key] = "";
        break;
      default:
        out[field.key] = "";
    }
  }
  return out;
}

function emptyish(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** One field's message, or `null`. Rule order is required → type → range. */
export function validateField(field: FieldDef, value: unknown, values: FormValues): string | null {
  if (!isFieldVisible(field, values)) return null;
  const name = labelText(field);

  if (field.required && emptyish(value) && field.type !== "boolean") {
    return field.validation?.message ?? `${name}不能为空`;
  }
  if (emptyish(value)) return null;

  const rules = field.validation ?? {};

  if (field.type === "number" && typeof value !== "number" && value !== "") {
    const parsed = Number(value);
    if (Number.isNaN(parsed)) return `${name}必须是数字`;
    value = parsed;
  }

  if (typeof value === "string") {
    if (rules.minLength !== undefined && value.length < rules.minLength) {
      return rules.message ?? `${name}至少 ${rules.minLength} 个字符`;
    }
    if (rules.maxLength !== undefined && value.length > rules.maxLength) {
      return rules.message ?? `${name}最多 ${rules.maxLength} 个字符`;
    }
    if (rules.pattern) {
      const pattern = typeof rules.pattern === "string" ? new RegExp(rules.pattern) : rules.pattern;
      if (!pattern.test(value)) return rules.message ?? `${name}格式不正确`;
    }
  }

  if (typeof value === "number") {
    if (rules.min !== undefined && value < rules.min) return rules.message ?? `${name}不能小于 ${rules.min}`;
    if (rules.max !== undefined && value > rules.max) return rules.message ?? `${name}不能大于 ${rules.max}`;
  }

  if (field.type === "array") {
    const items = Array.isArray(value) ? value : [];
    if (field.minItems !== undefined && items.length < field.minItems) {
      return `${name}至少 ${field.minItems} 项`;
    }
    if (field.maxItems !== undefined && items.length > field.maxItems) {
      return `${name}最多 ${field.maxItems} 项`;
    }
    const nested = field.fields ?? [];
    for (let index = 0; index < items.length; index += 1) {
      const item = (items[index] ?? {}) as FormValues;
      for (const child of nested) {
        const message = validateField(child, item[child.key], item);
        if (message) return `${name}第 ${index + 1} 项：${message}`;
      }
    }
  }

  return null;
}

/** All visible-field errors. Array items are keyed `field.index.subfield`. */
export function validateFields(fields: readonly FieldDef[], values: FormValues): FormErrors {
  const errors: FormErrors = {};
  for (const field of fields) {
    if (!isFieldVisible(field, values)) continue;
    if (field.type === "array") {
      // Array-level rules stay on the field key; item rules use dotted keys, so
      // the component can put a message under the exact row that failed.
      const items = Array.isArray(values[field.key]) ? (values[field.key] as FormValues[]) : [];
      if (field.minItems !== undefined && items.length < field.minItems) {
        errors[field.key] = `${labelText(field)}至少 ${field.minItems} 项`;
        continue;
      }
      if (field.maxItems !== undefined && items.length > field.maxItems) {
        errors[field.key] = `${labelText(field)}最多 ${field.maxItems} 项`;
        continue;
      }
      const nested = field.fields ?? [];
      items.forEach((item, index) => {
        for (const child of nested) {
          const childMessage = validateField(child, item?.[child.key], item ?? {});
          if (childMessage) errors[`${field.key}.${index}.${child.key}`] = childMessage;
        }
      });
      continue;
    }
    const message = validateField(field, values[field.key], values);
    if (message) errors[field.key] = message;
  }
  return errors;
}

function coerce(field: FieldDef, value: unknown): unknown {
  switch (field.type) {
    case "number": {
      if (value === "" || value === undefined || value === null) return undefined;
      const parsed = typeof value === "number" ? value : Number(value);
      return Number.isNaN(parsed) ? undefined : parsed;
    }
    case "boolean":
      return Boolean(value);
    case "array": {
      const items = Array.isArray(value) ? (value as FormValues[]) : [];
      const nested = field.fields ?? [];
      return items.map((item) => collectPayload(nested, item ?? {}));
    }
    case "text":
    case "textarea":
    case "date":
    case "select":
      // An untouched text input is not a submitted empty string.
      if (value === undefined || value === null || value === "") return undefined;
      return String(value);
    default:
      return value;
  }
}

/** Submit shape: visible fields only, coerced, empty optional values dropped. */
export function collectPayload(fields: readonly FieldDef[], values: FormValues): FormValues {
  const out: FormValues = {};
  for (const field of fields) {
    if (!isFieldVisible(field, values)) continue;
    if (field.disabled) continue;
    const raw = values[field.key];
    if (field.type === "boolean") {
      out[field.key] = Boolean(raw);
      continue;
    }
    const value = coerce(field, raw);
    if (value === undefined) {
      if (field.type === "array") out[field.key] = [];
      continue;
    }
    out[field.key] = value;
  }
  return out;
}

/** Deep-ish comparison good enough for form values (arrays of flat objects). */
export function isDirty(initial: FormValues, current: FormValues): boolean {
  return JSON.stringify(initial ?? {}) !== JSON.stringify(current ?? {});
}

/** Map `safeParse` issues onto field keys (`tags.0.value`). */
export function mapSchemaIssues(error: SchemaError | undefined): FormErrors {
  const out: FormErrors = {};
  for (const issue of error?.issues ?? []) {
    const path = issue.path ?? [];
    if (path.length === 0) continue;
    const key = path.map((part) => String(part)).join(".");
    if (!out[key]) out[key] = issue.message ?? "校验失败";
  }
  return out;
}

export interface SchemaResult {
  valid: boolean;
  errors: FormErrors;
  data?: unknown;
}

/** Zod (or anything with `safeParse`) on top of the local rules. */
export function validateWithSchema(schema: SchemaLike | undefined, payload: FormValues): SchemaResult {
  if (!schema) return { valid: true, errors: {} };
  const result = schema.safeParse(payload);
  if (result.success) return { valid: true, errors: {}, data: result.data };
  return { valid: false, errors: mapSchemaIssues(result.error) };
}

/** First error message for a field, including indexed array errors. */
export function errorFor(errors: FormErrors, key: string): string | undefined {
  if (errors[key]) return errors[key];
  const prefix = `${key}.`;
  const found = Object.keys(errors).find((entry) => entry.startsWith(prefix));
  return found ? errors[found] : undefined;
}
