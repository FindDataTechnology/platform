// ── Where change-level story scenarios may ride ───────────────────────────────
//
// A change's declared scenarios (acceptance.yaml) are evidence about the WHOLE
// delivery, not about one card. Attaching them to every card deadlocks a
// multi-card chain: card 1.1 waits on a scenario that only 1.2's deliverable
// can make pass, while 1.2 needs 1.1 (measured 2026-12-21 on
// tide-interrupted-task-resume: 1.1 blocked on A2/A3, 1.2 never dispatchable).
//
// Placement rule, one source for BOTH the dispatch builder and the regate
// reader (a second rule in the judge is how the deadlock came back once
// already): the terminal implement card(s) and the merge card carry them. A
// review/verify card never does — its round has no worker that could make a
// change-level scenario pass.

/** Plan specs (tasks.yaml tasks) that are implement cards. */
export function implementSpecsOf(planSpecs = []) {
  return (planSpecs ?? []).filter((s) => s?.kind === "implement");
}

/**
 * Terminal implement ids: no OTHER implement card's `needs` names them. Only
 * implement→implement edges count — a review card always needs the last
 * implement card, and counting that would leave no terminal card at all.
 */
export function terminalImplementIds(planSpecs = []) {
  const impl = implementSpecsOf(planSpecs);
  const dependedOn = new Set(impl.flatMap((s) => (Array.isArray(s.needs) ? s.needs : [])));
  return impl.map((s) => s.id).filter((id) => typeof id === "string" && id && !dependedOn.has(id));
}

/**
 * May a card whose plan id is `cardId` carry the change-level scenarios?
 * `cardId` is the part after the last `--` in the ledger task id; the merge
 * placeholder is `merge`.
 */
export function cardMayCarryChangeScenarios(cardId, planSpecs = []) {
  if (typeof cardId !== "string" || !cardId) return false;
  return cardId === "merge" || terminalImplementIds(planSpecs).includes(cardId);
}
