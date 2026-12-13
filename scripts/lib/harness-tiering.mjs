/**
 * tierHarnessForCard — pure harness-tiering selector (add-harness-tiering D1).
 *
 * declared wins unconditionally; otherwise a card is "big" when
 * acceptance.length >= 3 or files.length >= 4 → claude (40min deadline, no
 * hourly cap); small → doubao (20min, ≤30/h).
 *
 * No IO, no process state — zero-side-effect for node --test coverage.
 */
export function tierHarnessForCard({ acceptance, files, declared }) {
  if (typeof declared === "string" && declared.trim()) {
    return { harness: declared.trim(), via: "declared" };
  }
  const acc = Array.isArray(acceptance) ? acceptance.length : 0;
  const f = Array.isArray(files) ? files.length : 0;
  if (acc >= 3 || f >= 4) return { harness: "claude", via: "tiered" };
  return { harness: "doubao", via: "tiered" };
}