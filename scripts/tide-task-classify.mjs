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

// Fuzzy: names an environment dependency without saying which judge decides.
// Default is still "codeable" (the worker may well be able to do it), but the
// prompt must name it so the worker supplies evidence or says BLOCKED — it may
// not quietly tick.
const FUZZY_ENV_PATTERNS = [/待环境/, /环境待定/, /视环境/, /按环境(?:确定|决定)/];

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
    if (ENV_GATED_PATTERNS.some((re) => re.test(t.text))) {
      envGated.push(t);
    } else if (FUZZY_ENV_PATTERNS.some((re) => re.test(t.text))) {
      // "待环境" style: not proven to be device-only, so it is NOT promoted into
      // the env gate; it rides along with the codeable set but is named
      // separately in the card/prompt (D1: "默认按 codeable 派,但 prompt 里明确
      // 点名这条需环境自证").
      unclassified.push(t);
    } else {
      codeable.push(t);
    }
  }
  return { codeable, envGated, unclassified };
}

/** True when every open task in this file is environment-gated (nothing to code). */
export function isEnvGatedOnly(tasksMd) {
  const { codeable, envGated, unclassified } = classifyOpenTasks(tasksMd);
  return codeable.length === 0 && envGated.length > 0 && unclassified.length === 0;
}
