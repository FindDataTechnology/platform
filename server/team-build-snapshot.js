// 团队构建快照落库入口（team-builder us-tb-build-snapshot-prefetch）。
//
// 读本机舰队库 + 已装 pack manifest（内部组件，不触达任何外部服务）组装快照并
// 追加一行到 fleet_build_snapshots；provisioner 与各改队路由共用这一个入口。

import * as dbModule from "../db.js";
import { buildTeamBuildSnapshot, validateTeamBuildSnapshot } from "../lib/team-build-snapshot.js";

export function captureTeamBuildSnapshot({
  db,
  fleetId,
  trigger = "change",
  manifest,
  packId,
  packVersion,
  now = Date.now(),
} = {}) {
  if (!db || typeof db.getFleet !== "function") return null;
  const fleet = db.getFleet(fleetId);
  if (!fleet) return null;
  const members = typeof db.listMembers === "function" ? db.listMembers(fleetId) : [];

  let resolvedManifest = manifest;
  let resolvedPackId = packId ?? fleet.sourceTemplate?.packId ?? null;
  let resolvedVersion = packVersion ?? fleet.sourceTemplate?.version ?? null;
  if (resolvedManifest === undefined) {
    let installed = null;
    if (resolvedPackId) {
      try {
        installed = typeof dbModule.getInstalledPack === "function" ? dbModule.getInstalledPack(resolvedPackId) : null;
      } catch {
        installed = null;
      }
    }
    resolvedManifest = installed?.manifest ?? null;
    if (resolvedVersion == null) resolvedVersion = installed?.version ?? null;
  }

  const previousSnapshot = typeof db.getBuildSnapshot === "function" ? db.getBuildSnapshot(fleetId) : null;
  const snapshot = buildTeamBuildSnapshot({
    fleet,
    members,
    manifest: resolvedManifest ?? null,
    packId: resolvedPackId,
    packVersion: resolvedVersion,
    trigger,
    now,
    previousSnapshot,
  });
  const validation = validateTeamBuildSnapshot(snapshot);
  const stored = typeof db.appendBuildSnapshot === "function"
    ? db.appendBuildSnapshot({ fleetId, trigger, snapshot, createdAt: now })
    : snapshot;
  return { snapshot: stored, validation };
}