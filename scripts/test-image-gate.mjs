#!/usr/bin/env node
// Unit tests for scripts/lib/image-gate.mjs — the gate's pure image surface.
//
// Two things these tests exist to prevent:
//  1. Silent false negative: the final stage writes
//     `COPY --chown=node:node --from=builder /app/<src> <dest>`, so a
//     `^COPY --from=builder` prefix regex finds ZERO sources and every change
//     is judged "not image-relevant" — the check would never fire and nobody
//     would notice. Pinned by both a synthetic case and the REAL Dockerfile.
//  2. False positive on docs-only changes: openspec/**, docs/**, web/src/**,
//     .github/** must stay outside the surface, or every change gets blocked.
//
// The real-Dockerfile case is the "criterion must fire on real data" proof: it
// reads the file this repo actually builds and asserts the five runtime paths
// the spec names land in `matches`.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  finalCopySources,
  imageSurfaceOf,
  imageTreeDigest,
  normalizeRepoPath,
  shortDigest,
} from "./lib/image-gate.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_DOCKERFILE = readFileSync(path.join(REPO, "Dockerfile"), "utf8");
const realStat = (rel) => {
  try {
    return statSync(path.join(REPO, rel));
  } catch {
    return null;
  }
};

// The shape the spec pins: flags before --from, which breaks prefix parsing.
const CHOWN_FORM = [
  "FROM node:22 AS builder",
  "WORKDIR /app",
  "COPY . .",
  "FROM node:22-slim AS runtime",
  "WORKDIR /app",
  "COPY --chown=node:node --from=builder /app/server ./server",
  "",
].join("\n");

const ruleOf = (result, file) => result.matches.find((m) => m.file === file)?.rule;

describe("imageSurfaceOf — build entries", () => {
  test("Dockerfile and .dockerignore are relevant with their own rule", () => {
    const result = imageSurfaceOf({
      changedFiles: ["Dockerfile", ".dockerignore"],
      dockerfileText: CHOWN_FORM,
    });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "Dockerfile"), "dockerfile");
    assert.equal(ruleOf(result, ".dockerignore"), "dockerignore");
  });

  test("Dockerfile.* variants count as dockerfile; package-lock and dsh-matrix as build-input", () => {
    const result = imageSurfaceOf({
      changedFiles: ["Dockerfile.dev", "package-lock.json", "dsh-matrix/prune.mjs"],
      dockerfileText: CHOWN_FORM,
    });
    assert.equal(ruleOf(result, "Dockerfile.dev"), "dockerfile");
    assert.equal(ruleOf(result, "package-lock.json"), "build-input");
    assert.equal(ruleOf(result, "dsh-matrix/prune.mjs"), "build-input");
  });

  test("a Dockerfile nested in a subdirectory is not the image's Dockerfile", () => {
    const result = imageSurfaceOf({
      changedFiles: ["app/Dockerfile"],
      dockerfileText: CHOWN_FORM,
    });
    assert.equal(result.relevant, false);
    assert.deepEqual(result.matches, []);
  });

  test("Dockerfile* root variants without a dot (Dockerfile-prod) are dockerfile entries", () => {
    // The spec names the build entry as `Dockerfile*`; `docker build -f Dockerfile-prod`
    // is a legal root entry. Only matching `Dockerfile.<ext>` made those files read
    // "not image-relevant" — the image check would silently never fire for a tree
    // that actually changes the build. Nested paths stay ordinary files.
    for (const file of ["Dockerfile-prod", "Dockerfile_legacy"]) {
      const result = imageSurfaceOf({ changedFiles: [file], dockerfileText: CHOWN_FORM });
      assert.equal(result.relevant, true, `${file} must be image-relevant`);
      assert.equal(ruleOf(result, file), "dockerfile");
    }
    assert.equal(imageSurfaceOf({ changedFiles: ["app/Dockerfile-prod"], dockerfileText: CHOWN_FORM }).relevant, false);
  });

  test("web and facet/web builder manifests are build inputs", () => {
    // The builder runs `npm --prefix web ci` / `npm --prefix facet/web ci`, then
    // builds web/dist and facet/web/dist — both copied by the final stage (:314,
    // :344). A lockfile bump rebuilds shipped bytes. Missing these is the same
    // silent false negative as the `--chown` prefix trap: the image changes but
    // no image check ever fires. Proven against the REAL Dockerfile, not a stub.
    for (const file of [
      "web/package.json",
      "web/package-lock.json",
      "facet/web/package.json",
      "facet/web/package-lock.json",
    ]) {
      const result = imageSurfaceOf({ changedFiles: [file], dockerfileText: REAL_DOCKERFILE });
      assert.equal(result.relevant, true, `${file} must be image-relevant`);
      assert.equal(ruleOf(result, file), "build-input", `${file} must be build-input`);
    }
    // Negative control: source under the same dirs does NOT reach the image
    // except through the built dist, so it stays outside the surface.
    assert.equal(imageSurfaceOf({ changedFiles: ["web/src/App.tsx"], dockerfileText: REAL_DOCKERFILE }).relevant, false);
  });

  test("build entries fire even when the Dockerfile text is missing", () => {
    // The caller reads Dockerfile text from disk; if that read ever comes back
    // empty, a Dockerfile-family change must STILL be relevant. Otherwise the
    // surface empties out and the image check silently never fires — the same
    // false negative as the `--chown` prefix trap.
    for (const file of ["Dockerfile", "Dockerfile.prod", ".dockerignore", "package-lock.json", "dsh-matrix/prune.mjs"]) {
      const result = imageSurfaceOf({ changedFiles: [file], dockerfileText: "" });
      assert.equal(result.relevant, true, `${file} must be relevant without Dockerfile text`);
    }
  });
});

describe("imageSurfaceOf — negative controls (must not fire)", () => {
  test("openspec + docs + web/src + .github are not image-relevant", () => {
    const result = imageSurfaceOf({
      changedFiles: [
        "openspec/changes/add-image-gate-for-change-pipeline/proposal.md",
        "docs/registry-maintenance.md",
        "web/src/App.tsx",
        ".github/workflows/ci.yml",
      ],
      dockerfileText: REAL_DOCKERFILE,
    });
    assert.equal(result.relevant, false);
    assert.deepEqual(result.matches, []);
  });

  test("empty input yields not relevant, empty matches", () => {
    assert.deepEqual(imageSurfaceOf({}), { relevant: false, matches: [] });
    assert.deepEqual(imageSurfaceOf(), { relevant: false, matches: [] });
  });

  test("builder-stage sources and `COPY . .` do not widen the surface", () => {
    const dockerfile = [
      "FROM node:22 AS builder",
      "WORKDIR /app",
      "COPY docs /app/docs",
      "COPY . .",
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node --from=builder /app/server ./server",
      "",
    ].join("\n");
    // docs/ is only copied in the builder stage, and there is no final `COPY . .`,
    // so a docs change must not be relevant.
    const result = imageSurfaceOf({ changedFiles: ["docs/foo.md"], dockerfileText: dockerfile });
    assert.equal(result.relevant, false);

    const builderOnly = imageSurfaceOf({ changedFiles: ["builder-tools/x.js"], dockerfileText: dockerfile });
    assert.equal(builderOnly.relevant, false);
  });
});

describe("imageSurfaceOf — final stage COPY sources", () => {
  test("runtime dirs land as final-copy (spec scenario)", () => {
    const changedFiles = [
      "server/tide-gate.js",
      "facet/index.js",
      "scripts/tide-image-gate.mjs",
      "lib/wave-ledger.js",
      "agent-runner/index.js",
    ];
    const result = imageSurfaceOf({ changedFiles, dockerfileText: REAL_DOCKERFILE });
    assert.equal(result.relevant, true);
    for (const file of changedFiles) {
      assert.equal(ruleOf(result, file), "final-copy", `${file} should be final-copy`);
    }
  });

  test("--chown leading flags still resolve sources (and a prefix regex would find none)", () => {
    const result = imageSurfaceOf({
      changedFiles: ["server/tide-gate.js"],
      dockerfileText: CHOWN_FORM,
    });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");

    // The trap this guards: the naive parser everyone reaches for finds nothing.
    assert.equal((CHOWN_FORM.match(/^COPY --from=builder/gm) ?? []).length, 0);
    assert.deepEqual(finalCopySources(CHOWN_FORM), ["server"]);
  });

  test("flags may appear in any order and multi-source COPY lines all count", () => {
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --link --from=builder --chown=node:node /app/a.js /app/b/c.js /app/d ./out/",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["a.js", "b/c.js", "d"]);
    const result = imageSurfaceOf({ changedFiles: ["a.js", "b/c.js", "d/x.js"], dockerfileText: dockerfile });
    assert.equal(result.relevant, true);
    for (const file of ["a.js", "b/c.js", "d/x.js"]) {
      assert.equal(ruleOf(result, file), "final-copy", `${file} should match`);
    }
  });

  test("a final-stage whole-context copy widens to the whole repo (fail-closed)", () => {
    // If the runtime stage ever switches to `COPY . .`, every repo file is in the
    // image. Dropping `.` as a "non-repo source" would make the surface empty and
    // the check would silently never fire again — the same false-negative trap as
    // the `--chown` prefix bug, one Dockerfile edit away.
    const dockerfile = [
      "FROM node:22 AS builder",
      "COPY . .",
      "RUN npm ci",
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node . .",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["."]);
    for (const file of ["openspec/changes/x/proposal.md", "docs/a.md", "web/src/App.tsx", "server/tide-gate.js"]) {
      const result = imageSurfaceOf({ changedFiles: [file], dockerfileText: dockerfile });
      assert.equal(result.relevant, true, `${file} is inside a whole-context copy`);
      assert.equal(ruleOf(result, file), "final-copy");
    }
  });

  test("`COPY /app/./` and `COPY ./.` are whole context too, not an empty surface", () => {
    // Same build-context copy in different spelling. The literal-only check used
    // to let these reach `!norm`/`norm === "."` and drop them, leaving ZERO final
    // sources — every subsequent change reads "not image-relevant" and the check
    // silently never fires, the `--chown` trap one cosmetic edit away.
    for (const src of ["/app/./", "./.", "././"]) {
      const dockerfile = ["FROM node:22-slim", `COPY --from=builder ${src} /app`, ""].join("\n");
      assert.deepEqual(finalCopySources(dockerfile), ["."], `whole context: ${src}`);
      const result = imageSurfaceOf({
        changedFiles: ["openspec/changes/x/proposal.md"],
        dockerfileText: dockerfile,
      });
      assert.equal(result.relevant, true, `${src} must fail closed`);
    }
  });

  test("`/app` itself is the build context, not a directory named `app`", () => {
    const dockerfile = ["FROM node:22-slim", "COPY --from=builder /app /app", ""].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["."]);
    assert.equal(imageSurfaceOf({ changedFiles: ["lib/wave-ledger.js"], dockerfileText: dockerfile }).relevant, true);
  });

  test("single-level glob source matches only that directory level", () => {
    const dockerfile = ["FROM node:22-slim", "COPY --from=builder /app/*.js ./", ""].join("\n");
    assert.equal(imageSurfaceOf({ changedFiles: ["db.js"], dockerfileText: dockerfile }).relevant, true);
    assert.equal(imageSurfaceOf({ changedFiles: ["server/db.js"], dockerfileText: dockerfile }).relevant, false);
    assert.equal(imageSurfaceOf({ changedFiles: ["db.mjs"], dockerfileText: dockerfile }).relevant, false);
  });

  test("file sources are exact, directory sources are prefixes", () => {
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --from=builder /app/facet/index.js ./facet/index.js",
      "COPY --from=builder /app/server ./server",
      "",
    ].join("\n");
    // directory prefix
    assert.equal(imageSurfaceOf({ changedFiles: ["server/deep/x.js"], dockerfileText: dockerfile }).relevant, true);
    // exact file
    assert.equal(imageSurfaceOf({ changedFiles: ["facet/index.js"], dockerfileText: dockerfile }).relevant, true);
    // sibling of an exact file source is NOT a directory match
    assert.equal(imageSurfaceOf({ changedFiles: ["facet/index.jsx"], dockerfileText: dockerfile }).relevant, false);
  });

  test("an explicit file source does not cover its directory siblings", () => {
    // The real Dockerfile names facet modules one by one (:333): a NEW module
    // beside them is exactly the `73120a6a8` crashloop shape, so the surface
    // must come from the COPY line, not from a guessed directory.
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --chown=node:node --from=builder /app/facet/index.js /app/facet/board.js ./facet/",
      "",
    ].join("\n");
    assert.equal(imageSurfaceOf({ changedFiles: ["facet/index.js"], dockerfileText: dockerfile }).relevant, true);
    assert.equal(imageSurfaceOf({ changedFiles: ["facet/brand-new.js"], dockerfileText: dockerfile }).relevant, false);
  });

  test("JSON-array COPY form resolves its sources instead of silently emptying the surface", () => {
    // Docker's other sanctioned spelling. The 30+ source facet COPY at :333 is the
    // line most likely to be reformatted this way; whitespace-tokenising it reads
    // `["/app/facet/index.js",` as a path, matches nothing, and every change under
    // those sources reads "not image-relevant" — the `--chown` trap in a new
    // costume. No real Dockerfile line uses JSON form today, so this is additive.
    const dockerfile = [
      "FROM node:22-slim",
      'COPY --chown=node:node --from=builder ["/app/facet/index.js", "/app/server", "./"]',
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["facet/index.js", "server"]);
    const result = imageSurfaceOf({
      changedFiles: ["facet/index.js", "server/tide-gate.js", "docs/a.md"],
      dockerfileText: dockerfile,
    });
    assert.equal(ruleOf(result, "facet/index.js"), "final-copy");
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
    assert.equal(ruleOf(result, "docs/a.md"), undefined);
    // Whole-context spelling in JSON form fails closed too.
    assert.deepEqual(finalCopySources('FROM node:22-slim\nCOPY [".", "/app"]'), ["."]);
    // Malformed JSON stays inert rather than throwing or inventing sources.
    assert.deepEqual(finalCopySources('FROM node:22-slim\nCOPY ["a.js", \n'), []);
  });

  test("a COPY split over `\\` continuations is one instruction", () => {
    // The real Dockerfile keeps every COPY on one line today (zero continuations),
    // but `:333` carries 30+ facet sources on a single line — the obvious next
    // edit is wrapping it with `\`. Without joining, each physical line is parsed
    // alone: the first tokenises to `COPY --from=builder` with no positional pair
    // (dropped), the rest are never COPY lines at all. The surface for `facet`
    // would empty out and every facet change would read "not image-relevant" —
    // the same silent false negative as the `--chown` prefix trap, one cosmetic
    // reformat away.
    const dockerfile = [
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node --from=builder \\",
      "  /app/facet/index.js /app/facet/studio.js \\",
      "  ./facet/",
      "COPY --from=builder /app/server \\",
      "  ./server",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["facet/index.js", "facet/studio.js", "server"]);
    const result = imageSurfaceOf({
      changedFiles: ["facet/studio.js", "server/tide-gate.js"],
      dockerfileText: dockerfile,
    });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "facet/studio.js"), "final-copy");
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
  });

  test("a blank line inside a `\\` continuation is skipped, not the end of the instruction", () => {
    // BuildKit skips empty continuation lines (with a warning) rather than
    // ending the instruction there. Ending it drops every source on the lines
    // after the blank — the first fragment has no positional pair and the
    // remaining lines are not COPY instructions at all, so the surface silently
    // empties and the image check never fires (the `--chown` trap in a
    // whitespace costume).
    const dockerfile = [
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node --from=builder \\",
      "   ",
      "  /app/server \\",
      "  ./server",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    const result = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
  });

  test("a continuation line starting with `FROM` inside a RUN is not a new stage", () => {
    // Stage boundaries must be read from logical instructions (continuations
    // joined), not raw lines. Otherwise `RUN ... \` followed by `    FROM x`
    // matches /^\s*FROM\s/ on the raw text, becomes the "last FROM", and leaves
    // an empty tail — every real COPY above it is silently dropped and the
    // surface empties out (the `--chown` trap in a continuation costume).
    const dockerfile = [
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node --from=builder /app/server ./server",
      "RUN echo deploying \\",
      "    FROM not-a-stage",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    const result = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
  });

  test("final-stage ADD copies build-context sources like COPY, remote URLs stay outside", () => {
    // `ADD` is legal in the final stage and copies from the build context the
    // same way COPY does. Ignoring the verb left its sources invisible: a change
    // under them read "not image-relevant" and the image check silently never
    // fired — the `--chown` trap in a new costume. Remote/git sources come from
    // off-repo and must stay outside the surface.
    const dockerfile = [
      "FROM node:22 AS builder",
      "COPY . .",
      "FROM node:22-slim AS runtime",
      "ADD --chown=node:node --from=builder /app/server ./server",
      "ADD https://example.com/tool.tgz /opt/tool/",
      "ADD git@github.com:acme/tool.git /opt/tool",
      'ADD ["/app/facet/index.js", "./facet/index.js"]',
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server", "facet/index.js"]);
    const result = imageSurfaceOf({ changedFiles: ["server/tide-gate.js", "facet/index.js"], dockerfileText: dockerfile });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
    assert.equal(ruleOf(result, "facet/index.js"), "final-copy");
    // ADD without any repo source must not leave a phantom match behind.
    assert.deepEqual(
      finalCopySources("FROM node:22-slim\nADD https://example.com/tool.tgz /opt/tool/\n"),
      [],
    );
  });

  test("comment lines inside a `\\` continuation are stripped, not parsed as sources", () => {
    // Docker removes full-line comments before continuation processing, so this
    // is a legal spelling of the server COPY. Concatenating the comment text
    // ended the continuation early and silently dropped `/app/server` — every
    // server change read "not image-relevant", the same false negative as the
    // `--chown` prefix trap.
    const dockerfile = [
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node --from=builder \\",
      "  # runtime code only",
      "  /app/server \\",
      "  ./server",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    const result = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
  });

  test("a heredoc body is inline content — a body `FROM`/`COPY` line is not a stage or a source", () => {
    // BuildKit heredocs put arbitrary file content inside a Dockerfile. Left in
    // the instruction stream, a body line starting with `FROM` resets the "last
    // FROM" (the surface empties → every change reads not-relevant: the
    // `--chown` trap in a heredoc costume) and a body line starting with `COPY`
    // invents a phantom repo source that is not in the image.
    const dockerfile = [
      "FROM node:22 AS builder",
      "COPY . .",
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node --from=builder /app/server ./server",
      "RUN <<'EOF'",
      "cat > /etc/motd <<INNER",
      "FROM not-a-stage",
      "COPY /app/ghost ./ghost",
      "INNER",
      "EOF",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    assert.equal(
      imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile }).relevant,
      true,
      "the real COPY before the heredoc must stay on the surface",
    );
    assert.equal(
      imageSurfaceOf({ changedFiles: ["ghost/x.js"], dockerfileText: dockerfile }).relevant,
      false,
      "a COPY line inside the heredoc body is content, not a repo source",
    );
  });

  test("`COPY <<EOF <dest>` writes inline content and contributes no repo source", () => {
    const dockerfile = [
      "FROM node:22-slim AS runtime",
      "COPY <<'EOF' /app/note.txt",
      "FROM ignored",
      "COPY /app/ghost ./ghost",
      "EOF",
      "COPY --chown=node:node --from=builder /app/server ./server",
      "",
    ].join("\n");
    // `<<'EOF'` must not become a phantom source and must not push the real
    // destination into the source slice; the COPY after the terminator resolves.
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    assert.equal(imageSurfaceOf({ changedFiles: ["ghost/x.js"], dockerfileText: dockerfile }).relevant, false);
    const result = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
  });

  test("`<<-EOF` strips leading tabs from its terminator", () => {
    const dockerfile = [
      "FROM node:22-slim AS runtime",
      "COPY --chown=node:node --from=builder /app/server ./server",
      "RUN <<-EOF",
      "\techo installed",
      "\tEOF",
      "COPY --chown=node:node --from=builder /app/lib ./lib",
      "",
    ].join("\n");
    // The tab-indented terminator ends the body, so the trailing COPY is parsed
    // instead of being swallowed as heredoc content.
    assert.deepEqual(finalCopySources(dockerfile), ["server", "lib"]);
    assert.equal(imageSurfaceOf({ changedFiles: ["lib/wave-ledger.js"], dockerfileText: dockerfile }).relevant, true);
  });

  test("a `<<` token with no terminator line never swallows later instructions", () => {
    // Shell code can legitimately contain `<<` inside a string. With no matching
    // terminator line this is not a heredoc; swallowing the rest of the file
    // would silently empty the surface (the worst failure mode here).
    const dockerfile = [
      "FROM node:22-slim AS runtime",
      "RUN echo '<<EOF'",
      "COPY --chown=node:node --from=builder /app/server ./server",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    assert.equal(imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile }).relevant, true);
  });

  test("a glob source that matches a directory covers that directory's descendants", () => {
    // Docker's wildcard COPY includes matched directories recursively (BuildKit
    // matches with patternmatcher.MatchesOrParentMatches, so `server/*` matches
    // the directory `server/deep` and ships everything inside it). Testing only
    // the full file path read "not image-relevant" for every descendant of a
    // glob-matched directory — the `--chown` trap in a directory-glob costume.
    const dockerfile = ["FROM node:22-slim", "COPY --from=builder /app/server/* ./server/", ""].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server/*"]);
    assert.equal(imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile }).relevant, true);
    const nested = imageSurfaceOf({ changedFiles: ["server/deep/x.js"], dockerfileText: dockerfile });
    assert.equal(nested.relevant, true, "descendant of a glob-matched directory must fire");
    assert.equal(ruleOf(nested, "server/deep/x.js"), "final-copy");
    assert.equal(imageSurfaceOf({ changedFiles: ["other/x.js"], dockerfileText: dockerfile }).relevant, false);

    // Negative control: the real Dockerfile's single-level `*.js` glob can never
    // match a directory ancestor of a nested path, so this stay outside.
    const rootGlob = ["FROM node:22-slim", "COPY --from=builder /app/*.js ./", ""].join("\n");
    assert.equal(imageSurfaceOf({ changedFiles: ["server/db.js"], dockerfileText: rootGlob }).relevant, false);
  });

  test("Dockerfile wildcards `?` and `[class]` match one non-separator character", () => {
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --from=builder /app/server/file?.js ./server/",
      "COPY --from=builder /app/lib/v[0-9].js ./lib/",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server/file?.js", "lib/v[0-9].js"]);
    assert.equal(imageSurfaceOf({ changedFiles: ["server/file1.js"], dockerfileText: dockerfile }).relevant, true);
    assert.equal(imageSurfaceOf({ changedFiles: ["server/file.js"], dockerfileText: dockerfile }).relevant, false);
    assert.equal(imageSurfaceOf({ changedFiles: ["server/file12.js"], dockerfileText: dockerfile }).relevant, false);
    assert.equal(imageSurfaceOf({ changedFiles: ["lib/v3.js"], dockerfileText: dockerfile }).relevant, true);
    assert.equal(imageSurfaceOf({ changedFiles: ["lib/vx.js"], dockerfileText: dockerfile }).relevant, false);
  });

  test("a variable-bearing COPY source fails closed to the whole context", () => {
    // `$DIR` / `${DIR}` is expanded by the builder from ARG/ENV; the static
    // source is unknowable. Matching the literal text discovers nothing — the
    // same silent false negative as the `--chown` trap — so the surface widens
    // to the whole build context like `COPY . .`.
    const braced = ["FROM node:22-slim", "COPY --from=builder /app/$" + "{SERVICE_DIR} ./src", ""].join("\n");
    assert.deepEqual(finalCopySources(braced), ["."]);
    assert.equal(
      imageSurfaceOf({ changedFiles: ["openspec/changes/x/proposal.md"], dockerfileText: braced }).relevant,
      true,
    );
    const bare = ["FROM node:22-slim", "COPY --from=builder /app/$DIR ./src", ""].join("\n");
    assert.deepEqual(finalCopySources(bare), ["."]);
  });

  test("`**` spans directories, a single `*` does not", () => {
    // Only `/app/*.js` exists in the real Dockerfile (single level, pinned by the
    // glob test above), so `**` handling is the module's own documented claim with
    // no real-data anchor. Pin it anyway: a refactor that escapes each `*`
    // separately turns `facet/**/routes.js` into one-directory-level matching and
    // silently narrows the surface for any deeper file.
    const dockerfile = ["FROM node:22-slim", "COPY --from=builder /app/facet/**/routes.js ./", ""].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["facet/**/routes.js"]);
    for (const file of ["facet/a/routes.js", "facet/a/b/routes.js"]) {
      assert.equal(imageSurfaceOf({ changedFiles: [file], dockerfileText: dockerfile }).relevant, true, `${file} should match`);
    }
    // `**` still requires a directory hop — this is the behaviour as parsed today.
    assert.equal(imageSurfaceOf({ changedFiles: ["facet/routes.js"], dockerfileText: dockerfile }).relevant, false);
  });

  test("image-context spellings `/app/./x` and `/app//x` resolve to the repo path", () => {
    // Docker accepts `.` and repeated separators inside a COPY source. This is
    // the `--chown` trap one cosmetic edit away: `/app/./server` used to
    // normalise to `./server`, match no file, and `server/tide-gate.js` read
    // "not image-relevant" — the image check would silently never fire.
    for (const src of ["/app/./server", "/app//server", "/app/server/./"]) {
      const dockerfile = ["FROM node:22-slim", `COPY --chown=node:node --from=builder ${src} ./server`, ""].join("\n");
      assert.deepEqual(finalCopySources(dockerfile), ["server"], `source spelling ${src}`);
      const result = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile });
      assert.equal(result.relevant, true, `${src} must keep the surface firing`);
      assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy", `${src} should be final-copy`);
    }
    // File sources too — `/app/./facet/index.js` is the same file the real
    // Dockerfile names as `/app/facet/index.js` (:333). The exact-file rule must
    // survive the normalisation: a sibling still stays outside the surface.
    const fileDf = [
      "FROM node:22-slim",
      "COPY --chown=node:node --from=builder /app/./facet/index.js ./facet/index.js",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(fileDf), ["facet/index.js"]);
    assert.equal(imageSurfaceOf({ changedFiles: ["facet/brand-new.js"], dockerfileText: fileDf }).relevant, false);
  });

  test("non-repo sources (/opt/...) are dropped", () => {
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --chown=node:node --from=builder /opt/dsh /opt/dsh",
      "COPY --chown=node:node --from=builder /app/server ./server",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
  });

  test("directory sources whose name contains a dot still cover their descendants", () => {
    // Guessing "last segment has a dot ⇒ file" silently dropped every descendant
    // of a dotted directory (`.well-known`, `releases/v1.2`) — the same silent
    // false negative as the `--chown` trap, one directory naming away. In a git
    // tree a path cannot be both a file and a directory, so matching both exact
    // equality and subtree containment is safe for file sources too.
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --chown=node:node --from=builder /app/.well-known ./",
      "COPY --chown=node:node --from=builder /app/releases/v1.2 ./releases/v1.2",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), [".well-known", "releases/v1.2"]);
    const result = imageSurfaceOf({
      changedFiles: [".well-known/oauth.json", "releases/v1.2/notes.md", "releases/v1.3/notes.md"],
      dockerfileText: dockerfile,
    });
    assert.equal(ruleOf(result, ".well-known/oauth.json"), "final-copy");
    assert.equal(ruleOf(result, "releases/v1.2/notes.md"), "final-copy");
    assert.equal(ruleOf(result, "releases/v1.3/notes.md"), undefined);
  });

  test("COPY sources are path-cleaned before matching (`facet/../server` resolves to server)", () => {
    // Docker cleans COPY paths; leaving `..` in the source made it match no repo
    // path at all and the image check silently never fired for server changes.
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --chown=node:node --from=builder /app/facet/../server ./server",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    const result = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile });
    assert.equal(result.relevant, true);
    assert.equal(ruleOf(result, "server/tide-gate.js"), "final-copy");
    // A path that escapes the context root stays rejected rather than matching a repo path.
    assert.deepEqual(
      finalCopySources("FROM node:22-slim\nCOPY --from=builder /app/../etc/passwd /etc/passwd"),
      [],
    );
  });

  test("COPY --from=<external image> does not pull that image's paths into the repo surface", () => {
    // A relative source behind `--from=nginx:alpine` lives in the nginx image,
    // not this repo. Counting it would flag `conf.d/site.conf` changes as
    // image-relevant even though this Dockerfile never reads it from the worktree
    // (false positive in the wrong direction). Whereas `--from=builder` is a stage
    // alias declared in this file (the real Dockerfile declares `AS builder`
    // before the runtime stage), so its sources stay repo files.
    const dockerfile = [
      "FROM node:22 AS builder",
      "COPY . .",
      "FROM nginx:1.25 AS proxy",
      "FROM node:22-slim AS runtime",
      "COPY --from=nginx:alpine conf.d/site.conf /etc/nginx/conf.d/",
      'COPY --from=ghcr.io/acme/assets:1.0 ["templates/index.html", "/app/public/"]',
      "COPY --from=builder --chown=node:node /app/server ./server",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server"]);
    assert.equal(
      imageSurfaceOf({ changedFiles: ["conf.d/site.conf", "templates/index.html"], dockerfileText: dockerfile }).relevant,
      false,
    );
    // The declared local stage still fires.
    const hit = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText: dockerfile });
    assert.equal(hit.relevant, true);
    assert.equal(ruleOf(hit, "server/tide-gate.js"), "final-copy");

    // Real-data anchor: every final-stage COPY in the real Dockerfile uses the
    // declared `builder` alias, so the external-image filter must not shrink it.
    assert.ok(finalCopySources(REAL_DOCKERFILE).includes("server"));
    assert.ok(finalCopySources(REAL_DOCKERFILE).length >= 30);
  });

  test("repeated sources are de-duplicated in first-seen order", () => {
    // A refactor that splits one COPY line into two must not change the source
    // list (callers and diagnostics read it as the set of shipped paths).
    const dockerfile = [
      "FROM node:22-slim",
      "COPY --from=builder /app/server ./server",
      "COPY --from=builder /app/server ./server-again",
      "COPY --from=builder /app/lib ./lib",
      "",
    ].join("\n");
    assert.deepEqual(finalCopySources(dockerfile), ["server", "lib"]);
  });

  test("changed paths are normalised and de-duplicated", () => {
    const result = imageSurfaceOf({
      changedFiles: ["./server/tide-gate.js", "/app/server/tide-gate.js", "server/other.js", ""],
      dockerfileText: REAL_DOCKERFILE,
    });
    assert.equal(result.matches.length, 2, "duplicates collapse to one match per file");
    assert.deepEqual(
      result.matches.map((m) => m.file),
      ["server/tide-gate.js", "server/other.js"],
    );
  });

  test("missing or FROM-less dockerfile text yields no final-copy sources", () => {
    assert.deepEqual(finalCopySources(""), []);
    assert.deepEqual(finalCopySources("COPY /app/server ./server\n"), []);
    assert.equal(imageSurfaceOf({ changedFiles: ["server/x.js"], dockerfileText: "" }).relevant, false);
  });
});

describe("imageSurfaceOf — fires on the real Dockerfile", () => {
  test("real final stage yields many sources despite zero `^COPY --from=builder` lines", () => {
    const prefixHits = (REAL_DOCKERFILE.match(/^COPY --from=builder/gm) ?? []).length;
    assert.equal(prefixHits, 0, "real Dockerfile never starts a COPY with --from=builder");
    const sources = finalCopySources(REAL_DOCKERFILE);
    assert.ok(sources.length >= 30, `expected many final-stage sources, got ${sources.length}`);
    for (const expected of [
      "server",
      "lib",
      "scripts",
      "facet/index.js",
      "agent-runner",
      // `593e1d1bc`: agent-runner imports `../claude` but the COPY line never
      // followed it → ERR_MODULE_NOT_FOUND in the shipped image. If the claude
      // COPY ever drops out of the final stage, this must go red.
      "claude",
      // The builder's web output only reaches the image through this COPY; the
      // source is what makes a rebuilt dist visible to the surface.
      "web/dist",
    ]) {
      assert.ok(sources.includes(expected), `real Dockerfile should copy ${expected}`);
    }
  });

  test("a real runtime change and a real docs change disagree", () => {
    const pos = imageSurfaceOf({ changedFiles: ["facet/index.js"], dockerfileText: REAL_DOCKERFILE });
    const neg = imageSurfaceOf({ changedFiles: ["openspec/changes/x/proposal.md"], dockerfileText: REAL_DOCKERFILE });
    assert.equal(pos.relevant, true);
    assert.equal(neg.relevant, false);
  });

  test("every shipped runtime directory and root file is parsed — not just the seven pinned paths", () => {
    // `>= 30` above only proves the parser did not go empty. If parsing silently
    // drops a COPY instruction (multi-source line, flag order, continuation), every
    // change under that source reads "not image-relevant" — the same silent false
    // negative as the `--chown` prefix trap, one Dockerfile edit away. These are
    // the dirs the runtime stage actually ships, pinned by directory (facet
    // modules are added to :333 regularly and must not churn this anchor).
    const sources = finalCopySources(REAL_DOCKERFILE);
    for (const dir of [
      "node_modules",
      "web/dist",
      "facet/browser-domain",
      "facet/acceptance",
      "facet/web/dist",
      "packs",
      "site-plaza/locales",
      "dsh-matrix",
      "server",
      "fd-payments",
      "gateway",
      "packages",
      "lib",
      "scripts",
      "product-blueprints",
      "supervisor",
      "bootstrap",
      "skills",
      "dsh-profile-template",
      "agent-runner",
      "claude",
    ]) {
      assert.ok(sources.includes(dir), `real Dockerfile should copy dir ${dir}`);
    }
    // Root files arrive through multi-source COPY lines (:368-369, :442): a parser
    // that only kept the first positional source would drop all but one.
    for (const file of [
      "package.json",
      "platform.bundle.json",
      "mcp.example.json",
      "agents.json",
      "market-catalog.json",
      "market-catalog-skills.json",
      "market-starters.json",
      "market-starters-skills.json",
      "market-annotations.json",
      "builtin-annotations.json",
      "chart-replay-allowlist.json",
      "BUILD-INFO.json",
      "requirements-office.txt",
      "site-plaza/index.html",
      "services/search-relay/scoped-token.js",
    ]) {
      assert.ok(sources.includes(file), `real Dockerfile should copy file ${file}`);
    }
    // Exact file sources stay exact: only the one file is shipped from that
    // directory, so a sibling must NOT widen the surface.
    const sibling = imageSurfaceOf({
      changedFiles: ["services/search-relay/other.js"],
      dockerfileText: REAL_DOCKERFILE,
    });
    assert.equal(sibling.relevant, false);
  });

  // The anchors above are hand-picked, so a new COPY source — or one that only
  // normalises wrong — slips through unnoticed. These derive their inputs from
  // the real Dockerfile and the tree it builds: coverage follows the file
  // instead of going stale beside it.
  test("every existing source in the real final stage fires — derived, not hand-listed", () => {
    const sources = finalCopySources(REAL_DOCKERFILE).filter((src) => !src.includes("*"));
    const dirs = sources.filter((src) => realStat(src)?.isDirectory());
    const files = sources.filter((src) => realStat(src)?.isFile());
    // Guard the guard: an empty or truncated parse would make the loops below
    // pass vacuously — the silent false negative this file exists to prevent.
    assert.ok(dirs.length >= 15, `expected the real directory surface, got ${dirs.length}`);
    assert.ok(files.length >= 40, `expected the real file surface, got ${files.length}`);
    for (const dir of dirs) {
      const probe = `${dir}/__gate_probe__.js`;
      const result = imageSurfaceOf({ changedFiles: [probe], dockerfileText: REAL_DOCKERFILE });
      assert.equal(result.relevant, true, `directory source ${dir} must fire for ${probe}`);
    }
    for (const file of files) {
      const result = imageSurfaceOf({ changedFiles: [file], dockerfileText: REAL_DOCKERFILE });
      assert.equal(result.relevant, true, `file source ${file} must fire`);
    }
  });

  test("an exact-file source does not widen to its siblings — derived over the real surface", () => {
    // `facet/` ships a hand-maintained file list (:333); a module that is not in
    // that COPY line is not in the image, so a parser that guesses the directory
    // both hides the real crashloop and fires on every stray file.
    const sources = finalCopySources(REAL_DOCKERFILE).filter((src) => !src.includes("*"));
    const dirs = sources.filter((src) => realStat(src)?.isDirectory());
    const files = sources.filter((src) => realStat(src)?.isFile());
    let checked = 0;
    for (const file of files) {
      if (dirs.some((dir) => file.startsWith(`${dir}/`))) continue; // a directory source covers it
      const dir = path.posix.dirname(file);
      const sibling = `${dir === "." ? "" : `${dir}/`}__gate_probe__.probe`;
      const result = imageSurfaceOf({ changedFiles: [sibling], dockerfileText: REAL_DOCKERFILE });
      assert.equal(result.relevant, false, `${sibling} is not in the image but reads relevant beside ${file}`);
      checked += 1;
    }
    assert.ok(checked >= 10, `expected sibling probes to run, got ${checked}`);
  });

  test("the real glob source (`.js`) matches real root files — independent oracle", () => {
    // `COPY /app/*.js ./` (:382) is the only glob in the real file. If the parser
    // ever keeps the source as `app/*.js`, the surface silently empties for every
    // root module. This recomputes the match with its own `* ⇒ [^/]*` regex, so
    // it does not inherit the module's glob code.
    const wildcardToRegExp = (pattern) => {
      const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`^${pattern.split("*").map(escapeRe).join("[^/]*")}$`);
    };
    let checked = 0;
    const globs = finalCopySources(REAL_DOCKERFILE).filter((src) => src.includes("*") && !src.includes("**"));
    for (const source of globs) {
      const dir = path.posix.dirname(source);
      const baseDir = dir === "." ? "" : `${dir}/`;
      const re = wildcardToRegExp(source);
      const matches = readdirSync(path.join(REPO, dir), { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => `${baseDir}${entry.name}`)
        .filter((rel) => re.test(rel));
      assert.ok(matches.length > 0, `glob source ${source} matches no real file`);
      for (const match of matches) {
        const result = imageSurfaceOf({ changedFiles: [match], dockerfileText: REAL_DOCKERFILE });
        assert.equal(result.relevant, true, `${match} sits under glob source ${source}`);
      }
      checked += 1;
    }
    assert.ok(checked >= 1, "expected the real glob source");
  });
});

describe("imageTreeDigest", () => {
  const entries = [
    { path: "server/tide-gate.js", blobSha: "1111111111111111111111111111111111111111" },
    { path: "lib/wave-ledger.js", blobSha: "2222222222222222222222222222222222222222" },
    { path: "Dockerfile", blobSha: "3333333333333333333333333333333333333333" },
  ];

  test("is order-independent", () => {
    const forward = imageTreeDigest(entries);
    const reverse = imageTreeDigest([...entries].reverse());
    const shuffled = imageTreeDigest([entries[1], entries[2], entries[0]]);
    assert.equal(forward, reverse);
    assert.equal(forward, shuffled);
  });

  test("pins the literal `blobSha path\\n` row format — the cross-implementation contract", () => {
    // Why a hardcoded constant instead of recomputing the formula here: this
    // digest is the KEY of `drive.image_gate_verdict` and the branch name
    // `tide-gate/<digest12>`. The record side recomputes it from the GitHub
    // trees API, and a second change reuses a pass by presenting the same
    // digest — so the row shape (blob THEN path, ONE space, trailing newline,
    // sorted by path) is an external contract, not an implementation detail.
    // If a refactor changes the separator, drops the newline or swaps the
    // fields, every already-recorded verdict silently stops matching its tree
    // and the gate re-blocks (or worse, matches the wrong tree).
    const pinned = [
      { path: "b/c.js", blobSha: "2".repeat(40) },
      { path: "a.js", blobSha: "1".repeat(40) },
    ];
    assert.equal(
      imageTreeDigest(pinned),
      "56eaa13bce37ee721d0898ce835180af2756ca002e42ded0f932686978986465",
    );
    // …and none of the plausible-but-wrong row shapes.
    for (const wrong of [
      "478451332760b5509aa85b290738071fcc6b66113782dbc323d1344300d6666b", // two spaces
      "3c0ff5d9a705484652c1d7b9198dd14fd16430e5ea740c6c1d76994017a82fdd", // no trailing newline
      "72e0e2d1b0884c41c3c6b375d8493fc73197430a5c5231314fbcf8dda6f99863", // path then blob
    ]) {
      assert.notEqual(imageTreeDigest(pinned), wrong);
    }
  });

  test("changes when any blob changes", () => {
    const base = imageTreeDigest(entries);
    const mutated = imageTreeDigest(
      entries.map((e) => (e.path === "Dockerfile" ? { ...e, blobSha: "4".repeat(40) } : e)),
    );
    assert.notEqual(base, mutated);
  });

  test("changes when a path changes", () => {
    const base = imageTreeDigest(entries);
    const renamed = imageTreeDigest(
      entries.map((e) => (e.path === "Dockerfile" ? { ...e, path: "Dockerfile.dev" } : e)),
    );
    assert.notEqual(base, renamed);
  });

  test("is a 64-char hex sha256 and stable for the empty tree", () => {
    const digest = imageTreeDigest(entries);
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(imageTreeDigest([]), imageTreeDigest([]));
    assert.equal(imageTreeDigest(), imageTreeDigest([]));
    // sha256 of "" — the empty tree's fixed value.
    assert.equal(
      imageTreeDigest([]),
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  test("duplicate paths with different blobs stay order-independent", () => {
    // The digest is the gate verdict key and the `tide-gate/<12>` branch name.
    // Sorting by path alone is only a partial order when a caller passes the same
    // path twice — git never does, but a merged ls-files/ls-tree list can.
    const rows = [
      { path: "a.js", blobSha: "1".repeat(40) },
      { path: "a.js", blobSha: "2".repeat(40) },
      { path: "b.js", blobSha: "3".repeat(40) },
    ];
    assert.equal(imageTreeDigest(rows), imageTreeDigest([rows[2], rows[1], rows[0]]));
  });

  test("duplicate paths are not silently merged away in a lossy way", () => {
    const once = imageTreeDigest([{ path: "a", blobSha: "1" }]);
    const twice = imageTreeDigest([
      { path: "a", blobSha: "1" },
      { path: "a", blobSha: "1" },
    ]);
    // Both rows are kept; a duplicate input is the caller's bug, not ours to hide.
    assert.notEqual(once, twice);
  });

  test("shortDigest gives the branch-safe 12 hex chars", () => {
    const digest = imageTreeDigest(entries);
    assert.equal(shortDigest(digest), digest.slice(0, 12));
    assert.equal(shortDigest(digest).length, 12);
    assert.doesNotMatch(shortDigest(digest), /[^0-9a-f]/);
  });
});

describe("module purity", () => {
  test("normalizeRepoPath strips the prefixes callers actually pass", () => {
    assert.equal(normalizeRepoPath("./server/x.js"), "server/x.js");
    assert.equal(normalizeRepoPath("/app/server/x.js"), "server/x.js");
    assert.equal(normalizeRepoPath("server/x.js/"), "server/x.js");
    assert.equal(normalizeRepoPath("  server/x.js  "), "server/x.js");
    // Callers on Windows-ish tooling hand back `server\tide-gate.js`; every
    // comparison below assumes `/`, so the separator is normalised, not guessed.
    assert.equal(normalizeRepoPath("server\\tide-gate.js"), "server/tide-gate.js");
    assert.equal(normalizeRepoPath(""), "");
    // Idempotent under the spellings Docker itself accepts: `.` segments and
    // repeated separators. Stripping `/app/` once left `./server` / `/server`
    // behind and the surface silently emptied — the `--chown` trap, one cosmetic
    // Dockerfile edit away. A relative `app/` prefix is a real repo directory and
    // must NOT be confused with the image context.
    assert.equal(normalizeRepoPath("/app/./server"), "server");
    assert.equal(normalizeRepoPath("/app//server"), "server");
    assert.equal(normalizeRepoPath("/app/server/./x.js"), "server/x.js");
    assert.equal(normalizeRepoPath("server//x.js"), "server/x.js");
    assert.equal(normalizeRepoPath("/app"), "", "bare /app is the build-context root");
    assert.equal(normalizeRepoPath("app/server"), "app/server", "relative app/ is a repo dir");
    // Docker path-cleaning resolves `..` inside the path; an escaping `..` is preserved
    // so callers can reject it instead of silently matching nothing.
    assert.equal(normalizeRepoPath("/app/server/../lib/x.js"), "lib/x.js");
    assert.equal(normalizeRepoPath("/app/../outside"), "../outside");
  });

  test("the module performs no IO — only node:crypto is imported, no IO calls", () => {
    const source = readFileSync(path.join(REPO, "scripts/lib/image-gate.mjs"), "utf8");
    const imports = source.match(/^import .*$/gm) ?? [];
    assert.deepEqual(imports, ['import { createHash } from "node:crypto";']);
    for (const forbidden of [
      "node:fs",
      "node:child_process",
      "node:net",
      "node:http",
      "better-sqlite3",
      "readFileSync(",
      "readFile(",
      "writeFileSync(",
      "execSync(",
      "spawn(",
      "fetch(",
    ]) {
      assert.ok(!source.includes(forbidden), `image-gate.mjs must stay pure, found ${forbidden}`);
    }
  });
});
