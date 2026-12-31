// Doc-integrity checks for the guide packs (facet-tide-pack-skills-alignment).
//
// These assert the *distribution surface* stays honest: manifest ↔ skill dirs are
// one-to-one, the version was bumped with the content, and the command shapes the
// skills teach match the CLI contract (`facet chat --harness dsh|acp|<catalog-id>`,
// `tide dispatch --harness <channel>`), which is what the change is about.
//
// Run: node --test facet/cli/guides-alignment.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const PACKS = ["facet-guide", "tide-guide"];

const read = (rel) => readFileSync(path.join(REPO, rel), "utf8");
/** `facet chat --harness` accepts the builtin, the generic ACP line, or an installed catalog harness id (plus its aliases). */
const CATALOG = JSON.parse(read("lib/harness-catalog.json"));
const CHAT_HARNESS_NAMES = new Set([
  "dsh",
  "acp",
  "claude", // legacy shorthand → claude-code, used by the docs
  ...CATALOG.harnesses.flatMap((h) => [h.id, ...(h.aliases ?? []), ...(h.execute?.names ?? [])]),
]);
const packDir = (pack) => path.join(REPO, "packs", pack);
const manifestOf = (pack) => JSON.parse(read(`packs/${pack}/manifest.json`));
const skillDirs = (pack) =>
  readdirSync(path.join(packDir(pack), "skills"))
    .filter((d) => statSync(path.join(packDir(pack), "skills", d)).isDirectory())
    .sort();
const skillText = (pack, skill) => read(`packs/${pack}/skills/${skill}/SKILL.md`);
const frontmatterName = (text) => {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return block ? (block[1].match(/^name:\s*(\S+)/m) ?? [])[1] ?? null : null;
};

/** Only fenced ```bash blocks — prose and tables may legitimately discuss a flag. */
function bashBlocks(text) {
  const blocks = [];
  const re = /```bash\n([\s\S]*?)```/g;
  for (;;) {
    const m = re.exec(text);
    if (!m) break;
    blocks.push(m[1]);
  }
  return blocks;
}

/** `--harness` values on real example lines of `command` (e.g. "facet chat"). */
function harnessValuesIn(text, command) {
  const hits = [];
  for (const block of bashBlocks(text)) {
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      if (!new RegExp(`^${command}\\b`).test(line)) continue;
      // Everything after `#` is an annotation, not part of the command shape.
      const code = line.split("#")[0];
      const m = code.match(/--harness\s+(\S+)/);
      if (!m) continue;
      const value = m[1].replaceAll("\\|", "|").replaceAll("[", "").replaceAll("]", "");
      hits.push({ line, value, domain: value.split("|")[0] });
    }
  }
  return hits;
}

test("manifest version was bumped past the initial 1.1.0 for both guide packs", () => {
  // Content changes MUST bump the version (distribution honesty); the exact
  // number moves with every edit (1.2.0 → 1.3.0 by 2026-12-10), so the
  // assertion only pins "bumped", not a frozen value.
  for (const pack of PACKS) {
    assert.notEqual(manifestOf(pack).version, "1.1.0", `${pack} manifest version`);
  }
});

test("manifest.skills[] and skills/ are one-to-one, and each body names itself", () => {
  for (const pack of PACKS) {
    const declared = manifestOf(pack).skills.map((s) => s.name).sort();
    assert.deepEqual(declared, skillDirs(pack), `${pack}: manifest.skills[] must equal skills/ dirs`);
    for (const skill of declared) {
      const text = skillText(pack, skill);
      assert.ok(text.trim().length > 200, `${pack}/${skill}: SKILL.md looks empty`);
      assert.equal(frontmatterName(text), skill, `${pack}/${skill}: frontmatter name must match the dir`);
    }
  }
});

test("tide-guide ships the merge stage (four-stage loop)", () => {
  const m = manifestOf("tide-guide");
  assert.ok(m.skills.map((s) => s.name).includes("tide-merge"), "tide-merge must be declared");
  assert.ok(existsSync(path.join(packDir("tide-guide"), "skills", "tide-merge", "SKILL.md")));
  assert.match(m.description, /dispatch[\s\S]*status[\s\S]*merge/i, "description must describe the loop");
});

test("facet-chat documents catalog harness ids as valid --harness values", () => {
  const text = skillText("facet-guide", "facet-chat");
  const hits = harnessValuesIn(text, "facet chat");
  assert.ok(hits.length > 0, "facet-chat must show at least one --harness example");
  assert.ok(hits.some((h) => h.value === "acp"), "the generic ACP line must be shown");
  assert.ok(hits.some((h) => CHAT_HARNESS_NAMES.has(h.value) && !["dsh", "acp"].includes(h.value)), "a concrete catalog harness id must be shown");
  assert.ok(text.includes("dsh|acp|<catalog-id>"), "the CLI value domain must be stated verbatim");
  // The layered harness config is still the durable way to pick an agent.
  assert.match(text, /facet harness set-default/);
  // And the same-named flags on tide must be told apart.
  assert.match(text, /tide dispatch --harness/);
});

test("every guide `facet chat --harness` example is dsh, acp, or a real catalog harness", () => {
  const offenders = [];
  for (const pack of PACKS) {
    for (const skill of skillDirs(pack)) {
      for (const hit of harnessValuesIn(skillText(pack, skill), "facet chat")) {
        if (!CHAT_HARNESS_NAMES.has(hit.value)) offenders.push(`${pack}/${skill}: ${hit.line}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "examples must not teach invented or non-catalog harness names");
});

test("tide-dispatch covers the shipped dispatch flags and the backlog vocabulary", () => {
  const text = skillText("tide-guide", "tide-dispatch");
  // Human skeleton (SKILL.md) keeps the flags a human types; internals the
  // agent looks up live in references/ (tide-human-surface layering), so the
  // full flag table must still exist — just not necessarily in the SKILL body.
  const internals = read("packs/tide-guide/skills/tide-dispatch/references/dispatch-internals.md");
  for (const flag of ["--fleet", "--repos", "--runner", "--note", "--facet-harness", "--limit"]) {
    assert.ok(text.includes(flag) || internals.includes(flag), `tide-dispatch (SKILL.md or references/) must document ${flag}`);
  }
  assert.match(text, /backlog/i, "wave vocabulary must be backlog");
  const all = text + internals;
  assert.match(all, /何时别用 tide|when not to use/i, "boundary section must exist (SKILL or references)");
  assert.match(all, /unpaired_cross_repo/, "cross-repo pairing failure mode must be named (SKILL or references)");
});

test("tide-status uses the real gate verdict vocabulary (block, not fail)", () => {
  // Human skeleton + the verdict table in references (tide-human-surface).
  const text = skillText("tide-guide", "tide-status") +
    read("packs/tide-guide/skills/tide-status/references/gate-verdicts.md");
  for (const verdict of ["pass", "block", "unknown", "env_gated_pending"]) {
    assert.ok(text.includes(`\`${verdict}\``), `gate verdict ${verdict} must be documented`);
  }
  assert.ok(!text.includes("| `fail` |"), "`fail` is not a gate verdict — it is `block`");
  assert.match(text, /file-whitelist/);
});

test("tide-ask documents --harness as a harness/channel name, not only dsh|acp", () => {
  const text = skillText("tide-guide", "tide-ask");
  const hits = harnessValuesIn(text, "tide ask");
  assert.ok(hits.length > 0, "tide-ask must show the flag");
  assert.ok(hits.some((h) => h.value.includes("<name>")), "tide-ask shows a generic harness/channel name");
  assert.match(text, /不限于 `dsh\|acp`/, "tide-ask must say --harness is not restricted to dsh|acp");
});

test("every guide pack has a README with the sync chain", () => {
  for (const pack of PACKS) {
    const rel = `packs/${pack}/README.md`;
    assert.ok(existsSync(path.join(REPO, rel)), `${rel} must exist`);
    const text = read(rel);
    assert.ok(text.trim().length > 400, `${rel} must not be a stub`);
    assert.ok(text.includes(`packs/${pack}/skills/`), `${rel}: must name the source path`);
    assert.match(text, /facet install/, `${rel}: must name the sync command`);
    assert.match(text, /version/i, `${rel}: must state the version bump rule`);
    assert.match(text, /skills\[\]/, `${rel}: must state the manifest.skills[] registration rule`);
  }
});

test("every facet skill points at facet doctor as the first stop", () => {
  for (const skill of skillDirs("facet-guide")) {
    assert.match(skillText("facet-guide", skill), /facet doctor/, `facet-guide/${skill}: must point at facet doctor`);
  }
});

test("skill metadata.version tracks the pack version", () => {
  for (const pack of PACKS) {
    const version = manifestOf(pack).version;
    for (const skill of skillDirs(pack)) {
      const text = skillText(pack, skill);
      const m = text.match(/^metadata:\n(?:[ \t]+.*\n)*?[ \t]+version:\s*"([^"]+)"/m);
      assert.ok(m, `${pack}/${skill}: frontmatter needs metadata.version`);
      assert.equal(m[1], version, `${pack}/${skill}: metadata.version must equal manifest version`);
    }
  }
});

// tide-portable-onboarding 3.2 — the distribution surface must name the
// entry ladder and the capability tiers, or a fresh install starts with a
// command that does not exist (the recon breakpoint G1).
test("tide-guide ships tide-onboard and every skill declares the entry ladder", () => {
  const declared = manifestOf("tide-guide").skills.map((s) => s.name);
  assert.ok(declared.includes("tide-onboard"), "manifest.skills[] must declare tide-onboard");
  assert.ok(skillDirs("tide-guide").includes("tide-onboard"), "skills/tide-onboard/ must exist");
  assert.deepEqual(declared.sort(), skillDirs("tide-guide"), "manifest.skills[] == skills/ (new skill included)");
  // 2026-12-15: skill-suite 增 tide-role/tide-flow/tide-explore（7→10）。集合相等性
  // 已由上一行 deepEqual 证明；这里只防「空集合」退化，不再钉死数字（钉数字的
  // 判据会随每次合法扩集假红——同族教训见 acceptance-writing.md）。
  assert.ok(declared.length >= 7, `the guide set must keep the original seven at minimum (got ${declared.length})`);

  for (const skill of skillDirs("tide-guide")) {
    const text = skillText("tide-guide", skill);
    assert.match(text, /tide-onboard/, `${skill}: must point at tide-onboard`);
    assert.match(text, /facet tide/, `${skill}: must name the \`facet tide\` alias`);
    assert.match(text, /npx --yes @finddatatechnology\/facet/, `${skill}: must name the npx fallback`);
    const packVersion = manifestOf("tide-guide").version;
    assert.match(text, new RegExp(`metadata:\\n(?:[ \\t]+.*\\n)*?[ \\t]+version:\\s*"${String(packVersion).replace(/\./g, "\\.")}"`, "m"), `${skill}: metadata.version follows the pack (${packVersion})`);
  }
});

test("tide-onboard carries the three-tier capability table and the zero-worker paths", () => {
  const text = skillText("tide-guide", "tide-onboard");
  for (const tier of ["命令档", "工具档", "对话档"]) {
    assert.match(text, new RegExp(`\\|\\s*${tier}\\s*\\|`), `tide-onboard must table the ${tier}`);
  }
  assert.match(text, /\|\s*档位\s*\|\s*判据\s*\|/, "the tier table must state its criteria");
  assert.match(text, /facet doctor/, "onboard runs the doctor");
  assert.match(text, /facet harness list/, "onboard runs harness list");
  assert.match(text, /--dry-run/, "the zero-worker path must be named");
  assert.match(text, /--no-role/, "the missing role pack path must be named");
});
