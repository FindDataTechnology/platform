/**
 * Debounced async field validation (unique-name checks and the like).
 *
 * The queue is a plain object with injected timers: every `run` for a key
 * cancels the previous one, and a stale response can never overwrite a newer
 * one. That second rule is the whole reason this is not three lines inside the
 * component — race conditions here look like "the form says the name is taken
 * when it is not".
 */

import type { FormValues } from "./validate";

export interface AsyncValidationState {
  pending: boolean;
  error: string | null;
}

export interface AsyncValidator {
  run: (
    key: string,
    value: unknown,
    values: FormValues,
    validate: (value: unknown, values: FormValues) => Promise<string | null>
  ) => void;
  get: (key: string) => AsyncValidationState;
  /** True while any field is pending or invalid. */
  isBlocked: () => boolean;
  reset: () => void;
  subscribe: (listener: () => void) => () => void;
  states: () => Record<string, AsyncValidationState>;
}

export interface AsyncValidatorOptions {
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const IDLE: AsyncValidationState = { pending: false, error: null };

export function createAsyncValidator(options: AsyncValidatorOptions = {}): AsyncValidator {
  const debounceMs = options.debounceMs ?? 300;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms) as unknown);
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const states = new Map<string, AsyncValidationState>();
  /** `useSyncExternalStore` requires a stable object between writes. */
  let snapshot: Record<string, AsyncValidationState> = {};
  const timers = new Map<string, unknown>();
  const tokens = new Map<string, number>();
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const write = (key: string, state: AsyncValidationState) => {
    states.set(key, state);
    snapshot = Object.fromEntries(states);
    emit();
  };

  return {
    run(key, value, values, validate) {
      const pendingTimer = timers.get(key);
      if (pendingTimer !== undefined) clearTimer(pendingTimer);
      const token = (tokens.get(key) ?? 0) + 1;
      tokens.set(key, token);
      write(key, { pending: true, error: null });

      const timer = setTimer(() => {
        timers.delete(key);
        validate(value, values)
          .then((message) => {
            if (tokens.get(key) !== token) return;
            write(key, { pending: false, error: message });
          })
          .catch((error: unknown) => {
            if (tokens.get(key) !== token) return;
            write(key, {
              pending: false,
              error: error instanceof Error ? error.message : "校验失败",
            });
          });
      }, debounceMs);
      timers.set(key, timer);
    },

    get(key) {
      return states.get(key) ?? IDLE;
    },

    isBlocked() {
      return [...states.values()].some((state) => state.pending || Boolean(state.error));
    },

    reset() {
      for (const timer of timers.values()) clearTimer(timer);
      timers.clear();
      tokens.clear();
      states.clear();
      snapshot = {};
      emit();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    states() {
      return snapshot;
    },
  };
}
