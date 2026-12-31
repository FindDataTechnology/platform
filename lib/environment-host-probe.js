// Environment host probe — host OS capabilities → placement candidates
// (openspec: virtualized-agent-environments, tasks 3.1/3.2).
//
// The runner historically reported only bridge RPC names (`platform/capabilities`),
// never whether the HOST has node/python3/docker or how much memory is free —
// so "place this there" had no real input. This module produces that input: a
// probe (exec injected, so it is unit-testable) and the mapping from probe
// output to the candidate shape placeEnvironment/planMigration consume.
//
// A failed probe on a binary is ABSENT (we ran `which` and it said no); the
// caller decides whether a timeout means UNKNOWN. We never report "present"
// without evidence.

/**
 * @param {object} args
 * @param {(bin:string)=>boolean} args.exec returns true if the binary resolves
 * @param {string} [args.arch] machine arch (os.arch())
 * @param {number} [args.memAvailableMB] free memory in MB (/proc/meminfo MemAvailable)
 * @param {number} [args.now]
 * @returns {{node:boolean, python3:boolean, docker:boolean, arch:string, freeMemMB:number, probedAt:number}}
 */
export function probeHostCapabilities({ exec = () => false, arch = "unknown", memAvailableMB = 0, now = Date.now() } = {}) {
  const has = (bin) => {
    try {
      return Boolean(exec(bin));
    } catch {
      return false;
    }
  };
  const mem = Number(memAvailableMB);
  return {
    node: has("node"),
    python3: has("python3"),
    docker: has("docker"),
    arch: String(arch || "unknown"),
    freeMemMB: Number.isFinite(mem) && mem > 0 ? Math.round(mem) : 0,
    probedAt: now,
  };
}

/**
 * Map a probe result to a placement candidate (the shape placeEnvironment reads).
 * Capability keys are only the ones actually probed (node/python3/docker); a
 * caller requiring e.g. "browser" gets UNKNOWN for this host, which placement
 * treats as "not eligible" — correct: we did not prove browser exists.
 *
 * @param {string} hostId
 * @param {ReturnType<typeof probeHostCapabilities>} caps
 * @param {{load?:number, usedMemMB?:number}} [opts]
 */
export function capabilitiesToCandidate(hostId, caps, { load } = {}) {
  return {
    hostId,
    capabilities: { node: caps.node, python3: caps.python3, docker: caps.docker },
    // Free memory is the remaining capacity; used=0 so a requirement of <=free fits.
    capacity: { memMB: caps.freeMemMB },
    used: {},
    load: Number.isFinite(load) ? load : 0,
    probedAt: caps.probedAt,
  };
}
