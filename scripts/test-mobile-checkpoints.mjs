import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  catalogCoverage,
  listMaestroFlowNames,
  expectedRecordingPath,
  parseRecordingCommands,
  parseTakeScreenshotCommands,
  reconcileEvidence,
  reconcileRecordings,
  resolveAcceptanceForStory,
  resolveStoryForPlatform,
  validateCatalog,
} from "../e2e/mobile-checkpoints.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO, "e2e/mobile-checkpoints.mjs");

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-checkpoints-"));
  fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
  fs.mkdirSync(path.join(root, "app/.maestro"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "app/.maestro/a.yaml"),
    [
      "appId: com.example",
      "---",
      "- launchApp",
      "- startRecording:",
      "    path: a-walkthrough",
      "    label: Record the demo walkthrough",
      "    optional: true",
      "- takeScreenshot:",
      "    path: a-01-entry",
      "    label: Entry",
      "- takeScreenshot:",
      "    path: a-02-detail",
      "    label: Detail",
      "- stopRecording",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "e2e/mobile-checkpoints.json"),
    JSON.stringify({
      schema: "mobile-e2e-checkpoints/1",
      version: 1,
      platforms: ["android", "ios"],
      flows: {
        a: {
          capability: "demo",
          title: "Demo",
          checkpoints: [
            { id: "a-01-entry", title: "Entry", description: "Entry visible", story: null },
            { id: "a-02-detail", title: "Detail", description: "Detail visible", story: null },
          ],
        },
      },
    }),
  );
  return root;
}

test("real mobile checkpoint catalog validates and covers every Maestro flow", () => {
  const result = validateCatalog({ root: REPO });
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.ok(result.coverage.flows >= 8);
  assert.equal(result.coverage.flows, listMaestroFlowNames(path.join(REPO, "app/.maestro")).length);
  assert.ok(result.coverage.checkpoints >= 29, `expected >= 29 checkpoints, got ${result.coverage.checkpoints}`);
  for (const [flow, count] of Object.entries(result.coverage.byFlow)) {
    assert.ok(count >= 1, `flow ${flow} must declare at least one checkpoint`);
  }
});

test("tabs flow reaches Scheduled and Library through the work-mode More hub", () => {
  // S-mobile-shell-one-nav retired the direct cron/resources tabs (bottom bar is
  // four primaries + More), so the walkthrough must open More and follow the
  // hub link instead of tapping a label that no longer exists (nightly run
  // 52849275941 failed on `Tap on 定时任务` after the bar moved).
  const yaml = fs.readFileSync(path.join(REPO, "app/.maestro/tabs.yaml"), "utf8");
  const moreTab = yaml.indexOf("- tapOn: '.*更多.*|.*More.*'");
  const hubLink = yaml.indexOf("id: 'app-more-cron'");
  const returnMore = yaml.indexOf("- tapOn: '.*更多.*|.*More.*'", moreTab + 1);
  const exitHub = yaml.indexOf("- tapOn: '^(对话|Chat).*'");
  assert.ok(moreTab >= 0, "tabs flow must open the More control");
  assert.ok(hubLink > moreTab, "tabs flow must open Scheduled through the More hub link app-more-cron");
  assert.ok(returnMore > hubLink, "tabs flow must return from Scheduled by tapping the More control, not hardware back");
  assert.ok(exitHub > returnMore, "tabs flow must leave the hub through the anchored Chat/Work tab label");
  assert.doesNotMatch(yaml, /- tapOn: '\.\*对话\.\*\|\.\*Chat\.\*'/, "unanchored Chat matches the empty-library sentence");
  assert.doesNotMatch(yaml, /^- back$/m, "tabs flow must not rely on hardware back (Android leaves the More hub)");
  assert.doesNotMatch(yaml, /- tapOn: '\.\*定时任务\.\*/);
  assert.doesNotMatch(yaml, /- tapOn: '\.\*资源库\.\*/);
});

test("zhiyu flows enter the room list through the work-mode More hub", () => {
  // S-mobile-shell-one-nav A4 also took Zhiyu off the bottom bar: after pairing
  // it is reachable only through More -> app-more-zhiyu. Both the room
  // walkthrough and the attachment walkthrough must follow that path; run
  // 53044988829 failed iOS zhiyu.yaml waiting for a direct "智语" tab.
  for (const name of ["zhiyu.yaml", "zhiyu-attachment.yaml"]) {
    const yaml = fs.readFileSync(path.join(REPO, "app/.maestro", name), "utf8");
    const bind = yaml.indexOf("id: 'bind-button'");
    const moreTab = yaml.indexOf("- tapOn: '.*更多.*|.*More.*'", bind);
    const hubWait = yaml.indexOf("id: 'app-more-zhiyu'", moreTab);
    const hubTap = yaml.indexOf("- tapOn:\n    id: 'app-more-zhiyu'", moreTab);
    const list = yaml.indexOf("id: 'app-zy-list'", hubTap);
    assert.ok(bind >= 0, `${name}: bind button missing`);
    assert.ok(moreTab > bind, `${name}: must open the More control after pairing`);
    assert.ok(hubWait > moreTab, `${name}: must wait for the More hub link app-more-zhiyu`);
    assert.ok(hubTap > hubWait, `${name}: must tap the More hub link app-more-zhiyu`);
    assert.ok(list > hubTap, `${name}: must reach app-zy-list after entering through More`);
    assert.doesNotMatch(yaml, /text: '\.\*智语\.\*\|\.\*Zhiyu\.\*'/, `${name}: stale direct Zhiyu tab finder`);
  }
});

test("android Maestro runner bounds hung flows so evidence collection still runs", () => {
  // Run 53044988829 hung inside charts after "Selected device" for 33 minutes
  // and the job-level timeout cancelled the job before the `|| { ... }`
  // diagnostic block (charts-fail.png, uiautomator dump, logcat) could run.
  const sh = fs.readFileSync(path.join(REPO, "e2e/run-maestro-android.sh"), "utf8");
  assert.match(sh, /MAESTRO_FLOW_TIMEOUT="\$\{MAESTRO_FLOW_TIMEOUT:-600\}"/);
  assert.match(sh, /run_bounded "\$MAESTRO_FLOW_TIMEOUT" "\$HOME\/\.maestro\/bin\/maestro" test/);
  assert.match(sh, /run_bounded 20 adb emu screenrecord stop/);
  assert.match(sh, /run_bounded 30 adb emu screenrecord start/);
  assert.doesNotMatch(sh, /^\s*"\$HOME\/\.maestro\/bin\/maestro" test/m, "bare Maestro invocation has no timeout");
});

test("capture flow keeps its seven stable legacy checkpoint ids", () => {
  const yaml = fs.readFileSync(path.join(REPO, "app/.maestro/capture.yaml"), "utf8");
  const ids = parseTakeScreenshotCommands(yaml).map((c) => c.path);
  assert.deepEqual(ids, [
    "01-capture-entry",
    "02-recording",
    "03-paused-live-caption",
    "04-resumed",
    "05-ai-minutes",
    "06-topic-selected",
    "07-topic-room",
  ]);
});

test("every flow screenshot has a label and no screenshot is undeclared", () => {
  const catalog = validateCatalog({ root: REPO }).catalog;
  assert.deepEqual(catalog.acceptanceByStory, {
    "us-mcd-android-cloud": ["A1"],
    "us-mcd-ios-sim-evidence": ["A1"],
  });
  for (const [flow, entry] of Object.entries(catalog.flows)) {
    const yaml = fs.readFileSync(path.join(REPO, "app/.maestro", `${flow}.yaml`), "utf8");
    const commands = parseTakeScreenshotCommands(yaml);
    assert.equal(commands.length, entry.checkpoints.length, flow);
    for (const command of commands) {
      assert.ok(command.label.trim(), `${flow}:${command.path} is missing a Maestro label`);
    }
  }
});

test("parseTakeScreenshotCommands rejects a screenshot without a path", () => {
  assert.throws(
    () => parseTakeScreenshotCommands("- takeScreenshot:\n    label: oops\n"),
    /missing a path/,
  );
});

test("validateCatalog passes a clean fixture", () => {
  const root = makeFixture();
  try {
    const result = validateCatalog({ root });
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.deepEqual(catalogCoverage(result.catalog).byFlow, { a: 2 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validateCatalog names undeclared, missing, reordered and duplicate checkpoints", () => {
  const root = makeFixture();
  try {
    const yamlPath = path.join(root, "app/.maestro/a.yaml");
    const catalogPath = path.join(root, "e2e/mobile-checkpoints.json");
    const originalYaml = fs.readFileSync(yamlPath, "utf8");
    const originalCatalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));

    fs.writeFileSync(
      yamlPath,
      originalYaml.replace("- launchApp", "- launchApp\n- takeScreenshot:\n    path: a-99-extra\n    label: Extra"),
    );
    let result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /undeclared takeScreenshot "a-99-extra"/);

    fs.writeFileSync(yamlPath, originalYaml.replace(/    path: a-02-detail\n/, "    path: a-01-entry\n"));
    result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /declares checkpoint "a-02-detail"/);

    fs.writeFileSync(yamlPath, originalYaml);
    const mutated = structuredClone(originalCatalog);
    mutated.flows.a.checkpoints.reverse();
    fs.writeFileSync(catalogPath, JSON.stringify(mutated));
    result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /checkpoint order differs/);

    fs.writeFileSync(catalogPath, JSON.stringify(originalCatalog));
    fs.writeFileSync(
      path.join(root, "app/.maestro/b.yaml"),
      "appId: com.example\n---\n- takeScreenshot:\n    path: a-01-entry\n    label: Dup\n",
    );
    result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /flow "b" has a Maestro YAML but is not registered/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validateCatalog catches duplicate ids across registered flows", () => {
  const root = makeFixture();
  try {
    const catalogPath = path.join(root, "e2e/mobile-checkpoints.json");
    fs.writeFileSync(
      path.join(root, "app/.maestro/b.yaml"),
      "appId: com.example\n---\n- takeScreenshot:\n    path: a-01-entry\n    label: Dup\n",
    );
    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    catalog.flows.b = {
      capability: "demo",
      title: "Demo B",
      checkpoints: [{ id: "a-01-entry", title: "Dup", description: "Dup id", story: null }],
    };
    fs.writeFileSync(catalogPath, JSON.stringify(catalog));
    const result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /checkpoint id "a-01-entry" is declared twice/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reconcileEvidence requires every declared flow and checkpoint, with no extras", () => {
  const catalog = {
    flows: {
      a: { capability: "demo", title: "A", checkpoints: [{ id: "a-01-entry" }, { id: "a-02-detail" }] },
      b: { capability: "demo", title: "B", checkpoints: [{ id: "b-01" }] },
    },
  };
  const full = reconcileEvidence(catalog, {
    flows: ["a", "b"],
    checkpoints: [
      { flow: "a", id: "a-01-entry" },
      { flow: "a", id: "a-02-detail" },
      { flow: "b", id: "b-01" },
    ],
  });
  assert.equal(full.ok, true);

  const broken = reconcileEvidence(catalog, {
    flows: ["a"],
    checkpoints: [
      { flow: "a", id: "a-01-entry" },
      { flow: "a", id: "a-01-entry" },
      { flow: "a", id: "a-99-extra" },
    ],
  });
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.missingFlows, ["b"]);
  assert.deepEqual(broken.missingCheckpoints, [{ flow: "a", id: "a-02-detail" }]);
  assert.deepEqual(broken.unexpectedCheckpoints, [{ flow: "a", id: "a-99-extra" }]);
  assert.deepEqual(broken.duplicateCheckpoints, [{ flow: "a", id: "a-01-entry" }]);
});

test("CLI validate and snippet are directly runnable by an AI or human", () => {
  const validate = spawnSync(process.execPath, [CLI, "validate"], { cwd: REPO, encoding: "utf8" });
  assert.equal(validate.status, 0, validate.stderr);
  assert.match(validate.stdout, /mobile checkpoint catalog OK/);
  assert.match(validate.stdout, /TOTAL\s+\d+ checkpoint\(s\) across \d+ flow\(s\)/);

  const snippet = spawnSync(process.execPath, [CLI, "snippet", "a-01-entry", "Entry visible"], {
    cwd: REPO,
    encoding: "utf8",
  });
  assert.equal(snippet.status, 0, snippet.stderr);
  assert.equal(
    snippet.stdout.trim(),
    "- takeScreenshot:\n    path: a-01-entry\n    label: Entry visible",
  );

  const invalid = spawnSync(process.execPath, [CLI, "snippet", "Bad_Id", "x"], { cwd: REPO, encoding: "utf8" });
  assert.equal(invalid.status, 2);
});

test("mobile-evidence-index enforces the catalog at runtime and carries metadata", () => {
  const catalog = validateCatalog({ root: REPO }).catalog;
  const expectedCount = Object.values(catalog.flows).reduce((sum, flow) => sum + flow.checkpoints.length, 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-evidence-index-"));
  try {
    for (const [flow, entry] of Object.entries(catalog.flows)) {
      const dir = path.join(root, flow, "run", "takeScreenshot");
      fs.mkdirSync(dir, { recursive: true });
      for (const cp of entry.checkpoints) {
        fs.writeFileSync(path.join(dir, `${cp.id}.png`), "fake png");
      }
      const recDir = path.join(root, flow, "run", "startRecording");
      fs.mkdirSync(recDir, { recursive: true });
      fs.writeFileSync(path.join(recDir, `${expectedRecordingPath(flow)}.mp4`), "fake mp4");
    }
    const indexScript = path.join(REPO, "e2e/mobile-evidence-index.mjs");
    const ok = spawnSync(process.execPath, [indexScript, root, "android"], { cwd: REPO, encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    const written = JSON.parse(fs.readFileSync(path.join(root, "index.json"), "utf8"));
    assert.equal(written.checkpointCatalog.ok, true);
    assert.equal(written.checkpoints.length, expectedCount);
    assert.equal(written.checkpoints.find((cp) => cp.id === "charts-01-bar").capability, "charts");
    assert.equal(written.checkpoints.find((cp) => cp.id === "03-paused-live-caption").story.ios, "us-mcd-ios-sim-evidence");
    assert.equal(written.recordings.length, written.checkpointCatalog.flows ?? Object.keys(catalog.flows).length);
    assert.equal(written.checkpointCatalog.recordingsOk, true);

    fs.rmSync(path.join(root, "capture", "run", "takeScreenshot", "03-paused-live-caption.png"));
    const broken = spawnSync(process.execPath, [indexScript, root, "android"], { cwd: REPO, encoding: "utf8" });
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /missing checkpoint: capture\/03-paused-live-caption/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("every real flow records its walkthrough and the catalog carries platform story mappings", () => {
  const catalog = validateCatalog({ root: REPO }).catalog;
  assert.equal(catalog.flows.pairing.checkpoints[0].story.android, "us-mcd-android-cloud");
  assert.equal(catalog.flows.pairing.checkpoints[0].story.ios, "us-mcd-ios-sim-evidence");
  assert.equal(resolveStoryForPlatform(catalog.flows.capture.checkpoints[0].story, "ios"), "us-mcd-ios-sim-evidence");
  assert.equal(resolveStoryForPlatform("legacy-story", "android"), "legacy-story");
  assert.equal(resolveStoryForPlatform(null, "android"), null);
  for (const [flow, entry] of Object.entries(catalog.flows)) {
    const yaml = fs.readFileSync(path.join(REPO, "app/.maestro", `${flow}.yaml`), "utf8");
    const recording = parseRecordingCommands(yaml);
    assert.equal(recording.starts.length, 1, flow);
    assert.equal(recording.starts[0].path, expectedRecordingPath(flow), flow);
    assert.equal(recording.starts[0].optional, true, flow);
    assert.ok(recording.starts[0].stopLine > recording.starts[0].line, flow);
    // Maestro's recording engine is iOS-only: Android's device-side
    // screenrecord segfaulted in CI run 52392494062, so Android records from
    // the emulator host in e2e/run-maestro-android.sh instead.
    assert.match(yaml, /platform:\s*iOS[\s\S]*?commands:\s*\n\s*-\s*startRecording:/, flow);
    assert.match(yaml, /platform:\s*iOS[\s\S]*?commands:\s*\n\s*-\s*stopRecording/, flow);
    for (const cp of entry.checkpoints) {
      assert.ok(cp.story && cp.story.android && cp.story.ios, `${flow}/${cp.id} story mapping`);
    }
  }
});

test("validateCatalog rejects a flow without a paired optional walkthrough recording", () => {
  const root = makeFixture();
  try {
    const yamlPath = path.join(root, "app/.maestro/a.yaml");
    fs.writeFileSync(yamlPath, fs.readFileSync(yamlPath, "utf8").replace(/- stopRecording\n?/, ""));
    let result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("paired with a later stopRecording")), result.errors.join("\n"));
    fs.writeFileSync(yamlPath, fs.readFileSync(yamlPath, "utf8").replace("optional: true", "optional: false") + "- stopRecording\n");
    result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("optional: true")), result.errors.join("\n"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reconcileRecordings requires the expected walkthrough per flow", () => {
  const catalog = validateCatalog({ root: REPO }).catalog;
  const recordings = Object.keys(catalog.flows).map((flow) => ({
    flow,
    path: `${flow}/startRecording/${flow}-walkthrough.mp4`,
  }));
  assert.equal(reconcileRecordings(catalog, recordings).ok, true);
  const missing = reconcileRecordings(catalog, recordings.filter((r) => r.flow !== "pairing"));
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, [{ flow: "pairing", path: "pairing-walkthrough" }]);
});

test("acceptanceByStory maps flow evidence to story acceptance refs and rejects malformed declarations", () => {
  const catalog = validateCatalog({ root: REPO }).catalog;
  assert.deepEqual(resolveAcceptanceForStory(catalog.acceptanceByStory, "us-mcd-android-cloud"), ["us-mcd-android-cloud.A1"]);
  assert.deepEqual(resolveAcceptanceForStory(catalog.acceptanceByStory, "us-mcd-ios-sim-evidence"), ["us-mcd-ios-sim-evidence.A1"]);
  assert.deepEqual(resolveAcceptanceForStory(catalog.acceptanceByStory, "unknown-story"), []);
  assert.deepEqual(resolveAcceptanceForStory({ s: ["A1"] }, "s"), ["s.A1"]);
  assert.deepEqual(resolveAcceptanceForStory({ s: ["s.A1", "A1"] }, "s"), ["s.A1"]);

  const root = makeFixture();
  try {
    const p = path.join(root, "e2e/mobile-checkpoints.json");
    const doc = JSON.parse(fs.readFileSync(p, "utf8"));
    doc.acceptanceByStory = { "ghost-story": ["A1"] };
    fs.writeFileSync(p, JSON.stringify(doc, null, 2));
    const bad = validateCatalog({ root });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes("not referenced by any checkpoint story mapping")), bad.errors.join("\n"));

    doc.acceptanceByStory = { "us-mcd-android-cloud": [] };
    fs.writeFileSync(p, JSON.stringify(doc, null, 2));
    const empty = validateCatalog({ root });
    assert.equal(empty.ok, false);
    assert.ok(empty.errors.some((e) => e.includes("non-empty array")), empty.errors.join("\n"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
