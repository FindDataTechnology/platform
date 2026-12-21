/**
 * FormDialog — a create/edit dialog generated from a field list.
 *
 * The host declares fields and a submit handler; the component owns values,
 * dirty tracking, per-field errors, async uniqueness checks, array items and the
 * dialog shell (focus trap, Escape, sizing). Zod is accepted structurally
 * (`safeParse`), so the package does not depend on it, and its issues land on
 * the same per-field error slots as the built-in rules.
 */

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Button, IconButton } from "../internal/button";
import { Icon } from "../internal/icons";
import { MotionStyles, keyframe } from "../internal/motion";
import { cx, font, mergeStyle, radius, sp, v } from "../internal/theme";
import type { DialogSize } from "../internal/types";
import { createAsyncValidator } from "./async-validate";
import {
  collectPayload,
  emptyValues,
  errorFor,
  isDirty,
  isFieldVisible,
  validateField,
  validateFields,
  validateWithSchema,
  type FieldDef,
  type FormErrors,
  type FormValues,
  type SchemaLike,
} from "./validate";

export type { FieldDef, FieldType, FormErrors, FormValues, SchemaLike } from "./validate";
export {
  collectPayload,
  emptyValues,
  isDirty,
  validateField,
  validateFields,
  validateWithSchema,
} from "./validate";

export interface FormDialogHandle {
  reset: () => void;
  submit: () => void;
  focus: () => void;
}

export interface FormDialogProps {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  fields: readonly FieldDef[];
  initialValues?: FormValues;
  /** Zod-compatible schema; issues merge with local field errors. */
  schema?: SchemaLike;
  onSubmit: (values: FormValues) => Promise<unknown> | unknown;
  onSuccess?: (response: unknown) => void;
  onCancel: () => void;
  size?: DialogSize;
  submitLabel?: ReactNode;
  cancelLabel?: ReactNode;
  pendingLabel?: ReactNode;
  /** Host-side submit error (e.g. the 409 from the API). */
  submitError?: ReactNode;
  onDismissSubmitError?: () => void;
  /** Show a "重置" button once the form is dirty. */
  showReset?: boolean;
  resetOnClose?: boolean;
  disabled?: boolean;
  footerExtra?: ReactNode;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  labels?: {
    pendingValidate?: string;
    reset?: string;
    arrayAdd?: string;
    arrayRemove?: string;
    arrayUp?: string;
    arrayDown?: string;
  };
}

function mergeInitial(fields: readonly FieldDef[], initialValues: FormValues | undefined): FormValues {
  const base = emptyValues(fields);
  if (!initialValues) return base;
  for (const [key, value] of Object.entries(initialValues)) {
    base[key] = Array.isArray(value) ? value.map((item) => ({ ...(item as FormValues) })) : value;
  }
  return base;
}

const SIZE_VAR: Record<DialogSize, string> = {
  sm: "var(--fc-dialog-width-sm)",
  md: "var(--fc-dialog-width-md)",
  lg: "var(--fc-dialog-width-lg)",
  xl: "var(--fc-dialog-width-xl)",
  full: "var(--fc-dialog-width-full)",
};

const INPUT: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: "var(--fc-input-height)",
  padding: `0 var(--fc-input-padding-x)`,
  borderRadius: v("input-radius"),
  border: `1px solid ${v("input-border")}`,
  background: v("input-bg"),
  color: v("input-color"),
  ...font("md"),
  boxSizing: "border-box",
};

export const FormDialog = forwardRef<FormDialogHandle, FormDialogProps>(function FormDialog(
  {
    open,
    title,
    description,
    fields,
    initialValues,
    schema,
    onSubmit,
    onSuccess,
    onCancel,
    size = "md",
    submitLabel,
    cancelLabel,
    pendingLabel,
    submitError,
    onDismissSubmitError,
    showReset = false,
    resetOnClose = true,
    disabled = false,
    footerExtra,
    className,
    style,
    testId,
    labels,
  },
  ref
) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLDivElement>(null);
  const validator = useMemo(() => createAsyncValidator({ debounceMs: 300 }), []);
  const asyncStates = useSyncExternalStore(
    (listener) => validator.subscribe(listener),
    () => validator.states(),
    () => validator.states()
  );

  const [initial, setInitial] = useState<FormValues>(() => mergeInitial(fields, initialValues));
  const [values, setValues] = useState<FormValues>(() => mergeInitial(fields, initialValues));
  const [errors, setErrors] = useState<FormErrors>({});
  const [, setTouched] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [localSubmitError, setLocalSubmitError] = useState<string | null>(null);

  // Opening a dialog always starts from the values it was opened with.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-seeding only on open/close; fresh props on every render would erase typing
  useEffect(() => {
    if (!open) {
      if (resetOnClose) {
        const fresh = mergeInitial(fields, initialValues);
        setInitial(fresh);
        setValues(fresh);
        setErrors({});
        setTouched({});
        setLocalSubmitError(null);
        validator.reset();
      }
      return;
    }
    const fresh = mergeInitial(fields, initialValues);
    setInitial(fresh);
    setValues(fresh);
    setErrors({});
    setTouched({});
    setLocalSubmitError(null);
    validator.reset();
  }, [open]);


  const asyncBlocked = Object.values(asyncStates).some((state) => state.pending || Boolean(state.error));
  const dirty = isDirty(initial, values);

  const valuesRef = useRef<FormValues>(values);
  valuesRef.current = values;

  /** One synchronous write: value, its error, and its async check. */
  const commit = useCallback(
    (field: FieldDef, next: unknown) => {
      const nextValues = { ...valuesRef.current, [field.key]: next };
      valuesRef.current = nextValues;
      setValues(nextValues);

      const message = validateField(field, next, nextValues);
      setErrors((current) => {
        if (!message && !current[field.key]) return current;
        const copy = { ...current };
        if (message) copy[field.key] = message;
        else delete copy[field.key];
        return copy;
      });

      if (field.asyncValidate) {
        validator.run(field.key, next, nextValues, field.asyncValidate);
      }
      if (field.type === "text" || field.type === "textarea") {
        setTouched((current) => (current[field.key] ? current : { ...current, [field.key]: true }));
      }
    },
    [validator]
  );

  const reset = useCallback(() => {
    setValues(initial);
    setErrors({});
    setTouched({});
    setLocalSubmitError(null);
    validator.reset();
  }, [initial, validator]);

  const submit = useCallback(async () => {
    const localErrors = validateFields(fields, values);
    const payload = collectPayload(fields, values);
    const schemaResult = validateWithSchema(schema, payload);
    const merged: FormErrors = { ...localErrors, ...schemaResult.errors };
    setErrors(merged);
    setTouched((current) => {
      const next = { ...current };
      for (const field of fields) next[field.key] = true;
      return next;
    });
    if (Object.keys(merged).length > 0) return;
    if (asyncBlocked) return;
    if (disabled) return;

    setSubmitting(true);
    setLocalSubmitError(null);
    try {
      const response = await onSubmit((schemaResult.data as FormValues | undefined) ?? payload);
      onSuccess?.(response);
    } catch (error) {
      setLocalSubmitError(error instanceof Error ? error.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  }, [asyncBlocked, disabled, fields, onSuccess, onSubmit, schema, values]);

  useImperativeHandle(ref, () => ({ reset, submit: () => void submit(), focus: () => (firstFieldRef.current?.querySelector("input,select,textarea") as HTMLElement | null)?.focus() }), [reset, submit]);

  if (!open) return null;

  const renderControl = (
    field: FieldDef,
    value: unknown,
    onChange: (next: unknown) => void,
    errorKey = field.key,
    controlId?: string
  ) => {
    const invalid = Boolean(errorFor(errors, errorKey));
    const fieldDisabled = field.disabled || disabled;
    const border = invalid
      ? `1px solid ${v("error-color")}`
      : `1px solid ${v("input-border")}`;

    switch (field.type) {
      case "textarea":
        return (
          <textarea
            id={controlId}
            value={String(value ?? "")}
            placeholder={field.placeholder}
            disabled={fieldDisabled}
            rows={3}
            onChange={(event) => onChange(event.target.value)}
            data-testid={field.testId}
            style={mergeStyle(INPUT, { height: "auto", padding: sp(1), border, resize: "vertical" })}
          />
        );
      case "select":
        return (
          <select
            id={controlId}
            value={String(value ?? "")}
            disabled={fieldDisabled}
            onChange={(event) => onChange(event.target.value)}
            data-testid={field.testId}
            style={mergeStyle(INPUT, { border, cursor: fieldDisabled ? "not-allowed" : "pointer" })}
          >
            <option value="">{field.placeholder ?? "请选择"}</option>
            {(field.options ?? []).map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {typeof option.label === "string" ? option.label : option.value}
              </option>
            ))}
          </select>
        );
      case "number":
        return (
          <input
            id={controlId}
            type="number"
            value={value === undefined || value === null ? "" : String(value)}
            placeholder={field.placeholder}
            disabled={fieldDisabled}
            onChange={(event) => onChange(event.target.value === "" ? "" : Number(event.target.value))}
            data-testid={field.testId}
            style={mergeStyle(INPUT, { border })}
          />
        );
      case "date":
        return (
          <input
            id={controlId}
            type="date"
            value={String(value ?? "")}
            disabled={fieldDisabled}
            onChange={(event) => onChange(event.target.value)}
            data-testid={field.testId}
            style={mergeStyle(INPUT, { border })}
          />
        );
      case "boolean":
        return (
          <label style={{ display: "inline-flex", alignItems: "center", gap: sp(1), cursor: fieldDisabled ? "not-allowed" : "pointer" }}>
            <input
              type="checkbox"
              checked={Boolean(value)}
              disabled={fieldDisabled}
              onChange={(event) => onChange(event.target.checked)}
              data-testid={field.testId}
            />
            <span style={{ color: v("input-color"), ...font("md") }}>
              {typeof field.help === "string" ? field.help : "启用"}
            </span>
          </label>
        );
      case "file":
        return (
          <input
            type="file"
            disabled={fieldDisabled}
            onChange={(event) => onChange(event.target.files?.[0] ?? null)}
            data-testid={field.testId}
            style={mergeStyle(INPUT, { height: "auto", padding: sp(0.75), border })}
          />
        );
      case "array": {
        const items = Array.isArray(value) ? (value as FormValues[]) : [];
        const nested = field.fields ?? [];
        const setItem = (index: number, key: string, next: unknown) => {
          const copy = items.map((item) => ({ ...item }));
          copy[index] = { ...(copy[index] ?? {}), [key]: next };
          onChange(copy);
        };
        const move = (index: number, delta: number) => {
          const target = index + delta;
          if (target < 0 || target >= items.length) return;
          const copy = [...items];
          const [moved] = copy.splice(index, 1);
          copy.splice(target, 0, moved as FormValues);
          onChange(copy);
        };
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: sp(1) }} data-testid={field.testId}>
            {items.map((item, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no stable id and are controlled; content keys would remount inputs on every keystroke
              <div key={index}
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr auto",
                  gap: sp(1),
                  alignItems: "start",
                  padding: v("array-item-padding"),
                  border: `1px solid ${v("array-item-border")}`,
                  borderRadius: v("array-item-radius"),
                  background: v("array-item-bg"),
                }}
              >
                <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: sp(1) }}>
                  {nested.map((child) => (
                    <label key={child.key} style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                      <span style={{ color: v("label-color"), ...font("xs") }}>{child.label}</span>
                      {renderControl(
                        child,
                        item?.[child.key],
                        (next) => setItem(index, child.key, next),
                        `${field.key}.${index}.${child.key}`,
                        `${titleId}-${field.key}-${index}-${child.key}`
                      )}
                    </label>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 2 }}>
                  <IconButton
                    label={labels?.arrayUp ?? "上移"}
                    icon={<Icon name="arrow-up" size={12} />}
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                  />
                  <IconButton
                    label={labels?.arrayDown ?? "下移"}
                    icon={<Icon name="arrow-down" size={12} />}
                    onClick={() => move(index, 1)}
                    disabled={index === items.length - 1}
                  />
                  <IconButton
                    label={labels?.arrayRemove ?? "删除"}
                    icon={<Icon name="close" size={12} />}
                    onClick={() => onChange(items.filter((_, position) => position !== index))}
                  />
                </div>
              </div>
            ))}
            <div>
              <Button
                size="sm"
                variant="secondary"
                icon={<Icon name="plus" size={12} />}
                disabled={field.maxItems !== undefined && items.length >= field.maxItems}
                onClick={() => onChange([...items, ...(field.fields ? [emptyValues(field.fields)] : [{}])])}
              >
                {field.addLabel ?? labels?.arrayAdd ?? "添加一项"}
              </Button>
            </div>
          </div>
        );
      }
      default:
        return (
          <input
            id={controlId}
            type="text"
            value={String(value ?? "")}
            placeholder={field.placeholder}
            disabled={fieldDisabled}
            onChange={(event) => onChange(event.target.value)}
            onBlur={() => setTouched((current) => ({ ...current, [field.key]: true }))}
            data-testid={field.testId}
            style={mergeStyle(INPUT, { border })}
          />
        );
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next || submitting) return;
        onCancel();
      }}
      modal
    >
      <Dialog.Portal>
        <MotionStyles />
        <Dialog.Backdrop
          data-fc="dialog-overlay"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: v("z-dialog"),
            background: v("color-overlay"),
            animation: keyframe("fade-in"),
          }}
        />
        <Dialog.Popup
          ref={panelRef}
          aria-modal="true"
          initialFocus={firstFieldRef}
          finalFocus
          className={cx("fc-form-dialog", className)}
          data-fc="form-dialog"
          data-size={size}
          data-testid={testId}
          style={mergeStyle(
            {
              position: "fixed",
              top: "50%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              width: SIZE_VAR[size],
              maxWidth: "calc(100vw - 32px)",
              maxHeight: v("form-max-height"),
              display: "flex",
              flexDirection: "column",
              background: v("dialog-bg"),
              border: `1px solid ${v("dialog-border")}`,
              borderRadius: v("dialog-radius"),
              boxShadow: v("dialog-shadow"),
              animation: keyframe("dialog-in"),
              outline: "none",
            },
            style
          )}
        >
          <header
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: sp(2),
              padding: v("dialog-padding"),
              paddingBottom: sp(1),
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
              <Dialog.Title style={{ color: v("dialog-title-color"), ...font("lg", 600), margin: 0 }}>
                {title}
              </Dialog.Title>
              {description ? (
                <Dialog.Description style={{ color: v("dialog-desc-color"), ...font("md"), margin: 0 }}>
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close
              disabled={submitting}
              render={
                <IconButton
                  label="关闭"
                  icon={<Icon name="close" size={14} />}
                  testId={testId ? `${testId}-close` : undefined}
                />
              }
            />
          </header>

          <div
            style={{
              overflow: "auto",
              padding: `0 ${sp(3)} ${sp(2)}`,
              display: "flex",
              flexDirection: "column",
              gap: v("form-gap"),
            }}
          >
            {fields.map((field, index) => {
              if (!isFieldVisible(field, values)) return null;
              const error = errors[field.key];
              const asyncState = asyncStates[field.key];
              return (
                <div
                  key={field.key}
                  ref={index === 0 ? firstFieldRef : undefined}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: v("field-label-gap"),
                    gridColumn: field.colSpan === 2 ? "span 2" : undefined,
                  }}
                >
                  <label
                    htmlFor={`${titleId}-${field.key}`}
                    style={{ display: "flex", alignItems: "center", gap: 4, color: v("label-color"), ...font("sm", 500) }}
                  >
                    {field.label}
                    {field.required ? (
                      <span aria-hidden="true" style={{ color: v("required-color") }}>
                        *
                      </span>
                    ) : null}
                    {asyncState?.pending ? (
                      <span style={{ color: v("field-pending-color"), ...font("xs") }}>
                        {labels?.pendingValidate ?? "校验中…"}
                      </span>
                    ) : null}
                  </label>
                  {renderControl(
                    field,
                    values[field.key],
                    (next) => commit(field, next),
                    field.key,
                    `${titleId}-${field.key}`
                  )}
                  {field.help && field.type !== "boolean" ? (
                    <span style={{ color: v("help-color"), ...font("xs") }}>{typeof field.help === "string" ? field.help : " "}</span>
                  ) : null}
                  {error || asyncState?.error ? (
                    <span role="alert" style={{ color: v("error-color"), ...font("xs") }}>
                      {error ?? asyncState?.error}
                    </span>
                  ) : null}
                </div>
              );
            })}

            {localSubmitError || submitError ? (
              <div
                role="alert"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: sp(1),
                  padding: sp(1),
                  borderRadius: radius(1),
                  background: v("error-bg"),
                  border: `1px solid ${v("error-border")}`,
                  color: v("error-color"),
                  ...font("sm"),
                }}
              >
                <span>{localSubmitError ?? submitError}</span>
                {onDismissSubmitError ? (
                  <IconButton label="关闭" icon={<Icon name="close" size={12} />} onClick={onDismissSubmitError} />
                ) : null}
              </div>
            ) : null}
          </div>

          <footer
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: v("form-footer-gap"),
              padding: v("dialog-padding"),
              borderTop: `1px solid ${v("form-footer-border")}`,
              flexWrap: "wrap",
            }}
          >
            {footerExtra}
            {showReset && dirty ? (
              <Button variant="ghost" onClick={reset} disabled={submitting}>
                {labels?.reset ?? "重置"}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={onCancel} disabled={submitting}>
              {cancelLabel ?? "取消"}
            </Button>
            <Button
              variant="primary"
              loading={submitting}
              onClick={() => void submit()}
              disabled={disabled || asyncBlocked}
              testId={testId ? `${testId}-submit` : undefined}
            >
              {submitting ? (pendingLabel ?? "提交中…") : (submitLabel ?? "保存")}
            </Button>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
});
