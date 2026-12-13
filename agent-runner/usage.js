// Per-turn resource fact (wanxing resource billing). The harness usage payload
// comes in two families — OpenAI totals and the dsh camelCase input/output
// shape (manager.js's tokensOf handles the same two) — and sometimes carries
// cache counters. Normalize to the four counters a bill needs. Returns null
// when nothing is measurable: absent must read as "unknown", never "zero".
export function usageOf(usage) {
  if (!usage || typeof usage !== "object") return null;
  const n = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const input = n(usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens);
  const output = n(usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens);
  const cacheRead = n(usage.cacheReadTokens ?? usage.cache_read_tokens ?? usage.cacheReadInputTokens ?? usage.cache_read_input_tokens);
  const cacheWrite = n(usage.cacheWriteTokens ?? usage.cache_write_tokens ?? usage.cacheCreationInputTokens ?? usage.cache_creation_input_tokens);
  const total = n(usage.total_tokens ?? usage.totalTokens ?? usage.tokens) ?? (input != null || output != null ? (input ?? 0) + (output ?? 0) : null);
  if (total == null && input == null && output == null) return null;
  return { input_tokens: input, output_tokens: output, cache_read_tokens: cacheRead, cache_write_tokens: cacheWrite, total_tokens: total };
}

// The turn's resource usage fact: harness tokens (usageOf) merged with the
// runner-measured CPU and working-set memory. Any missing piece stays absent;
// returns null only when nothing at all is measurable.
export function resourceUsage(out) {
  const tokens = usageOf(out?.usage);
  const extra = {};
  if (Number.isFinite(out?.cpuMs)) extra.cpu_ms = out.cpuMs;
  if (Number.isFinite(out?.memMbMs)) extra.mem_mb_ms = out.memMbMs;
  if (!tokens && Object.keys(extra).length === 0) return null;
  return { ...(tokens || {}), ...extra };
}
