/**
 * FilterBar — declarative filters, URL-synced, no page-level state.
 *
 * A page declares `filters`; the bar renders the right control per type,
 * debounces text, writes the URL, and shows removable pills for whatever is
 * active. `useFilterSync` owns the URL half, so the back button restores filters
 * for free. Advanced filters collapse and remember that choice per host
 * (`storageKey`).
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Select } from "@base-ui/react/select";
import { Icon } from "../internal/icons";
import { useFocus, useHover } from "../internal/interaction";
import { cx, font, mergeStyle, radius, sp, v } from "../internal/theme";
import type { FilterValues } from "../data-hooks/filter-sync";
import { useFilterSync } from "../data-hooks/index";
import type { DateRange, NumberRange } from "../data-hooks/query";
import {
  DEFAULT_DATE_PRESETS,
  DEFAULT_NUMBER_PRESETS,
  fromDateInput,
  presetRange,
  toDateInput,
} from "./presets";
import {
  activePills,
  defaultsOf,
  filterSpecsOf,
  optionCacheKey,
  sessionOptionCache,
  splitAdvanced,
  type FilterDef,
  type FilterOption,
  type FilterPreset,
  type PresetToken,
} from "./filters";

export type {
  ActivePill,
  FilterDef,
  FilterOption,
  FilterPreset,
  FilterType,
} from "./filters";
export type { PresetToken } from "./filters";
export {
  activePills,
  defaultsOf,
  displayValue,
  filterSpecsOf,
  hasValue,
  splitAdvanced,
} from "./filters";
export { DEFAULT_DATE_PRESETS, DEFAULT_NUMBER_PRESETS, presetRange, toDateInput } from "./presets";

export interface FilterBarLabels {
  clearAll?: ReactNode;
  advanced?: ReactNode;
  collapse?: ReactNode;
  all?: ReactNode;
  searchOptions?: string;
  loadingOptions?: string;
  emptyOptions?: string;
  presets?: ReactNode;
}

export interface FilterBarProps {
  filters: readonly FilterDef[];
  /** Controlled values. Omit to let the bar own them (and the URL). */
  value?: FilterValues;
  defaultValue?: FilterValues;
  onChange?: (values: FilterValues) => void;
  /** Mirror values into `location.search`; default `true`. */
  urlSync?: boolean;
  syncMode?: "push" | "replace";
  debounceMs?: number;
  /** localStorage key for the advanced section state. Defaults to the bar's id. */
  storageKey?: string;
  labels?: FilterBarLabels;
  showPills?: boolean;
  showClear?: boolean;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

const INPUT_STYLE: CSSProperties = {
  height: "var(--fc-filter-input-height)",
  padding: `0 var(--fc-filter-input-padding-x)`,
  borderRadius: v("filter-input-radius"),
  border: `1px solid ${v("filter-input-border")}`,
  background: v("filter-input-bg"),
  color: v("filter-input-color"),
  ...font("sm"),
  minWidth: 0,
};

function readExpanded(storageKey: string | undefined, fallback: boolean): boolean {
  if (!storageKey || typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    return raw === null ? fallback : raw === "1";
  } catch {
    return fallback;
  }
}

function writeExpanded(storageKey: string | undefined, value: boolean): void {
  if (!storageKey || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, value ? "1" : "0");
  } catch {
    /* private mode — collapse state simply stops persisting */
  }
}

/* ────────────────────────────── text control ───────────────────────────── */

function TextFilter({
  def,
  value,
  debounceMs,
  onCommit,
}: {
  def: FilterDef;
  value: unknown;
  debounceMs: number;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(String(value ?? ""));
  const sentRef = useRef(String(value ?? ""));
  const delay = def.debounceMs ?? debounceMs;

  // biome-ignore lint/correctness/useExhaustiveDependencies: react to external changes only; adding draft would feed local typing back in
  useEffect(() => {
    const external = String(value ?? "");
    if (external !== sentRef.current && external !== draft) {
      setDraft(external);
      sentRef.current = external;
    }
  }, [value]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: onCommit/value are deliberately omitted so parent re-renders don't reset the debounce
  useEffect(() => {
    const external = String(value ?? "");
    if (draft === external) return;
    const timer = setTimeout(() => {
      sentRef.current = draft;
      onCommit(draft);
    }, delay);
    return () => clearTimeout(timer);
  }, [draft, delay]);

  return (
    <input
      type="text"
      aria-label={typeof def.label === "string" ? def.label : def.key}
      value={draft}
      placeholder={def.placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          sentRef.current = draft;
          onCommit(draft);
        }
      }}
      onBlur={() => {
        if (draft !== sentRef.current) {
          sentRef.current = draft;
          onCommit(draft);
        }
      }}
      data-testid={def.testId}
      style={mergeStyle(INPUT_STYLE, { width: def.width ?? 180 })}
    />
  );
}

/* ─────────────────────────────── option lists ──────────────────────────── */

function useAsyncOptions(def: FilterDef): {
  options: FilterOption[];
  loading: boolean;
  search: string;
  setSearch: (value: string) => void;
} {
  const [options, setOptions] = useState<FilterOption[]>(def.options ?? []);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => {
    setOptions(def.options ?? []);
  }, [def.options]);

  useEffect(() => {
    if (!def.asyncOptions) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const cacheKey = optionCacheKey(def.key, search);
      const cached = sessionOptionCache.get(cacheKey);
      if (cached) {
        setOptions(cached);
        return;
      }
      setLoading(true);
      def
        .asyncOptions?.(search)
        .then((next) => {
          sessionOptionCache.set(cacheKey, next);
          if (!cancelled) setOptions(next);
        })
        .catch(() => {
          if (!cancelled) setOptions([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [def, def.asyncOptions, search]);

  return { options, loading, search, setSearch };
}

const MENU_ITEM_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: sp(1),
  padding: `var(--fc-menu-item-padding-y) var(--fc-menu-item-padding-x)`,
  borderRadius: v("radius-sm"),
  whiteSpace: "nowrap",
  outline: "none",
  ...font("sm"),
};

const MENU_POPUP_STYLE: CSSProperties = {
  zIndex: v("z-menu"),
  background: v("menu-bg"),
  border: `1px solid ${v("menu-border")}`,
  borderRadius: v("menu-radius"),
  boxShadow: v("menu-shadow"),
  padding: `var(--fc-menu-padding-y)`,
  minWidth: 160,
};

function optionText(option: FilterOption): string {
  return typeof option.label === "string" ? option.label : option.value;
}

function SelectFilter({
  def,
  value,
  onCommit,
  labels,
}: {
  def: FilterDef;
  value: unknown;
  onCommit: (value: string | undefined) => void;
  labels?: FilterBarLabels;
}) {
  const { options, loading, setSearch } = useAsyncOptions(def);
  const selected = value === undefined || value === null ? "" : String(value);
  const labelText = typeof def.label === "string" ? def.label : def.key;

  if (def.asyncOptions) {
    return (
      <Combobox.Root
        value={selected}
        onValueChange={(next) => onCommit(next === null || next === "" ? undefined : String(next))}
        onInputValueChange={setSearch}
        filter={null}
      >
        <Combobox.Input
          placeholder={labels?.searchOptions ?? "搜索…"}
          aria-label={`${labelText} 搜索`}
          aria-busy={loading ? true : undefined}
          data-testid={def.testId}
          style={mergeStyle(INPUT_STYLE, { width: def.width ?? 180 })}
        />
        <Combobox.Portal>
          <Combobox.Positioner side="bottom" align="start" sideOffset={6}>
            <Combobox.Popup style={MENU_POPUP_STYLE}>
              <Combobox.List style={{ display: "flex", flexDirection: "column", gap: v("menu-item-gap") }}>
                {options.map((option) => (
                  <Combobox.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                    style={{
                      ...MENU_ITEM_STYLE,
                      color: option.disabled ? v("menu-item-disabled-color") : v("menu-item-color"),
                      cursor: option.disabled ? "not-allowed" : "pointer",
                      opacity: option.disabled ? 0.6 : 1,
                    }}
                  >
                    <span style={{ flex: 1 }}>
                      {optionText(option)}
                      {option.count !== undefined ? ` (${option.count})` : ""}
                    </span>
                  </Combobox.Item>
                ))}
                {options.length === 0 ? (
                  <Combobox.Empty
                    style={{
                      ...MENU_ITEM_STYLE,
                      color: v("menu-item-disabled-color"),
                    }}
                  >
                    {loading ? (labels?.loadingOptions ?? "加载中…") : (labels?.emptyOptions ?? "无匹配项")}
                  </Combobox.Empty>
                ) : null}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    );
  }

  return (
    <Select.Root
      value={selected}
      onValueChange={(next) => onCommit(next === null || next === "" ? undefined : String(next))}
    >
      <Select.Trigger
        aria-label={labelText}
        aria-busy={loading || undefined}
        data-testid={def.testId}
        style={mergeStyle(INPUT_STYLE, {
          width: def.width ?? 160,
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: sp(0.5),
        })}
      >
        <Select.Value
          placeholder={def.placeholder ?? (typeof labels?.all === "string" ? labels.all : "全部")}
        >
          {(current) => {
            if (current === null || current === "") return null;
            const option = options.find((entry) => entry.value === current);
            return option ? optionText(option) : String(current);
          }}
        </Select.Value>
        <Select.Icon>
          <Icon name="chevron-down" size={12} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner side="bottom" align="start" sideOffset={6}>
          <Select.Popup style={MENU_POPUP_STYLE}>
            <Select.List style={{ display: "flex", flexDirection: "column", gap: v("menu-item-gap") }}>
              <Select.Item
                value=""
                style={{ ...MENU_ITEM_STYLE, color: v("menu-item-color"), cursor: "pointer" }}
              >
                <Select.ItemText>
                  {def.placeholder ?? (typeof labels?.all === "string" ? labels.all : "全部")}
                </Select.ItemText>
              </Select.Item>
              {options.map((option) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  style={{
                    ...MENU_ITEM_STYLE,
                    color: option.disabled ? v("menu-item-disabled-color") : v("menu-item-color"),
                    cursor: option.disabled ? "not-allowed" : "pointer",
                    opacity: option.disabled ? 0.6 : 1,
                  }}
                >
                  <Select.ItemText>
                    {optionText(option)}
                    {option.count !== undefined ? ` (${option.count})` : ""}
                  </Select.ItemText>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

function MultiSelectFilter({
  def,
  value,
  onCommit,
}: {
  def: FilterDef;
  value: unknown;
  onCommit: (value: string[]) => void;
}) {
  const { options } = useAsyncOptions(def);
  const selected = Array.isArray(value) ? value.map(String) : [];
  const toggle = (entry: string) => {
    onCommit(selected.includes(entry) ? selected.filter((item) => item !== entry) : [...selected, entry]);
  };

  return (
    <div
      role="group"
      aria-label={typeof def.label === "string" ? def.label : def.key}
      data-testid={def.testId}
      style={{ display: "flex", flexWrap: "wrap", gap: sp(0.5), maxWidth: def.width ?? 320 }}
    >
      {options.map((option) => {
        const active = selected.includes(option.value);
        return (
          <OptionChip
            key={option.value}
            label={option.label}
            count={option.count}
            active={active}
            disabled={option.disabled}
            onClick={() => toggle(option.value)}
            testId={option.testId ?? (def.testId ? `${def.testId}-${option.value}` : undefined)}
          />
        );
      })}
    </div>
  );
}

function OptionChip({
  label,
  count,
  active,
  disabled,
  onClick,
  testId,
}: {
  label: ReactNode;
  count?: number;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  testId?: string;
}) {
  const [hovered, hoverHandlers] = useHover(disabled);
  const [focused, focusHandlers] = useFocus();
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      {...hoverHandlers}
      {...focusHandlers}
      data-checked={active ? "true" : "false"}
      data-testid={testId}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        height: "var(--fc-control-height-sm)",
        padding: `0 ${sp(1)}`,
        borderRadius: v("filter-pill-radius"),
        border: `1px solid ${active ? "transparent" : v("filter-input-border")}`,
        background: active
          ? v("filter-pill-bg")
          : hovered
            ? v("filter-preset-hover")
            : v("filter-preset-bg"),
        color: active ? v("filter-pill-color") : v("filter-preset-color"),
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.5 : 1,
        ...font("xs"),
        ...(focused ? { boxShadow: v("focus-ring") } : null),
      }}
    >
      {label}
      {count !== undefined ? <span style={{ opacity: 0.65 }}>({count})</span> : null}
    </button>
  );
}

/* ────────────────────────────── range controls ─────────────────────────── */

function DateRangeFilter({
  def,
  value,
  onCommit,
  labels,
}: {
  def: FilterDef;
  value: unknown;
  onCommit: (value: DateRange | undefined) => void;
  labels?: FilterBarLabels;
}) {
  const range = (value ?? {}) as Partial<DateRange>;
  const presets = def.presets ?? DEFAULT_DATE_PRESETS;

  const setEdge = (edge: "start" | "end", input: string) => {
    const next: DateRange = { start: range.start ?? null, end: range.end ?? null };
    next[edge] = fromDateInput(input, edge);
    if (!next.start && !next.end) onCommit(undefined);
    else onCommit(next);
  };

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: sp(0.5), flexWrap: "wrap" }} data-testid={def.testId}>
      <input
        type="date"
        aria-label={`${typeof def.label === "string" ? def.label : def.key} 开始`}
        value={toDateInput(range.start)}
        onChange={(event) => setEdge("start", event.target.value)}
        style={mergeStyle(INPUT_STYLE, { width: 140 })}
      />
      <span style={{ color: v("filter-label-color") }}>~</span>
      <input
        type="date"
        aria-label={`${typeof def.label === "string" ? def.label : def.key} 结束`}
        value={toDateInput(range.end)}
        onChange={(event) => setEdge("end", event.target.value)}
        style={mergeStyle(INPUT_STYLE, { width: 140 })}
      />
      <PresetRow
        presets={presets}
        onPick={(preset) => {
          const token = typeof preset.value === "string" ? (preset.value as PresetToken) : "custom";
          if (token === "custom") {
            onCommit({ start: range.start ?? null, end: range.end ?? null });
            return;
          }
          onCommit(presetRange(token));
        }}
        label={labels?.presets}
      />
    </div>
  );
}

function NumberRangeFilter({
  def,
  value,
  onCommit,
}: {
  def: FilterDef;
  value: unknown;
  onCommit: (value: NumberRange | undefined) => void;
}) {
  const range = (value ?? {}) as Partial<NumberRange>;
  const setEdge = (edge: "min" | "max", input: string) => {
    const parsed = input === "" ? null : Number(input);
    const next: NumberRange = { min: range.min ?? null, max: range.max ?? null };
    next[edge] = parsed === null || Number.isNaN(parsed) ? null : parsed;
    if (next.min === null && next.max === null) onCommit(undefined);
    else onCommit(next);
  };

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: sp(0.5), flexWrap: "wrap" }} data-testid={def.testId}>
      <input
        type="number"
        aria-label={`${typeof def.label === "string" ? def.label : def.key} 最小值`}
        value={range.min ?? ""}
        onChange={(event) => setEdge("min", event.target.value)}
        placeholder="≥"
        style={mergeStyle(INPUT_STYLE, { width: 84 })}
      />
      <span style={{ color: v("filter-label-color") }}>~</span>
      <input
        type="number"
        aria-label={`${typeof def.label === "string" ? def.label : def.key} 最大值`}
        value={range.max ?? ""}
        onChange={(event) => setEdge("max", event.target.value)}
        placeholder="≤"
        style={mergeStyle(INPUT_STYLE, { width: 84 })}
      />
      <PresetRow
        presets={def.presets ?? DEFAULT_NUMBER_PRESETS}
        onPick={(preset) => onCommit((preset.value as NumberRange) ?? undefined)}
      />
    </div>
  );
}

function PresetRow({
  presets,
  onPick,
  label,
}: {
  presets: readonly FilterPreset[];
  onPick: (preset: FilterPreset) => void;
  label?: ReactNode;
}) {
  if (presets.length === 0) return null;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: sp(0.25), flexWrap: "wrap" }}>
      {label ? <span style={{ color: v("filter-label-color"), ...font("xs") }}>{label}</span> : null}
      {presets.map((preset, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: presets have no stable id; the list is fixed and ordered
        <button key={`${String(preset.label)}-${index}`}
          type="button"
          onClick={() => onPick(preset)}
          style={{
            border: "none",
            background: "transparent",
            color: v("filter-preset-color"),
            cursor: "pointer",
            padding: `2px ${sp(0.5)}`,
            borderRadius: v("radius-sm"),
            ...font("xs"),
          }}
        >
          {preset.label}
        </button>
      ))}
    </span>
  );
}

function BooleanFilter({
  def,
  value,
  onCommit,
  labels,
}: {
  def: FilterDef;
  value: unknown;
  onCommit: (value: boolean | undefined) => void;
  labels?: FilterBarLabels;
}) {
  const raw = value === true ? "true" : value === false ? "false" : "";
  return (
    <Select.Root
      value={raw}
      onValueChange={(next) => {
        const text = next === null || next === "" ? "" : String(next);
        onCommit(text === "" ? undefined : text === "true");
      }}
    >
      <Select.Trigger
        aria-label={typeof def.label === "string" ? def.label : def.key}
        data-testid={def.testId}
        style={mergeStyle(INPUT_STYLE, {
          width: def.width ?? 120,
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: sp(0.5),
        })}
      >
        <Select.Value
          placeholder={def.placeholder ?? (typeof labels?.all === "string" ? labels.all : "全部")}
        >
          {(current) =>
            current === "true"
              ? (typeof def.trueLabel === "string" ? def.trueLabel : "是")
              : current === "false"
                ? (typeof def.falseLabel === "string" ? def.falseLabel : "否")
                : null
          }
        </Select.Value>
        <Select.Icon>
          <Icon name="chevron-down" size={12} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner side="bottom" align="start" sideOffset={6}>
          <Select.Popup style={MENU_POPUP_STYLE}>
            <Select.List style={{ display: "flex", flexDirection: "column", gap: v("menu-item-gap") }}>
              <Select.Item
                value=""
                style={{ ...MENU_ITEM_STYLE, color: v("menu-item-color"), cursor: "pointer" }}
              >
                <Select.ItemText>
                  {def.placeholder ?? (typeof labels?.all === "string" ? labels.all : "全部")}
                </Select.ItemText>
              </Select.Item>
              <Select.Item
                value="true"
                style={{ ...MENU_ITEM_STYLE, color: v("menu-item-color"), cursor: "pointer" }}
              >
                <Select.ItemText>{typeof def.trueLabel === "string" ? def.trueLabel : "是"}</Select.ItemText>
              </Select.Item>
              <Select.Item
                value="false"
                style={{ ...MENU_ITEM_STYLE, color: v("menu-item-color"), cursor: "pointer" }}
              >
                <Select.ItemText>{typeof def.falseLabel === "string" ? def.falseLabel : "否"}</Select.ItemText>
              </Select.Item>
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

/* ───────────────────────────────── FilterBar ───────────────────────────── */

function FieldShell({
  def,
  children,
}: {
  def: FilterDef;
  children: ReactNode;
}) {
  return (
    <div
      data-fc="filter-field"
      data-key={def.key}
      style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}
    >
      <span style={{ color: v("filter-label-color"), ...font("xs", 500) }}>{def.label}</span>
      {children}
      {def.help ? (
        <span style={{ color: v("color-text-subtle"), ...font("xs") }}>{def.help}</span>
      ) : null}
    </div>
  );
}

export function FilterBar({
  filters,
  value,
  defaultValue,
  onChange,
  urlSync = true,
  syncMode = "replace",
  debounceMs = 300,
  storageKey,
  labels,
  showPills = true,
  showClear = true,
  className,
  style,
  testId,
}: FilterBarProps) {
  const autoId = useId();
  const specs = useMemo(() => filterSpecsOf(filters), [filters]);
  const sync = useFilterSync(specs, { syncMode, debounceMs: 0 });
  const values = value ?? sync.filters;
  const effectiveStorageKey = storageKey ?? (urlSync ? undefined : `fc-filter-advanced-${autoId}`);
  const { basic, advanced } = useMemo(() => splitAdvanced(filters), [filters]);
  const [advancedOpen, setAdvancedOpen] = useState(() => readExpanded(effectiveStorageKey, false));

  useEffect(() => {
    writeExpanded(effectiveStorageKey, advancedOpen);
  }, [effectiveStorageKey, advancedOpen]);

  const commit = useCallback(
    (key: string, next: unknown) => {
      const defaults = defaultValue ?? defaultsOf(filters);
      const merged = { ...defaults, ...values, [key]: next };
      if (value !== undefined) onChange?.(merged);
      else {
        sync.setFilter(key, next);
        onChange?.(merged);
      }
    },
    [defaultValue, filters, onChange, sync, value, values]
  );

  const clearAll = useCallback(() => {
    const defaults = defaultValue ?? defaultsOf(filters);
    if (value !== undefined) onChange?.(defaults);
    else {
      sync.clearFilters();
      onChange?.(defaults);
    }
  }, [defaultValue, filters, onChange, sync, value]);

  const pills = showPills ? activePills(filters, values) : [];

  const control = (def: FilterDef) => {
    switch (def.type) {
      case "select":
        return (
          <SelectFilter
            def={def}
            value={values[def.key]}
            labels={labels}
            onCommit={(next) => commit(def.key, next ?? def.defaultValue)}
          />
        );
      case "multi-select":
        return (
          <MultiSelectFilter
            def={def}
            value={values[def.key]}
            onCommit={(next) => commit(def.key, next.length ? next : def.defaultValue)}
          />
        );
      case "date-range":
        return (
          <DateRangeFilter
            def={def}
            value={values[def.key]}
            labels={labels}
            onCommit={(next) => commit(def.key, next)}
          />
        );
      case "number-range":
        return (
          <NumberRangeFilter
            def={def}
            value={values[def.key]}
            onCommit={(next) => commit(def.key, next)}
          />
        );
      case "boolean":
        return (
          <BooleanFilter
            def={def}
            value={values[def.key]}
            labels={labels}
            onCommit={(next) => commit(def.key, next)}
          />
        );
      default:
        return (
          <TextFilter
            def={def}
            value={values[def.key]}
            debounceMs={debounceMs}
            onCommit={(next) => commit(def.key, next === "" ? def.defaultValue : next)}
          />
        );
    }
  };

  return (
    <div
      className={cx("fc-filter-bar", className)}
      data-fc="filter-bar"
      data-testid={testId}
      style={mergeStyle(
        {
          display: "flex",
          flexDirection: "column",
          gap: v("filter-row-gap"),
          minWidth: 0,
        },
        style
      )}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: v("filter-gap") }}>
        {basic.map((def) => (
          <FieldShell key={def.key} def={def}>
            {control(def)}
          </FieldShell>
        ))}
        {advanced.length > 0 ? (
          <button
            type="button"
            onClick={() => setAdvancedOpen((open) => !open)}
            aria-expanded={advancedOpen}
            data-testid={testId ? `${testId}-advanced-toggle` : undefined}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              height: "var(--fc-filter-input-height)",
              padding: `0 ${sp(1)}`,
              border: `1px dashed ${v("filter-advanced-border")}`,
              borderRadius: v("filter-input-radius"),
              background: "transparent",
              color: v("filter-advanced-color"),
              cursor: "pointer",
              ...font("xs"),
            }}
          >
            <Icon name={advancedOpen ? "chevron-down" : "chevron-right"} size={12} />
            {advancedOpen
              ? (labels?.collapse ?? "收起高级")
              : (labels?.advanced ?? "高级筛选")}
          </button>
        ) : null}
        {showClear && pills.length > 0 ? (
          <button
            type="button"
            onClick={clearAll}
            data-testid={testId ? `${testId}-clear` : undefined}
            style={{
              border: "none",
              background: "transparent",
              color: v("filter-clear-color"),
              cursor: "pointer",
              padding: `0 ${sp(0.5)}`,
              height: "var(--fc-filter-input-height)",
              ...font("xs", 500),
            }}
          >
            {labels?.clearAll ?? "清空筛选"}
          </button>
        ) : null}
      </div>

      {advancedOpen && advanced.length > 0 ? (
        <div
          data-fc="filter-advanced"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "flex-end",
            gap: v("filter-gap"),
            paddingTop: v("filter-row-gap"),
            borderTop: `1px solid ${v("filter-advanced-border")}`,
          }}
        >
          {advanced.map((def) => (
            <FieldShell key={def.key} def={def}>
              {control(def)}
            </FieldShell>
          ))}
        </div>
      ) : null}

      {pills.length > 0 ? (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: v("filter-pill-gap") }}>
          {pills.map((pill) => {
            const def = filters.find((entry) => entry.key === pill.key);
            return (
              <Pill
                key={pill.key}
                text={pill.text}
                label={pill.label}
                testId={pill.testId}
                onRemove={() => commit(pill.key, def?.defaultValue)}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function Pill({
  text,
  label,
  onRemove,
  testId,
}: {
  text: string;
  label: ReactNode;
  onRemove: () => void;
  testId?: string;
}) {
  const [hovered, hoverHandlers] = useHover();
  return (
    <span
      {...hoverHandlers}
      data-fc="filter-pill"
      data-testid={testId}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: v("filter-pill-gap"),
        padding: `var(--fc-filter-pill-padding-y) var(--fc-filter-pill-padding-x)`,
        borderRadius: v("filter-pill-radius"),
        border: `1px solid ${v("filter-pill-border")}`,
        background: hovered ? v("filter-pill-hover") : v("filter-pill-bg"),
        color: v("filter-pill-color"),
        ...font("xs"),
      }}
    >
      <span style={{ opacity: 0.75 }}>{label}:</span>
      <span>{text}</span>
      <button
        type="button"
        aria-label={`移除 ${text}`}
        onClick={onRemove}
        style={{
          ...CONTROL_BUTTON,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 28,
          height: 28,
          // Negative margins keep the pill's visual height while giving touch a 28px target.
          margin: "-6px -6px -6px -4px",
          color: v("filter-pill-color"),
        }}
      >
        <Icon name="close" size={10} />
      </button>
    </span>
  );
}

const CONTROL_BUTTON: CSSProperties = {
  border: "none",
  background: "transparent",
  padding: 0,
  margin: 0,
  cursor: "pointer",
  borderRadius: radius(0.5),
};
