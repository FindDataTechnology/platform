// ── First-run observation: pure derivation (first-agent-steward-default P1) ─
//
// The "first agent" should not greet a new user with a blank, generic screen.
// It derives ONE small, checkable observation set from REAL state (fleets /
// members / run failures / assets / business profile) and points at ONE real
// gap. Pure + honest: no signal → an explicit "还看不出" plus a single real
// starting action; a read error → an explicit error, never a fake "all good".
//
// Presentation only consumes this; no business judgement lives in the view.
// The render layer decides HOW to show it; this decides WHAT is true.

export const FAIL_FLOOR = 4; // failed turns this week
export const FAIL_RATE_FLOOR = 0.5;

function hasProfile(profile = {}) {
  return (
    (Array.isArray(profile.roles) && profile.roles.length > 0) ||
    (typeof profile.note === "string" && profile.note.trim()) ||
    (Array.isArray(profile.goals) && profile.goals.length > 0) ||
    (Array.isArray(profile.pains) && profile.pains.length > 0)
  );
}

function failingSeats(members = [], runsByMember = {}) {
  const out = [];
  for (const m of members) {
    const a = runsByMember[m.id];
    if (!a || !a.turns) continue;
    const rate = a.failed / a.turns;
    if (a.failed >= FAIL_FLOOR && rate >= FAIL_RATE_FLOOR) {
      out.push({ memberId: m.id, fleetId: m.fleetId ?? null, title: m.title ?? m.id, failed: a.failed, turns: a.turns, rate });
    }
  }
  return out.sort((x, y) => y.rate - x.rate);
}

// fleets: [{id,name}], members: [{id,fleetId,title}],
// runsByMember: {memberId:{turns,failed}}, assetsCount:number,
// profile:{roles,note,goals,pains}, error:string|null
export function deriveFirstRunObservation({
  fleets = [],
  members = [],
  runsByMember = {},
  assetsCount = 0,
  profile = {},
  error = null,
} = {}) {
  if (error) {
    return { observations: [], gap: null, empty: false, error: String(error) };
  }

  const fleetCount = fleets.length;
  const memberCount = members.length;
  const profilePresent = hasProfile(profile);
  const anySignal = fleetCount > 0 || assetsCount > 0 || profilePresent;

  // 无任何真实信号：如实「还看不出」+ 唯一真实起点（不要空文，也不要编）。
  if (!anySignal) {
    return {
      observations: ["还看不出什么（原因：暂无团队、暂无成果、业务画像未采集）"],
      gap: { kind: "start", text: "要不要先起一队？" },
      empty: true,
      error: null,
    };
  }

  const observations = [];
  if (fleetCount > 0) observations.push(`你名下有 ${fleetCount} 支舰队、共 ${memberCount} 个岗位`);
  if (assetsCount > 0) observations.push(`已有 ${assetsCount} 件成果`);
  if (profilePresent) {
    const bits = [];
    if (Array.isArray(profile.roles) && profile.roles.length) bits.push(`角色 ${profile.roles.join("/")}`);
    if (typeof profile.note === "string" && profile.note.trim()) bits.push(profile.note.trim());
    if (bits.length) observations.push(`你告诉过我的：${bits.join("；")}`);
  } else {
    observations.push("业务画像未采集（我还不了解你的业务）");
  }

  // 卡点优先级：连续失败岗 > 业务画像缺口 > 无。
  const failing = failingSeats(members, runsByMember);
  let gap = null;
  if (failing.length > 0) {
    const f = failing[0];
    gap = {
      kind: "failing-seat",
      memberId: f.memberId,
      // fleetId lets the welcome card deep-link to the failing post's cockpit
      // without a second lookup (make-firstrun-gap-actionable). Null when the
      // caller did not pass it — the card then shows text only, never a button
      // that goes nowhere.
      fleetId: f.fleetId ?? null,
      text: `岗位「${f.title}」本周连续失败（${f.failed}/${f.turns}，失败率 ${(f.rate * 100).toFixed(0)}%）`,
      evidence: { memberId: f.memberId, failed: f.failed, turns: f.turns },
    };
  } else if (!profilePresent) {
    gap = { kind: "profile-missing", text: "我还不知道你做什么——告诉我一句，我就能盯得更准" };
  }

  return { observations, gap, empty: false, error: null };
}
