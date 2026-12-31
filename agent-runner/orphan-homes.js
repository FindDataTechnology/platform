// Orphan home detection (reclaim-orphaned-agent-homes). Undeploy drains the
// process but never touches the disk: every home the runner ever materialized
// (<homeRoot>/<childKey>, ACP workspaces at <homeRoot>/ws/<agentKey>) stays
// forever, invisible to storage_sample (it only walks served groups). This
// module finds those directories: a home is orphaned when its key is in
// neither the served set nor an explicit retention whitelist. Pure apart from
// directory listing and byte measurement, both injectable for tests.
import { execSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { PLATFORM_HOME_NAMESPACES } from "./home-namespaces.js";

// du -sk is how the rest of the runner measures home bytes
// (#emitStorageSample); keep the same unit (bytes).
export function duBytesSync(p) {
  try {
    const kb = Number(String(execSync(`du -sk ${JSON.stringify(p)}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).trim().split(/\s+/)[0]);
    return Number.isFinite(kb) ? kb * 1024 : null;
  } catch {
    return null; // missing dir or no du: caller decides (never 0)
  }
}

export function orphanHomes({
  homeRoot,
  servedKeys = [],
  retained = [],
  now = Date.now(),
  dirBytes = duBytesSync,
} = {}) {
  const keep = new Set([...servedKeys, ...retained]);
  const orphans = [];
  for (const sub of [".", "ws"]) {
    let names;
    try {
      names = readdirSync(path.join(homeRoot, sub));
    } catch {
      continue; // homeRoot (or ws/) absent: nothing to scan
    }
    for (const name of names) {
      if (keep.has(name)) continue;
      if (sub === "." && name === "ws") continue; // the ACP namespace root is not a home
      // Platform namespaces (sessions/<sid> ability trees, exports/<name>@<digest>
      // skill cache) are not agent homes: they carry no home lifetime and are
      // reclaimed by their own owners (session dispose / cache policy), never by
      // the orphan-home pass. Counting them here would also let the daily
      // reclaim rmSync(<homeRoot>/sessions) under live sessions.
      if (sub === "." && PLATFORM_HOME_NAMESPACES.includes(name)) continue;
      const full = sub === "ws" ? path.join(homeRoot, "ws", name) : path.join(homeRoot, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue; // vanished between list and stat
      }
      if (!st.isDirectory()) continue;
      orphans.push({
        key: sub === "ws" ? `ws/${name}` : name,
        bytes: dirBytes(full),
        ageDays: (now - st.mtimeMs) / 86_400_000,
      });
    }
  }
  return orphans;
}