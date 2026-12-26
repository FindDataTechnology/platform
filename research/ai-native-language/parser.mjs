// AI-native language kernel parser (research prototype).
// Line-oriented, indentation-tolerant grammar; malformed input throws ParseError
// with exact line/column and never guesses a correction.

export const MODALITY_CONSTRUCTS = Object.freeze(["permission", "possibility", "obligation"]);
export const BOUND_MODES = Object.freeze(["bound_inclusive", "bound_exclusive", "unspecified"]);
const MODALITY_SET = new Set(MODALITY_CONSTRUCTS);
const BOUND_SET = new Set(BOUND_MODES);
const CLAUSE_ID_RE = /^[A-Za-z0-9_.-]+$/;
const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

export class ParseError extends Error {
  constructor(message, { line = 1, column = 1, code = "PARSE_ERROR" } = {}) {
    super(`line ${line}, column ${column}: ${message}`);
    this.name = "ParseError";
    this.line = line;
    this.column = column;
    this.code = code;
  }
}

function stripComment(raw, lineNo) {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "#") return raw.slice(0, i);
  }
  if (inString) throw new ParseError("unterminated string literal", { line: lineNo, column: raw.indexOf('"') + 1, code: "UNTERMINATED_STRING" });
  return raw;
}

function parseQuoted(rawValue, { line, column, field }) {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('"')) throw new ParseError(`${field} expects a double-quoted string`, { line, column });
  let out = "";
  let i = 1;
  let escaped = false;
  let closed = false;
  for (; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      if (ch === "n") out += "\n";
      else if (ch === "t") out += "\t";
      else if (ch === '"' || ch === "\\") out += ch;
      else out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") { escaped = true; continue; }
    if (ch === '"') { closed = true; break; }
    out += ch;
  }
  if (!closed) throw new ParseError(`${field} has an unterminated string`, { line, column, code: "UNTERMINATED_STRING" });
  const rest = trimmed.slice(i + 1).trim();
  if (rest) throw new ParseError(`${field} has unexpected trailing content: ${rest}`, { line, column });
  return out;
}

function lineInfo(raw, lineNo) {
  const first = raw.search(/\S/);
  return { line: lineNo, column: first < 0 ? 1 : first + 1 };
}

/**
 * Parse kernel/dialect spec text into an AST.
 * Mixed modality is NOT a parse error: it parses with modality.ambiguous=true and
 * candidates so the checker can emit MODALITY_AMBIGUOUS with locating spans.
 */
export function parse(text, { dialect = null } = {}) {
  if (typeof text !== "string") throw new ParseError("input must be a string", { line: 1, column: 1 });
  const rawLines = text.split(/\r?\n/);
  const clauses = [];
  let cur = null;

  const closeClause = () => {
    if (!cur) return;
    if (!cur.modality) cur.modality = { kind: "missing", ambiguous: false, construct: null, constructs: [], candidates: [], candidateSpans: [], span: cur.span };
    if (!cur.bound) cur.bound = { mode: "unspecified", declared: false, span: cur.span };
    clauses.push(cur);
    cur = null;
  };

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNo = idx + 1;
    const raw = rawLines[idx];
    const noComment = stripComment(raw, lineNo);
    const trimmed = noComment.trim();
    if (!trimmed) continue;
    const { line, column } = lineInfo(noComment, lineNo);

    if (!cur) {
      const clauseMatch = /^clause\s+(\S+)$/.exec(trimmed);
      if (clauseMatch) {
        const id = clauseMatch[1];
        if (!CLAUSE_ID_RE.test(id)) throw new ParseError(`invalid clause id: ${id}`, { line, column });
        cur = { id, span: { line, column }, text: null, modality: null, bound: null, threshold: null, range: null, dialect: null };
        continue;
      }
      throw new ParseError(`unexpected line outside clause: ${trimmed}`, { line, column });
    }

    if (trimmed === "end") { closeClause(); continue; }
    if (trimmed.startsWith("clause ") || trimmed.startsWith("clause\t")) {
      throw new ParseError(`clause ${cur.id} is not closed before next clause`, { line, column, code: "UNCLOSED_CLAUSE" });
    }

    const keyMatch = /^([A-Za-z][A-Za-z0-9_]*)(?:\s+(.*))?$/.exec(trimmed);
    if (!keyMatch || !FIELD_KEY_RE.test(keyMatch[1])) throw new ParseError(`malformed line inside clause ${cur.id}: ${trimmed}`, { line, column });
    const key = keyMatch[1];
    const valueRaw = (keyMatch[2] ?? "").trim();
    const requireValue = () => {
      if (!valueRaw) throw new ParseError(`${key} requires a value`, { line, column });
      return valueRaw;
    };

    if (key === "text") {
      if (cur.text) throw new ParseError(`duplicate text in clause ${cur.id}`, { line, column });
      cur.text = { value: parseQuoted(requireValue(), { line, column, field: "text" }), span: { line, column } };
      continue;
    }
    if (key === "modality") {
      if (cur.modality) throw new ParseError(`duplicate modality in clause ${cur.id}`, { line, column });
      const rawVal = requireValue();
      const tokens = rawVal.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
      if (tokens.length === 0) throw new ParseError("modality requires at least one construct", { line, column });
      for (const token of tokens) {
        if (!MODALITY_SET.has(token)) {
          throw new ParseError(`unknown modality construct: ${token}`, { line, column, code: "UNKNOWN_MODALITY" });
        }
      }
      const deduped = [...new Set(tokens)];
      const candidateSpans = deduped.map((construct) => {
        const tokenAt = trimmed.indexOf(construct);
        return { construct, span: { line, column: column + Math.max(0, tokenAt) } };
      });
      const ambiguous = deduped.length > 1;
      cur.modality = {
        kind: ambiguous ? "ambiguous" : "explicit",
        ambiguous,
        construct: ambiguous ? null : deduped[0],
        constructs: deduped,
        candidates: ambiguous ? [...deduped] : [],
        candidateSpans: ambiguous ? candidateSpans : [],
        span: { line, column },
      };
      continue;
    }
    if (key === "bound") {
      if (cur.bound) throw new ParseError(`duplicate bound in clause ${cur.id}`, { line, column });
      const mode = requireValue();
      if (!BOUND_SET.has(mode)) throw new ParseError(`unknown bound mode: ${mode}`, { line, column, code: "UNKNOWN_BOUND" });
      cur.bound = { mode, declared: true, span: { line, column } };
      continue;
    }
    if (key === "threshold") {
      if (cur.threshold) throw new ParseError(`duplicate threshold in clause ${cur.id}`, { line, column });
      const num = Number(requireValue());
      if (!Number.isFinite(num)) throw new ParseError(`threshold must be a finite number: ${valueRaw}`, { line, column });
      cur.threshold = { value: num, span: { line, column } };
      continue;
    }
    if (key === "range") {
      if (cur.range) throw new ParseError(`duplicate range in clause ${cur.id}`, { line, column });
      const parts = requireValue().split(/\s+/);
      if (parts.length !== 2) throw new ParseError("range expects exactly two numbers: <low> <high>", { line, column });
      const low = Number(parts[0]);
      const high = Number(parts[1]);
      if (!Number.isFinite(low) || !Number.isFinite(high)) throw new ParseError(`range bounds must be finite numbers: ${valueRaw}`, { line, column });
      if (low > high) throw new ParseError(`range low must be <= high: ${valueRaw}`, { line, column });
      cur.range = { low, high, span: { line, column } };
      continue;
    }
    if (key === "dialect") {
      if (cur.dialect) throw new ParseError(`duplicate dialect in clause ${cur.id}`, { line, column });
      const constructId = requireValue();
      if (!CLAUSE_ID_RE.test(constructId)) throw new ParseError(`invalid dialect construct id: ${constructId}`, { line, column });
      cur.dialect = { constructId, span: { line, column } };
      continue;
    }
    throw new ParseError(`unknown field "${key}" in clause ${cur.id}`, { line, column, code: "UNKNOWN_FIELD" });
  }

  if (cur) {
    let eofLine = 1;
    for (let k = rawLines.length - 1; k >= 0; k -= 1) {
      if (rawLines[k].trim()) { eofLine = k + 1; break; }
    }
    throw new ParseError(`clause ${cur.id} is not closed (missing end)`, {
      line: eofLine,
      column: 1,
      code: "UNCLOSED_CLAUSE",
    });
  }
  return { kind: "ai-native-kernel-program", dialect: dialect?.name ?? null, clauses };
}

/**
 * Evaluate a threshold/range against a boundary sample according to the clause's
 * explicit bound declaration. Returns true/false, or null when bound is unspecified
 * (never silently picks inclusive/exclusive).
 */
export function evaluateBound(clause, sample) {
  if (!clause || !Number.isFinite(sample)) return null;
  const mode = clause.bound?.mode ?? "unspecified";
  if (mode === "unspecified") return null;
  if (clause.threshold) {
    return mode === "bound_inclusive" ? sample >= clause.threshold.value : sample > clause.threshold.value;
  }
  if (clause.range) {
    return mode === "bound_inclusive"
      ? sample >= clause.range.low && sample <= clause.range.high
      : sample > clause.range.low && sample < clause.range.high;
  }
  return null;
}
