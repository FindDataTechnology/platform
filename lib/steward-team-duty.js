// ── Steward team duty: capability-based assignee resolution ────────────────
// (openspec: facet-steward-team / steward-team-duty)
//
// 值守是能力而不是岗位：岗位在 manifest 的 serving.card.skills 里声明能力，
// duty 只声明“需要哪些能力”。解析器按能力选人，找不到合规岗位就如实失败，
// 绝不回落到默认岗位（unknown/缺能力不算 pass）。
//
// 纯函数模块：不读库、不写文件、不启动进程；宿主（facet work / server）用它
// 把 duty 解析成具体岗位后再物化该岗位的 pack persona + 技能并跑 ACP 回合。

export const WATCH_CAPABILITIES = Object.freeze({
  observe: "watch.observe",
  report: "watch.report",
  diagnose: "watch.diagnose",
  escalate: "watch.escalate",
  record: "watch.record",
});

export const DUTY_STATUSES = Object.freeze(["healthy", "issue", "unknown"]);

// First-cut duties carried by the team. `requires` names capabilities only;
// `prefer` is a preference order, not a binding — a missing/preferred role
// falls through to the next eligible role, and no eligible role is an error.
export const STEWARD_DUTIES = Object.freeze({
  "tide-watch": Object.freeze({
    id: "tide-watch",
    title: "Tide/Facet 定时值守",
    requires: [WATCH_CAPABILITIES.observe, WATCH_CAPABILITIES.report],
    prefer: ["planner", "strategist"],
    escalation: { role: "steward", capability: WATCH_CAPABILITIES.escalate },
    runbook: "按只读 runbook 检查健康、泵心跳、在途任务与资源读数；board-probe 状态以输入 boardProbe（~/.facet/tide-board-probe.state.json 快照）为准，/tmp/tide-inspect.log 没有时间戳，历史 ETIMEDOUT 行不是本轮新发证据；只报告变化、新增问题与需要拍板的事项，不执行修复动作。",
  }),
  "tide-diagnose": Object.freeze({
    id: "tide-diagnose",
    title: "Tide/Facet 异常诊断",
    requires: [WATCH_CAPABILITIES.diagnose],
    prefer: ["strategist"],
    escalation: { role: "steward", capability: WATCH_CAPABILITIES.escalate },
    runbook: "针对已上报的异常或阻塞做只读根因分析，给出带证据的 2–6 个选项；需要写操作时交主理人拍板。",
  }),
});

function isObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function roleCapabilities(manifest) {
  const agents = Array.isArray(manifest?.agents) ? manifest.agents : [];
  return new Map(
    agents
      .filter((a) => isObject(a) && typeof a.id === "string" && a.id)
      .map((a) => [
        a.id,
        [...new Set(
          (Array.isArray(a?.serving?.card?.skills) ? a.serving.card.skills : [])
            .map((s) => (typeof s?.id === "string" ? s.id.trim() : ""))
            .filter(Boolean),
        )].sort(),
      ]),
  );
}

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((x) => String(x ?? "").trim()).filter(Boolean))];
}

/**
 * Resolve a duty's required capabilities to an eligible role.
 *
 * @param {object} args
 * @param {object} args.manifest   pack/fleet manifest with agents[].serving.card.skills
 * @param {string[]} args.requires capability ids all of which the role must hold
 * @param {string[]} [args.prefer] role ids in preference order (not a hard binding)
 * @param {string[]} [args.unavailable] role ids to exclude (busy/paused/missing)
 * @returns {{ok:true, role:{id:string,name:string}, capabilities:string[], candidates:string[], reason:string}|{ok:false, error:{code:string, message:string}}}
 */
export function resolveDutyAssignee({ manifest, requires, prefer = [], unavailable = [] }) {
  if (!isObject(manifest) || !Array.isArray(manifest.agents) || manifest.agents.length === 0) {
    return { ok: false, error: { code: "INVALID_MANIFEST", message: "manifest has no agents to assign a duty to" } };
  }
  const req = cleanList(requires);
  if (req.length === 0) {
    return { ok: false, error: { code: "INVALID_REQUIRES", message: "duty requires at least one capability" } };
  }
  const capsByRole = roleCapabilities(manifest);
  const blocked = new Set(cleanList(unavailable));
  const byId = new Map(manifest.agents.filter((a) => isObject(a) && a.id).map((a) => [a.id, a]));
  const candidates = [...byId.keys()].filter((id) => {
    if (blocked.has(id)) return false;
    const caps = capsByRole.get(id) ?? [];
    return req.every((cap) => caps.includes(cap));
  });
  if (candidates.length === 0) {
    return {
      ok: false,
      error: {
        code: "NO_ELIGIBLE_ROLE",
        message: `no available role holds required capabilities: ${req.join(", ")}`,
      },
    };
  }
  const preferred = cleanList(prefer).filter((id) => candidates.includes(id));
  const chosenId = preferred[0] ?? candidates[0];
  const chosen = byId.get(chosenId);
  return {
    ok: true,
    role: { id: chosen.id, name: typeof chosen.name === "string" ? chosen.name : chosen.id },
    capabilities: capsByRole.get(chosen.id) ?? [],
    candidates,
    reason: preferred.length > 0
      ? `preferred role '${chosenId}' meets ${req.join(", ")}`
      : `first eligible role '${chosenId}' meets ${req.join(", ")}`,
  };
}

export function resolveDuty({ manifest, duty, unavailable = [] }) {
  const def = typeof duty === "string" ? STEWARD_DUTIES[duty] : duty;
  if (!isObject(def) || typeof def.id !== "string" || !def.id) {
    return { ok: false, error: { code: "UNKNOWN_DUTY", message: `unknown duty: ${String(duty)}` } };
  }
  const resolved = resolveDutyAssignee({
    manifest,
    requires: def.requires,
    prefer: def.prefer,
    unavailable,
  });
  if (!resolved.ok) return resolved;
  let escalation = null;
  if (def.escalation?.capability) {
    const owner = resolveDutyAssignee({
      manifest,
      requires: [def.escalation.capability],
      prefer: def.escalation.role ? [def.escalation.role] : [],
    });
    if (!owner.ok) return owner;
    escalation = { role: owner.role, capability: def.escalation.capability };
  }
  return {
    ok: true,
    duty: {
      id: def.id,
      title: def.title ?? def.id,
      requires: cleanList(def.requires),
      runbook: def.runbook ?? "",
    },
    ownerTeam: manifest.id ?? null,
    assignee: resolved.role,
    capabilities: resolved.capabilities,
    candidates: resolved.candidates,
    escalation,
    reason: resolved.reason,
  };
}

export function buildDutyPrompt({ duty, input = {} }) {
  const def = typeof duty === "string" ? STEWARD_DUTIES[duty] : duty;
  const id = def?.id ?? "unknown-duty";
  const title = def?.title ?? id;
  const runbook = def?.runbook ?? "";
  const inputText = isObject(input) && Object.keys(input).length > 0
    ? JSON.stringify(input, null, 2)
    : "{}";
  return [
    `# 值守任务：${title}（${id}）`,
    "",
    "你是主理人团队中承接本次值守的岗位。严格遵守 steward-duty 技能的能力边界：默认只读，不修改状态；证据来自真实命令输出；读不到或失败时 status=unknown；需要写操作或拍板时升级给主理人。",
    "",
    "## Runbook",
    runbook || "（未声明额外 runbook）",
    "",
    "## 输入",
    inputText,
    "",
    "## 输出要求",
    "只输出一个 JSON 对象，顶层字段必须完整且精确：{\"status\":\"healthy|issue|unknown\",\"summary\":\"...\",\"evidence\":[{\"command\":\"...\",\"result\":\"...\"}],\"changes\":[\"...\"],\"escalate\":null,\"needsUserDecision\":false}。",
    "- status / summary / evidence / changes / escalate / needsUserDecision 都必须在顶层；needsUserDecision 必须是布尔值，不得放进 escalate。",
    "- evidence 至少一条，command 与 result 都是非空字符串；读不到证据时 status=unknown。",
    "- 需要升级时 escalate={\"to\":\"steward\",\"incidentKey\":\"<稳定事件键，如 tide-pump-stopped>\",\"reason\":\"...\",\"options\":[\"...\"]}；incidentKey 用小写英文/数字/连字符描述同一类未解决问题，不得包含耗时、数量、日期等每轮波动的信息；同一事件每轮必须复用同一 incidentKey（跨轮才能合并为同一条升级并累加 occurrences），解决后下一轮 healthy 会自动结案。可附可选 \"suggestedAction\":{\"type\":\"tide-requeue|tide-pool-resume|tide-pool-promote\",\"target\":\"...\",\"reason\":\"...\"}；无需升级时 escalate=null 且 needsUserDecision=false。",
    "- 若本轮状态为 issue/healthy，追加顶层数组 activeIncidents：列出当前仍在持续的 incidentKey（必须复用输入 dutyEscalations 中已有的 incidentKey；有 escalate 时必须包含 escalate.incidentKey；没有活跃事件则写 []）。不在 activeIncidents 里的本 duty 遗留升级会自动结案；仍活跃的事件不要漏写。",
  ].join("\n");
}

export function planDutyRun({ manifest, duty, input = {}, unavailable = [] }) {
  const resolved = resolveDuty({ manifest, duty, unavailable });
  if (!resolved.ok) return resolved;
  const def = typeof duty === "string" ? STEWARD_DUTIES[duty] : duty;
  return {
    ...resolved,
    prompt: buildDutyPrompt({ duty: def, input }),
  };
}