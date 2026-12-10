// Classify a change's open tasks into machine-codeable vs environment-gated.
//
// tide dispatches a change as ONE card; but real backlogs mix "code I can write
// and verify locally" with "must run on a real device / GitHub CI / a separate
// repo / real events". Dispatching the whole card makes the worker fail the
// env-gated tail → gate unknown/blocked → the finished code looks failed. This
// splits them so the worker's acceptance only covers what it can actually do.
//
// Pure: takes the tasks.md text, returns classified ids. No IO.
//
//   classifyOpenTasks(tasksMd) -> { codeable:[{id,text}], envGated:[{id,text}], unclassified:[{id,text}] }

// A task is environment-gated when its text names a judge the worker cannot run
// on this machine. Conservative list — anything not matching is codeable (the
// safe default: let the worker try; the prompt still names env needs per task).
const ENV_GATED_PATTERNS = [
  /真机/, /模拟器/, /真 runner/i, /Maestro/i, /体验版/,
  /GitHub\s*公开仓/, /CI\s*结论/, /CI\s*绿/i, /nightly/i, /待真实\s*tag/i,
  /集群/, /独立仓/, /独立部署/, /生产存储/,
  /真\s*usage/i, /真事件/, /断言.*真数/, /真\s*dsh/i, /真实\s*harness/i,
  /真跑一次/, /在真机/, /线上/, /以\s*GitHub.*判据/,
  // "A real turn / real network / BYOK drill": the judge is a live LLM round
  // trip the dispatch sandbox cannot stand in for (hit 2026-12-10: the four
  // facet-kernel-session-runtime tails read codeable but need a real provider).
  /跑通一轮/, /真实\s*`?claude-code-acp/, /断网演练/, /断网\s*→/, /无壹座机器/,
];

/** Strip a markdown checkbox line to its task id (leading `1.2`-style), text. */
function parseTaskLine(line) {
  const m = /^\-\s*\[\s*\]\s*([0-9]+(?:\.[0-9]+)?|[A-Za-z][0-9.]*)\s+(.*)$/.exec(line.trim());
  if (!m) return null;
  return { id: m[1], text: m[2].replace(/\*\*/g, "").trim() };
}

export function classifyOpenTasks(tasksMd) {
  const codeable = [];
  const envGated = [];
  const unclassified = [];
  if (typeof tasksMd !== "string") return { codeable, envGated, unclassified };
  for (const raw of tasksMd.split("\n")) {
    const t = parseTaskLine(raw);
    if (!t) continue;
    const hit = ENV_GATED_PATTERNS.some((re) => re.test(t.text));
    if (hit) envGated.push(t);
    else codeable.push(t);
    // (heuristic: nothing lands in unclassified for now; kept for future tiers)
  }
  return { codeable, envGated, unclassified };
}

/** True when every open task in this file is environment-gated (nothing to code). */
export function isEnvGatedOnly(tasksMd) {
  const { codeable } = classifyOpenTasks(tasksMd);
  return codeable.length === 0;
}
