// fleet-organization-authority — the ONE place that says which domain owns each
// fleet-organization dimension, plus the cross-domain coherence check that names
// a supply-domain fleet the run domain does not have.
//
// sync-fleet-organization-across-domains: a dimension is either local (the
// supply domain is the authority; writing here IS the real write) or run-domain
// (the supply domain must forward the write or refuse it with a readable
// "belongs to the run domain" answer — never a local success that claims
// effect). Routes and the read face share this table instead of letting "does
// this handler happen to call the run client" decide authority.

export const FLEET_AUTHORITY = Object.freeze({
	// Local authority — the supply domain owns the row.
	name: "local",
	publish: "local",
	workspace: "local",
	// Run-domain authority — forward or refuse.
	state: "run-domain",
	decisions: "run-domain",
	members: "run-domain",
	cadence: "run-domain",
	kpiSlots: "run-domain",
	harness: "run-domain",
	edges: "run-domain",
});

export function authorityOf(dimension) {
	return FLEET_AUTHORITY[dimension] ?? "local";
}

export function isRunDomainOwned(dimension) {
	return authorityOf(dimension) === "run-domain";
}

// The pair key both domains agree on: (owner, source pack). A fleet without a
// source pack has no counterpart to sync — it is a local draft, not a link.
export function pairKey(ownerEmail, packId) {
	const owner = String(ownerEmail ?? "")
		.trim()
		.toLowerCase();
	const pack = String(packId ?? "").trim();
	return owner && pack ? `${owner}|${pack}` : null;
}

// "Not deployed yet" vs "linked". A facet fleet carrying a sourcePackId is a
// candidate to run; the run domain holds the authority. `runProbe` is the
// client's resolve answer ({status}) or null when never probed.
export function deploymentOf(fleet, runProbe) {
	if (!fleet?.sourcePackId) return { state: "standalone", reason: null };
	if (!runProbe) return { state: "unknown", reason: null };
	if (runProbe.status === "ok" || runProbe.status === "linked")
		return { state: "linked", reason: null };
	if (runProbe.status === "unconfigured")
		return { state: "not-deployed", reason: "run_domain_unconfigured" };
	if (runProbe.status === "unreachable")
		return { state: "unknown", reason: "run_domain_unreachable" };
	if (runProbe.status === "resolution_unavailable")
		return { state: "unknown", reason: "run_domain_resolution_unavailable" };
	return { state: "not-deployed", reason: "no_run_domain_fleet" };
}

// The sync gate. Given the facet's fleets and the (owner|pack) pairs the run
// domain actually reports, return the fleets that claim a source pack but have
// no run-domain counterpart. A non-empty list is red and names each fleet.
export function findUnpairedFleets({ fleets = [], runPairs = [] } = {}) {
	const have = new Set(runPairs);
	const out = [];
	for (const f of fleets) {
		const key = pairKey(f?.ownerEmail, f?.sourcePackId);
		if (!key || have.has(key)) continue;
		out.push({
			id: f.id ?? null,
			name: f.name ?? null,
			ownerEmail: f.ownerEmail ?? null,
			packId: f.sourcePackId,
		});
	}
	return out;
}

export function describeUnpaired(missing) {
	if (!Array.isArray(missing) || missing.length === 0)
		return { ok: true, code: "in_sync", missing: [] };
	const names = missing.map(
		(m) => `${m.name ?? m.id ?? "?"} (${pairKey(m.ownerEmail, m.packId)})`,
	);
	return {
		ok: false,
		code: "run_domain_missing_fleet",
		missing,
		message: `平台有舰队但运行域没有：${names.join("; ")}`,
	};
}
