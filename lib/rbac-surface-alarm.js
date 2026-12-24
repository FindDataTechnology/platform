// ── 权限面未生效硬报警（agent-rbac us-rbac-local-directory A3 收口）──────────
//
// permissionSurfaceStatus() 已经如实说出「无权限请求面 → 工具/目录限制未生效」，
// 但之前只有读面，没人被叫醒。这里把它升级成可巡检的硬报警：
//   · 会话跑完一轮却一次 session/request_permission 都没收到 → 产生 alarm
//   · 聚合所有会话给 /api/rbac/surface，供巡检 reader 判红
//
// 纯函数，无 DB / 无 env。

export const SURFACE_ALARM_CODE = "RBAC_SURFACE_UNENFORCED";

/**
 * 单个会话快照 → alarm（无则 null）。
 * 只对「已跑完至少一轮且从未见过权限请求」的会话报警：
 * 还没开跑的会话是 unobserved，不算未生效。
 */
export function surfaceAlarm({ sessionId = null, harness = null, status = null } = {}) {
  if (!status || typeof status !== "object") return null;
  const saw = status.sawPermissionRequest;
  if (saw !== false || status.enforced === true) return null;
  return {
    code: SURFACE_ALARM_CODE,
    level: "warn",
    sessionId,
    harness: status.harness ?? harness ?? null,
    reason: status.reason ?? "工具/目录限制未生效（无权限请求面）",
    message: `会话 ${sessionId ?? "(unknown)"}（${status.harness ?? harness ?? "unknown"}）已跑过回合但未收到 ACP 权限请求：工具/目录限制未生效`,
  };
}

/**
 * 聚合会话快照列表（[{id, harness, rbac}]）→ 巡检读面。
 */
export function aggregateSurface(sessions = []) {
  const list = Array.isArray(sessions) ? sessions : [];
  const alarms = [];
  let enforced = 0;
  let unobserved = 0;
  for (const s of list) {
    const status = s?.rbac ?? null;
    if (!status) {
      unobserved += 1;
      continue;
    }
    if (status.enforced === true) {
      enforced += 1;
      continue;
    }
    const alarm = surfaceAlarm({ sessionId: s.id ?? null, harness: s.harness ?? null, status });
    if (alarm) alarms.push(alarm);
    else unobserved += 1;
  }
  return {
    total: list.length,
    enforced,
    unenforced: alarms.length,
    unobserved,
    ok: alarms.length === 0,
    alarms,
  };
}