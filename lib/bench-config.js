// ── Bench config: ONE parse for every bench face (openspec: bench-contract-parity §2) ──
//
// Two clients used to read the same environment twice:
//
//   lib/bench-proposal-client.js  resolveConfig()     → url + proposal-face token + domain + mode
//   lib/bench-ops-client.js       resolveOpsConfig()  → url + machine-face token + domain
//
// Both implemented `String(env.BENCH_URL || "").trim().replace(/\/+$/, "")`. That
// is one line duplicated, and its cost is exactly one drifted default: change the
// trailing-slash rule (or add `BENCH_URL_ALT`, or accept a bare host without
// scheme) in one place and the two faces of the SAME peer disagree about where
// the peer is. The URL is the one value both faces must agree on, so it gets one
// reader.
//
// Shape of the merge (design D3): `resolveBenchConfig(env)` is the single parse
// and returns the *unjudged* facts — what the environment says, normalized, with
// no opinion about which face is ready. The two faces then judge:
//
//   resolveProposalFace(cfg) → { ok, mode, tokenEnv, token, missing, problem }
//   resolveMachineFace(cfg)  → { token, missing }
//
// and the message builders below render the EXACT strings the old functions
// threw, so `resolveConfig`/`resolveOpsConfig` become three-line delegates with
// byte-identical behaviour (their tests assert on `kind` + message substrings).
//
// Why the judging is not also merged into one thrower: the two faces do not want
// the same things. The proposal face validates `BENCH_PROPOSAL_MODE` (a typo'd
// mode must not silently degrade to the session face); the machine face has no
// mode at all and must keep working when that variable is nonsense. A single
// validator would have to know which face called it — which is what the old two
// functions were doing, badly.

export const BENCH_URL_ENV = "BENCH_URL";
export const BENCH_TOKEN_ENV = "BENCH_CONSUMER_TOKEN";
export const BENCH_DOMAIN_ENV = "BENCH_PROPOSAL_DOMAIN";
//: 机器面：令牌代表一行**登记**，代表不了人。
export const BENCH_FLEET_TOKEN_ENV = "BENCH_FLEET_TOKEN";
//: 可选。只用于**本地**先判自称，让岗位在发请求之前就知道「你自己的 ref 是什么」。
export const BENCH_FLEET_REF_ENV = "BENCH_FLEET_REF";
//: `session`（缺省）| `machine`。切换默认是独立一步，见 bench-fleet-proposal-identity design D6。
export const BENCH_MODE_ENV = "BENCH_PROPOSAL_MODE";

export const MODES = Object.freeze({ SESSION: "session", MACHINE: "machine" });

/** The one URL normalisation both faces use. Empty string when absent — never a default. */
function readUrl(env) {
  return String(env[BENCH_URL_ENV] || "").trim().replace(/\/+$/, "");
}

/**
 * The single parse. No throwing, no per-face judgement: callers see exactly what
 * the environment says, normalized once.
 *
 * `mode` is returned RAW on purpose. Validating it here would make the machine
 * face fail on a variable it does not read — a behavioural change for callers
 * that never opted into the mode switch.
 */
export function resolveBenchConfig(env = process.env) {
  const e = env || {};
  return {
    url: readUrl(e),
    domain: String(e[BENCH_DOMAIN_ENV] || "").trim(),
    mode: String(e[BENCH_MODE_ENV] || MODES.SESSION).trim() || MODES.SESSION,
    fleetRef: String(e[BENCH_FLEET_REF_ENV] || "").trim(),
    proposalToken: String(e[BENCH_TOKEN_ENV] || "").trim(),
    machineToken: String(e[BENCH_FLEET_TOKEN_ENV] || "").trim(),
  };
}

/**
 * The proposal face's judgement: which token this mode uses, what is missing,
 * and — separately — whether the mode name itself is legal.
 *
 * `ok:false` + `problem` is the mode refusal; `missing` is the config refusal.
 * Two kinds of failure with two different remedies, so they stay two fields.
 */
export function resolveProposalFace(cfg) {
  const mode = String(cfg?.mode || MODES.SESSION).trim() || MODES.SESSION;
  if (!Object.values(MODES).includes(mode)) {
    // 拼错一个模式名，要么静默退化成会话面（身份退回自述）、要么直接炸。前者更坏。
    return {
      ok: false,
      mode,
      tokenEnv: BENCH_TOKEN_ENV,
      token: "",
      missing: [],
      problem:
        `bench proposal mode ${JSON.stringify(mode)} is not one of ` +
        `${Object.values(MODES).join("/")}`,
    };
  }
  const tokenEnv = mode === MODES.MACHINE ? BENCH_FLEET_TOKEN_ENV : BENCH_TOKEN_ENV;
  const token = mode === MODES.MACHINE ? cfg.machineToken : cfg.proposalToken;
  const missing = [];
  if (!cfg.url) missing.push(BENCH_URL_ENV);
  if (!token) missing.push(tokenEnv);
  if (!cfg.domain) missing.push(BENCH_DOMAIN_ENV);
  return { ok: true, mode, tokenEnv, token, missing, problem: null };
}

/** The machine face's judgement. No mode: this surface has exactly one credential channel. */
export function resolveMachineFace(cfg) {
  const missing = [];
  if (!cfg.url) missing.push(BENCH_URL_ENV);
  if (!cfg.machineToken) missing.push(BENCH_FLEET_TOKEN_ENV);
  if (!cfg.domain) missing.push(BENCH_DOMAIN_ENV);
  return { token: cfg.machineToken, missing };
}

/**
 * The message `resolveConfig` throws. Naming the env vars is the whole value of
 * this failure: the post's operator can fix it without reading the client.
 */
export function proposalConfigMessage(cfg, face) {
  if (face?.problem) return face.problem;
  return (
    `bench proposal target not configured (mode=${cfg.mode}): ` +
    `missing ${face.missing.join(", ")}`
  );
}

/**
 * The message `resolveOpsConfig` throws. The extra sentence exists because the
 * neighbouring value is present and plausible — the wrong one would otherwise be
 * tried next.
 */
export function machineConfigMessage(face) {
  return (
    `bench ops target not configured: missing ${face.missing.join(", ")}` +
    (face.missing.includes(BENCH_FLEET_TOKEN_ENV)
      ? ` (${BENCH_FLEET_TOKEN_ENV} is the fleet's X-Consumer-Token; ` +
        `BENCH_CONSUMER_TOKEN belongs to the proposal face and cannot stand in for it)`
      : "")
  );
}
