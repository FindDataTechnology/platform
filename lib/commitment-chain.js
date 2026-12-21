// lib/commitment-chain.js —— tide-commitment-chain-v0 1.1：承诺链五类一等公民的词表
// 与关系断言 A1–A12 的纯函数机检（零 IO）。
//
// 契约本体：openspec/changes/tide-commitment-chain-v0/specs/commitment-chain/spec.md
// （归档后为 openspec/specs/commitment-chain/spec.md）。本模块是它的可执行形态：
//   - SCHEMA / ID_PATTERNS / 枚举：五类一等公民的 ID 与状态闭集；
//   - makeEvidenceId(content)：内容寻址 Evidence ID（ev:sha256:<12hex>）；
//   - lintChain(doc, opts)：逐条检查 A1–A12 → { ok, violations, missing }；
//   - missingLinks(doc)：五段链缺哪几环 → [{ ring, reason }]；
//   - citationsOf(doc, evId)：按 Evidence ID 反查引用它的 Decision ID（A9）。
//
// 断言编号与 spec 一一对应；violation 形如 { code: "A1".."A12", path, message }。
// 缺项一律 fail-closed：缺字段 / 缺环都报 violation，不跳过、不默认通过。
import { createHash } from "node:crypto";

export const SCHEMA = "tide-commitment/v0";

export const SPEC_STATES = Object.freeze(["draft", "active", "superseded", "retired"]);
export const CHANGE_STATES = Object.freeze([
  "proposed",
  "in_progress",
  "verifying",
  "decided",
  "landed",
  "abandoned",
]);
export const VC_STATES = Object.freeze(["active", "stale", "retired"]);
export const DECISION_STATES = Object.freeze(["issued", "active", "expired", "revoked", "superseded"]);
export const VERDICT_VALUES = Object.freeze(["approve", "reject", "defer", "escalate", "revoke"]);
export const OBSERVED_VALUES = Object.freeze(["pass", "fail", "undetermined"]);
export const VC_KINDS = Object.freeze(["command", "probe", "http", "artifact", "browser"]);
export const REASON_CODES = Object.freeze([
  "implementation-defect",
  "verify-defect",
  "env-flake",
  "spec-gap",
]);

// 五实体 ID 形态（spec R1）。evidence 的 @n 版本后缀只用于 vc（改判据新建版本）。
export const ID_PATTERNS = Object.freeze({
  spec: /^spec:[A-Za-z0-9][A-Za-z0-9._-]*$/,
  change: /^change:[A-Za-z0-9][A-Za-z0-9._-]*$/,
  vc: /^vc:[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*(?:@\d+)?$/,
  evidence: /^ev:sha256:[0-9a-f]{12}$/,
  decision: /^dec:[A-Za-z0-9][A-Za-z0-9._-]*\/\d+$/,
});

export const isSpecId = (v) => typeof v === "string" && ID_PATTERNS.spec.test(v);
export const isChangeId = (v) => typeof v === "string" && ID_PATTERNS.change.test(v);
export const isVcId = (v) => typeof v === "string" && ID_PATTERNS.vc.test(v);
export const isEvidenceId = (v) => typeof v === "string" && ID_PATTERNS.evidence.test(v);
export const isDecisionId = (v) => typeof v === "string" && ID_PATTERNS.decision.test(v);

/** 确定性的 JSON 序列化：键排序、剔除 `id`（内容寻址不把 ID 算进内容）。 */
function canonicalValue(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  const keys = Object.keys(value)
    .filter((k) => k !== "id" && value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalValue(value[k])}`).join(",")}}`;
}

/**
 * 内容寻址的 Evidence ID：`ev:sha256:<12hex>`。
 * 同内容（对象键序无关、剔除 id 字段）→ 同 ID（幂等）；字符串按原文哈希。
 */
export function makeEvidenceId(content) {
  const text = typeof content === "string" ? content : canonicalValue(content);
  const hex = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
  return `ev:sha256:${hex}`;
}

function legacyNotesOf(doc) {
  const a = Array.isArray(doc?.legacyNotes) ? doc.legacyNotes : [];
  const b = Array.isArray(doc?.change?.legacyNotes) ? doc.change.legacyNotes : [];
  return [...a, ...b].filter((x) => typeof x === "string" && x.trim() !== "");
}

function sameCommit(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 7 && long.startsWith(short);
}

/** 五段链缺哪几环。ring ∈ spec | change | verify-condition | evidence | decision。 */
export function missingLinks(doc) {
  const d = doc && typeof doc === "object" ? doc : {};
  const change = d.change && typeof d.change === "object" ? d.change : null;
  const missing = [];
  if (!change) missing.push({ ring: "change", reason: "missing" });
  if (!change || !Array.isArray(change.specs) || change.specs.length === 0) {
    missing.push({ ring: "spec", reason: "missing" });
  }
  if (!Array.isArray(d.verifyConditions) || d.verifyConditions.length === 0) {
    missing.push({ ring: "verify-condition", reason: "missing" });
  }
  if (!Array.isArray(d.evidence) || d.evidence.length === 0) {
    const legacy = legacyNotesOf(d);
    missing.push({ ring: "evidence", reason: legacy.length > 0 ? "legacy-missing" : "missing" });
  }
  if (!Array.isArray(d.decisions) || d.decisions.length === 0) {
    missing.push({ ring: "decision", reason: "missing" });
  }
  return missing;
}

/** 按 Evidence ID 反查引用它的 Decision ID 列表（A9 证据共享可反查）。 */
export function citationsOf(doc, evidenceId) {
  const decisions = Array.isArray(doc?.decisions) ? doc.decisions : [];
  return decisions
    .filter((dec) => dec && Array.isArray(dec.cites) && dec.cites.includes(evidenceId))
    .map((dec) => dec.id);
}

/**
 * 逐条检查 A1–A12。
 * @param {object} doc  `tide-commitment/v0` 链文档
 * @param {{now?: number|string}} [opts]  `now` 用于判定 Decision 是否过期（默认 Date.now()）
 * @returns {{ok: boolean, violations: Array<{code:string,path:string,message:string}>, missing: Array<{ring:string,reason:string}>}}
 */
export function lintChain(doc, opts = {}) {
  const d = doc && typeof doc === "object" ? doc : {};
  const violations = [];
  const v = (code, path, message) => violations.push({ code, path, message });
  const nowMs =
    opts.now === undefined ? Date.now() : typeof opts.now === "number" ? opts.now : Date.parse(opts.now);

  const change = d.change && typeof d.change === "object" ? d.change : null;
  const vcs = Array.isArray(d.verifyConditions) ? d.verifyConditions : [];
  const evidence = Array.isArray(d.evidence) ? d.evidence : [];
  const decisions = Array.isArray(d.decisions) ? d.decisions : [];
  const legacyNotes = legacyNotesOf(d);
  const specRefs = change && Array.isArray(change.specs) ? change.specs : [];

  // ── A1 归属：Change 必须引用 ≥1 个 active Spec ──────────────────────────
  if (!change) {
    v("A1", "change", "缺少 change（行动）对象");
  } else {
    if (!isChangeId(change.id)) v("A1", "change.id", `change.id 非法：${String(change.id)}`);
    if (specRefs.length === 0) {
      v("A1", "change.specs", "Change 必须引用 ≥1 个 Spec（A1）");
    } else {
      specRefs.forEach((s, i) => {
        if (!isSpecId(s)) v("A1", `change.specs[${i}]`, `spec id 非法：${String(s)}`);
      });
    }
    if (!CHANGE_STATES.includes(change.state)) {
      v("A7", "change.state", `Change 状态非法或缺失：${String(change.state)}`);
    }
  }

  // ── A2 可判定：VerifyCondition 三要素 + 绑定 + 至少一条 active 必需条件 ──
  const vcById = new Map();
  vcs.forEach((vc, i) => {
    if (!vc || typeof vc !== "object") {
      v("A2", `verifyConditions[${i}]`, "VerifyCondition 必须是对象");
      return;
    }
    if (!isVcId(vc.id)) {
      v("A2", `verifyConditions[${i}].id`, `vc id 非法：${String(vc.id)}`);
    } else if (vcById.has(vc.id)) {
      v("A2", `verifyConditions[${i}].id`, `vc id 重复：${vc.id}`);
    } else {
      vcById.set(vc.id, vc);
    }
    const missingFields = ["kind", "target", "expect", "bound_to"].filter(
      (f) => typeof vc[f] !== "string" || vc[f].trim() === "",
    );
    if (missingFields.length > 0) {
      v("A2", `verifyConditions[${i}]`, `VerifyCondition 缺必填要素：${missingFields.join(", ")}`);
    }
    if (typeof vc.kind === "string" && vc.kind && !VC_KINDS.includes(vc.kind)) {
      v("A2", `verifyConditions[${i}].kind`, `kind 非法：${vc.kind}`);
    }
    if (
      typeof vc.bound_to === "string" &&
      vc.bound_to &&
      !(isSpecId(vc.bound_to) || isChangeId(vc.bound_to))
    ) {
      v("A2", `verifyConditions[${i}].bound_to`, `bound_to 必须是 spec:/change: ID：${vc.bound_to}`);
    }
    if (!VC_STATES.includes(vc.state)) {
      v("A2", `verifyConditions[${i}].state`, `VerifyCondition 状态非法或缺失：${String(vc.state)}`);
    }
  });

  const changeId = change ? change.id : undefined;
  const requiredVcs = vcs.filter(
    (vc) =>
      vc &&
      vc.state === "active" &&
      (vc.bound_to === changeId || specRefs.includes(vc.bound_to)),
  );
  if (requiredVcs.length === 0) {
    v("A2", "verifyConditions", "解析后没有 active VerifyCondition 可判（A2）");
  }

  // ── A3 / A4 / A10 Evidence：单点绑定、四要素、内容寻址、三值 ────────────
  const evById = new Map();
  if (evidence.length === 0) {
    v("A3", "evidence", "缺少 Evidence 环（A3）");
  }
  evidence.forEach((ev, i) => {
    if (!ev || typeof ev !== "object") {
      v("A3", `evidence[${i}]`, "Evidence 必须是对象");
      return;
    }
    if (!isEvidenceId(ev.id)) {
      v("A4", `evidence[${i}].id`, `evidence id 非法：${String(ev.id)}`);
    } else {
      const expected = makeEvidenceId(ev);
      if (expected !== ev.id) {
        v("A4", `evidence[${i}].id`, `内容寻址不符：应为 ${expected}（同 ID 不同内容）`);
      }
      evById.set(ev.id, ev);
    }
    if (typeof ev.vc !== "string" || !vcById.has(ev.vc)) {
      v("A3", `evidence[${i}].vc`, `Evidence 必须绑定一条存在的 VerifyCondition：${String(ev.vc)}`);
    }
    for (const f of ["commit", "run_id", "reproduce"]) {
      if (typeof ev[f] !== "string" || ev[f].trim() === "") {
        v("A3", `evidence[${i}].${f}`, `Evidence 缺必填要素 ${f}`);
      }
    }
    if (!OBSERVED_VALUES.includes(ev.observed)) {
      v("A10", `evidence[${i}].observed`, `observed 必须是 pass|fail|undetermined：${String(ev.observed)}`);
    }
  });

  // ── A5 / A8 / A11 Decision（以及 A6 新鲜度、A7 放行）────────────────────
  const decById = new Map();
  for (const dec of decisions) {
    if (dec && typeof dec === "object" && typeof dec.id === "string") decById.set(dec.id, dec);
  }
  const revokedIds = new Set();
  for (const dec of decisions) {
    if (dec && dec.verdict === "revoke" && typeof dec.revokes === "string") revokedIds.add(dec.revokes);
  }

  const head = change && typeof change.head === "string" ? change.head : null;
  const ancestors = change && Array.isArray(change.ancestors) ? change.ancestors : [];
  const effectiveApproves = [];

  decisions.forEach((dec, i) => {
    if (!dec || typeof dec !== "object") {
      v("A5", `decisions[${i}]`, "Decision 必须是对象");
      return;
    }
    if (!isDecisionId(dec.id)) v("A5", `decisions[${i}].id`, `decision id 非法：${String(dec.id)}`);
    if (typeof dec.issuer !== "string" || dec.issuer.trim() === "") {
      v("A5", `decisions[${i}].issuer`, "Decision 必须有具名 issuer（岗位或人）");
    }
    if (!VERDICT_VALUES.includes(dec.verdict)) {
      v("A5", `decisions[${i}].verdict`, `verdict 非法：${String(dec.verdict)}`);
    }
    if (typeof dec.rationale !== "string" || dec.rationale.trim() === "") {
      v("A5", `decisions[${i}].rationale`, "Decision 的 rationale 不能为空");
    }
    if (typeof dec.issued_at !== "string" || dec.issued_at.trim() === "") {
      v("A5", `decisions[${i}].issued_at`, "Decision 必须有 issued_at");
    }
    if (!Array.isArray(dec.cites)) {
      v("A5", `decisions[${i}].cites`, "Decision 的 cites 必须是数组");
    }
    if (!DECISION_STATES.includes(dec.state)) {
      v("A5", `decisions[${i}].state`, `Decision 状态非法或缺失：${String(dec.state)}`);
    }

    if (dec.verdict === "reject" && !REASON_CODES.includes(dec.reason_code)) {
      v(
        "A11",
        `decisions[${i}].reason_code`,
        `reject 必须带合法 reason_code（${REASON_CODES.join("|")}）：${String(dec.reason_code)}`,
      );
    }
    if (dec.verdict === "revoke") {
      if (typeof dec.revokes !== "string" || !decById.has(dec.revokes)) {
        v("A8", `decisions[${i}].revokes`, "revoke 必须指向一条存在的 Decision（缺失疑似删史）");
      }
    }

    if (dec.verdict !== "approve") return;

    const cites = Array.isArray(dec.cites) ? dec.cites : [];
    let coverageOk = true;
    if (cites.length === 0) {
      v("A5", `decisions[${i}].cites`, "approve 必须引用 ≥1 条 Evidence（A5）");
      coverageOk = false;
    } else {
      for (const c of cites) {
        if (!evById.has(c)) {
          v("A5", `decisions[${i}].cites`, `引用了不存在的 Evidence：${String(c)}`);
          coverageOk = false;
        }
      }
      const citedEvs = cites.map((c) => evById.get(c)).filter(Boolean);
      for (const vc of requiredVcs) {
        const hit = citedEvs.some((ev) => ev.vc === vc.id && ev.observed === "pass");
        if (!hit) {
          v(
            "A5",
            `decisions[${i}].cites`,
            `必需 VerifyCondition 未被 pass Evidence 覆盖：${vc.id}`,
          );
          coverageOk = false;
        }
      }
      for (const ev of citedEvs) {
        const bound = vcById.get(ev.vc);
        if (bound && bound.state !== "active") {
          v(
            "A5",
            `decisions[${i}].cites`,
            `引用了非 active 的 VerifyCondition 的证据：${bound.id}（${bound.state}）`,
          );
          coverageOk = false;
        }
      }
    }

    const expiresAt = typeof dec.expires_at === "string" ? Date.parse(dec.expires_at) : Number.NaN;
    const expired = Number.isFinite(expiresAt) && expiresAt <= nowMs;
    const revoked = revokedIds.has(dec.id);

    // A6 新鲜度：只对拟生效的 approve 检查被引 Evidence 的 commit
    let freshnessOk = true;
    if (dec.state === "active" && !expired && !revoked && coverageOk) {
      if (!head) {
        v("A6", "change.head", "change.head 缺失，无法验证 Evidence 的新鲜度");
        freshnessOk = false;
      } else {
        for (const c of cites) {
          const ev = evById.get(c);
          if (!ev) continue;
          const fresh =
            sameCommit(ev.commit, head) || ancestors.some((a) => sameCommit(ev.commit, a));
          if (!fresh) {
            v(
              "A6",
              `decisions[${i}].cites`,
              `Evidence ${ev.id} 的 commit 不是当前交付 commit 且不可追溯`,
            );
            freshnessOk = false;
          }
        }
      }
    }

    if (dec.state === "active" && !expired && !revoked && coverageOk && freshnessOk) {
      effectiveApproves.push(dec);
    }
  });

  // ── A7 唯一放行：landed 必须有 active 未过期未撤销的 approve ─────────────
  if (change && change.state === "landed" && effectiveApproves.length === 0) {
    v(
      "A7",
      "change.state",
      "landed 必须有一条有效（active、未过期、未被 revoke、证据齐全且新鲜）的 approve Decision（A7）",
    );
  }

  // ── A12 legacy 不伪造：有旧笔记无 ev: 证据 → legacy-missing ──────────────
  if (evidence.length === 0 && legacyNotes.length > 0) {
    v("A12", "evidence", "legacy-missing：历史 change 只有 notes 没有 ev: 证据，不得补造 Evidence/Decision");
  }

  const missing = missingLinks(d);
  const ok = violations.length === 0 && missing.length === 0;
  return { ok, violations, missing };
}