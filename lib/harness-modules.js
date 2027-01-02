// ── Declarative module rendering (openspec: harness-library-modules §4/§6) ──
//
// One place that knows "what bytes does module X of pack Y look like", because
// two writers need it: the FACET CLI (a user's own home) and the agent-runner
// (a private workspace). They target different filesystems but must produce the
// same native form, or the same pack reads differently depending on where it
// landed.
//
// Managed blocks carry the pack id in the marker, not just the kind. Two packs
// installing instructions into one CLAUDE.md is the normal case, and a marker
// that only names the kind makes the second write replace the first — which is
// the opposite of D3's "each writer owns its own block".

import path from "node:path";

/** The four declaration-only kinds. Mirrors pack-manifest's PACK_MODULE_KINDS. */
export const FACET_MODULE_KINDS = Object.freeze(["instructions", "commands", "rules", "subagents"]);

/** Block marker for one kind from one pack: `facet:<kind>:<packId>`. */
export function moduleMarker(kind, packId) {
  return `facet:${kind}:${packId}`;
}

/**
 * Native file form for a kind on a harness, or null when unsupported.
 *
 * Markdown is the verified form for claude-code / opencode / codex (all three
 * document a markdown command file with frontmatter). Gemini CLI's custom
 * commands are TOML; its subagents have no documented location, which is why
 * the catalog declares no subagentsDir for it.
 */
export function moduleFormat(harness, kind) {
  if (kind === "instructions") return "markdown";
  if (harness === "gemini-cli") {
    // shortcut: gemini's *.toml command shape is taken from its docs, not from
    // a real turn on this machine. §7.1 is the verification that closes it.
    return kind === "commands" ? "toml" : null;
  }
  return "markdown";
}

const frontmatter = (fields) =>
  ["---", ...Object.entries(fields).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${JSON.stringify(String(v))}`), "---", ""].join("\n");

/**
 * The text of one module entry, wrapped in its block markers.
 *
 * `block` is what the ledger hashes: everything between (and including) the
 * markers, so verification is exact rather than "roughly these lines".
 *
 * `ledgerText` is the part retract will hash back. It equals the whole text
 * except for subagents, where the frontmatter must sit OUTSIDE the managed
 * block (see below) — hashing the frontmatter there would record a hash that
 * retract can never recompute, so the file would read as "edited by hand" and
 * never be removed.
 */
export function renderModuleEntry(kind, entry, { packId, harness }) {
  const marker = moduleMarker(kind, packId);
  const format = moduleFormat(harness, kind);
  // Subagents are the one kind where the harness reads FRONTMATTER, not the
  // managed-comment region: Claude Code only discovers a file whose first bytes
  // are `---`. Wrapping it in `<!-- begin -->` therefore installs a file the
  // harness never sees — verified 2026-12-03 by a real turn listing subagents
  // (managed block ⇒ absent from the roster; frontmatter first ⇒ present).
  // The marker still delimits the body so retract stays byte-exact.
  if (kind === "subagents") {
    const refs = [];
    if (entry.skills?.length) refs.push(`技能：${entry.skills.join("、")}`);
    if (entry.mcpServers?.length) refs.push(`MCP：${entry.mcpServers.join("、")}`);
    const fm = frontmatter({ name: entry.name, description: entry.description });
    const body = `<!-- ${marker}:begin -->\n${entry.prompt.trim()}\n${refs.length ? `\n${refs.join("；")}\n` : ""}<!-- ${marker}:end -->\n`;
    return { marker, text: fm + body, ledgerText: body };
  }
  let body;
  if (kind === "instructions") {
    body = `## ${entry.title}\n\n${entry.content.trim()}\n`;
  } else if (kind === "commands") {
    body = format === "toml"
      ? `description = ${JSON.stringify(entry.description)}\nprompt = ${JSON.stringify(entry.prompt.trim())}\n`
      : frontmatter({ description: entry.description }) + entry.prompt.trim() + "\n";
  } else if (kind === "rules") {
    const fm = entry.paths?.length ? `---\npaths:\n${entry.paths.map((p) => `  - ${JSON.stringify(p)}`).join("\n")}\n---\n\n` : "";
    body = fm + entry.content.trim() + "\n";
  }
  return { marker, text: `<!-- ${marker}:begin -->\n${body}<!-- ${marker}:end -->\n` };
}

/**
 * The file one entry lands in. `target` is the catalog landing spot: for
 * instructions it is the instruction FILE, for the other kinds a directory.
 */
export function moduleFilePath(kind, entry, target, harness) {
  if (kind === "instructions") return target;
  const name = entry.name ?? entry.title;
  const ext = moduleFormat(harness, kind) === "toml" ? ".toml" : ".md";
  return path.join(target, `${name}${ext}`);
}

/** Replace our block in `text`, or append it. Bytes outside are preserved. */
export function upsertModuleBlock(text, marker, blockText) {
  const begin = `<!-- ${marker}:begin -->`;
  const end = `<!-- ${marker}:end -->`;
  const start = text.indexOf(begin);
  const stop = text.indexOf(end);
  if (start !== -1 && stop > start) {
    const blockEnd = stop + end.length;
    // Consume one trailing newline that belongs to the block's framing.
    const tail = text[blockEnd] === "\n" ? blockEnd + 1 : blockEnd;
    return text.slice(0, start) + blockText + text.slice(tail);
  }
  if (start !== -1) return text.slice(0, start) + blockText; // stray begin: ours, rebuild
  const sep = text === "" ? "" : text.endsWith("\n") ? "" : "\n";
  return text + sep + blockText;
}

/** All entries of one kind from a pack manifest, or [] when absent. */
export function moduleEntries(manifest, kind) {
  const v = manifest?.[kind];
  return Array.isArray(v) ? v : [];
}
