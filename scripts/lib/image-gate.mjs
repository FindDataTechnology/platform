// ── Image surface detection + content-addressed tree digest ─────────────────
//
// Pure functions only: no fs, no network, no sqlite. Callers pass the Dockerfile
// text and the changed-file list in; the digest is computed from `{path, blobSha}`
// pairs the caller already has (git index / GitHub tree API). Keeping IO out is
// what makes the gate's fifth check testable on this 8GB box.
//
// Why the surface is "final stage COPY sources + build inputs":
// the shipped image only ever contains what the last `FROM` copies in. A change
// to `server/**` matters; a change to `openspec/**` or `web/src/**` does not
// (the latter is judged by CI/e2e, its build output arrives as `web/dist`).
// Two real defects landed this way after merge and were only caught by a build:
// `73120a6a8` (facet modules missing from the COPY line → crashloop) and
// `593e1d1bc` (agent-runner imports ../claude but COPY never followed).
//
// HARD-WON PARSING RULE: the final stage writes
//   COPY --chown=node:node --from=builder /app/<src...> <dest>
// i.e. the flag is NOT `--from=builder` in first position. `grep -c
// "^COPY --from=builder" Dockerfile` is 0 while the real form is 37 lines. A
// prefix regex therefore yields an EMPTY source set, every change looks
// "not image-relevant", and the check silently never fires — the worst failure
// mode here (silent false negative). So: tokenise after `COPY`, skip every
// `--xxx` flag in ANY order, then read the positional arguments.
import { createHash } from "node:crypto";

// Spec names the build entry as `Dockerfile*` (globs, not only dotted variants):
// `Dockerfile-prod` / `Dockerfile_legacy` at the repo root are read by `docker build -f`.
// Anchored with no `/` so a nested `app/Dockerfile` stays an ordinary file.
const ROOT_DOCKERFILE = /^Dockerfile[^/]*$/;
const ROOT_BUILD_INPUT = /^(package-lock\.json|npm-shrinkwrap\.json)$/;

/**
 * Normalise a repo-relative path: drop `./`, `.` segments, repeated separators,
 * leading `/`, and the image-context prefix `/app/`. Resolve `..` segments the
 * way Docker cleans COPY paths; a `..` that would escape the root is preserved
 * so callers drop it instead of matching a repo path by accident.
 *
 * Docker accepts `.` and repeated separators inside a COPY source (`/app/./server`,
 * `/app//server`, `/app/server/./`). Stripping the `/app/` prefix once left
 * `./server` / `server/.` behind, nothing matched, and `server/tide-gate.js` read
 * "not image-relevant" — the surface silently emptied, the exact false negative
 * the `--chown` trap causes. So split on `/` and drop empty / `.` segments, then
 * treat a leading `app` of an ABSOLUTE path as the image context (a relative
 * `app/…` is a real repo directory and must stay). The bare `/app` is therefore
 * the build-context root: `""`.
 */
export function normalizeRepoPath(p) {
  const raw = String(p ?? "").trim().replace(/\\/g, "/");
  if (!raw) return "";
  const absolute = raw.startsWith("/");
  const segments = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    // `/app/...` is the image build context; `app/...` (relative) is a repo dir.
    if (segments.length === 0 && absolute && segment === "app") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else {
        segments.push("..");
      }
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

/**
 * Instructions of the final build stage (after the last `FROM`). Everything
 * before it is builder scaffolding; only the last stage's COPY lines reach the
 * image.
 *
 * Stage boundaries are detected on LOGICAL instructions, not raw lines: a
 * continuation line inside a `RUN` after the final stage's COPY (e.g. `RUN ... \`
 * followed by `    FROM x`) matches `/^\s*FROM\s/` on the raw text, becomes the
 * "last FROM", and leaves an empty tail — every real COPY silently dropped
 * (the `--chown` trap in a continuation costume). Joining continuations first
 * keeps `FROM` buried inside a RUN attached to the RUN instruction, which does
 * not start with `FROM`.
 */
function finalStageInstructions(dockerfileText) {
  const instructions = logicalLines(String(dockerfileText ?? "").split(/\r?\n/));
  let lastFrom = -1;
  for (let i = 0; i < instructions.length; i += 1) {
    if (/^FROM\s+\S/i.test(instructions[i])) lastFrom = i;
  }
  return lastFrom === -1 ? [] : instructions.slice(lastFrom + 1);
}

// Heredoc delimiter on an instruction line: `<<EOF`, `<<-EOF`, `<<'EOF'`,
// `<<-"EOF"`. `<<<` (a shell here-string) does not match because the unquoted
// word class excludes `<` and a quoted form must start with a quote.
const HEREDOC_MARKER = /<<(-?)(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))/g;
const HEREDOC_TOKEN = /^<<-?(?:"[^"]*"|'[^']*'|[A-Za-z0-9_.-]+)$/;

/** Heredoc delimiters declared on one logical instruction (RUN/COPY/ADD only). */
function heredocMarkers(instruction) {
  if (!/^(RUN|COPY|ADD)\s/i.test(instruction)) return [];
  const markers = [];
  for (const match of instruction.matchAll(HEREDOC_MARKER)) {
    markers.push({ stripTabs: match[1] === "-", word: match[2] ?? match[3] ?? match[4] });
  }
  return markers;
}

/**
 * Skip heredoc bodies starting at `start`. Returns the index of the last line
 * consumed, or `start - 1` when any terminator is missing: an unmatched marker
 * (e.g. `RUN grep '<<EOF' file` with no EOF line) must never swallow the rest
 * of the Dockerfile and silently empty the surface.
 */
function heredocEnd(lines, start, markers) {
  let index = start;
  for (const { stripTabs, word } of markers) {
    let end = -1;
    for (let i = index; i < lines.length; i += 1) {
      const candidate = stripTabs ? lines[i].replace(/^\t+/, "") : lines[i];
      if (candidate === word) {
        end = i;
        break;
      }
    }
    if (end === -1) return start - 1;
    index = end + 1;
  }
  return index - 1;
}

/** Join `\`-continuations so one logical instruction is one string. */
function logicalLines(lines) {
  const out = [];
  let acc = null;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    // Docker removes full-line comments before continuation processing —
    // including a comment that sits between a trailing `\` and the rest of the
    // instruction. Concatenating the comment text ended the continuation early
    // and silently dropped every source after it (the `--chown` trap in a new
    // costume).
    if (trimmed.startsWith("#")) continue;
    if (acc === null) {
      if (!trimmed) continue;
      acc = trimmed;
    } else {
      // BuildKit skips empty continuation lines (with a warning) rather than
      // ending the instruction on a blank. Ending it split the source list:
      // the fragment before the blank has no positional pair (dropped) and the
      // lines after it are never COPY instructions — surface silently empty,
      // the `--chown` trap in a whitespace costume.
      if (!trimmed) continue;
      acc = `${acc} ${trimmed}`;
    }
    if (acc.endsWith("\\")) {
      acc = acc.slice(0, -1).trimEnd();
      continue;
    }
    out.push(acc);
    // Heredoc bodies are inline file content, not Dockerfile instructions. Left
    // in the stream, a body line starting with `FROM` resets the "last FROM"
    // and a body line starting with `COPY` invents a phantom repo source — the
    // surface either empties (every change reads not-relevant) or matches files
    // that are not in the image. BuildKit heredocs may also stack on one line
    // (`<<A <<B`), so consume bodies for every marker in order.
    const markers = heredocMarkers(acc);
    if (markers.length > 0) i = heredocEnd(lines, i + 1, markers);
    acc = null;
  }
  if (acc !== null) out.push(acc);
  return out;
}

/**
 * `COPY . .` / `COPY /app /app` copy the whole build context: every repo file is
 * in the image. Kept as the literal source `"."` (see `matchesSource`) instead of
 * being dropped — dropping it would leave the surface empty and the check would
 * silently never fire again, the same false negative as the `--chown` trap.
 */
function isWholeContextSource(src) {
  // Every spelling of "the build context root" normalises to "" or "."
  // (`./`, `.`, `/app/`, `/app/.`, `/app/./`). Checking only the literal forms
  // let those through to the `!norm` drop below — surface empty, check silently
  // inert. The bare `/app` literal is kept as documentation of the Docker form;
  // `normalizeRepoPath` now also maps it to `""`.
  if (src === "/app") return true;
  const norm = normalizeRepoPath(src);
  return norm === "" || norm === ".";
}

/** Stage aliases declared by `FROM <image> AS <name>` anywhere in the file. */
function stageAliases(dockerfileText) {
  const aliases = new Set();
  for (const raw of logicalLines(String(dockerfileText ?? "").split(/\r?\n/))) {
    const match = raw.match(/^FROM\s+(?:--\S+\s+)*\S+\s+AS\s+(\S+)/i);
    if (match) aliases.add(match[1].toLowerCase());
  }
  return aliases;
}

/**
 * Is `--from=<ref>` unambiguously an external image (not a stage of this
 * Dockerfile)? Only then are its sources outside the repo. Fail closed on an
 * undeclared bare name (`--from=builder` in a Dockerfile snippet): treating it
 * as external would empty the surface and the check would silently never fire —
 * the same false negative as the `--chown` trap.
 */
function isExternalImageRef(ref, aliases) {
  if (!ref) return false;
  const value = ref.toLowerCase();
  if (aliases.has(value)) return false; // local stage alias (`builder` in this repo)
  if (/^\d+$/.test(value)) return false; // numeric stage index (also local)
  return value === "scratch" || /[/:@]/.test(value); // registry/repo, tag, digest
}

/** One COPY/ADD source → repo-relative entry in `sources` (see `finalCopySources`). */
function pushCopySource(sources, src) {
  if (isWholeContextSource(src)) {
    if (!sources.includes(".")) sources.push(".");
    return;
  }
  // Absolute paths outside the build context (`/opt/dsh`) are not repo files —
  // a change in this worktree cannot alter them. (`/app` itself is handled
  // above as the whole context, not as a directory called `app`.)
  if (src.startsWith("/") && !src.startsWith("/app/")) return;
  // `$VAR` / `${VAR}` is expanded by the builder (ARG/ENV), so the static
  // source is unknowable. Matching the literal text discovers nothing and the
  // check silently never fires again — fail closed to the whole build context.
  if (/(?<!\\)\$(\{|[A-Za-z_])/.test(src)) {
    if (!sources.includes(".")) sources.push(".");
    return;
  }
  const norm = normalizeRepoPath(src);
  if (!norm || norm === "." || norm.startsWith("..")) return;
  if (!sources.includes(norm)) sources.push(norm);
}

/** `ADD <url|git-remote>` fetches from off-repo; a worktree change cannot alter it. */
function isExternalAddSource(src) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(src) || /^git@/i.test(src) || /^github\.com\//i.test(src);
}

/** `--from` value inside a leading flag string (`--from=ref` form). */
function fromFlagOf(flagTokens) {
  for (const token of flagTokens) {
    if (token.startsWith("--from=")) return token.slice("--from=".length);
  }
  return null;
}

/**
 * Every source path the final stage copies in (`COPY` and `ADD`), normalised to
 * repo-relative. Flags are skipped in any position (`--chown=… --from=builder …`
 * is the real shape in this repo). Sources outside the repo (`/opt/…`, any COPY
 * from an external image such as `--from=nginx:alpine conf.d/x.conf`, or an ADD
 * from a URL/git remote) are dropped — a change in this worktree cannot alter
 * them. A whole-context source (`COPY . .`) or a variable-bearing source
 * (`/app/${DIR}`, unresolvable statically) stays as `"."` so `imageSurfaceOf`
 * fails closed and flags every file.
 */
export function finalCopySources(dockerfileText) {
  const text = String(dockerfileText ?? "");
  const aliases = stageAliases(text);
  const sources = [];
  const push = (verb, src) => {
    if (verb === "ADD" && isExternalAddSource(src)) return;
    pushCopySource(sources, src);
  };
  // Instructions are already logical (continuations joined, comments stripped):
  // do NOT feed them through `logicalLines` a second time — an instruction that
  // literally ends with an escaped backslash would lose it and swallow the next
  // instruction.
  for (const raw of finalStageInstructions(text)) {
    // `ADD` is legal in the final stage and copies build-context sources the
    // same way COPY does; ignoring the verb would silently empty the surface
    // for anything it ships.
    const instruction = raw.match(/^(COPY|ADD)\s/i);
    if (!instruction) continue;
    const verb = instruction[1].toUpperCase();
    // JSON-array form `COPY --flags ["src", ..., "dest"]` is legal Docker syntax
    // and the obvious reformat for the 30+ source facet line. The whitespace
    // tokeniser below would read `["/app/x",` as a path and match nothing — the
    // surface would silently empty out (same false negative as the `--chown`
    // trap). Sources/dest split is the same: last element is the destination.
    const json = raw.match(/^(?:COPY|ADD)\s+((?:--\S+\s+)*)(\[[\s\S]*\])\s*$/i);
    if (json) {
      const flagTokens = json[1].trim().split(/\s+/).filter(Boolean);
      if (isExternalImageRef(fromFlagOf(flagTokens), aliases)) continue;
      let specs;
      try {
        specs = JSON.parse(json[2]);
      } catch {
        continue; // malformed JSON: no sources, never invent one
      }
      if (!Array.isArray(specs) || specs.length < 2 || !specs.every((s) => typeof s === "string")) continue;
      for (const src of specs.slice(0, -1)) push(verb, src);
      continue;
    }
    const tokens = raw.split(/\s+/).slice(1); // drop the COPY/ADD verb
    const flagTokens = [];
    const positional = [];
    for (const token of tokens) {
      if (!token) continue;
      if (token.startsWith("--")) {
        flagTokens.push(token); // --chown / --from / --link …
        continue;
      }
      // `COPY <<EOF /app/x` writes the heredoc body inline; `<<EOF` is not a
      // repo path. Keeping it as a source invents a phantom path and pushes the
      // real destination into the source slice.
      if (HEREDOC_TOKEN.test(token)) continue;
      positional.push(token);
    }
    // A relative source of `COPY --from=<external image>` comes from that
    // image's filesystem, not this repo; counting it would flag unrelated
    // changes (fail-closed in the wrong direction).
    if (isExternalImageRef(fromFlagOf(flagTokens), aliases)) continue;
    if (positional.length < 2) continue; // needs at least one source + a dest
    for (const src of positional.slice(0, -1)) push(verb, src);
  }
  return sources;
}

/** Single-level glob (`*.js`, `file?.js`, `v[0-9].js`) → regex; `**` spans directories. */
function globToRegExp(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i += 1;
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      // Dockerfile COPY globs follow Go filepath.Match: `?` is one non-`/` char.
      re += "[^/]";
    } else if (ch === "[") {
      // Go filepath.Match character class: `[abc]`, `[0-9]`, `[!a-z]`.
      const close = pattern.indexOf("]", i + 1);
      if (close === -1) {
        re += "\\[";
      } else {
        let body = pattern.slice(i + 1, close);
        let negate = false;
        if (body.startsWith("!") || body.startsWith("^")) {
          negate = true;
          body = body.slice(1);
        }
        if (body === "") {
          re += "\\[\\]";
        } else {
          const escaped = body.replace(/[\\[]/g, "\\$&");
          re += negate ? `[^/${escaped}]` : `[${escaped}]`;
          i = close;
        }
      }
    } else if ("\\^$.|?+()[]{}".includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * Does a changed file fall under one final-stage COPY source?
 *
 * A source matches itself and anything beneath it. A git tree cannot contain a
 * file and a directory at the same path (`facet/index.js` as a file excludes
 * `facet/index.js/…`), so applying subtree containment to explicit file sources
 * too is harmless — while guessing "last segment has a dot ⇒ file" silently
 * dropped every descendant of a dotted directory (`.well-known`, `releases/v1.2`),
 * the same silent false negative as the `--chown` trap one directory naming away.
 */
function matchesSource(file, source) {
  if (source === ".") return true; // whole build context — fail closed
  if (source.includes("*") || source.includes("?") || source.includes("[")) {
    const re = globToRegExp(source);
    if (re.test(file)) return true;
    // A glob can match a DIRECTORY (`COPY /app/server/* ./` matches `server/deep`),
    // and Docker copies matched directories recursively (BuildKit matches with
    // patternmatcher.MatchesOrParentMatches). Testing only the full file path
    // missed every descendant of a glob-matched directory — the same silent false
    // negative as the `--chown` trap in a directory-glob costume. Check ancestors.
    let slash = file.lastIndexOf("/");
    while (slash > 0) {
      if (re.test(file.slice(0, slash))) return true;
      slash = file.lastIndexOf("/", slash - 1);
    }
    return false;
  }
  return file === source || file.startsWith(`${source}/`);
}

function buildInputRule(file) {
  if (ROOT_DOCKERFILE.test(file)) return "dockerfile";
  if (file === ".dockerignore") return "dockerignore";
  if (ROOT_BUILD_INPUT.test(file)) return "build-input";
  // The builder installs each SPA's dep tree from its own manifest (`:78-79`,
  // `npm --prefix web ci` / `npm --prefix facet/web ci`) before building the
  // dist that the final stage copies (:314, :344). A change to either manifest
  // changes shipped bytes, so they are build inputs like the root lockfile.
  if (/^(web|facet\/web)\/(package\.json|package-lock\.json|npm-shrinkwrap\.json)$/.test(file)) return "build-input";
  // The builder consumes these before `COPY . .`; they steer the build itself.
  if (file === "dsh-matrix" || file.startsWith("dsh-matrix/")) return "build-input";
  return null;
}

/**
 * @param {{changedFiles?: string[], dockerfileText?: string}} input
 * @returns {{relevant: boolean, matches: Array<{file: string, rule: "dockerfile"|"dockerignore"|"build-input"|"final-copy"}>}}
 */
export function imageSurfaceOf({ changedFiles = [], dockerfileText = "" } = {}) {
  const files = [];
  const seen = new Set();
  for (const raw of changedFiles ?? []) {
    const file = normalizeRepoPath(raw);
    if (!file || seen.has(file)) continue;
    seen.add(file);
    files.push(file);
  }

  const sources = finalCopySources(dockerfileText);
  const matches = [];
  for (const file of files) {
    const buildRule = buildInputRule(file);
    if (buildRule) {
      matches.push({ file, rule: buildRule });
      continue;
    }
    if (sources.some((src) => matchesSource(file, src))) {
      matches.push({ file, rule: "final-copy" });
    }
  }
  return { relevant: matches.length > 0, matches };
}

/**
 * Content-addressed digest over `{path, blobSha}` pairs.
 *
 * git blob shas (not file bytes) so the record side can recompute the same digest
 * straight from the GitHub trees API without downloading anything. Sorted by path
 * ⇒ order-independent; changing one blob ⇒ changes the digest.
 *
 * @param {Array<{path: string, blobSha: string}>} entries
 * @returns {string} 64-char hex sha256
 */
export function imageTreeDigest(entries = []) {
  const rows = (entries ?? [])
    .map((entry) => ({
      path: normalizeRepoPath(entry?.path),
      blobSha: String(entry?.blobSha ?? ""),
    }))
    .filter((entry) => entry.path !== "")
    // Path alone is only a partial order when a caller merges two sources and
    // repeats a path with different blobs; tie-break so the digest stays
    // order-independent (it is the verdict key and branch name).
    .sort((a, b) => {
      if (a.path !== b.path) return a.path < b.path ? -1 : 1;
      return a.blobSha < b.blobSha ? -1 : a.blobSha > b.blobSha ? 1 : 0;
    })
    .map((entry) => `${entry.blobSha} ${entry.path}\n`)
    .join("");
  return createHash("sha256").update(rows).digest("hex");
}

/** First 12 hex chars — the branch-safe short form (`tide-gate/<12>`). */
export function shortDigest(digest) {
  return String(digest ?? "").slice(0, 12);
}
