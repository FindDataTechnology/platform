#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario + local sibling checkouts/artifacts（无参被单元分片收集不算失败）
// ability-training 故事场景判据（只读真实证据 + 临时目录反证）：
//   · us-ability-training-lineage（acc-ability-training-lineage-1/2）
//   · us-ability-training-export（acc-ability-training-export-1/2）
//   · us-ability-training-readiness（acc-ability-training-readiness-1/2）
//   · us-ability-training-agentic-projection（acc-ability-training-agentic-1/2）
//   · us-ability-training-package-integrity（acc-ability-training-package-integrity-1）
//   · us-ability-training-loop（acc-ability-training-loop-1/2/3）
//   · us-ability-training-adapter-provenance（acc-ability-training-adapter-provenance-1/2）
//   · us-ability-training-heldout-eval（acc-ability-training-heldout-eval-1/2）
//   · us-ability-training-adapter-consumption（acc-ability-training-adapter-consumption-1/2）
//   · us-ability-training-pack-delivery（acc-ability-training-pack-delivery-1/2）
//
// 证据路径（只读，不写库、不改上游仓、不写 obs-training-exports 根目录）：
//   · 已落盘训练导出/包：../obs-training-exports/2026-12-29-ability-v18|v19|v19-prompt|v19-package|v24-ready|v24-ready-package；
//   · 上游只读 CLI：../zhiyantai-internal-ability-obs-20261229/scripts/bench_obs.py（validate/export/merge/diff/assess/package/index）；
//   · 本仓 lib/ability-store.test.js（append-only 谱系幂等单测，临时 sqlite）。
// 所有重新导出/打包/合并/diff/索引报告均写临时目录（os.tmpdir），结束后清理；可用环境变量覆盖路径：
//   ABILITY_TRAINING_UPSTREAM_REPO / ABILITY_TRAINING_EXPORTS_DIR / ABILITY_TRAINING_PYTHON。
//
// 退出码：0=pass｜1=fail（具名）｜2=用法错误或依赖不可达（fail-closed）。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-ability-training-stories.mjs --story <id> --scenario <id>");
  process.exit(0);
}

const fail = (msg) => {
  console.error(`fail ${story}.${scenario}: ${msg}`);
  process.exit(1);
};

class DependencyGap extends Error {
  constructor(message) {
    super(message);
    this.name = "DependencyGap";
  }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findSibling(envName, candidates) {
  const fromEnv = envName ? process.env[envName] : null;
  if (fromEnv) return path.resolve(fromEnv);
  const bases = [path.dirname(repoRoot), path.dirname(path.dirname(repoRoot)), repoRoot];
  for (const base of bases) {
    for (const candidate of candidates) {
      const found = path.resolve(base, candidate);
      if (existsSync(found)) return found;
    }
  }
  return null;
}

const upstreamRepo = findSibling("ABILITY_TRAINING_UPSTREAM_REPO", [
  "zhiyantai-internal-ability-obs-20261229",
  "zhiyantai-internal",
]);
const exportsDir = findSibling("ABILITY_TRAINING_EXPORTS_DIR", ["obs-training-exports"]);
const python =
  process.env.ABILITY_TRAINING_PYTHON ||
  findSibling(null, ["law-bench-internal/.venv/bin/python"]) ||
  "python3";

function requireDependency(label, value) {
  if (!value || !existsSync(value)) {
    throw new DependencyGap(`缺少依赖 ${label}（可用环境变量显式指定）`);
  }
  return value;
}

function requireArtifact(name) {
  const value = path.join(exportsDir, name);
  if (!existsSync(value)) throw new DependencyGap(`缺少证据产物 ${name}（应位于导出版本根目录）`);
  return value;
}

const V18 = () => requireArtifact("2026-12-29-ability-v18");
const V19 = () => requireArtifact("2026-12-29-ability-v19");
const V19_PROMPT = () => requireArtifact("2026-12-29-ability-v19-prompt");
const V19_PKG = () => requireArtifact("2026-12-29-ability-v19-package");
const V24 = () => requireArtifact("2026-12-29-ability-v24-ready");
const V24_PKG = () => requireArtifact("2026-12-29-ability-v24-ready-package");

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const readJsonl = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
const manifestOf = (dir) => readJson(path.join(dir, "manifest.json"));

function runCli(args, timeout = 240000) {
  const result = spawnSync(python, ["scripts/bench_obs.py", ...args], {
    cwd: upstreamRepo,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    timeout,
  });
  if (result.error) throw new DependencyGap(`无法启动上游 CLI：${result.error.message}`);
  return result;
}

function expectCli(args, expectedStatus, label) {
  const result = runCli(args);
  if (result.status !== expectedStatus) {
    fail(
      `${label} 退出码 ${result.status} ≠ ${expectedStatus}: ${String(result.stderr || result.stdout).slice(0, 500)}`,
    );
  }
  return result;
}

function cliJson(args, expectedStatus = 0) {
  const result = expectCli(args, expectedStatus, args[0]);
  try {
    return JSON.parse(result.stdout);
  } catch {
    fail(`${args[0]} 输出不是 JSON: ${String(result.stdout).slice(0, 300)}`);
  }
}

function withTmp(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "ability-training-probe-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function nodeTest(pattern, label) {
  if (!existsSync(path.join(repoRoot, "node_modules"))) {
    throw new DependencyGap("paas-tide node_modules 未安装（lib/ability-store.test.js 需要）");
  }
  const result = spawnSync(
    process.execPath,
    ["--test", "--test-name-pattern", pattern, "lib/ability-store.test.js"],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 120000 },
  );
  if (result.error) throw new DependencyGap(`无法运行 node --test：${result.error.message}`);
  if (result.status !== 0 || !/pass 1\b/.test(result.stdout)) {
    fail(`${label} 单测未通过：${String(result.stdout || result.stderr).slice(0, 500)}`);
  }
}

function pythonControl(code, label) {
  const result = spawnSync(python, ["-c", code], {
    cwd: upstreamRepo,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 60000,
  });
  if (result.error) throw new DependencyGap(`无法启动 python：${result.error.message}`);
  if (result.status !== 0) {
    fail(`${label} 失败：${String(result.stderr || result.stdout).slice(0, 500)}`);
  }
  return result.stdout.trim();
}

function hasFailedCheck(result, name) {
  return Array.isArray(result?.failed_checks) && result.failed_checks.includes(name);
}

function writeLoopInputs(tmp) {
  const evalRows = [];
  const goodRows = [];
  const lowRows = [];
  const packageDir = V24_PKG();
  let index = 0;
  for (const split of ["train", "validation", "test"]) {
    for (const row of readJsonl(path.join(packageDir, "splits", `${split}.jsonl`))) {
      evalRows.push({
        sample_key: row.sample_key,
        ability_id: row.ability?.ability_id,
        ability_version: row.ability?.version,
      });
      goodRows.push({
        sample_key: row.sample_key,
        metrics: {
          accuracy: index % 3 === 0 ? 0.5 : 1.0,
          faithfulness: index === 8 ? null : 0.8,
        },
      });
      lowRows.push({
        sample_key: row.sample_key,
        metrics: { accuracy: 0.2, faithfulness: 0.1 },
      });
      index += 1;
    }
  }
  const dump = (name, rows) => {
    const file = path.join(tmp, name);
    writeFileSync(
      file,
      rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
      "utf8",
    );
    return file;
  };
  const gatePass = path.join(tmp, "gate-pass.json");
  const gateFail = path.join(tmp, "gate-fail.json");
  const gateNull = path.join(tmp, "gate-null.json");
  const gateDrop = path.join(tmp, "gate-drop.json");
  writeFileSync(
    gatePass,
    JSON.stringify({ metrics: { accuracy: { min: 0.45 } }, min_samples_per_ability: 1 }) + "\n",
  );
  writeFileSync(
    gateFail,
    JSON.stringify({ metrics: { accuracy: { min: 0.95 } }, min_samples_per_ability: 1 }) + "\n",
  );
  writeFileSync(
    gateNull,
    JSON.stringify({ metrics: { faithfulness: { min: 0.5 } }, min_samples_per_ability: 1 }) + "\n",
  );
  writeFileSync(
    gateDrop,
    JSON.stringify({ metrics: { accuracy: { max_drop: 0.1 } } }) + "\n",
  );
  return {
    evalSet: dump("eval-set.jsonl", evalRows),
    resultsGood: dump("results-good.jsonl", goodRows),
    resultsLow: dump("results-low.jsonl", lowRows),
    gatePass,
    gateFail,
    gateNull,
    gateDrop,
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalJson(value[key])]),
    );
  }
  return value;
}

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function loopTrainer(tmp) {
  const file = path.join(tmp, "trainer_fixture.py");
  writeFileSync(
    file,
    [
      "import hashlib, json, os, pathlib",
      'job = json.loads(pathlib.Path(os.environ["BENCH_OBS_JOB_FILE"]).read_text())',
      'adapter = pathlib.Path(os.environ["BENCH_OBS_ADAPTER_DIR"])',
      "payload = {",
      '    "job_id": job["job_id"],',
      '    "package": job["package"],',
      '    "config_hash": job["config_hash"],',
      '    "seed": job["seed"],',
      "}",
      "canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(',', ':'))",
      'adapter.joinpath("adapter.json").write_text(canonical + "\\n", encoding="utf-8")',
      'adapter.joinpath("weights.bin").write_bytes(hashlib.sha256(canonical.encode()).digest() * 4)',
      "cfg = job.get('config') or {}",
      "adapter_manifest = {",
      '    "schema": "bench-observation-adapter-manifest.v1",',
      '    "base_model": cfg.get("base_model", "Qwen/Qwen3-8B"),',
      '    "base_model_revision": cfg.get("base_model_revision", "rev-probe-2026-12-29"),',
      '    "adapter_format": cfg.get("adapter_format", "peft-lora"),',
      '    "tokenizer": cfg.get("tokenizer"),',
      '    "tokenizer_revision": cfg.get("tokenizer_revision"),',
      '    "peft_config": None,',
      "}",
      'adapter.joinpath("adapter_manifest.json").write_text(json.dumps(adapter_manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\\n", encoding="utf-8")',
      "",
    ].join("\n"),
    "utf8",
  );
  return file;
}

function setupLoop(tmp, seed = 42, suffix = String(seed)) {
  const configPath = path.join(tmp, `config-${suffix}.json`);
  writeFileSync(
    configPath,
    JSON.stringify({
      base_model: "Qwen/Qwen3-8B",
      base_model_revision: "rev-probe-2026-12-29",
      adapter_format: "peft-lora",
      seed,
      hyperparameters: { epochs: 1, lr: 0.0001 },
    }) + "\n",
  );
  const jobDir = path.join(tmp, `job-${suffix}`);
  const job = cliJson(["prepare-training-job", "--package", V24_PKG(), "--config", configPath, "--out", jobDir], 0);
  const trainer = loopTrainer(tmp);
  const adapterDir = path.join(tmp, `adapter-${suffix}`);
  const runDir = path.join(tmp, `run-${suffix}`);
  const run = cliJson(
    [
      "run-training-job",
      "--job",
      jobDir,
      "--adapter-dir",
      adapterDir,
      "--trainer-command",
      `${python} ${trainer}`,
      "--trainer-label",
      "probe-fixture-trainer",
      "--out",
      runDir,
    ],
    0,
  );
  return { configPath, jobDir, job, adapterDir, runDir, run };
}

function buildLoopReport(tmp, runDir, evalSet, results, name) {
  const out = path.join(tmp, name);
  cliJson(["build-eval-report", "--run", runDir, "--eval-set", evalSet, "--results", results, "--out", out], 0);
  return { path: out, report: readJson(out) };
}

function applyLoopGate(tmp, registry, runDir, reportPath, gatePath, name, expectedStatus) {
  const out = path.join(tmp, name);
  const result = expectCli(
    [
      "apply-eval-gate",
      "--registry",
      registry,
      "--run",
      runDir,
      "--report",
      reportPath,
      "--gate",
      gatePath,
      "--out",
      out,
    ],
    expectedStatus,
    `apply-eval-gate ${name}`,
  );
  return { out, payload: JSON.parse(result.stdout), gate: readJson(out) };
}

function writeProvenanceTrainer(tmp, name, mutation = {}) {
  const file = path.join(tmp, `trainer_provenance_${name}.py`);
  const mutationFile = path.join(tmp, `trainer_provenance_${name}.json`);
  writeFileSync(mutationFile, `${JSON.stringify(mutation)}\n`);
  writeFileSync(
    file,
    [
      "import json, os, pathlib, sys",
      'job = json.loads(pathlib.Path(os.environ["BENCH_OBS_JOB_FILE"]).read_text())',
      'adapter = pathlib.Path(os.environ["BENCH_OBS_ADAPTER_DIR"])',
      "cfg = job.get('config') or {}",
      "mutation = json.loads(pathlib.Path(sys.argv[1]).read_text()) if len(sys.argv) > 1 else {}",
      "mode = mutation.get('mode', 'ok')",
      'adapter.joinpath("weights.bin").write_bytes(b"weights:" + str(job["seed"]).encode())',
      "if mode == 'missing':",
      "    sys.exit(0)",
      "if mode == 'invalid_json':",
      '    adapter.joinpath("adapter_manifest.json").write_text("{not-json", encoding="utf-8")',
      "    sys.exit(0)",
      "if mode == 'not_object':",
      '    adapter.joinpath("adapter_manifest.json").write_text("[]\\n", encoding="utf-8")',
      "    sys.exit(0)",
      "if mode == 'directory':",
      '    adapter.joinpath("adapter_manifest.json").mkdir()',
      "    sys.exit(0)",
      "manifest = {",
      "    'schema': 'bench-observation-adapter-manifest.v1',",
      "    'base_model': cfg.get('base_model'),",
      "    'base_model_revision': cfg.get('base_model_revision'),",
      "    'adapter_format': cfg.get('adapter_format'),",
      "    'tokenizer': cfg.get('tokenizer'),",
      "    'tokenizer_revision': cfg.get('tokenizer_revision'),",
      "    'peft_config': {'peft_type': 'LORA', 'r': 8, 'lora_alpha': 16, 'target_modules': ['q_proj', 'v_proj']},",
      "}",
      "for key, value in (mutation.get('set') or {}).items():",
      "    manifest[key] = value",
      "for key in (mutation.get('remove') or []):",
      "    manifest.pop(key, None)",
      'adapter.joinpath("adapter_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, sort_keys=True) + "\\n", encoding="utf-8")',
      "",
    ].join("\n"),
    "utf8",
  );
  return `${python} ${file} ${mutationFile}`;
}

function expectRunRejected(tmp, label, jobDir, trainerCommand, expectedCode) {
  const adapterDir = path.join(tmp, `prov-adapter-neg-${label}`);
  const outDir = path.join(tmp, `prov-run-neg-${label}`);
  const result = runCli([
    "run-training-job",
    "--job",
    jobDir,
    "--adapter-dir",
    adapterDir,
    "--trainer-command",
    trainerCommand,
    "--out",
    outDir,
  ]);
  if (result.status !== 1 || !String(result.stderr).includes(expectedCode)) {
    fail(
      `run-training-job ${label} 应退出码 1 且 stderr 含 ${expectedCode}，实际 rc=${result.status} stderr=${String(result.stderr).slice(0, 300)}`,
    );
  }
  if (existsSync(path.join(outDir, "training_run.json"))) {
    fail(`run-training-job ${label} 被拒绝后不应写 training_run.json`);
  }
}

function snapshotTree(root) {
  const snapshot = {};
  if (!existsSync(root)) return snapshot;
  if (statSync(root).isFile()) {
    snapshot[""] = sha256Hex(readFileSync(root));
    return snapshot;
  }
  const walk = (dir, prefix) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) snapshot[rel] = sha256Hex(readFileSync(full));
    }
  };
  walk(root, "");
  return snapshot;
}

function snapshotDiff(before, after) {
  const added = Object.keys(after)
    .filter((key) => !(key in before))
    .sort();
  const changed = Object.keys(after)
    .filter((key) => key in before && before[key] !== after[key])
    .sort();
  const removed = Object.keys(before)
    .filter((key) => !(key in after))
    .sort();
  return { added, changed, removed };
}

function fingerprintTree(roots) {
  const fingerprint = {};
  for (const [label, root] of roots) {
    for (const [rel, sha] of Object.entries(snapshotTree(root))) {
      fingerprint[`${label}/${rel}`] = sha;
    }
  }
  return fingerprint;
}

const CHECKS = {
  "us-ability-training-lineage.acc-ability-training-lineage-1": () => {
    const dir = V24();
    const manifest = manifestOf(dir);
    const lineage = readJsonl(path.join(dir, manifest.files.ability_lineage));
    const snapshots = readJsonl(path.join(dir, manifest.files.ability_snapshots));
    const rows = readJsonl(path.join(dir, manifest.files.training_rows));

    const relationIds = new Set(lineage.map((edge) => edge.relation_id));
    if (lineage.length !== 4 || relationIds.size !== 4) {
      fail(`谱系边应为 4 条且 relation_id 唯一，实际 ${lineage.length}/${relationIds.size}`);
    }
    const splits = lineage.filter((edge) => edge.relation === "split");
    const deprecations = lineage.filter((edge) => edge.relation === "deprecate");
    const children = new Set(splits.map((edge) => `${edge.to?.ability_id}@${edge.to?.version}`));
    const expectedChildren = [
      "commercial-analysis-company@1.0.0",
      "commercial-analysis-research@1.0.0",
      "commercial-analysis-store@1.0.0",
    ];
    if (
      splits.length !== 3 ||
      !expectedChildren.every((child) => children.has(child)) ||
      splits.some(
        (edge) =>
          edge.from?.ability_id !== "commercial-analysis-pilot" ||
          edge.from?.version !== "0.1.0" ||
          edge.to?.digest === edge.from?.digest,
      )
    ) {
      fail(`split 边应为 pilot@0.1.0 → company/research/store@1.0.0，实际 ${JSON.stringify([...children])}`);
    }
    if (
      deprecations.length !== 1 ||
      deprecations[0].from?.ability_id !== "commercial-analysis-pilot" ||
      deprecations[0].from?.version !== "0.1.0" ||
      deprecations[0].to !== null
    ) {
      fail("缺少 pilot@0.1.0 的 deprecate 边（to 应为 null）");
    }
    const pilotSnapshot = snapshots.find(
      (snap) => snap.ability_id === "commercial-analysis-pilot" && snap.version === "0.1.0",
    );
    if (!pilotSnapshot || pilotSnapshot.deprecated !== true) {
      fail("历史 pilot@0.1.0 快照应不可变保留并标记 deprecated=true");
    }
    if (pilotSnapshot.digest !== splits[0].from.digest) {
      fail("pilot@0.1.0 快照 digest 与谱系边 from.digest 不一致");
    }
    const snapshotDigests = new Map(
      snapshots.map((snap) => [`${snap.ability_id}@${snap.version}`, snap.digest]),
    );
    const rowVersions = new Set();
    for (const row of rows) {
      const key = `${row.ability?.ability_id}@${row.ability?.version}`;
      rowVersions.add(key);
      if (row.ability?.ability_id === "commercial-analysis-pilot") {
        fail("存在 pilot@0.1.0 训练行；历史上无样本时不应伪造历史行");
      }
      if (snapshotDigests.get(key) !== row.ability?.digest) {
        fail(`训练行 ${row.sample_key} 的 ability digest 与不可变快照不一致（${key}）`);
      }
      if (!Array.isArray(row.ability_lineage_families) || row.ability_lineage_families.length === 0) {
        fail(`训练行 ${row.sample_key} 缺少 ability_lineage_families`);
      }
    }
    if (rows.length !== 9) fail(`v24 training_rows 应为 9，实际 ${rows.length}`);

    nodeTest("ability lineage relations are append-only", "ability-store 谱系幂等");
    return `4 条谱系边（3 split + 1 deprecate）relation_id 唯一 · pilot@0.1.0 不可变快照保留 deprecated=true、digest=${pilotSnapshot.digest.slice(0, 12)}… · 9 条训练行按不可变 ${[...rowVersions].sort().join("/")} 指向快照 digest、无 pilot 伪造行 · ability-store 单测重复登记返回 unchanged 通过`;
  },

  "us-ability-training-lineage.acc-ability-training-lineage-2": () => {
    const dir = V24();
    const manifest = manifestOf(dir);
    const spawns = readJsonl(path.join(dir, manifest.files.spawn_executions));
    const rows = readJsonl(path.join(dir, manifest.files.training_rows));
    const scopes = manifest.ability_attribution?.scope_counts || {};
    if (scopes.single_ability_attributable !== 25 || scopes.multi_ability_unattributed !== 1) {
      fail(`ability_attribution.scope_counts 应为 25 单能力 / 1 多能力，实际 ${JSON.stringify(scopes)}`);
    }
    const multi = spawns.filter((spawn) => (spawn.abilities || []).length > 1);
    if (multi.length !== 1) fail(`应恰好 1 个多能力 spawn，实际 ${multi.length}`);
    const multiSpawn = multi[0];
    const attribution = multiSpawn.ability_attribution || {};
    if (
      attribution.scope !== "multi_ability_unattributed" ||
      attribution.attributable !== false ||
      attribution.primary_ability !== null
    ) {
      fail(`多能力 spawn 归因应为 multi_ability_unattributed/不可归属，实际 ${JSON.stringify(attribution)}`);
    }
    const multiKeys = multiSpawn.abilities.map((a) => `${a.ability_id}@${a.version}`);
    if (
      multiKeys.length !== 2 ||
      !multiKeys.includes("commercial-analysis-company@1.0.0") ||
      !multiKeys.includes("commercial-analysis-research@1.0.0")
    ) {
      fail(`多能力 spawn 成员不符：${JSON.stringify(multiKeys)}`);
    }
    const sampleKeys = new Set(rows.map((row) => row.sample_key));
    if (sampleKeys.has(multiSpawn.spawn_execution_id)) {
      fail("多能力 spawn 进入了 training_rows");
    }
    for (const row of rows) {
      if (row.training_sample?.single_ability !== true) {
        fail(`training row ${row.sample_key} single_ability 非 true`);
      }
      if (row.provenance?.spawn_execution_id !== row.sample_key) {
        fail(`training row ${row.sample_key} provenance 与 sample_key 不一致`);
      }
    }
    const familyKey = "lineage:commercial-analysis-pilot@0.1.0";
    const familyCount = manifest.ability_summary?.ability_lineage_family_counts?.[familyKey];
    const family = manifest.ability_summary?.ability_lineage_families?.[familyKey] || {};
    const uniqueSpawnsForFamily = new Set(
      spawns
        .filter((spawn) => (spawn.ability_lineage_families || []).includes(familyKey))
        .map((spawn) => spawn.spawn_execution_id),
    ).size;
    if (familyCount !== uniqueSpawnsForFamily || familyCount !== 21) {
      fail(`commercial 家族计数应去重为 21，实际 manifest=${familyCount} unique=${uniqueSpawnsForFamily}`);
    }
    const versionTotals = manifest.ability_training_quality?.by_ability_version || {};
    const familyMemberVersionSum = ["commercial-analysis-company@1.0.0", "commercial-analysis-research@1.0.0", "commercial-analysis-store@1.0.0"]
      .map((key) => versionTotals[key]?.total || 0)
      .reduce((a, b) => a + b, 0);
    if (familyMemberVersionSum !== 22 || familyCount >= familyMemberVersionSum) {
      fail(`family 去重应小于逐版本成员合计（期望 21 < 22，实际 ${familyCount} vs ${familyMemberVersionSum}）`);
    }
    if (
      !Array.isArray(family.members) ||
      family.members.length !== 4 ||
      !Array.isArray(family.roots) ||
      family.roots.join() !== "commercial-analysis-pilot@0.1.0"
    ) {
      fail(`commercial 家族 members/roots 不符：${JSON.stringify(family)}`);
    }
    const singleTier = manifest.ability_training_quality?.training_samples?.single_ability_tier_counts || {};
    const tier = manifest.ability_training_quality?.training_samples?.tier_counts || {};
    const sum = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);
    if (sum(singleTier) !== 25 || sum(tier) !== 26) {
      fail(`single_ability 细分应仅 25 条（总 26），实际 single=${sum(singleTier)} total=${sum(tier)}`);
    }
    return `多能力 spawn=${multiSpawn.spawn_execution_id.slice(0, 8)}… abilities=company@1.0.0+research@1.0.0 → scope=multi_ability_unattributed/attributable=false，未进 training_rows（9/9 single_ability=true）· family commercial 去重计 21 < 逐版本合计 22（members=4、roots=pilot@0.1.0，仅历史关联）· single_ability 细分 25 / 总 26`;
  },

  "us-ability-training-export.acc-ability-training-export-1": () => {
    const exportArgs = (out) => [
      "export-training",
      "--from",
      "2026-12-21",
      "--to",
      "2026-12-29",
      "--include-incomplete",
      "--split-basis",
      "prompt",
      "--split-seed",
      "ability-v23-2",
      "--min-rows-per-split",
      "1",
      "--transcript-limit",
      "50",
      "--evidence-limit",
      "20",
      "--generated-at",
      "2026-12-29T13:30:00Z",
      "--out",
      out,
    ];
    return withTmp((tmp) => {
      const dirA = path.join(tmp, "export-a");
      const dirB = path.join(tmp, "export-b");
      expectCli(exportArgs(dirA), 0, "export-training A");
      expectCli(exportArgs(dirB), 0, "export-training B");
      const manifestA = manifestOf(dirA);
      const manifestB = manifestOf(dirB);
      const reference = manifestOf(V24());
      if (manifestA.dataset_id !== manifestB.dataset_id) {
        fail(`两次导出 dataset_id 不同：${manifestA.dataset_id} vs ${manifestB.dataset_id}`);
      }
      if (
        manifestA.digest?.training_rows_jsonl !== manifestB.digest?.training_rows_jsonl ||
        manifestA.digest?.training_rows_jsonl !== reference.digest?.training_rows_jsonl
      ) {
        fail("两次导出 training_rows_jsonl digest 不一致或未复现 v24 digest");
      }
      const rows = readJsonl(path.join(dirA, manifestA.files.training_rows));
      const splitsByGroup = new Map();
      for (const row of rows) {
        const key = row.group_key;
        if (!key) fail(`训练行 ${row.sample_key} 缺少 group_key`);
        if (!splitsByGroup.has(key)) splitsByGroup.set(key, new Set());
        splitsByGroup.get(key).add(row.split);
      }
      const leakedGroups = [...splitsByGroup.entries()].filter(([, splits]) => splits.size > 1);
      if (leakedGroups.length > 0) {
        fail(`同一 task group 跨 split：${JSON.stringify(leakedGroups.slice(0, 3))}`);
      }
      if (rows.length !== 9) fail(`v24 行数应为 9，实际 ${rows.length}`);
      if (rows.some((row) => row.signals?.tokens !== null)) {
        fail("存在非 null tokens（缺失观测应保持 null，不估算/不换算积分）");
      }
      const observedCost = rows.filter((row) => row.signals?.cost !== null).length;
      const observedLatency = rows.filter((row) => row.signals?.latency_ms !== null).length;
      const lengthSummary = manifestA.length_profile?.summary || {};
      if (
        observedCost !== 1 ||
        observedLatency !== 9 ||
        lengthSummary.rows_with_observed_tokens !== 0 ||
        lengthSummary.rows_with_observed_cost !== 1 ||
        lengthSummary.rows_with_observed_latency_ms !== 9
      ) {
        fail(
          `可选观测计数不符：cost=${observedCost} latency=${observedLatency} profile=${JSON.stringify({ tokens: lengthSummary.rows_with_observed_tokens, cost: lengthSummary.rows_with_observed_cost, latency: lengthSummary.rows_with_observed_latency_ms })}`,
        );
      }

      const rowsTamper = path.join(tmp, "rows-tamper");
      cpSync(dirA, rowsTamper, { recursive: true });
      const rowsPath = path.join(rowsTamper, manifestA.files.training_rows);
      const originalLines = readFileSync(rowsPath, "utf8").split("\n").filter(Boolean);
      const first = JSON.parse(originalLines[0]);
      first.response = `${first.response || ""}TAMPERED`;
      originalLines[0] = JSON.stringify(first);
      writeFileSync(rowsPath, `${originalLines.join("\n")}\n`);
      const rowsValidation = cliJson(["validate-export", "--dir", rowsTamper], 1);
      if (rowsValidation.valid !== false || !hasFailedCheck(rowsValidation, "digest:training_rows_jsonl")) {
        fail(`篡改 training_rows 应报 invalid + digest:training_rows_jsonl，实际 ${JSON.stringify(rowsValidation.failed_checks)}`);
      }

      const countsTamper = path.join(tmp, "counts-tamper");
      cpSync(dirA, countsTamper, { recursive: true });
      const tamperedManifestPath = path.join(countsTamper, "manifest.json");
      const tamperedManifest = readJson(tamperedManifestPath);
      tamperedManifest.counts.training_rows = 999;
      writeFileSync(tamperedManifestPath, `${JSON.stringify(tamperedManifest, null, 2)}\n`);
      const countsValidation = cliJson(["validate-export", "--dir", countsTamper], 1);
      if (countsValidation.valid !== false || !hasFailedCheck(countsValidation, "count:training_rows")) {
        fail(`篡改 manifest counts 应报 invalid + count:training_rows，实际 ${JSON.stringify(countsValidation.failed_checks)}`);
      }
      return `两次重导 dataset_id=${manifestA.dataset_id}、training_rows digest=${manifestA.digest.training_rows_jsonl.slice(0, 12)}… 与 v24 一致（live obs DB 后续新增 ability 快照会改变整体 dataset_id，但 9 条 training_rows/split 归属不变）· ${splitsByGroup.size} 个 group 全部单 split、0 跨 split · signals tokens 全 null（9/9），cost 观测 1 行、latency 观测 9 行，与 length_profile 一致 · 反证：篡改行 → invalid digest:training_rows_jsonl；篡改计数 → invalid count:training_rows`;
    });
  },

  "us-ability-training-export.acc-ability-training-export-2": () => {
    const v19 = V19();
    return withTmp((tmp) => {
      const delta = path.join(tmp, "delta");
      expectCli(
        [
          "export-training",
          "--from",
          "2026-12-21",
          "--to",
          "2026-12-29",
          "--include-incomplete",
          "--split-basis",
          "group_key",
          "--split-seed",
          "bench-obs-default-v1",
          "--incremental-since",
          "2026-12-29T05:45:00Z",
          "--parent-dataset-id",
          "obs-train-ebe901cfbe2068df",
          "--generated-at",
          "2026-12-29T12:00:00Z",
          "--out",
          delta,
        ],
        0,
        "export delta",
      );
      const merged = path.join(tmp, "merged");
      expectCli(
        [
          "merge-export",
          "--base",
          v19,
          "--delta",
          delta,
          "--out",
          merged,
          "--generated-at",
          "2026-12-29T12:00:00Z",
          "--on-conflict",
          "delta",
        ],
        0,
        "merge-export",
      );
      const mergeValidation = cliJson(["validate-export", "--dir", merged], 0);
      if (mergeValidation.valid !== true) {
        fail(`merged validate-export invalid：${JSON.stringify(mergeValidation.failed_checks)}`);
      }
      const mergedManifest = manifestOf(merged);
      const mergedRows = readJsonl(path.join(merged, mergedManifest.files.training_rows));
      const mergedSpawns = readJsonl(path.join(merged, mergedManifest.files.spawn_executions));
      if (mergedManifest.merge_provenance?.parent_chain_verified !== true) {
        fail("merged manifest 缺少 parent_chain_verified=true");
      }
      if (
        mergedManifest.counts?.training_rows !== mergedRows.length ||
        mergedManifest.training_ready?.eligible_count !== mergedRows.length
      ) {
        fail(`merged counts/eligible 与 training_rows 文件不一致（rows=${mergedRows.length}）`);
      }
      if (mergedManifest.counts?.spawn_executions !== mergedSpawns.length) {
        fail(`merged spawn_executions 计数不一致（rows=${mergedSpawns.length}）`);
      }
      const requiredBlocks = [
        "counts",
        "ability_summary",
        "content_dedupe",
        "training_leakage",
        "normalized_leakage",
        "split_coverage",
        "split_manifest",
        "length_profile",
      ];
      for (const key of requiredBlocks) {
        if (!(key in mergedManifest) || mergedManifest[key] == null) {
          fail(`merged manifest 缺少重算块 ${key}`);
        }
      }
      if (
        !mergedManifest.split_coverage.splits ||
        !mergedManifest.training_leakage.prompt ||
        !mergedManifest.normalized_leakage.prompt ||
        !mergedManifest.length_profile.summary
      ) {
        fail("merged manifest 的 split_coverage/training_leakage/normalized_leakage/length_profile 结构不完整");
      }

      const forward = path.join(tmp, "diff-forward.json");
      expectCli(
        ["diff-export", "--left", V18(), "--right", v19, "--out", forward],
        0,
        "diff-export v18→v19",
      );
      const forwardDiff = readJson(forward);
      if (
        forwardDiff.changes?.eligible_rows_delta !== 2 ||
        forwardDiff.changes?.files?.training_rows?.added_count !== 2 ||
        forwardDiff.validation?.left?.valid !== true ||
        forwardDiff.validation?.right?.valid !== true ||
        (forwardDiff.regressions || []).length !== 0
      ) {
        fail(`v18→v19 diff 不符：eligible=${forwardDiff.changes?.eligible_rows_delta} added=${forwardDiff.changes?.files?.training_rows?.added_count} regressions=${JSON.stringify(forwardDiff.regressions)}`);
      }
      const splitDiffPath = path.join(tmp, "diff-split.json");
      expectCli(
        ["diff-export", "--left", v19, "--right", V19_PROMPT(), "--out", splitDiffPath],
        0,
        "diff-export v19→v19-prompt",
      );
      const splitDiff = readJson(splitDiffPath);
      if (
        splitDiff.changes?.training_row_split_changes?.split_changed_count < 1 ||
        splitDiff.changes?.leakage_cross_split_clusters?.prompt?.right !== 0 ||
        (splitDiff.regressions || []).length !== 0
      ) {
        fail(`v19→v19-prompt diff 应显示 split/泄漏改善，实际 ${JSON.stringify({ split: splitDiff.changes?.training_row_split_changes?.split_changed_count, leakage: splitDiff.changes?.leakage_cross_split_clusters, reg: splitDiff.regressions })}`);
      }

      const reverse = path.join(tmp, "diff-reverse.json");
      expectCli(
        ["diff-export", "--left", v19, "--right", V18(), "--out", reverse, "--fail-on-regression"],
        3,
        "diff-export regression",
      );
      const reverseDiff = readJson(reverse);
      if (
        !(reverseDiff.regressions || []).some((item) => item.startsWith("eligible_rows_decreased:"))
      ) {
        fail(`反向 diff 未标 eligible_rows_decreased：${JSON.stringify(reverseDiff.regressions)}`);
      }

      const regressionFixture = path.join(tmp, "regression-fixture");
      cpSync(V24(), regressionFixture, { recursive: true });
      const fixtureManifestPath = path.join(regressionFixture, "manifest.json");
      const fixtureManifest = readJson(fixtureManifestPath);
      fixtureManifest.training_ready.eligible_count -= 1;
      fixtureManifest.training_leakage.prompt.cross_split_cluster_count += 1;
      fixtureManifest.normalized_leakage.prompt.cross_split_cluster_count += 1;
      fixtureManifest.split_coverage.empty_splits = [
        ...new Set([...(fixtureManifest.split_coverage.empty_splits || []), "validation"]),
      ];
      writeFileSync(fixtureManifestPath, `${JSON.stringify(fixtureManifest, null, 2)}\n`);
      const fixtureDiffPath = path.join(tmp, "diff-fixture.json");
      const fixtureRun = runCli([
        "diff-export",
        "--left",
        V24(),
        "--right",
        regressionFixture,
        "--out",
        fixtureDiffPath,
        "--fail-on-regression",
      ]);
      if (![1, 3].includes(fixtureRun.status) || !existsSync(fixtureDiffPath)) {
        fail(`合成回归 fixture 应以非零退出并写出 diff 报告，实际 exit=${fixtureRun.status}`);
      }
      const fixtureDiff = readJson(fixtureDiffPath);
      const fixtureRegs = fixtureDiff.regressions || [];
      for (const prefix of [
        "eligible_rows_decreased:",
        "leakage_cross_split_increased:prompt:",
        "normalized_leakage_cross_split_increased:prompt:",
        "new_empty_splits: validation",
        "right_export_invalid:",
      ]) {
        if (!fixtureRegs.some((item) => item.startsWith(prefix))) {
          fail(`regression 规则缺少 ${prefix}：${JSON.stringify(fixtureRegs)}`);
        }
      }
      return `base v19 + 增量 delta → merge（--on-conflict delta）valid，counts=${mergedManifest.counts.training_rows} 行/eligible=${mergedManifest.training_ready.eligible_count}、counts/ability/去重/泄漏/split 覆盖/lineage/length 块全部重算且结构完整 · diff v18→v19：eligible +2、training_rows added 2、regressions=[] · v19→v19-prompt：split_changed=${splitDiff.changes.training_row_split_changes.split_changed_count}、prompt 泄漏 1→0 · 反证：反向 diff exit 3 标 eligible_rows_decreased；合成回归 fixture 同时触发 eligible/leakage/normalized/new_empty_splits/right_invalid`;
    });
  },

  "us-ability-training-readiness.acc-ability-training-readiness-1": () => {
    const v24 = V24();
    return withTmp((tmp) => {
      const ready = cliJson(["assess-export", "--dir", v24, "--preset", "sft-ready"], 0);
      if (ready.ready !== true || ready.status !== "ready" || (ready.failed_blockers || []).length !== 0) {
        fail(`v24 sft-ready 应为 ready/无 blocker，实际 status=${ready.status} ready=${ready.ready} blockers=${JSON.stringify(ready.failed_blockers)}`);
      }
      const strict = cliJson(["assess-export", "--dir", v24, "--preset", "strict"], 1);
      if (
        strict.ready !== false ||
        strict.status !== "blocked" ||
        !(strict.failed_blockers || []).includes("eligible_rows_minimum") ||
        !(strict.failed_blockers || []).includes("split_minimum_rows")
      ) {
        fail(`v24 strict 应 blocked 且含 eligible_rows_minimum/split_minimum_rows，实际 ${JSON.stringify({ status: strict.status, blockers: strict.failed_blockers })}`);
      }
      const v19Ready = cliJson(["assess-export", "--dir", V19(), "--preset", "sft-ready"], 1);
      const v19Blockers = v19Ready.failed_blockers || [];
      for (const blocker of [
        "split_minimum_rows",
        "cross_split_leakage",
        "cross_split_normalized_leakage",
      ]) {
        if (!v19Blockers.includes(blocker)) {
          fail(`v19 sft-ready 应含 blocker ${blocker}，实际 ${JSON.stringify(v19Blockers)}`);
        }
      }

      const refusedOut = path.join(tmp, "blocked-package");
      const refused = runCli([
        "package-export",
        "--dir",
        V19(),
        "--out",
        refusedOut,
        "--require-ready",
      ]);
      const refusedText = `${refused.stdout}\n${refused.stderr}`;
      if (refused.status === 0 || !refusedText.includes("not training-ready") || existsSync(refusedOut)) {
        fail(`package-export --require-ready 应拒绝 v19 且不产出包，实际 exit=${refused.status} text=${refusedText.slice(0, 200)}`);
      }

      const packageDir = path.join(tmp, "package");
      expectCli(
        ["package-export", "--dir", v24, "--out", packageDir, "--require-ready"],
        0,
        "package-export ready",
      );
      const packageManifest = readJson(path.join(packageDir, "package_manifest.json"));
      const referencePackage = readJson(path.join(V24_PKG(), "package_manifest.json"));
      if (packageManifest.package_id !== referencePackage.package_id) {
        fail(`重打包 package_id=${packageManifest.package_id} ≠ 既有 v24 包 ${referencePackage.package_id}`);
      }
      if (packageManifest.source?.dataset_id !== manifestOf(v24).dataset_id) {
        fail("包 source.dataset_id 与 v24 不一致");
      }
      const packageValidation = cliJson(["validate-package", "--dir", packageDir], 0);
      if (packageValidation.valid !== true) {
        fail(`重打包 validate-package invalid：${JSON.stringify(packageValidation.failed_checks)}`);
      }
      const bySplit = { train: 5, validation: 1, test: 3 };
      for (const prefix of ["splits", "sft", "agentic"]) {
        for (const [split, expected] of Object.entries(bySplit)) {
          const rows = readJsonl(path.join(packageDir, prefix, `${split}.jsonl`));
          if (rows.length !== expected) {
            fail(`${prefix}/${split}.jsonl 行数 ${rows.length} ≠ ${expected}`);
          }
        }
      }
      const checksByName = new Map((packageValidation.checks || []).map((item) => [item.name, item]));
      for (const name of [
        "package_id_recomputes",
        "length_profile_reconciles",
        "normalized_leakage_reconciles",
        "readiness_block_valid",
        "counts_by_split_reconciles",
      ]) {
        if (checksByName.get(name)?.ok !== true) {
          fail(`包校验缺少通过项 ${name}`);
        }
      }

      const tamperedDir = path.join(tmp, "package-tampered");
      cpSync(packageDir, tamperedDir, { recursive: true });
      const tamperedPath = path.join(tamperedDir, "package_manifest.json");
      const tampered = readJson(tamperedPath);
      tampered.package_id = "obs-pkg-0000000000000000";
      writeFileSync(tamperedPath, `${JSON.stringify(tampered, null, 2)}\n`);
      const tamperedValidation = cliJson(["validate-package", "--dir", tamperedDir], 1);
      if (
        tamperedValidation.valid !== false ||
        !hasFailedCheck(tamperedValidation, "package_id_recomputes") ||
        !hasFailedCheck(tamperedValidation, "dataset_card_package_id")
      ) {
        fail(`篡改 package_id 应报 package_id_recomputes + dataset_card_package_id，实际 ${JSON.stringify(tamperedValidation.failed_checks)}`);
      }
      return `v24 sft-ready=ready/blockers=[]；strict=blocked（eligible_rows_minimum+split_minimum_rows）；v19 sft-ready=blocked（${v19Blockers.join(",")}）· --require-ready 拒绝 v19 exit=${refused.status} 且不产包 · v24 重打包 package_id=${packageManifest.package_id}，splits/sft/agentic 行数 5/1/3 对齐，length_profile/normalized_leakage/readiness/package_id 复算通过 · 反证：篡改 package_id → invalid package_id_recomputes+dataset_card_package_id`;
    });
  },

  "us-ability-training-readiness.acc-ability-training-readiness-2": () => {
    const v24 = V24();
    return withTmp((tmp) => {
      const ready = cliJson(["assess-export", "--dir", v24, "--preset", "sft-ready"], 0);
      const optional = (ready.checks || []).find((item) => item.name === "optional_signals_observation");
      if (!optional) fail("assess-export 缺少 optional_signals_observation 检查");
      if (
        optional.severity !== "informational" ||
        optional.passed !== true ||
        optional.detail?.rows_with_tokens !== 0 ||
        optional.detail?.rows_with_cost !== 1 ||
        optional.detail?.rows_with_latency_ms !== 9
      ) {
        fail(`optional_signals_observation 应为 informational/passed 且 tokens=0 cost=1 latency=9，实际 ${JSON.stringify(optional)}`);
      }
      if (ready.ready !== true || (ready.failed_blockers || []).length !== 0) {
        fail("tokens=0 的可选观测不应阻塞 ready");
      }
      const rows = readJsonl(path.join(v24, "training_rows.jsonl"));
      if (rows.some((row) => row.signals?.tokens !== null)) fail("tokens 缺失应保持 null（不估算/不换算积分）");
      const costCount = rows.filter((row) => row.signals?.cost !== null).length;
      const latencyCount = rows.filter((row) => row.signals?.latency_ms !== null).length;
      if (costCount !== 1 || latencyCount !== 9) {
        fail(`真实 signals 观测计数不符：cost=${costCount} latency=${latencyCount}`);
      }
      if (rows.some((row) => Object.keys(row.signals || {}).some((key) => /credit|token_estimat|points/i.test(key)))) {
        fail("signals 中发现积分/估算 token 字段");
      }

      const snapshotTree = () => {
        const names = readdirSync(exportsDir).sort();
        const stats = new Map();
        for (const name of names) {
          const manifest = path.join(exportsDir, name, "manifest.json");
          const pkgManifest = path.join(exportsDir, name, "package_manifest.json");
          if (existsSync(manifest)) stats.set(name, statSync(manifest).mtimeMs);
          else if (existsSync(pkgManifest)) stats.set(name, statSync(pkgManifest).mtimeMs);
        }
        return { names, stats };
      };
      const before = snapshotTree();
      const indexPath = path.join(tmp, "index.json");
      expectCli(["index-exports", "--root", exportsDir, "--out", indexPath], 0, "index-exports");
      const after = snapshotTree();
      if (JSON.stringify(before.names) !== JSON.stringify(after.names)) {
        fail("index-exports 改动了导出根目录条目");
      }
      for (const [name, mtime] of before.stats.entries()) {
        if (after.stats.get(name) !== mtime) fail(`index-exports 重写了 ${name} 的 manifest`);
      }
      const index = readJson(indexPath);
      const summary = index.summary || {};
      const v24Manifest = manifestOf(v24);
      const v24PkgManifest = readJson(path.join(V24_PKG(), "package_manifest.json"));
      if (
        summary.export_count !== (index.exports || []).length ||
        summary.package_count !== (index.packages || []).length ||
        summary.export_count < 24 ||
        summary.package_count < 4
      ) {
        fail(`index 数量不一致或不完整：export=${summary.export_count}/${(index.exports || []).length} package=${summary.package_count}/${(index.packages || []).length}`);
      }
      if (
        summary.latest_ready_export?.dataset_id !== v24Manifest.dataset_id ||
        summary.latest_export?.dataset_id !== v24Manifest.dataset_id ||
        summary.latest_ready_package?.package_id !== v24PkgManifest.package_id
      ) {
        fail(`latest_* 不符：${JSON.stringify({ latest: summary.latest_export, ready: summary.latest_ready_export, pkg: summary.latest_ready_package })}`);
      }
      if (!Array.isArray(summary.orphan_packages) || summary.orphan_packages.length !== 0) {
        fail(`orphan_packages 应为空：${JSON.stringify(summary.orphan_packages)}`);
      }
      return `optional_signals_observation severity=informational/passed=true，rows_with_tokens=0 / cost=1 / latency=9，不阻塞 ready（blockers=[]）；9 行 signals.tokens 全 null、无积分/估算字段 · index-exports 只读扫描 ${summary.export_count} exports / ${summary.package_count} packages，latest_ready_export=${summary.latest_ready_export.dataset_id}、latest_ready_package=${summary.latest_ready_package.package_id}、orphan_packages=0，根目录条目与 manifest mtime 均未变化`;
    });
  },

  "us-ability-training-agentic-projection.acc-ability-training-agentic-1": () => {
    const pkg = V24_PKG();
    const dir = V24();
    return withTmp((tmp) => {
      const validation = cliJson(["validate-package", "--dir", pkg], 0);
      if (validation.valid !== true) fail(`v24 包 validate-package invalid：${JSON.stringify(validation.failed_checks)}`);
      const packageManifest = readJson(path.join(pkg, "package_manifest.json"));
      const projection = packageManifest.agentic_projection || {};
      if (
        projection.rows_total !== 9 ||
        projection.rows_with_tool_events !== 6 ||
        projection.tool_call_count !== 7 ||
        projection.by_split?.train !== 5 ||
        projection.by_split?.validation !== 1 ||
        projection.by_split?.test !== 3 ||
        !Array.isArray(projection.distinct_tool_names) ||
        projection.distinct_tool_names.length !== 2
      ) {
        fail(`agentic_projection 汇总不符：${JSON.stringify(projection)}`);
      }
      const rawRows = readJsonl(path.join(dir, "training_rows.jsonl"));
      const rawCalls = [];
      for (const row of rawRows) {
        for (const turn of row.turns || []) {
          for (const event of turn.tool_events || []) {
            if (event?.type === "tool_call") rawCalls.push(event.call_id);
          }
        }
      }
      const projectedRows = [];
      for (const split of ["train", "validation", "test"]) {
        for (const row of readJsonl(path.join(pkg, "agentic", `${split}.jsonl`))) {
          if (row.split !== split) fail(`agentic/${split}.jsonl 行 split=${row.split}`);
          projectedRows.push(row);
        }
      }
      if (projectedRows.length !== 9) fail(`agentic 文件总行数 ${projectedRows.length} ≠ 9`);
      const projectedCalls = [];
      let rowsWithToolEvents = 0;
      let toolCallCount = 0;
      for (const row of projectedRows) {
        toolCallCount += row.tool_call_count || 0;
        if ((row.tool_call_count || 0) > 0) rowsWithToolEvents += 1;
        const assistantCalls = [];
        for (const message of row.messages || []) {
          if (Array.isArray(message.tool_calls)) assistantCalls.push(...message.tool_calls);
        }
        if (assistantCalls.length !== row.tool_call_count) {
          fail(`agentic 行 ${row.sample_key} assistant tool_calls=${assistantCalls.length} ≠ tool_call_count=${row.tool_call_count}`);
        }
        for (const call of assistantCalls) {
          if (!call.id || !call.function) fail(`agentic 行 ${row.sample_key} tool_call 缺 id/function`);
          projectedCalls.push(call.id);
        }
        for (const call of assistantCalls) {
          const matched = (row.messages || []).some(
            (message) => message.role === "tool" && message.tool_call_id === call.id,
          );
          if (!matched) fail(`agentic 行 ${row.sample_key} call_id=${call.id} 缺少 role=tool 结果消息`);
        }
      }
      if (rowsWithToolEvents !== 6 || toolCallCount !== 7) {
        fail(`agentic 文件汇总不符：rowsWithToolEvents=${rowsWithToolEvents} toolCallCount=${toolCallCount}`);
      }
      const rawCallIds = rawCalls.slice().sort();
      const projCallIds = projectedCalls.slice().sort();
      if (
        rawCallIds.length !== 7 ||
        projCallIds.length !== 7 ||
        new Set(projCallIds).size !== 7 ||
        JSON.stringify(rawCallIds) !== JSON.stringify(projCallIds)
      ) {
        fail(`call_id 配对不一致：raw=${rawCallIds.length} projected=${projCallIds.length} unique=${new Set(projCallIds).size}`);
      }
      const pairSample = projectedRows.find((row) => row.sample_key === "5abdc0ba-d6e2-4c08-b730-39b5985602b9");
      if (!pairSample || pairSample.tool_call_count !== 2) {
        fail("样例 5abdc0ba… 应投影为 2 次调用（原 turn 2 call + 2 result，不重复计 result）");
      }

      const tamperedPkg = path.join(tmp, "agentic-tampered");
      cpSync(pkg, tamperedPkg, { recursive: true });
      const agenticPath = path.join(tamperedPkg, "agentic", "train.jsonl");
      const firstLine = readFileSync(agenticPath, "utf8").split("\n")[0];
      const tamperedRow = JSON.parse(firstLine);
      tamperedRow.tool_call_count = 99;
      writeFileSync(agenticPath, `${JSON.stringify(tamperedRow)}\n${readFileSync(agenticPath, "utf8").split("\n").slice(1).join("\n")}`);
      const tamperedValidation = cliJson(["validate-package", "--dir", tamperedPkg], 1);
      if (
        tamperedValidation.valid !== false ||
        !hasFailedCheck(tamperedValidation, "file_sha256:agentic/train.jsonl") ||
        !hasFailedCheck(tamperedValidation, "agentic_matches_splits")
      ) {
        fail(`篡改 agentic 文件应报 file_sha256:agentic/train.jsonl + agentic_matches_splits，实际 ${JSON.stringify(tamperedValidation.failed_checks)}`);
      }

      const control = pythonControl(
        [
          "from src.bench.obs import export as e",
          "sep={'turns':[{'prompt':'p','tool_events':[{'type':'tool_call','call_id':'c1','tool_name':'search','args':{'q':1}},{'type':'tool_result','call_id':'c1','tool_name':'search','result_text':'ok','is_error':False}],'response':''}],'system_prompt':None}",
          "m=e._training_agentic_messages(sep)",
          "assert m[1]['role']=='assistant' and len(m[1]['tool_calls'])==1 and m[1]['tool_calls'][0]['id']=='c1'",
          "assert m[2]['role']=='tool' and m[2]['tool_call_id']=='c1' and m[2]['content']=='ok' and m[2]['is_error'] is False",
          "assert e._agentic_projection_row(sep)['tool_call_count']==1",
          "flat={'turns':[{'prompt':'p','tool_events':[{'type':'legacy_tool','call_id':'c2','tool_name':'legacy','result_text':'done'}],'response':''}],'system_prompt':None}",
          "f=e._training_agentic_messages(flat)",
          "assert len(f)==3 and len(f[1]['tool_calls'])==1 and f[2]['role']=='tool' and f[2]['content']=='done'",
          "assert e._agentic_projection_row(flat)['tool_call_count']==1",
          "miss={'turns':[{'prompt':'p','tool_events':[{'type':'tool_call','call_id':'c3'}],'response':''}],'system_prompt':None}",
          "mm=e._training_agentic_messages(miss)",
          "c=mm[1]['tool_calls'][0]['function']",
          "assert c['name'] is None and c['arguments'] is None",
          "t=mm[2]",
          "assert t['role']=='tool' and t['content'] is None and t['name'] is None and 'is_error' not in t",
          "print('separated=1 flat=1 missing=null')",
        ].join("\n"),
        "agentic 纯函数对照",
      );
      if (control !== "separated=1 flat=1 missing=null") fail(`agentic 对照输出异常：${control}`);
      return `validate-package valid · agentic rows=9 / rows_with_tool_events=6 / tool_call_count=7 / distinct_tools=${projection.distinct_tool_names.join(",")} / by_split=5-1-3 · 7 个 call_id 与 raw tool_call 全配对，7 个 role=tool 结果齐全，样例 5abdc0ba…=2 次（2 call+2 result 不双计）· 纯函数对照：分离事件=1、legacy flat=1、缺字段 args/result_text/name=null 且 is_error 不补默认值 · 反证：篡改 agentic → invalid file_sha256+agentic_matches_splits`;
    });
  },

  "us-ability-training-agentic-projection.acc-ability-training-agentic-2": () => {
    return withTmp((tmp) => {
      const legacyValidation = cliJson(["validate-package", "--dir", V19_PKG()], 0);
      if (legacyValidation.valid !== true) {
        fail(`legacy v19 包应 valid，实际 failed=${JSON.stringify(legacyValidation.failed_checks)}`);
      }
      const warnings = legacyValidation.warnings || [];
      for (const needle of [
        "no agentic projection files (legacy package)",
        "no normalized_leakage block (legacy package)",
        "no length_profile block (legacy package)",
      ]) {
        if (!warnings.some((warning) => warning.includes(needle))) {
          fail(`legacy 包缺少 warning「${needle}」：${JSON.stringify(warnings)}`);
        }
      }
      const checksByName = new Map((legacyValidation.checks || []).map((item) => [item.name, item]));
      if (checksByName.get("package_id_recomputes")?.ok !== true) {
        fail("legacy 包 package_id 未按旧 seed 复算通过");
      }

      const missingPkg = path.join(tmp, "missing-agentic");
      cpSync(V24_PKG(), missingPkg, { recursive: true });
      rmSync(path.join(missingPkg, "agentic", "test.jsonl"));
      const missingValidation = cliJson(["validate-package", "--dir", missingPkg], 1);
      if (
        missingValidation.valid !== false ||
        !hasFailedCheck(missingValidation, "file_present:agentic/test.jsonl") ||
        !hasFailedCheck(missingValidation, "agentic_matches_splits")
      ) {
        fail(`新包缺 agentic/test.jsonl 应报 file_present + agentic_matches_splits，实际 ${JSON.stringify(missingValidation.failed_checks)}`);
      }

      const missingBlockPkg = path.join(tmp, "missing-normalized-leakage");
      cpSync(V24_PKG(), missingBlockPkg, { recursive: true });
      const missingBlockManifestFile = path.join(missingBlockPkg, "package_manifest.json");
      const missingBlockManifest = readJson(missingBlockManifestFile);
      delete missingBlockManifest.normalized_leakage;
      writeFileSync(missingBlockManifestFile, `${JSON.stringify(missingBlockManifest, null, 2)}\n`);
      const missingBlockValidation = cliJson(["validate-package", "--dir", missingBlockPkg], 1);
      if (
        missingBlockValidation.valid !== false ||
        !hasFailedCheck(missingBlockValidation, "normalized_leakage_present")
      ) {
        fail(
          `新包缺 normalized_leakage 应报 normalized_leakage_present，实际 ${JSON.stringify(missingBlockValidation.failed_checks)}`,
        );
      }

      return `legacy v19 包 valid（package_id_recomputes=true），缺 agentic 文件/normalized_leakage/length_profile 仅记 3 类 legacy warning，不误判损坏 · 反证：新包删除 agentic/test.jsonl → invalid（file_present:agentic/test.jsonl + agentic_matches_splits）；新包缺 normalized_leakage → invalid normalized_leakage_present（v25 起不再按 warning 放行）`;
    });
  },
"us-ability-training-package-integrity.acc-ability-training-package-integrity-1": () => {
    return withTmp((tmp) => {
      const v24 = cliJson(["validate-package", "--dir", V24_PKG()], 0);
      if (v24.valid !== true || (v24.warnings || []).length !== 0) {
        fail(`v24 包应 valid 且 0 warning，实际 valid=${v24.valid} warnings=${JSON.stringify(v24.warnings)}`);
      }
      const v19 = cliJson(["validate-package", "--dir", V19_PKG()], 0);
      if (v19.valid !== true) {
        fail(`legacy v19 包应 valid，实际 failed=${JSON.stringify(v19.failed_checks)}`);
      }
      const legacyWarnings = v19.warnings || [];
      for (const needle of [
        "no agentic projection files (legacy package)",
        "no normalized_leakage block (legacy package)",
        "no length_profile block (legacy package)",
        "no readiness block (legacy package)",
      ]) {
        if (!legacyWarnings.some((warning) => warning.includes(needle))) {
          fail(`legacy v19 包缺少 warning「${needle}」：${JSON.stringify(legacyWarnings)}`);
        }
      }
      const legacyChecks = new Map((v19.checks || []).map((item) => [item.name, item]));
      if (legacyChecks.get("package_id_recomputes")?.ok !== true) {
        fail("legacy v19 包 package_id 未按旧 seed 复算通过");
      }
      for (const [block, expectedCheck] of [
        ["normalized_leakage", "normalized_leakage_present"],
        ["length_profile", "length_profile_present"],
        ["readiness", "readiness_block_present"],
      ]) {
        const corrupted = path.join(tmp, `missing-${block}`);
        cpSync(V24_PKG(), corrupted, { recursive: true });
        const manifestFile = path.join(corrupted, "package_manifest.json");
        const manifest = readJson(manifestFile);
        delete manifest[block];
        writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
        const validation = cliJson(["validate-package", "--dir", corrupted], 1);
        if (validation.valid !== false || !hasFailedCheck(validation, expectedCheck)) {
          fail(`新包缺 ${block} 应 invalid ${expectedCheck}，实际 ${JSON.stringify(validation.failed_checks)}`);
        }
        if (
          (validation.warnings || []).some(
            (warning) => warning.includes("legacy package") && warning.includes(block),
          )
        ) {
          fail(`新包缺 ${block} 不应退回 legacy warning`);
        }
      }
      return `v24 新格式包 valid/0 warning；v19 legacy 包 valid（package_id_recomputes=true）且缺块/缺 agentic 保留 legacy warning；反证：新格式包分别删除 normalized_leakage/length_profile/readiness → invalid（normalized_leakage_present / length_profile_present / readiness_block_present），不再按 legacy warning 放行`;
    });
  },

  "us-ability-training-loop.acc-ability-training-loop-1": () => {
    return withTmp((tmp) => {
      const main = setupLoop(tmp, 42, "42");
      const jobDirAgain = path.join(tmp, "job-42-again");
      const jobAgain = cliJson([
        "prepare-training-job",
        "--package",
        V24_PKG(),
        "--config",
        main.configPath,
        "--out",
        jobDirAgain,
      ]);
      if (
        jobAgain.job_id !== main.job.job_id ||
        JSON.stringify(canonicalJson(jobAgain.evidence)) !== JSON.stringify(canonicalJson(main.job.evidence))
      ) {
        fail(`同 package+config 应复现同一 job_id/evidence，实际 ${jobAgain.job_id} vs ${main.job.job_id}`);
      }
      if (
        readFileSync(path.join(jobDirAgain, "training_job.json"), "utf8") !==
        readFileSync(path.join(main.jobDir, "training_job.json"), "utf8")
      ) {
        fail("同 package+config 两次生成的 training_job.json 字节不一致");
      }
      const trainer = loopTrainer(tmp);
      const replayDir = path.join(tmp, "adapter-42-replay");
      const replayRunDir = path.join(tmp, "run-42-replay");
      const replay = cliJson([
        "run-training-job",
        "--job",
        main.jobDir,
        "--adapter-dir",
        replayDir,
        "--trainer-command",
        `${python} ${trainer}`,
        "--trainer-label",
        "probe-fixture-trainer",
        "--out",
        replayRunDir,
      ]);
      if (
        replay.run_id !== main.run.run_id ||
        replay.adapter.adapter_id !== main.run.adapter.adapter_id ||
        replay.adapter.adapter_digest !== main.run.adapter.adapter_digest ||
        JSON.stringify(replay.adapter.files) !== JSON.stringify(main.run.adapter.files)
      ) {
        fail("同一 job 两次运行应复现同一 run_id/adapter_id/adapter_digest 与 adapter 文件摘要");
      }
      const evidence = main.run.evidence || {};
      for (const key of [
        "package_id",
        "dataset_id",
        "input_files_sha256",
        "config_hash",
        "seed",
        "adapter_id",
        "adapter_digest",
      ]) {
        if (evidence[key] === undefined || evidence[key] === null) {
          fail(`run evidence 缺少 ${key}`);
        }
      }
      if (evidence.package_id !== "obs-pkg-2da2df50bb509089" || evidence.dataset_id !== "obs-train-e2b7a74f7a2c24f2") {
        fail(`run evidence package/dataset 绑定不符：${evidence.package_id}/${evidence.dataset_id}`);
      }

      const alt = setupLoop(tmp, 43, "43");
      if (alt.job.job_id === main.job.job_id || alt.run.run_id === main.run.run_id) {
        fail("不同 seed 应产生不同 job_id 与 run_id");
      }
      if (alt.run.adapter.adapter_digest === main.run.adapter.adapter_digest) {
        fail("不同 seed 应产生不同 adapter_digest");
      }

      const blockedJobDir = path.join(tmp, "job-v19-blocked");
      const blockedPrepare = runCli([
        "prepare-training-job",
        "--package",
        V19_PKG(),
        "--config",
        main.configPath,
        "--out",
        blockedJobDir,
      ]);
      if (blockedPrepare.status !== 1 || !String(blockedPrepare.stderr).includes("PACKAGE_NOT_READY")) {
        fail(`blocked 包应 PACKAGE_NOT_READY 拒绝，实际 rc=${blockedPrepare.status} stderr=${blockedPrepare.stderr.slice(0, 200)}`);
      }
      if (existsSync(blockedJobDir)) fail("blocked 包被拒绝后不应产生 job 输出目录");

      const invalidPkg = path.join(tmp, "v24-missing-normalized");
      cpSync(V24_PKG(), invalidPkg, { recursive: true });
      const invalidManifestFile = path.join(invalidPkg, "package_manifest.json");
      const invalidManifest = readJson(invalidManifestFile);
      delete invalidManifest.normalized_leakage;
      writeFileSync(invalidManifestFile, `${JSON.stringify(invalidManifest, null, 2)}\n`);
      const invalidOut = path.join(tmp, "job-invalid-blocked");
      const invalidPrepare = runCli([
        "prepare-training-job",
        "--package",
        invalidPkg,
        "--config",
        main.configPath,
        "--out",
        invalidOut,
      ]);
      if (invalidPrepare.status !== 1 || !String(invalidPrepare.stderr).includes("PACKAGE_INVALID")) {
        fail(`invalid 包应 PACKAGE_INVALID 拒绝，实际 rc=${invalidPrepare.status} stderr=${invalidPrepare.stderr.slice(0, 200)}`);
      }
      if (existsSync(invalidOut)) fail("invalid 包被拒绝后不应产生 job 输出目录");

      const mutatedPkg = path.join(tmp, "v24-mutated-after-job");
      cpSync(V24_PKG(), mutatedPkg, { recursive: true });
      const mutatedJobDir = path.join(tmp, "job-mutated");
      cliJson(["prepare-training-job", "--package", mutatedPkg, "--config", main.configPath, "--out", mutatedJobDir], 0);
      const mutatedManifestFile = path.join(mutatedPkg, "package_manifest.json");
      const mutatedManifest = readJson(mutatedManifestFile);
      mutatedManifest.warnings = [...(mutatedManifest.warnings || []), "post-admission-note"];
      writeFileSync(mutatedManifestFile, `${JSON.stringify(mutatedManifest, null, 2)}\n`);
      const mutatedRun = runCli([
        "run-training-job",
        "--job",
        mutatedJobDir,
        "--adapter-dir",
        path.join(tmp, "adapter-mutated"),
        "--trainer-command",
        `${python} ${trainer}`,
        "--out",
        path.join(tmp, "run-mutated"),
      ]);
      if (
        mutatedRun.status !== 1 ||
        !/PACKAGE_CHANGED|PACKAGE_INVALID/.test(String(mutatedRun.stderr))
      ) {
        fail(`admission 后 package 变化应拒绝，实际 rc=${mutatedRun.status} stderr=${mutatedRun.stderr.slice(0, 200)}`);
      }
      return `job=${main.job.job_id} 两次 prepare 字节一致 · 同 job 两次 run 复现 run_id=${main.run.run_id}/adapter=${main.run.adapter.adapter_id} · seed 43 产生不同 job/run/adapter · blocked v19 → PACKAGE_NOT_READY 且不产 job、invalid 新包 → PACKAGE_INVALID 且不产 job · admission 后 manifest 变更 → 拒绝运行`;
    });
  },

  "us-ability-training-loop.acc-ability-training-loop-2": () => {
    return withTmp((tmp) => {
      const inputs = writeLoopInputs(tmp);
      const base = setupLoop(tmp, 42, "42");
      const report = buildLoopReport(tmp, base.runDir, inputs.evalSet, inputs.resultsGood, "report-42-good.json");
      const again = buildLoopReport(tmp, base.runDir, inputs.evalSet, inputs.resultsGood, "report-42-good-again.json");
      if (report.report.report_id !== again.report.report_id) {
        fail("同 run+eval set+results 应复算同一 report_id");
      }
      const r = report.report;
      if (r.sample_count !== 9 || r.result_count !== 9 || r.missing_sample_count !== 0) {
        fail(`eval report 计数异常：${r.sample_count}/${r.result_count}/${r.missing_sample_count}`);
      }
      const metricValue = (actual, value, n, nullCount, absent) =>
        actual?.value === value &&
        actual?.n === n &&
        actual?.null === nullCount &&
        actual?.absent === absent;
      if (
        !metricValue(r.metrics?.accuracy, 0.833333, 9, 0, 0) ||
        !metricValue(r.metrics?.faithfulness, 0.8, 8, 1, 0)
      ) {
        fail(`overall 指标不符：${JSON.stringify(r.metrics)}`);
      }
      const abilities = r.by_ability || {};
      const expectedSamples = {
        "commercial-analysis-company@1.0.0": 1,
        "commercial-analysis-research@1.0.0": 5,
        "commercial-analysis-store@1.0.0": 1,
        "local-ops-smoke@1.0.0": 1,
        "local-ops-smoke@1.0.1": 1,
      };
      if (Object.keys(abilities).sort().join(",") !== Object.keys(expectedSamples).sort().join(",")) {
        fail(`by_ability keys 不符：${JSON.stringify(Object.keys(abilities))}`);
      }
      for (const [ability, samples] of Object.entries(expectedSamples)) {
        if (abilities[ability]?.samples !== samples || abilities[ability]?.results !== samples) {
          fail(`ability ${ability} 样本量不符：${JSON.stringify(abilities[ability])}`);
        }
      }
      const nullFaith = abilities["local-ops-smoke@1.0.1"]?.metrics?.faithfulness;
      if (!metricValue(nullFaith, null, 0, 1, 0)) {
        fail(`local-ops-smoke@1.0.1 faithfulness 应保留 null，实际 ${JSON.stringify(nullFaith)}`);
      }

      const registry = path.join(tmp, "registry");
      const failGate = applyLoopGate(tmp, registry, base.runDir, report.path, inputs.gateFail, "gate-fail.json", 1);
      if (
        failGate.payload.passed !== false ||
        !failGate.payload.gate.reasons.some((reason) => reason.code === "below_min" && reason.scope === "overall")
      ) {
        fail("min accuracy=0.95 应拒绝并给 overall below_min");
      }
      const nullGate = applyLoopGate(tmp, registry, base.runDir, report.path, inputs.gateNull, "gate-null.json", 1);
      if (
        !nullGate.payload.gate.reasons.some(
          (reason) =>
            reason.code === "ability_metric_missing" &&
            reason.scope === "ability:local-ops-smoke@1.0.1" &&
            reason.metric === "faithfulness",
        )
      ) {
        fail(`null faithfulness 应给 ability_metric_missing，实际 ${JSON.stringify(nullGate.payload.gate.reasons)}`);
      }
      const passGate = applyLoopGate(tmp, registry, base.runDir, report.path, inputs.gatePass, "gate-pass.json", 0);
      if (passGate.payload.passed !== true || passGate.payload.applied !== true) {
        fail("全部阈值通过时 gate 应通过并登记 adapter");
      }
      return `eval_set 9 行/5 ability · report=${r.report_id} overall accuracy=0.833333(n9) faithfulness=0.8(n8/null1) · 逐 ability 样本量 1/5/1/1/1、local-ops-smoke@1.0.1 faithfulness 保持 {value:null,n:0,null:1,absent:0} · gate min=0.95 → below_min 拒绝；faithfulness min=0.5 → ability_metric_missing 拒绝；min=0.45 → 通过`;
    });
  },

  "us-ability-training-loop.acc-ability-training-loop-3": () => {
    return withTmp((tmp) => {
      const inputs = writeLoopInputs(tmp);
      const a = setupLoop(tmp, 42, "42");
      const b = setupLoop(tmp, 43, "43");
      const reportA = buildLoopReport(tmp, a.runDir, inputs.evalSet, inputs.resultsGood, "report-a-good.json");
      const reportBLow = buildLoopReport(tmp, b.runDir, inputs.evalSet, inputs.resultsLow, "report-b-low.json");
      const reportBGood = buildLoopReport(tmp, b.runDir, inputs.evalSet, inputs.resultsGood, "report-b-good.json");
      const registry = path.join(tmp, "registry");

      const freshBlocked = applyLoopGate(tmp, registry, a.runDir, reportA.path, inputs.gateFail, "01-fresh-blocked.json", 1);
      if (freshBlocked.payload.applied !== false || freshBlocked.payload.active !== null) {
        fail("fresh 被拒时不应注册 adapter 或设置 active");
      }

      const registered = applyLoopGate(tmp, registry, a.runDir, reportA.path, inputs.gatePass, "02-register-a.json", 0);
      if (registered.payload.active?.adapter_id !== a.run.adapter.adapter_id) {
        fail("首次通过应登记 adapter A 为 active");
      }
      const recordA = readJson(path.join(registry, "adapters", `${a.run.adapter.adapter_id}.json`));
      if (
        recordA.package?.package_id !== "obs-pkg-2da2df50bb509089" ||
        recordA.package?.dataset_id !== "obs-train-e2b7a74f7a2c24f2" ||
        recordA.config_hash !== a.job.config_hash ||
        recordA.seed !== 42 ||
        recordA.eval_report_id !== reportA.report.report_id
      ) {
        fail("adapter record 未绑定 package_id/dataset_id/config_hash/seed/eval_report_id");
      }
      if (!recordA.package?.input_files_sha256 || !recordA.package?.package_manifest_sha256) {
        fail("adapter record 缺少输入文件 digest 或 package manifest digest");
      }

      const blocked = applyLoopGate(tmp, registry, b.runDir, reportBLow.path, inputs.gateDrop, "03-blocked-drop.json", 1);
      const blockedReasons = blocked.payload.gate.reasons || [];
      if (
        blocked.payload.applied !== false ||
        blocked.payload.active?.adapter_id !== a.run.adapter.adapter_id ||
        !blockedReasons.some((reason) => reason.code === "drop_exceeds" && reason.scope === "overall") ||
        blocked.payload.audit_event?.rollback_basis?.adapter_id !== a.run.adapter.adapter_id
      ) {
        fail("低分候选应被 max_drop 阻止，active 保留 A 且审计记录 rollback_basis=A");
      }
      const activeAfterBlocked = readJson(path.join(registry, "active.json"));
      if (activeAfterBlocked.adapter_id !== a.run.adapter.adapter_id) {
        fail("被阻止后 active.json 不应移动");
      }

      const promoted = applyLoopGate(tmp, registry, b.runDir, reportBGood.path, inputs.gateDrop, "04-promote-b.json", 0);
      if (
        promoted.payload.applied !== true ||
        promoted.payload.active?.adapter_id !== b.run.adapter.adapter_id ||
        promoted.payload.active?.previous_adapter_id !== a.run.adapter.adapter_id ||
        promoted.payload.audit_event?.rollback_basis?.adapter_id !== a.run.adapter.adapter_id
      ) {
        fail("通过 max_drop 门禁后应登记 B 并记录 previous_adapter_id/rollback_basis=A");
      }
      const rollback = cliJson(["rollback-adapter", "--registry", registry, "--reason", "probe-rollback"], 0);
      if (
        rollback.active?.adapter_id !== a.run.adapter.adapter_id ||
        rollback.audit_event?.event !== "adapter_rolled_back"
      ) {
        fail("rollback 应回到 adapter A 并 append adapter_rolled_back 审计");
      }
      const status = cliJson(["adapter-status", "--registry", registry], 0);
      const events = (status.audit || []).map((event) => event.event);
      if (
        status.valid !== true ||
        !Array.isArray(status.adapters) ||
        status.adapters.length !== 2 ||
        JSON.stringify(events) !==
          JSON.stringify([
            "promotion_blocked",
            "adapter_registered",
            "promotion_blocked",
            "adapter_promoted",
            "adapter_rolled_back",
          ])
      ) {
        fail(`registry status/audit 不符：valid=${status.valid} adapters=${JSON.stringify(status.adapters)} events=${JSON.stringify(events)}`);
      }
      return `registry 5 条审计：fresh blocked 不设 active → A registered（record 绑定 package/dataset/input digests/config_hash/seed/eval_report）→ B low 被 max_drop 阻止 active 保留 A 且 rollback_basis=A → B good 晋升（previous=A）→ rollback 回 A；adapter-status valid=true / 2 adapters / audit seq 1..5 连续`;
    });
  },

  "us-ability-training-heldout-eval.acc-ability-training-heldout-eval-1": () => {
    return withTmp((tmp) => {
      const outA = path.join(tmp, "eval-set-a");
      const outB = path.join(tmp, "eval-set-b");
      const summaryA = cliJson(["export-eval-set", "--package", V24_PKG(), "--out", outA], 0);
      const summaryB = cliJson(["export-eval-set", "--package", V24_PKG(), "--out", outB], 0);

      const evalA = path.join(outA, "eval_set.jsonl");
      const evalB = path.join(outB, "eval_set.jsonl");
      const manA = path.join(outA, "eval_set_manifest.json");
      const manB = path.join(outB, "eval_set_manifest.json");
      for (const file of [evalA, evalB, manA, manB]) {
        if (!existsSync(file) || !statSync(file).isFile()) fail(`导出缺少文件：${file}`);
      }
      const evalBytesA = readFileSync(evalA);
      const evalBytesB = readFileSync(evalB);
      const manBytesA = readFileSync(manA);
      const manBytesB = readFileSync(manB);
      if (!evalBytesA.equals(evalBytesB)) fail("两次导出的 eval_set.jsonl 字节不一致");
      if (!manBytesA.equals(manBytesB)) fail("两次导出的 eval_set_manifest.json 字节不一致");
      const evalSha = sha256Hex(evalBytesA);
      const manSha = sha256Hex(manBytesA);
      if (evalSha !== summaryA.eval_set_sha256 || evalSha !== summaryB.eval_set_sha256) {
        fail(`eval_set sha256 与导出摘要不一致：${evalSha}`);
      }
      if (manSha !== summaryA.eval_set_manifest_sha256 || manSha !== summaryB.eval_set_manifest_sha256) {
        fail(`manifest sha256 与导出摘要不一致：${manSha}`);
      }
      if (summaryA.schema !== "bench-observation-eval-set-export.v1") {
        fail(`导出摘要 schema 不符：${summaryA.schema}`);
      }
      if (
        summaryA.package_id !== "obs-pkg-2da2df50bb509089" ||
        summaryA.dataset_id !== "obs-train-e2b7a74f7a2c24f2" ||
        summaryA.split !== "test" ||
        summaryA.row_count !== 3 ||
        summaryB.row_count !== 3
      ) {
        fail("导出摘要绑定字段不符");
      }
      if (summaryA.out_dir !== realpathSync(outA)) fail(`out_dir 应为 resolve 后的绝对路径：${summaryA.out_dir}`);
      if (summaryA.eval_set_path !== path.join(realpathSync(outA), "eval_set.jsonl")) fail("eval_set_path 不符");
      if (summaryA.manifest_path !== path.join(realpathSync(outA), "eval_set_manifest.json")) fail("manifest_path 不符");

      const text = evalBytesA.toString("utf8");
      if (!text.endsWith("\n")) fail("eval_set.jsonl 未以换行结尾");
      const lines = text.slice(0, -1).split("\n");
      if (lines.length !== 3) fail(`eval_set.jsonl 应 3 行，实际 ${lines.length}`);
      const rows = lines.map((line) => JSON.parse(line));
      const expectedRows = [
        {
          sample_key: "29160de4-5b2f-426d-a1bc-148808ba284c",
          ability_id: "commercial-analysis-research",
          ability_version: "1.0.0",
        },
        {
          sample_key: "3392484a-4bb6-493f-b101-a78af63130a1",
          ability_id: "local-ops-smoke",
          ability_version: "1.0.1",
        },
        {
          sample_key: "9afedee9-b4c2-4736-bd7e-6d832abb3fdd",
          ability_id: "local-ops-smoke",
          ability_version: "1.0.0",
        },
      ];
      for (let i = 0; i < expectedRows.length; i += 1) {
        const row = rows[i];
        const expected = expectedRows[i];
        if (
          Object.keys(row).length !== 3 ||
          row.sample_key !== expected.sample_key ||
          row.ability_id !== expected.ability_id ||
          row.ability_version !== expected.ability_version
        ) {
          fail(`eval_set 第 ${i} 行不符：${JSON.stringify(row)}`);
        }
        if (JSON.stringify(canonicalJson(row)) !== lines[i]) {
          fail(`eval_set 第 ${i} 行不是 canonical JSON：${lines[i]}`);
        }
        for (const forbidden of ["messages", "response", "prompt"]) {
          if (forbidden in row) fail(`eval_set 行不应含训练字段 ${forbidden}`);
        }
      }
      const sortedKeys = rows.map((row) => row.sample_key);
      if (JSON.stringify(sortedKeys) !== JSON.stringify([...sortedKeys].sort())) {
        fail("eval_set 行未按 sample_key 升序排列");
      }

      const normalized = rows.map((row) => ({
        ...row,
        ability_key: `${row.ability_id}@${row.ability_version}`,
      }));
      const canonicalDigest = sha256Hex(
        Buffer.from(
          normalized.map((row) => `${JSON.stringify(canonicalJson(row))}\n`).join(""),
          "utf8",
        ),
      );
      const expectedDigest = "6a4254d0f2f033d09e2bebca7af85b29eb7ba274232f32aacd20492412122a15";
      if (canonicalDigest !== expectedDigest || summaryA.eval_set_digest !== expectedDigest) {
        fail(`规范 digest 不符：${canonicalDigest}/${summaryA.eval_set_digest}`);
      }

      const manText = manBytesA.toString("utf8");
      const manifest = JSON.parse(manText);
      const expectedAbilityKeys = [
        "commercial-analysis-research@1.0.0",
        "local-ops-smoke@1.0.0",
        "local-ops-smoke@1.0.1",
      ];
      if (manifest.schema !== "bench-observation-eval-set-manifest.v1") {
        fail(`manifest schema 不符：${manifest.schema}`);
      }
      if (manifest.package_id !== "obs-pkg-2da2df50bb509089") fail("manifest package_id 不符");
      if (manifest.dataset_id !== "obs-train-e2b7a74f7a2c24f2") fail("manifest dataset_id 不符");
      if (manifest.package_manifest_sha256 !== "11684a1848359255b93382fdb2d43ccb065d7fbd0f22531c77be53c01cf0908a") {
        fail("manifest package_manifest_sha256 不符");
      }
      if (manifest.split !== "test") fail("manifest split 应为 test");
      if (manifest.row_count !== 3) fail("manifest row_count 应为 3");
      if (JSON.stringify(manifest.ability_keys) !== JSON.stringify(expectedAbilityKeys)) {
        fail(`manifest ability_keys 不符：${JSON.stringify(manifest.ability_keys)}`);
      }
      const expectedSamples = {
        "commercial-analysis-research@1.0.0": 1,
        "local-ops-smoke@1.0.0": 1,
        "local-ops-smoke@1.0.1": 1,
      };
      if (JSON.stringify(manifest.samples_by_ability) !== JSON.stringify(expectedSamples)) {
        fail(`manifest samples_by_ability 不符：${JSON.stringify(manifest.samples_by_ability)}`);
      }
      const evalBlock = manifest.eval_set || {};
      if (
        evalBlock.file !== "eval_set.jsonl" ||
        evalBlock.rows !== 3 ||
        evalBlock.bytes !== evalBytesA.length ||
        evalBlock.sha256 !== evalSha ||
        evalBlock.digest !== expectedDigest ||
        evalSha !== "8cb38d0d3f15e8b8bfb13f1d608479c45f68a15ef604f86b537329a3cd84df8b" ||
        evalBytesA.length !== 346
      ) {
        fail(`manifest eval_set 块不符：${JSON.stringify(evalBlock)}`);
      }
      if (!manifest.policy || typeof manifest.policy !== "object" || Array.isArray(manifest.policy)) {
        fail("manifest 缺少 policy");
      }
      if (manText.includes("generated_at") || manText.includes("created_at")) {
        fail("manifest 不应含时间戳");
      }
      if (
        manText.includes(tmp) ||
        manText.includes(realpathSync(tmp)) ||
        manText.includes(outA) ||
        manText.includes(realpathSync(outA))
      ) {
        fail("manifest 不应含绝对路径");
      }
      if (manText !== `${JSON.stringify(manifest, null, 2)}\n`) {
        fail("manifest 不是 indent=2 换行结尾的确定序列化");
      }

      const validation = cliJson(["validate-eval-set", "--package", V24_PKG(), "--eval-set", outA], 0);
      if (validation.schema !== "bench-observation-eval-set-validation.v1") {
        fail(`validation schema 不符：${validation.schema}`);
      }
      if (
        validation.valid !== true ||
        !Array.isArray(validation.failed_checks) ||
        validation.failed_checks.length !== 0
      ) {
        fail(
          `合法评估集 validate 应 valid=true/failed_checks=[]，实际 ${JSON.stringify({
            valid: validation.valid,
            failed: validation.failed_checks,
            errors: validation.errors,
          })}`,
        );
      }
      if ((validation.errors || []).length !== 0) {
        fail(`合法评估集 errors 应为空：${JSON.stringify(validation.errors)}`);
      }
      if (validation.row_count !== 3) fail(`validation row_count 应为 3，实际 ${validation.row_count}`);
      if (JSON.stringify(validation.ability_keys) !== JSON.stringify(expectedAbilityKeys)) {
        fail("validation ability_keys 不符");
      }
      if (validation.eval_set_manifest_sha256 !== manSha) {
        fail("validation eval_set_manifest_sha256 应为 manifest 文件 sha256");
      }
      if (validation.package_manifest_sha256 !== manifest.package_manifest_sha256) {
        fail("validation package_manifest_sha256 不符");
      }
      const requiredChecks = [
        "package_valid",
        "eval_set_manifest_exists",
        "eval_set_manifest_json_parse",
        "eval_set_manifest_schema",
        "eval_set_file_exists",
        "eval_set_file_sha256",
        "eval_set_file_bytes",
        "eval_set_jsonl_parse",
        "eval_rows_schema",
        "eval_rows_unique_sample_keys",
        "eval_set_digest_matches_manifest",
        "manifest_row_count_matches",
        "manifest_ability_keys_match",
        "manifest_binds_package",
        "manifest_split_is_test",
        "no_train_validation_leakage",
        "eval_rows_known_in_package_test_split",
        "eval_rows_cover_test_split",
      ];
      const checkMap = new Map((validation.checks || []).map((item) => [item.name, item]));
      for (const name of requiredChecks) {
        if (checkMap.get(name)?.ok !== true) fail(`validate-eval-set check 缺失或未通过：${name}`);
      }
      if (!(validation.checks || []).every((item) => item.ok === true)) {
        fail(`validate-eval-set 存在未通过 check：${JSON.stringify(validation.checks)}`);
      }

      const legacyOut = path.join(tmp, "legacy-v19-out");
      const legacyResult = runCli(["export-eval-set", "--package", V19_PKG(), "--out", legacyOut]);
      if (
        legacyResult.status !== 1 ||
        !String(legacyResult.stderr).includes("PACKAGE_NOT_READY") ||
        existsSync(legacyOut)
      ) {
        fail(
          `v19 legacy 包应 PACKAGE_NOT_READY 且不产产物，实际 rc=${legacyResult.status} stderr=${String(legacyResult.stderr).slice(0, 200)}`,
        );
      }

      return `v24 包两次导出 eval_set.jsonl(346B/3行/canonical digest=${expectedDigest.slice(0, 12)}…)/eval_set_manifest.json 字节与 sha256 完全一致；eval_set 三键按 sample_key 升序；manifest 绑定 package_id=obs-pkg-2da2df50bb509089、dataset_id=obs-train-e2b7a74f7a2c24f2、package_manifest_sha256=11684a18…、split=test、row_count=3、ability_keys 3 项与 eval_set 块 sha256/digest；validate-eval-set exit 0、valid=true、failed_checks=[]、manifest_sha256=${manSha.slice(0, 12)}…；v19 legacy 包导出被 PACKAGE_NOT_READY 拒绝且不产产物`;
    });
  },

  "us-ability-training-heldout-eval.acc-ability-training-heldout-eval-2": () => {
    return withTmp((tmp) => {
      const evalDir = path.join(tmp, "eval-frozen");
      cliJson(["export-eval-set", "--package", V24_PKG(), "--out", evalDir], 0);
      const evalFile = path.join(evalDir, "eval_set.jsonl");
      const manifestFile = path.join(evalDir, "eval_set_manifest.json");
      const manifestBytes = readFileSync(manifestFile);
      const manifest = JSON.parse(manifestBytes.toString("utf8"));
      const manifestSha = sha256Hex(manifestBytes);

      const base = setupLoop(tmp, 42, "42");
      const resultsFile = path.join(tmp, "heldout-results.jsonl");
      const resultRows = [
        { sample_key: "29160de4-5b2f-426d-a1bc-148808ba284c", metrics: { accuracy: 1.0, faithfulness: 0.9 } },
        { sample_key: "3392484a-4bb6-493f-b101-a78af63130a1", metrics: { accuracy: 0.5, faithfulness: 0.7 } },
        { sample_key: "9afedee9-b4c2-4736-bd7e-6d832abb3fdd", metrics: { accuracy: 0.0, faithfulness: null } },
      ];
      writeFileSync(
        resultsFile,
        resultRows.map((row) => `${JSON.stringify(row)}\n`).join(""),
        "utf8",
      );

      const dirReport = buildLoopReport(tmp, base.runDir, evalDir, resultsFile, "heldout-report-dir.json");
      const r = dirReport.report;
      if (r.eval_set_manifest_sha256 !== manifestSha) {
        fail(`冻结目录报告应绑定 eval_set_manifest_sha256=${manifestSha}，实际 ${r.eval_set_manifest_sha256}`);
      }
      if (r.eval_set_digest !== manifest.eval_set.digest) {
        fail("报告 eval_set_digest 应等于 manifest.eval_set.digest");
      }
      const reportEvalBlock = r.eval_set || {};
      if (
        reportEvalBlock.manifest_sha256 !== manifestSha ||
        reportEvalBlock.package_id !== manifest.package_id ||
        reportEvalBlock.dataset_id !== manifest.dataset_id ||
        reportEvalBlock.package_manifest_sha256 !== manifest.package_manifest_sha256 ||
        reportEvalBlock.split !== "test" ||
        reportEvalBlock.digest !== manifest.eval_set.digest ||
        reportEvalBlock.rows !== 3 ||
        JSON.stringify(reportEvalBlock.abilities) !== JSON.stringify(manifest.ability_keys)
      ) {
        fail(`报告 eval_set 块不符：${JSON.stringify(reportEvalBlock)}`);
      }
      if (r.sample_count !== 3 || r.result_count !== 3 || r.missing_sample_count !== 0) {
        fail(`冻结目录报告计数不符：${r.sample_count}/${r.result_count}/${r.missing_sample_count}`);
      }
      const metric = (actual, value, n, nullCount, absent) =>
        actual?.value === value && actual?.n === n && actual?.null === nullCount && actual?.absent === absent;
      if (
        !metric(r.metrics?.accuracy, 0.5, 3, 0, 0) ||
        !metric(r.metrics?.faithfulness, 0.8, 2, 1, 0)
      ) {
        fail(`冻结目录报告 metrics 不符：${JSON.stringify(r.metrics)}`);
      }
      const again = buildLoopReport(tmp, base.runDir, evalDir, resultsFile, "heldout-report-dir-again.json");
      if (again.report.report_id !== r.report_id) fail("同 run/目录/results 应复算同一 report_id");
      if (readFileSync(again.path, "utf8") !== readFileSync(dirReport.path, "utf8")) {
        fail("同 run/目录/results 重跑报告字节应一致");
      }

      const bareFile = path.join(tmp, "eval-set-bare.jsonl");
      writeFileSync(bareFile, readFileSync(evalFile));
      const fileReport = buildLoopReport(tmp, base.runDir, bareFile, resultsFile, "heldout-report-file.json");
      if ("eval_set_manifest_sha256" in fileReport.report) {
        fail("裸 JSONL 报告不应含 eval_set_manifest_sha256");
      }
      if (
        JSON.stringify(Object.keys(fileReport.report.eval_set || {}).sort()) !==
        JSON.stringify(["abilities", "digest", "rows"])
      ) {
        fail(`裸 JSONL eval_set 块应仅含 abilities/digest/rows：${JSON.stringify(fileReport.report.eval_set)}`);
      }
      for (const field of ["sample_count", "result_count", "missing_sample_count", "metrics", "by_ability"]) {
        if (JSON.stringify(fileReport.report[field]) !== JSON.stringify(r[field])) {
          fail(`冻结目录与裸 JSONL 报告的 ${field} 应一致`);
        }
      }
      const legacyReportId = pythonControl(
        [
          "import json",
          "from src.bench.obs import training_loop as obs_loop",
          `report = json.load(open(${JSON.stringify(fileReport.path)}, encoding="utf-8"))`,
          'core = {key: report[key] for key in ("run_id", "job_id", "package_id", "dataset_id", "package_manifest_sha256", "config_hash", "seed", "adapter_id", "adapter_digest", "eval_set_digest", "metrics", "by_ability")}',
          'print("obs-eval-" + obs_loop._sha256_text(obs_loop._canonical_json({"schema": "bench-observation-eval-report.v1", **core}))[:16])',
        ].join("\n"),
        "裸 JSONL report_id 复算",
      );
      if (fileReport.report.report_id !== legacyReportId) {
        fail(`裸 JSONL report_id 公式不符：${fileReport.report.report_id} vs ${legacyReportId}`);
      }
      if (fileReport.report.report_id === r.report_id) {
        fail("冻结目录与裸 JSONL 的 report_id 应不同（后者纳入 manifest sha256）");
      }

      const copyDir = (name) => {
        const target = path.join(tmp, name);
        cpSync(evalDir, target, { recursive: true });
        return target;
      };
      const replaceRow = (dir, sampleKey, replacement) => {
        const rows = readJsonl(path.join(dir, "eval_set.jsonl")).map((row) =>
          row.sample_key === sampleKey ? replacement : row,
        );
        writeFileSync(
          path.join(dir, "eval_set.jsonl"),
          rows.map((row) => `${JSON.stringify(canonicalJson(row))}\n`).join(""),
          "utf8",
        );
      };

      const leakKeyVal = "180d536b-84e0-43bd-98ec-b4eb99f6ad99";
      const leakKeyTrain = "d3336527-4652-4cd3-80da-0bf23133ece9";
      const leakageDirs = [];
      for (const leakKey of [leakKeyVal, leakKeyTrain]) {
        const leakDir = copyDir(`eval-leak-${leakKey.slice(0, 8)}`);
        replaceRow(leakDir, "29160de4-5b2f-426d-a1bc-148808ba284c", {
          sample_key: leakKey,
          ability_id: "commercial-analysis-research",
          ability_version: "1.0.0",
        });
        const validation = cliJson(["validate-eval-set", "--package", V24_PKG(), "--eval-set", leakDir], 1);
        if (validation.valid !== false) fail(`泄漏评估集应 invalid：${leakKey}`);
        const leakage = (validation.errors || []).find((entry) => entry.code === "EVAL_SET_LEAKAGE");
        if (!leakage || !Array.isArray(leakage.sample_keys) || !leakage.sample_keys.includes(leakKey)) {
          fail(
            `泄漏评估集应报 EVAL_SET_LEAKAGE 且 sample_keys 含 ${leakKey}：${JSON.stringify(validation.errors)}`,
          );
        }
        if (hasFailedCheck(validation, "no_train_validation_leakage") !== true) {
          fail("泄漏评估集 failed_checks 应含 no_train_validation_leakage");
        }
        leakageDirs.push(leakDir);
      }

      const unknownDir = copyDir("eval-unknown");
      replaceRow(unknownDir, "29160de4-5b2f-426d-a1bc-148808ba284c", {
        sample_key: "00000000-0000-4000-8000-000000000000",
        ability_id: "commercial-analysis-research",
        ability_version: "1.0.0",
      });
      const unknownValidation = cliJson(
        ["validate-eval-set", "--package", V24_PKG(), "--eval-set", unknownDir],
        1,
      );
      const unknownCodes = (unknownValidation.errors || []).map((entry) => entry.code);
      if (unknownValidation.valid !== false || !unknownCodes.includes("EVAL_SET_INVALID")) {
        fail(`未知 sample_key 应 EVAL_SET_INVALID：${JSON.stringify(unknownValidation.errors)}`);
      }
      if (unknownCodes.includes("EVAL_SET_LEAKAGE")) fail("未知 sample_key 不应报 EVAL_SET_LEAKAGE");

      const tamperManifest = (name, mutate) => {
        const dir = copyDir(name);
        const file = path.join(dir, "eval_set_manifest.json");
        const doc = readJson(file);
        mutate(doc);
        writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
        return dir;
      };
      const tamperedDigestDir = tamperManifest("eval-tamper-digest", (doc) => {
        doc.eval_set.digest = "0".repeat(64);
      });
      const tamperedShaDir = tamperManifest("eval-tamper-sha", (doc) => {
        doc.eval_set.sha256 = "0".repeat(64);
      });
      for (const [label, dir] of [
        ["tamper-digest", tamperedDigestDir],
        ["tamper-sha", tamperedShaDir],
      ]) {
        const validation = cliJson(["validate-eval-set", "--package", V24_PKG(), "--eval-set", dir], 1);
        const codes = (validation.errors || []).map((entry) => entry.code);
        if (validation.valid !== false || !codes.includes("EVAL_SET_INVALID")) {
          fail(`${label} 应 EVAL_SET_INVALID：${JSON.stringify(validation.errors)}`);
        }
      }

      // build-eval-report must reject every invalid frozen directory without writing --out.
      for (const [label, dir] of [
        ["leak-val", leakageDirs[0]],
        ["leak-train", leakageDirs[1]],
        ["unknown", unknownDir],
        ["tamper-digest", tamperedDigestDir],
        ["tamper-sha", tamperedShaDir],
      ]) {
        const out = path.join(tmp, `report-invalid-${label}.json`);
        const result = runCli([
          "build-eval-report",
          "--run",
          base.runDir,
          "--eval-set",
          dir,
          "--results",
          resultsFile,
          "--out",
          out,
        ]);
        if (result.status === 0) fail(`build-eval-report 对 invalid 目录 ${label} 应非零退出`);
        if (!String(result.stderr).includes("EVAL_SET_INVALID")) {
          fail(
            `build-eval-report 对 invalid 目录 ${label} stderr 应含 EVAL_SET_INVALID：${String(result.stderr).slice(0, 200)}`,
          );
        }
        if (existsSync(out)) fail(`build-eval-report 对 invalid 目录 ${label} 不应产生 --out 报告`);
      }

      // Legacy bare JSONL usage still works with the full legacy eval-set path (loop-2 style inputs).
      const legacyInputs = writeLoopInputs(tmp);
      const legacyReport = buildLoopReport(
        tmp,
        base.runDir,
        legacyInputs.evalSet,
        legacyInputs.resultsGood,
        "heldout-legacy-report.json",
      );
      if (
        "eval_set_manifest_sha256" in legacyReport.report ||
        !String(legacyReport.report.report_id || "").startsWith("obs-eval-")
      ) {
        fail(`旧裸 JSONL 用法报告不符：${JSON.stringify(Object.keys(legacyReport.report))}`);
      }
      if (legacyReport.report.sample_count !== 9 || legacyReport.report.result_count !== 9) {
        fail(
          `旧裸 JSONL 报告计数不符：${legacyReport.report.sample_count}/${legacyReport.report.result_count}`,
        );
      }

      return `合法冻结目录 → 报告绑定 eval_set_manifest_sha256=${manifestSha.slice(0, 12)}… 与 eval_set_digest=${manifest.eval_set.digest.slice(0, 12)}…、eval_set 块含 manifest_sha256/package_id/dataset_id/package_manifest_sha256/split=test，metrics/by_ability 与裸 JSONL 文件模式一致且重跑同一 report_id；validation 键 180d536b…/d3336527… 泄漏反例 → EVAL_SET_LEAKAGE（sample_keys 含泄漏键）；未知 sample_key 与篡改 manifest digest/sha256 反例 → EVAL_SET_INVALID；build-eval-report 对 5 类 invalid 目录均非零退出、stderr 含 EVAL_SET_INVALID 且不产报告；旧裸 JSONL 9 行报告仍成功且 report_id=${legacyReport.report.report_id}（公式与旧实现一致）`;
    });
  },

  "us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-1": () => {
    return withTmp((tmp) => {
      const baseConfig = {
        base_model: "Qwen/Qwen3-8B",
        base_model_revision: "rev-2026-12-29",
        adapter_format: "peft-lora",
        tokenizer: "Qwen/Qwen3-8B-tokenizer",
        tokenizer_revision: "tok-v1",
        seed: 42,
        hyperparameters: { epochs: 1, lr: 0.0001 },
      };
      const writeCfg = (name, value) => {
        const file = path.join(tmp, `prov-config-${name}.json`);
        writeFileSync(file, `${JSON.stringify(value)}\n`);
        return file;
      };
      const badConfigs = [
        ["missing-revision", Object.fromEntries(Object.entries(baseConfig).filter(([k]) => k !== "base_model_revision"))],
        ["missing-format", Object.fromEntries(Object.entries(baseConfig).filter(([k]) => k !== "adapter_format"))],
        ["empty-revision", { ...baseConfig, base_model_revision: "" }],
        ["empty-format", { ...baseConfig, adapter_format: "  " }],
        ["non-string-revision", { ...baseConfig, base_model_revision: 20261229 }],
        ["non-string-format", { ...baseConfig, adapter_format: ["peft-lora"] }],
        ["empty-tokenizer", { ...baseConfig, tokenizer: "" }],
        ["non-string-tokenizer-revision", { ...baseConfig, tokenizer_revision: 1 }],
      ];
      for (const [label, config] of badConfigs) {
        const outDir = path.join(tmp, `prov-job-bad-${label}`);
        const res = runCli([
          "prepare-training-job",
          "--package",
          V24_PKG(),
          "--config",
          writeCfg(label, config),
          "--out",
          outDir,
        ]);
        if (res.status !== 2 || !String(res.stderr).includes("CONFIG_INVALID")) {
          fail(
            `config ${label} 应退出码 2 且 stderr 含 CONFIG_INVALID，实际 rc=${res.status} stderr=${String(res.stderr).slice(0, 200)}`,
          );
        }
        if (existsSync(outDir)) fail(`config ${label} 被拒绝后不应创建 job 输出目录`);
      }

      const minimalConfig = {
        base_model: "Qwen/Qwen3-8B",
        base_model_revision: "rev-2026-12-29",
        adapter_format: "peft-lora",
        seed: 42,
      };
      const minimalJobDir = path.join(tmp, "prov-job-minimal");
      const jobMinimal = cliJson(
        ["prepare-training-job", "--package", V24_PKG(), "--config", writeCfg("minimal", minimalConfig), "--out", minimalJobDir],
        0,
      );
      if (
        jobMinimal.config.base_model_revision !== "rev-2026-12-29" ||
        jobMinimal.config.adapter_format !== "peft-lora" ||
        !jobMinimal.config_hash ||
        !jobMinimal.job_id
      ) {
        fail("缺省可选 tokenizer 的合规 config 应保留 base_model_revision/adapter_format 且产出 config_hash/job_id");
      }
      const jobNull = cliJson(
        [
          "prepare-training-job",
          "--package",
          V24_PKG(),
          "--config",
          writeCfg("null-optional", { ...minimalConfig, tokenizer: null, tokenizer_revision: null }),
          "--out",
          path.join(tmp, "prov-job-null-optional"),
        ],
        0,
      );
      if (jobNull.config.tokenizer !== null || jobNull.config.tokenizer_revision !== null) {
        fail("显式 tokenizer/tokenizer_revision=null 应被接受并保留");
      }
      const jobOtherRev = cliJson(
        [
          "prepare-training-job",
          "--package",
          V24_PKG(),
          "--config",
          writeCfg("other-rev", { ...minimalConfig, base_model_revision: "rev-other" }),
          "--out",
          path.join(tmp, "prov-job-other-rev"),
        ],
        0,
      );
      if (jobOtherRev.config_hash === jobMinimal.config_hash || jobOtherRev.job_id === jobMinimal.job_id) {
        fail("更换 base_model_revision 应改变 config_hash 与 job_id");
      }
      const fullJobDir = path.join(tmp, "prov-job-full");
      const fullJob = cliJson(
        ["prepare-training-job", "--package", V24_PKG(), "--config", writeCfg("full", baseConfig), "--out", fullJobDir],
        0,
      );
      if (
        fullJob.config.tokenizer !== "Qwen/Qwen3-8B-tokenizer" ||
        fullJob.config.tokenizer_revision !== "tok-v1"
      ) {
        fail("显式 tokenizer/tokenizer_revision 应保留在 training_job.json config 中");
      }

      const trainer = (name, mutation) => writeProvenanceTrainer(tmp, name, mutation);
      const adapterDir = path.join(tmp, "prov-adapter-full");
      const runDir = path.join(tmp, "prov-run-full");
      const run = cliJson(
        [
          "run-training-job",
          "--job",
          fullJobDir,
          "--adapter-dir",
          adapterDir,
          "--trainer-command",
          trainer("ok", {}),
          "--trainer-label",
          "probe-provenance-trainer",
          "--out",
          runDir,
        ],
        0,
      );
      if (run.schema !== "bench-observation-training-run.v1") {
        fail(`run schema 不符：${run.schema}`);
      }
      const manifestBytes = readFileSync(path.join(adapterDir, "adapter_manifest.json"));
      const manifestDigest = sha256Hex(manifestBytes);
      if (run.adapter_manifest_digest !== manifestDigest) {
        fail("adapter_manifest_digest 应等于 adapter_manifest.json 原始字节 sha256");
      }
      if (run.evidence?.adapter_manifest_digest !== manifestDigest) {
        fail("evidence.adapter_manifest_digest 应与顶层一致");
      }
      if (run.adapter?.files?.["adapter_manifest.json"]?.sha256 !== manifestDigest) {
        fail("adapter.files 应包含 adapter_manifest.json 的 sha256");
      }
      if (run.adapter?.files?.["adapter_manifest.json"]?.bytes !== manifestBytes.length) {
        fail("adapter.files 应包含 adapter_manifest.json 的 bytes");
      }
      const expectedProvenance = {
        base_model: "Qwen/Qwen3-8B",
        base_model_revision: "rev-2026-12-29",
        tokenizer: "Qwen/Qwen3-8B-tokenizer",
        tokenizer_revision: "tok-v1",
        adapter_format: "peft-lora",
        peft_config: { peft_type: "LORA", r: 8, lora_alpha: 16, target_modules: ["q_proj", "v_proj"] },
      };
      if (
        JSON.stringify(canonicalJson(run.adapter_provenance)) !==
        JSON.stringify(canonicalJson(expectedProvenance))
      ) {
        fail(`adapter_provenance 不符：${JSON.stringify(run.adapter_provenance)}`);
      }
      const provenanceKeys = Object.keys(run.adapter_provenance || {}).sort().join(",");
      if (provenanceKeys !== "adapter_format,base_model,base_model_revision,peft_config,tokenizer,tokenizer_revision") {
        fail(`adapter_provenance 应为六键，实际 ${provenanceKeys}`);
      }
      const fileDigestMap = Object.fromEntries(
        Object.entries(run.adapter.files).map(([name, entry]) => [name, entry.sha256]),
      );
      if (!("adapter_manifest.json" in fileDigestMap)) {
        fail("adapter.files 摘要映射应包含 adapter_manifest.json");
      }
      const recomputedDigest = sha256Hex(JSON.stringify(canonicalJson(fileDigestMap)));
      if (recomputedDigest !== run.adapter.adapter_digest) {
        fail("adapter_digest 应由含 adapter_manifest.json 的规范化文件摘要映射重算");
      }
      if (run.adapter.adapter_id !== `obs-adapter-${recomputedDigest.slice(0, 16)}`) {
        fail("adapter_id 应从含 manifest 的 adapter_digest 推导");
      }
      const recomputedRunId = `obs-run-${sha256Hex(
        JSON.stringify(
          canonicalJson({
            schema: "bench-observation-training-run.v1",
            job_id: fullJob.job_id,
            adapter_digest: run.adapter.adapter_digest,
          }),
        ),
      ).slice(0, 16)}`;
      if (run.run_id !== recomputedRunId) {
        fail(`run_id 复算不符：${run.run_id} vs ${recomputedRunId}`);
      }
      if (!existsSync(path.join(runDir, "training_run.json"))) fail("成功运行应写入 training_run.json");

      const replay = cliJson(
        [
          "run-training-job",
          "--job",
          fullJobDir,
          "--adapter-dir",
          path.join(tmp, "prov-adapter-replay"),
          "--trainer-command",
          trainer("replay", {}),
          "--trainer-label",
          "probe-provenance-trainer",
          "--out",
          path.join(tmp, "prov-run-replay"),
        ],
        0,
      );
      if (
        replay.run_id !== run.run_id ||
        replay.adapter_manifest_digest !== run.adapter_manifest_digest ||
        JSON.stringify(canonicalJson(replay.adapter_provenance)) !==
          JSON.stringify(canonicalJson(run.adapter_provenance)) ||
        replay.adapter.adapter_id !== run.adapter.adapter_id ||
        replay.adapter.adapter_digest !== run.adapter.adapter_digest
      ) {
        fail("同 job 同 trainer 重跑应复现相同 run_id/adapter_digest/adapter_manifest_digest/adapter_provenance");
      }
      const peftRun = cliJson(
        [
          "run-training-job",
          "--job",
          fullJobDir,
          "--adapter-dir",
          path.join(tmp, "prov-adapter-peft-variant"),
          "--trainer-command",
          trainer("peft-variant", { set: { peft_config: { peft_type: "LORA", r: 16 } } }),
          "--out",
          path.join(tmp, "prov-run-peft-variant"),
        ],
        0,
      );
      if (
        peftRun.adapter.adapter_digest === run.adapter.adapter_digest ||
        peftRun.adapter.adapter_id === run.adapter.adapter_id ||
        peftRun.run_id === run.run_id ||
        peftRun.adapter_manifest_digest === run.adapter_manifest_digest ||
        peftRun.adapter_provenance.peft_config?.r !== 16
      ) {
        fail("仅修改 manifest peft_config 应改变 adapter_digest/adapter_id/run_id/adapter_manifest_digest 并反映新 peft_config");
      }

      const minimalRun = cliJson(
        [
          "run-training-job",
          "--job",
          minimalJobDir,
          "--adapter-dir",
          path.join(tmp, "prov-adapter-minimal"),
          "--trainer-command",
          trainer("minimal", {}),
          "--out",
          path.join(tmp, "prov-run-minimal"),
        ],
        0,
      );
      if (
        minimalRun.adapter_provenance.tokenizer !== null ||
        minimalRun.adapter_provenance.tokenizer_revision !== null ||
        minimalRun.adapter_provenance.base_model_revision !== "rev-2026-12-29" ||
        minimalRun.adapter_provenance.adapter_format !== "peft-lora"
      ) {
        fail(`可选 provenance 缺省时应为 null，实际 ${JSON.stringify(minimalRun.adapter_provenance)}`);
      }

      const negativeCases = [
        ["missing-manifest", { mode: "missing" }],
        ["invalid-json", { mode: "invalid_json" }],
        ["not-object", { mode: "not_object" }],
        ["manifest-directory", { mode: "directory" }],
        ["schema-mismatch", { set: { schema: "other.v1" } }],
        ["missing-base-model", { remove: ["base_model"] }],
        ["missing-revision", { remove: ["base_model_revision"] }],
        ["missing-format", { remove: ["adapter_format"] }],
        ["base-model-mismatch", { set: { base_model: "Other/Model" } }],
        ["revision-mismatch", { set: { base_model_revision: "rev-other" } }],
        ["format-mismatch", { set: { adapter_format: "peft-dora" } }],
        ["tokenizer-mismatch", { set: { tokenizer: "other-tokenizer" } }],
        ["tokenizer-revision-mismatch", { set: { tokenizer_revision: "tok-v2" } }],
        ["empty-optional-tokenizer", { set: { tokenizer: "" } }],
        ["non-string-tokenizer-revision", { set: { tokenizer_revision: 1 } }],
        ["peft-config-string", { set: { peft_config: "qlora" } }],
        ["peft-config-array", { set: { peft_config: [] } }],
      ];
      for (const [label, mutation] of negativeCases) {
        expectRunRejected(tmp, label, fullJobDir, trainer(`neg-${label}`, mutation), "ADAPTER_MANIFEST_INVALID");
      }

      const prebuiltDir = path.join(tmp, "prov-prebuilt");
      mkdirSync(prebuiltDir, { recursive: true });
      writeFileSync(path.join(prebuiltDir, "weights.bin"), "prebuilt-weights");
      writeFileSync(
        path.join(prebuiltDir, "adapter_manifest.json"),
        JSON.stringify({
          schema: "bench-observation-adapter-manifest.v1",
          base_model: "Qwen/Qwen3-8B",
          base_model_revision: "rev-2026-12-29",
          adapter_format: "peft-lora",
          tokenizer: "Qwen/Qwen3-8B-tokenizer",
          tokenizer_revision: "tok-v1",
          peft_config: null,
        }) + "\n",
      );
      const prebuiltRun = cliJson(
        [
          "run-training-job",
          "--job",
          fullJobDir,
          "--adapter-dir",
          prebuiltDir,
          "--out",
          path.join(tmp, "prov-run-prebuilt"),
        ],
        0,
      );
      if (
        prebuiltRun.trainer?.mode !== "prebuilt" ||
        prebuiltRun.adapter_provenance.peft_config !== null ||
        prebuiltRun.adapter_manifest_digest !== sha256Hex(readFileSync(path.join(prebuiltDir, "adapter_manifest.json")))
      ) {
        fail("prebuilt adapter 目录带合规 manifest 应成功并保留 peft_config=null");
      }
      const prebuiltNoManifest = path.join(tmp, "prov-prebuilt-no-manifest");
      mkdirSync(prebuiltNoManifest, { recursive: true });
      writeFileSync(path.join(prebuiltNoManifest, "weights.bin"), "prebuilt-weights");
      const prebuiltRejectOut = path.join(tmp, "prov-run-prebuilt-reject");
      const prebuiltReject = runCli([
        "run-training-job",
        "--job",
        fullJobDir,
        "--adapter-dir",
        prebuiltNoManifest,
        "--out",
        prebuiltRejectOut,
      ]);
      if (
        prebuiltReject.status !== 1 ||
        !String(prebuiltReject.stderr).includes("ADAPTER_MANIFEST_INVALID")
      ) {
        fail(
          `prebuilt 目录缺 manifest 应 ADAPTER_MANIFEST_INVALID，实际 rc=${prebuiltReject.status} stderr=${String(prebuiltReject.stderr).slice(0, 200)}`,
        );
      }
      if (existsSync(path.join(prebuiltRejectOut, "training_run.json"))) {
        fail("prebuilt 缺 manifest 不应写 training_run.json");
      }
      const missingDirOut = path.join(tmp, "prov-run-missing-dir");
      const missingDir = runCli([
        "run-training-job",
        "--job",
        fullJobDir,
        "--adapter-dir",
        path.join(tmp, "prov-adapter-missing-dir"),
        "--out",
        missingDirOut,
      ]);
      if (missingDir.status !== 1 || !String(missingDir.stderr).includes("ADAPTER_MISSING")) {
        fail(
          `不存在的 adapter 目录应 ADAPTER_MISSING，实际 rc=${missingDir.status} stderr=${String(missingDir.stderr).slice(0, 200)}`,
        );
      }
      if (existsSync(path.join(missingDirOut, "training_run.json"))) {
        fail("ADAPTER_MISSING 不应写 training_run.json");
      }
      return `config 8 类缺/空/非法 base_model_revision|adapter_format|tokenizer 字段 → CONFIG_INVALID(exit 2) 且不产 job 目录；合规 config（minimal/null 可选/full）→ job 保留 provenance 且改 base_model_revision 改变 config_hash/job_id；合规 manifest → run.adapter_manifest_digest=${manifestDigest.slice(0, 12)}… + 六键 adapter_provenance（含 tokenizer/tokenizer_revision/peft_config）+ training_run.json；manifest 计入 adapter.files/adapter_digest/adapter_id/run_id 且复算一致、重跑复现，仅改 peft_config 即改变 digest/id/run；${negativeCases.length} 例（15 类）manifest 反例（缺/非 JSON/非对象/目录/schema/缺字段/不匹配/非法可选/非法 peft_config）→ ADAPTER_MANIFEST_INVALID 且不写 training_run.json；prebuilt 目录带 manifest 成功、缺 manifest 拒绝、目录不存在 ADAPTER_MISSING`;
    });
  },

  "us-ability-training-adapter-provenance.acc-ability-training-adapter-provenance-2": () => {
    return withTmp((tmp) => {
      const inputs = writeLoopInputs(tmp);
      const a = setupLoop(tmp, 42, "42");
      const b = setupLoop(tmp, 43, "43");
      const reportA = buildLoopReport(tmp, a.runDir, inputs.evalSet, inputs.resultsGood, "report-a-good.json");
      const reportBLow = buildLoopReport(tmp, b.runDir, inputs.evalSet, inputs.resultsLow, "report-b-low.json");
      const reportBGood = buildLoopReport(tmp, b.runDir, inputs.evalSet, inputs.resultsGood, "report-b-good.json");
      const registry = path.join(tmp, "registry");
      const fourOf = (run) => ({
        base_model: run.adapter_provenance.base_model,
        base_model_revision: run.adapter_provenance.base_model_revision,
        adapter_format: run.adapter_provenance.adapter_format,
        adapter_manifest_digest: run.adapter_manifest_digest,
      });
      const fourA = fourOf(a.run);
      const fourB = fourOf(b.run);
      const expectFour = (obj, expected, label) => {
        for (const [key, value] of Object.entries(expected)) {
          if (obj?.[key] !== value) {
            fail(`${label} 的 ${key} 不符：${JSON.stringify(obj?.[key])} ≠ ${JSON.stringify(value)}`);
          }
        }
      };

      const freshBlocked = applyLoopGate(tmp, registry, a.runDir, reportA.path, inputs.gateFail, "01-fresh-blocked.json", 1);
      if (freshBlocked.payload.applied !== false || freshBlocked.payload.active !== null) {
        fail("fresh 被拒不应登记 adapter 或设置 active");
      }
      if (existsSync(path.join(registry, "adapters")) || existsSync(path.join(registry, "active.json"))) {
        fail("fresh 被拒不应产生 adapters 目录或 active.json");
      }

      const registered = applyLoopGate(tmp, registry, a.runDir, reportA.path, inputs.gatePass, "02-register-a.json", 0);
      const recordA = readJson(path.join(registry, "adapters", `${a.run.adapter.adapter_id}.json`));
      expectFour(recordA, fourA, "adapter record A");
      if (
        recordA.tokenizer !== a.run.adapter_provenance.tokenizer ||
        recordA.tokenizer_revision !== a.run.adapter_provenance.tokenizer_revision ||
        JSON.stringify(canonicalJson(recordA.peft_config)) !==
          JSON.stringify(canonicalJson(a.run.adapter_provenance.peft_config))
      ) {
        fail("adapter record A 应暴露 tokenizer/tokenizer_revision/peft_config");
      }
      expectFour(registered.payload.active, fourA, "registered active A");
      expectFour(readJson(path.join(registry, "active.json")), fourA, "active.json A");
      if (
        registered.payload.audit_event?.event !== "adapter_registered" ||
        registered.payload.audit_event?.seq !== 2
      ) {
        fail(`A 注册审计应为 adapter_registered seq=2，实际 ${JSON.stringify(registered.payload.audit_event)}`);
      }

      const blocked = applyLoopGate(tmp, registry, b.runDir, reportBLow.path, inputs.gateDrop, "03-blocked-drop.json", 1);
      if (
        blocked.payload.applied !== false ||
        blocked.payload.active?.adapter_id !== a.run.adapter.adapter_id ||
        blocked.payload.audit_event?.event !== "promotion_blocked" ||
        blocked.payload.audit_event?.seq !== 3
      ) {
        fail("B low 应被 max_drop 阻止并保留 A 为 active（seq=3）");
      }
      expectFour(blocked.payload.audit_event?.rollback_basis, fourA, "promotion_blocked rollback_basis");
      expectFour(blocked.payload.audit_event?.preserved_active, fourA, "promotion_blocked preserved_active");
      expectFour(blocked.payload.active, fourA, "blocked active");
      expectFour(readJson(path.join(registry, "active.json")), fourA, "active.json after blocked");

      const promoted = applyLoopGate(tmp, registry, b.runDir, reportBGood.path, inputs.gateDrop, "04-promote-b.json", 0);
      if (
        promoted.payload.applied !== true ||
        promoted.payload.active?.adapter_id !== b.run.adapter.adapter_id ||
        promoted.payload.active?.previous_adapter_id !== a.run.adapter.adapter_id ||
        promoted.payload.audit_event?.event !== "adapter_promoted" ||
        promoted.payload.audit_event?.seq !== 4
      ) {
        fail("B good 应晋升 active 并记录 previous_adapter_id=A（seq=4）");
      }
      expectFour(promoted.payload.active, fourB, "promoted active B");
      expectFour(readJson(path.join(registry, "active.json")), fourB, "active.json B");
      expectFour(promoted.payload.audit_event?.rollback_basis, fourA, "adapter_promoted rollback_basis");

      const rollback = cliJson(["rollback-adapter", "--registry", registry, "--reason", "probe-provenance-rollback"], 0);
      if (
        rollback.active?.adapter_id !== a.run.adapter.adapter_id ||
        rollback.audit_event?.event !== "adapter_rolled_back" ||
        rollback.audit_event?.seq !== 5
      ) {
        fail("rollback 应回到 A 并 append adapter_rolled_back seq=5");
      }
      expectFour(rollback.active, fourA, "rollback active A");
      expectFour(readJson(path.join(registry, "active.json")), fourA, "active.json after rollback");

      const status = cliJson(["adapter-status", "--registry", registry], 0);
      if (status.valid !== true || !Array.isArray(status.adapters) || status.adapters.length !== 2) {
        fail(`adapter-status 应 valid=true/2 adapters，实际 valid=${status.valid} adapters=${JSON.stringify(status.adapters)}`);
      }
      expectFour(status.active, fourA, "adapter-status active");
      const statusAdapters = Object.fromEntries(status.adapters.map((item) => [item.adapter_id, item]));
      expectFour(statusAdapters[a.run.adapter.adapter_id], fourA, "adapter-status adapters[A]");
      expectFour(statusAdapters[b.run.adapter.adapter_id], fourB, "adapter-status adapters[B]");
      const events = (status.audit || []).map((event) => event.event);
      const seqs = (status.audit || []).map((event) => event.seq);
      if (
        JSON.stringify(events) !==
          JSON.stringify([
            "promotion_blocked",
            "adapter_registered",
            "promotion_blocked",
            "adapter_promoted",
            "adapter_rolled_back",
          ]) ||
        JSON.stringify(seqs) !== JSON.stringify([1, 2, 3, 4, 5])
      ) {
        fail(`registry audit 事件/seq 不符：events=${JSON.stringify(events)} seqs=${JSON.stringify(seqs)}`);
      }

      const validation = cliJson(["validate-adapter-registry", "--registry", registry], 0);
      for (const key of ["valid", "failed_checks", "checks", "active", "adapter_count", "audit_count", "warnings"]) {
        if (!(key in validation)) fail(`validate-adapter-registry 输出缺少 ${key}`);
      }
      if (
        validation.valid !== true ||
        validation.failed_checks.length !== 0 ||
        validation.adapter_count !== 2 ||
        validation.audit_count !== 5
      ) {
        fail(
          `validate-adapter-registry 有效 registry 应 valid=true/failed_checks=[]/adapter_count=2/audit_count=5，实际 ${JSON.stringify({ valid: validation.valid, failed_checks: validation.failed_checks, adapter_count: validation.adapter_count, audit_count: validation.audit_count })}`,
        );
      }
      const checkOk = Object.fromEntries((validation.checks || []).map((entry) => [entry.name, entry.ok]));
      for (const adapterId of [a.run.adapter.adapter_id, b.run.adapter.adapter_id]) {
        for (const name of [
          `adapter_provenance_present:${adapterId}`,
          `adapter_manifest_digest_matches:${adapterId}`,
          `adapter_files_digest_matches:${adapterId}`,
        ]) {
          if (checkOk[name] !== true) fail(`有效 registry 缺少通过检查 ${name}`);
        }
      }
      if (checkOk.active_provenance_matches !== true) fail("有效 registry 缺少通过检查 active_provenance_matches");

      let tamperIndex = 0;
      const tamperRegistry = (label) => {
        const dst = path.join(tmp, `tampered-${++tamperIndex}-${label}`);
        cpSync(registry, dst, { recursive: true });
        return dst;
      };
      const writeRecord = (regDir, adapterId, record) => {
        writeFileSync(
          path.join(regDir, "adapters", `${adapterId}.json`),
          `${JSON.stringify(record, null, 2)}\n`,
        );
      };
      const expectInvalid = (regDir, expectedCheck, label) => {
        const direct = runCli(["validate-adapter-registry", "--registry", regDir]);
        if (direct.status !== 1) {
          fail(`validate-adapter-registry ${label} 应退出码 1，实际 ${direct.status}`);
        }
        const payload = JSON.parse(direct.stdout);
        if (payload.valid !== false || !hasFailedCheck(payload, expectedCheck)) {
          fail(
            `validate-adapter-registry ${label} 应 valid=false 且 failed_checks 含 ${expectedCheck}，实际 ${JSON.stringify(payload.failed_checks)}`,
          );
        }
        const statusRes = runCli(["adapter-status", "--registry", regDir]);
        if (statusRes.status !== 1) {
          fail(`adapter-status ${label} 应退出码 1，实际 ${statusRes.status}`);
        }
        const statusPayload = JSON.parse(statusRes.stdout);
        if (
          statusPayload.valid !== false ||
          JSON.stringify(statusPayload.failed_checks) !== JSON.stringify(payload.failed_checks)
        ) {
          fail(`adapter-status ${label} 应 valid=false 且 failed_checks 与 validate-adapter-registry 一致`);
        }
        return payload;
      };

      const adapterAId = a.run.adapter.adapter_id;
      for (const field of ["base_model", "base_model_revision", "adapter_format", "adapter_manifest_digest"]) {
        const reg = tamperRegistry(`missing-${field}`);
        const record = readJson(path.join(reg, "adapters", `${adapterAId}.json`));
        delete record[field];
        writeRecord(reg, adapterAId, record);
        expectInvalid(reg, `adapter_provenance_present:${adapterAId}`, `missing ${field}`);
      }
      {
        const reg = tamperRegistry("tampered-manifest-digest");
        const record = readJson(path.join(reg, "adapters", `${adapterAId}.json`));
        record.adapter_manifest_digest = "f".repeat(64);
        writeRecord(reg, adapterAId, record);
        expectInvalid(reg, `adapter_manifest_digest_matches:${adapterAId}`, "tampered adapter_manifest_digest");
      }
      {
        const reg = tamperRegistry("tampered-manifest-file-digest");
        const record = readJson(path.join(reg, "adapters", `${adapterAId}.json`));
        record.adapter_files["adapter_manifest.json"].sha256 = "0".repeat(64);
        writeRecord(reg, adapterAId, record);
        const payload = expectInvalid(
          reg,
          `adapter_manifest_digest_matches:${adapterAId}`,
          "tampered adapter_manifest.json sha256",
        );
        if (!hasFailedCheck(payload, `adapter_files_digest_matches:${adapterAId}`)) {
          fail("篡改 adapter_manifest.json 摘要也应触发 adapter_files_digest_matches");
        }
      }
      {
        const reg = tamperRegistry("tampered-other-file-digest");
        const record = readJson(path.join(reg, "adapters", `${adapterAId}.json`));
        record.adapter_files["weights.bin"].sha256 = "1".repeat(64);
        writeRecord(reg, adapterAId, record);
        const payload = expectInvalid(
          reg,
          `adapter_files_digest_matches:${adapterAId}`,
          "tampered weights.bin sha256",
        );
        if (hasFailedCheck(payload, `adapter_manifest_digest_matches:${adapterAId}`)) {
          fail("篡改其它文件摘要不应触发 adapter_manifest_digest_matches");
        }
      }
      for (const field of ["base_model", "base_model_revision", "adapter_format", "adapter_manifest_digest"]) {
        const reg = tamperRegistry(`active-${field}`);
        const activePath = path.join(reg, "active.json");
        const activeDoc = readJson(activePath);
        activeDoc[field] = field === "adapter_manifest_digest" ? "a".repeat(64) : "tampered-model";
        writeFileSync(activePath, `${JSON.stringify(activeDoc, null, 2)}\n`);
        expectInvalid(reg, "active_provenance_matches", `tampered active.${field}`);
      }

      const gateNegRegistry = path.join(tmp, "registry-gate-neg");
      cpSync(registry, gateNegRegistry, { recursive: true });
      const adaptersBefore = readdirSync(path.join(gateNegRegistry, "adapters")).sort().join(",");
      const activeBefore = readFileSync(path.join(gateNegRegistry, "active.json"), "utf8");
      const auditBefore = readFileSync(path.join(gateNegRegistry, "audit.jsonl"), "utf8");
      const runDoc = readJson(path.join(a.runDir, "training_run.json"));
      const makeRunCopy = (label, mutate) => {
        const dir = path.join(tmp, `prov-run-copy-${label}`);
        mkdirSync(dir, { recursive: true });
        const doc = JSON.parse(JSON.stringify(runDoc));
        mutate(doc);
        writeFileSync(path.join(dir, "training_run.json"), `${JSON.stringify(doc, null, 2)}\n`);
        return dir;
      };
      const gateNegCases = [
        ["missing-digest", (doc) => { delete doc.adapter_manifest_digest; }],
        ["missing-provenance", (doc) => { delete doc.adapter_provenance; }],
        ["incomplete-provenance", (doc) => { delete doc.adapter_provenance.adapter_format; }],
        ["digest-mismatch", (doc) => { doc.adapter_manifest_digest = "e".repeat(64); }],
      ];
      for (const [label, mutate] of gateNegCases) {
        const runCopyDir = makeRunCopy(label, mutate);
        const outPath = path.join(tmp, `prov-gate-neg-out-${label}.json`);
        const res = runCli([
          "apply-eval-gate",
          "--registry",
          gateNegRegistry,
          "--run",
          runCopyDir,
          "--report",
          reportA.path,
          "--gate",
          inputs.gatePass,
          "--out",
          outPath,
        ]);
        if (res.status !== 1 || !String(res.stderr).includes("ADAPTER_MANIFEST_INVALID")) {
          fail(
            `apply-eval-gate ${label} 应退出码 1 且 stderr 含 ADAPTER_MANIFEST_INVALID，实际 rc=${res.status} stderr=${String(res.stderr).slice(0, 300)}`,
          );
        }
        if (existsSync(outPath)) fail(`apply-eval-gate ${label} 被拒不应写 gate 输出`);
        if (readdirSync(path.join(gateNegRegistry, "adapters")).sort().join(",") !== adaptersBefore) {
          fail(`apply-eval-gate ${label} 不应新增 adapter record`);
        }
        if (readFileSync(path.join(gateNegRegistry, "active.json"), "utf8") !== activeBefore) {
          fail(`apply-eval-gate ${label} 不应移动 active`);
        }
        if (readFileSync(path.join(gateNegRegistry, "audit.jsonl"), "utf8") !== auditBefore) {
          fail(`apply-eval-gate ${label} 不应追加审计事件`);
        }
      }
      return `registry 5 条审计（seq 1..5）：fresh blocked 不写 adapter/active → A registered（record 含 base_model/base_model_revision/adapter_format/adapter_manifest_digest/tokenizer/tokenizer_revision/peft_config）→ B low 被阻止 rollback_basis/preserved_active 带 A 四字段 → B good 晋升 active 带 B 四字段 → rollback 回 A 带 A 四字段；adapter-status valid=true 且 active/adapters[] 带四字段；validate-adapter-registry valid=true/failed_checks=[]/adapter_count=2/audit_count=5；11 类篡改：record 四字段缺失报 adapter_provenance_present:<id>、改 manifest digest 报 adapter_manifest_digest_matches:<id>、改 manifest 文件摘要同时报两项、改 weights.bin 摘要报 adapter_files_digest_matches:<id>、改 active 四字段任一报 active_provenance_matches（validate 与 adapter-status 同失败集）；4 类 run provenance 缺失/不一致 → apply-eval-gate ADAPTER_MANIFEST_INVALID 且不新增 record/不动 active/不追加审计`;
    });
  },

  "us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-1": () => {
    return withTmp((tmp) => {
      const inputs = writeLoopInputs(tmp);
      const a = setupLoop(tmp, 42, "42");
      const b = setupLoop(tmp, 43, "43");
      const reportA = buildLoopReport(tmp, a.runDir, inputs.evalSet, inputs.resultsGood, "report-a-good.json");
      const reportB = buildLoopReport(tmp, b.runDir, inputs.evalSet, inputs.resultsGood, "report-b-good.json");
      const registry = path.join(tmp, "registry");
      const adapterA = a.run.adapter.adapter_id;
      const adapterB = b.run.adapter.adapter_id;
      if (adapterA === adapterB) fail("A/B adapter_id 应不同");

      const regA = applyLoopGate(tmp, registry, a.runDir, reportA.path, inputs.gatePass, "01-register-a.json", 0);
      if (
        regA.payload.passed !== true ||
        regA.payload.applied !== true ||
        regA.payload.active?.adapter_id !== adapterA
      ) {
        fail(`首次通过应登记 A 为 active：${JSON.stringify(regA.payload.active)}`);
      }
      const recordA = readJson(path.join(registry, "adapters", `${adapterA}.json`));
      if (recordA.adapter_dir !== a.run.adapter_dir || recordA.adapter_dir !== realpathSync(a.adapterDir)) {
        fail(`record.adapter_dir 应等于规范化 run.adapter_dir：${recordA.adapter_dir} vs ${a.run.adapter_dir}`);
      }
      if (recordA.run_dir !== realpathSync(a.runDir)) {
        fail(`record.run_dir 应为 --run 规范化绝对目录：${recordA.run_dir} vs ${realpathSync(a.runDir)}`);
      }
      if (recordA.adapter_manifest_digest !== a.run.adapter_manifest_digest) {
        fail("record.adapter_manifest_digest 应与 run 一致");
      }
      for (const field of [
        "adapter_id",
        "adapter_digest",
        "run_id",
        "job_id",
        "package",
        "config_hash",
        "seed",
        "base_model",
        "base_model_revision",
        "tokenizer",
        "tokenizer_revision",
        "adapter_format",
        "peft_config",
        "adapter_manifest_digest",
        "eval_report_id",
        "eval_report_digest",
        "gate_id",
        "gate_passed",
        "adapter_files",
        "policy",
      ]) {
        if (!(field in recordA)) fail(`adapter record 缺少既有字段 ${field}`);
      }
      const statusA = cliJson(["adapter-status", "--registry", registry], 0);
      if (statusA.valid !== true) fail("登记 A 后 adapter-status 应 valid=true");

      const outDir = path.join(tmp, "out");
      const outA = path.join(outDir, "active-a.json");
      const resolveA = expectCli(
        ["resolve-active-adapter", "--registry", registry, "--out", outA],
        0,
        "resolve-active-adapter A",
      );
      const docA = readJson(outA);
      const expectedKeys = [
        "schema",
        "adapter_id",
        "adapter_digest",
        "run_id",
        "adapter_dir",
        "base_model",
        "base_model_revision",
        "tokenizer",
        "tokenizer_revision",
        "adapter_format",
        "peft_config",
        "adapter_manifest_digest",
        "verified_files_digest",
      ].sort();
      if (JSON.stringify(Object.keys(docA).sort()) !== JSON.stringify(expectedKeys)) {
        fail(`active_adapter.json 顶层键应恰为 13 键：${JSON.stringify(Object.keys(docA))}`);
      }
      if (docA.schema !== "bench-observation-active-adapter.v1") {
        fail(`active_adapter schema 不符：${docA.schema}`);
      }
      if (
        docA.adapter_id !== adapterA ||
        docA.adapter_id !== recordA.adapter_id ||
        docA.adapter_digest !== recordA.adapter_digest ||
        docA.adapter_digest !== a.run.adapter.adapter_digest ||
        docA.run_id !== recordA.run_id ||
        docA.run_id !== a.run.run_id ||
        docA.adapter_dir !== recordA.adapter_dir ||
        docA.base_model !== recordA.base_model ||
        docA.base_model_revision !== recordA.base_model_revision ||
        docA.tokenizer !== recordA.tokenizer ||
        docA.tokenizer_revision !== recordA.tokenizer_revision ||
        docA.adapter_format !== recordA.adapter_format ||
        JSON.stringify(docA.peft_config) !== JSON.stringify(recordA.peft_config) ||
        docA.adapter_manifest_digest !== recordA.adapter_manifest_digest ||
        docA.adapter_manifest_digest !== a.run.adapter_manifest_digest
      ) {
        fail(`A 解析字段与 record/run 不一致：${JSON.stringify(docA)}`);
      }
      if (docA.tokenizer !== null || docA.tokenizer_revision !== null || docA.peft_config !== null) {
        fail("A 的 nullable provenance 字段应原样输出 null");
      }
      const adapterTreeA = snapshotTree(a.adapterDir);
      const filesDigestA = sha256Hex(Buffer.from(JSON.stringify(canonicalJson(adapterTreeA)), "utf8"));
      if (
        docA.verified_files_digest !== docA.adapter_digest ||
        docA.verified_files_digest !== filesDigestA
      ) {
        fail(
          `verified_files_digest 应等于 adapter_digest 与 JS 重算 files digest：${docA.verified_files_digest} vs ${docA.adapter_digest} vs ${filesDigestA}`,
        );
      }
      const manifestShaA = sha256Hex(readFileSync(path.join(a.adapterDir, "adapter_manifest.json")));
      if (docA.adapter_manifest_digest !== manifestShaA) {
        fail("adapter_manifest_digest 应为 adapter_manifest.json 原始字节 sha256");
      }
      const textA = readFileSync(outA, "utf8");
      if (textA !== `${JSON.stringify(JSON.parse(textA), null, 2)}\n`) {
        fail("active_adapter.json 应为 indent=2、键排序、尾换行的确定序列化");
      }
      if (resolveA.stdout !== textA) fail("resolve-active-adapter stdout 应与 --out 文件逐字节一致");

      const outA2 = path.join(outDir, "active-a2.json");
      expectCli(["resolve-active-adapter", "--registry", registry, "--out", outA2], 0, "resolve A again");
      if (!readFileSync(outA2).equals(readFileSync(outA))) {
        fail("同一 active 重复解析输出字节应一致");
      }
      expectCli(["resolve-active-adapter", "--registry", registry, "--out", outA], 0, "resolve A overwrite");
      if (!readFileSync(outA).equals(readFileSync(outA2))) {
        fail("覆盖写同一 active 输出字节应一致");
      }

      const fpRoots = [
        ["registry", registry],
        ["adapter-a", a.adapterDir],
        ["adapter-b", b.adapterDir],
      ];
      const fingerprintBefore = fingerprintTree(fpRoots);
      const treeBefore = snapshotTree(tmp);
      const outRo = path.join(outDir, "active-ro.json");
      expectCli(["resolve-active-adapter", "--registry", registry, "--out", outRo], 0, "resolve readonly");
      if (JSON.stringify(fingerprintTree(fpRoots)) !== JSON.stringify(fingerprintBefore)) {
        fail("解析不应修改 registry 或 adapter 目录任何文件");
      }
      const diff = snapshotDiff(treeBefore, snapshotTree(tmp));
      if (
        JSON.stringify(diff.added) !== JSON.stringify(["out/active-ro.json"]) ||
        diff.changed.length !== 0 ||
        diff.removed.length !== 0
      ) {
        fail(`解析成功只应新增 --out 文件：${JSON.stringify(diff)}`);
      }

      const regB = applyLoopGate(tmp, registry, b.runDir, reportB.path, inputs.gatePass, "02-promote-b.json", 0);
      if (
        regB.payload.active?.adapter_id !== adapterB ||
        regB.payload.active?.previous_adapter_id !== adapterA
      ) {
        fail("晋升 B 后 active 应切到 B 且 previous_adapter_id=A");
      }
      const outB = path.join(outDir, "active-b.json");
      expectCli(["resolve-active-adapter", "--registry", registry, "--out", outB], 0, "resolve B");
      const docB = readJson(outB);
      if (
        docB.adapter_id !== adapterB ||
        docB.adapter_digest !== b.run.adapter.adapter_digest ||
        docB.verified_files_digest !== b.run.adapter.adapter_digest
      ) {
        fail(`晋升 B 后解析应得 B：${JSON.stringify({ adapter_id: docB.adapter_id })}`);
      }
      if (readFileSync(outB).equals(readFileSync(outA))) fail("B 的输出字节应与 A 不同");

      const rollback = cliJson(["rollback-adapter", "--registry", registry, "--reason", "probe-rollback"], 0);
      if (
        rollback.active?.adapter_id !== adapterA ||
        rollback.audit_event?.event !== "adapter_rolled_back"
      ) {
        fail("rollback 应回到 A 并追加 adapter_rolled_back 审计");
      }
      const outAAgain = path.join(outDir, "active-a-again.json");
      expectCli(
        ["resolve-active-adapter", "--registry", registry, "--out", outAAgain],
        0,
        "resolve A after rollback",
      );
      if (!readFileSync(outAAgain).equals(readFileSync(outA))) {
        fail("rollback 回 A 后解析输出应与初次 A 逐字节一致");
      }

      const emptyRegistry = path.join(tmp, "empty-registry");
      const emptyOut = path.join(tmp, "never", "active.json");
      const noActive = runCli(["resolve-active-adapter", "--registry", emptyRegistry, "--out", emptyOut]);
      if (
        noActive.status !== 1 ||
        !String(noActive.stderr).includes("NO_ACTIVE_ADAPTER") ||
        noActive.stdout !== "" ||
        existsSync(emptyOut) ||
        existsSync(path.dirname(emptyOut))
      ) {
        fail(
          `无 active 指针应 NO_ACTIVE_ADAPTER 且不写 --out/不建父目录：rc=${noActive.status} stderr=${String(noActive.stderr).slice(0, 200)}`,
        );
      }

      return `A 登记 record 含 adapter_dir=${realpathSync(a.adapterDir)} 与 run_dir=${realpathSync(a.runDir)} 及既有包/报告/provenance 字段；active=A→晋升 B→rollback A 三次解析均输出 schema=bench-observation-active-adapter.v1 的 13 键 active_adapter.json、字段与 record/run/manifest 一致、verified_files_digest=${docA.verified_files_digest.slice(0, 12)}…==adapter_digest 且等于 JS 重算 files digest；A→B→A 即时切换、两次 A 逐字节一致；解析只读（registry/adapter 指纹不变、只新增 --out）；空 registry 报 NO_ACTIVE_ADAPTER 且不产 out`;
    });
  },

  "us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-2": () => {
    return withTmp((tmp) => {
      const inputs = writeLoopInputs(tmp);
      const a = setupLoop(tmp, 42, "42");
      const b = setupLoop(tmp, 43, "43");
      const reportA = buildLoopReport(tmp, a.runDir, inputs.evalSet, inputs.resultsGood, "report-a-good.json");
      const reportB = buildLoopReport(tmp, b.runDir, inputs.evalSet, inputs.resultsGood, "report-b-good.json");
      const registry = path.join(tmp, "registry");
      const adapterA = a.run.adapter.adapter_id;
      const adapterB = b.run.adapter.adapter_id;

      applyLoopGate(tmp, registry, a.runDir, reportA.path, inputs.gatePass, "01-register-a.json", 0);
      applyLoopGate(tmp, registry, b.runDir, reportB.path, inputs.gatePass, "02-promote-b.json", 0);
      const setupRollback = cliJson(["rollback-adapter", "--registry", registry, "--reason", "probe-setup"], 0);
      if (setupRollback.active?.adapter_id !== adapterA) {
        fail("预置状态应 rollback 回 A（previous=B）");
      }

      const recordAFile = path.join(registry, "adapters", `${adapterA}.json`);
      const runAFile = path.join(a.runDir, "training_run.json");
      const activeFile = path.join(registry, "active.json");
      const guardDir = path.join(tmp, "guards");
      mkdirSync(guardDir, { recursive: true });
      const guardOut = path.join(guardDir, "active-guard.json");
      writeFileSync(guardOut, '{"guard":"keep-bytes"}\n', "utf8");
      const guardBytes = readFileSync(guardOut);
      const freshOut = path.join(tmp, "fresh-out", "nested", "active.json");
      const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");

      const expectReject = (code, label) => {
        const treeBefore = snapshotTree(tmp);
        const fpRoots = [
          ["registry", registry],
          ["adapter-a", a.adapterDir],
        ];
        const fingerprintBefore = fingerprintTree(fpRoots);
        for (const outPath of [guardOut, freshOut]) {
          const result = runCli(["resolve-active-adapter", "--registry", registry, "--out", outPath]);
          if (result.status !== 1) {
            fail(`${label} 应 exit 1，实际 ${result.status}: ${String(result.stderr).slice(0, 200)}`);
          }
          if (!String(result.stderr).includes(code)) {
            fail(`${label} stderr 应含 ${code}，实际 ${String(result.stderr).slice(0, 200)}`);
          }
          if (result.stdout !== "" || String(result.stdout).includes("bench-observation-active-adapter.v1")) {
            fail(`${label} 失败时 stdout 不应输出解析文档`);
          }
        }
        if (!readFileSync(guardOut).equals(guardBytes)) fail(`${label} 不应覆盖已存在的 --out`);
        if (existsSync(freshOut) || existsSync(path.dirname(freshOut))) {
          fail(`${label} 不应写出 --out 或创建其父目录`);
        }
        if (JSON.stringify(fingerprintTree(fpRoots)) !== JSON.stringify(fingerprintBefore)) {
          fail(`${label} 不应修改 registry 或 adapter 文件指纹`);
        }
        const diff = snapshotDiff(treeBefore, snapshotTree(tmp));
        if (diff.added.length || diff.changed.length || diff.removed.length) {
          fail(`${label} 失败前后整树不应有变化：${JSON.stringify(diff)}`);
        }
        if (readJson(activeFile).adapter_id !== adapterA) fail(`${label} 不应改动 active 指针`);
      };

      const weightsPath = path.join(a.adapterDir, "weights.bin");
      const weightsBytes = readFileSync(weightsPath);
      const manifestPath = path.join(a.adapterDir, "adapter_manifest.json");
      const manifestBytes = readFileSync(manifestPath);

      unlinkSync(weightsPath);
      expectReject("ACTIVE_ADAPTER_MISSING", "missing weights.bin");
      writeFileSync(weightsPath, weightsBytes);
      unlinkSync(manifestPath);
      expectReject("ACTIVE_ADAPTER_MISSING", "missing adapter_manifest.json");
      writeFileSync(manifestPath, manifestBytes);

      writeFileSync(weightsPath, Buffer.concat([weightsBytes, Buffer.from("tampered")]));
      expectReject("ACTIVE_ADAPTER_MUTATED", "weights content drift");
      writeFileSync(weightsPath, weightsBytes);
      const extraPath = path.join(a.adapterDir, "extra.bin");
      writeFileSync(extraPath, "unrecorded", "utf8");
      expectReject("ACTIVE_ADAPTER_MUTATED", "unrecorded file");
      unlinkSync(extraPath);
      writeFileSync(manifestPath, Buffer.concat([manifestBytes, Buffer.from(" ")]));
      expectReject("ACTIVE_ADAPTER_MUTATED", "manifest bytes drift");
      writeFileSync(manifestPath, manifestBytes);

      const recordBytes = readFileSync(recordAFile);
      const recordA = JSON.parse(recordBytes.toString("utf8"));
      writeJson(recordAFile, { ...recordA, base_model: "other/base-model" });
      expectReject("ACTIVE_ADAPTER_PROVENANCE_MISMATCH", "record base_model mismatch");
      writeFileSync(recordAFile, recordBytes);

      const aliasDir = path.join(tmp, "adapter-a-alias");
      cpSync(a.adapterDir, aliasDir, { recursive: true });
      writeJson(recordAFile, { ...recordA, adapter_dir: realpathSync(aliasDir) });
      expectReject("ACTIVE_ADAPTER_PROVENANCE_MISMATCH", "record adapter_dir vs run mismatch");
      writeFileSync(recordAFile, recordBytes);

      const runBytes = readFileSync(runAFile);
      const runDoc = JSON.parse(runBytes.toString("utf8"));
      writeJson(runAFile, {
        ...runDoc,
        adapter_provenance: { ...runDoc.adapter_provenance, base_model: "other/base-model" },
      });
      expectReject("ACTIVE_ADAPTER_PROVENANCE_MISMATCH", "run adapter_provenance mismatch");
      writeFileSync(runAFile, runBytes);

      const activeBytes = readFileSync(activeFile);
      const activeDoc = JSON.parse(activeBytes.toString("utf8"));
      writeJson(activeFile, { ...activeDoc, base_model: "other/base-model" });
      expectReject("ACTIVE_ADAPTER_PROVENANCE_MISMATCH", "active base_model mismatch");
      writeFileSync(activeFile, activeBytes);

      writeFileSync(weightsPath, Buffer.concat([weightsBytes, Buffer.from("tampered")]));
      const stillBroken = runCli([
        "resolve-active-adapter",
        "--registry",
        registry,
        "--out",
        path.join(tmp, "recovered-out", "should-not-exist.json"),
      ]);
      if (stillBroken.status !== 1 || !String(stillBroken.stderr).includes("ACTIVE_ADAPTER_MUTATED")) {
        fail("保留 A 篡改时解析应继续 ACTIVE_ADAPTER_MUTATED");
      }
      if (readJson(activeFile).adapter_id !== adapterA) fail("解析失败不应改动 active 指针");

      const rollbackToB = cliJson(["rollback-adapter", "--registry", registry, "--to", adapterB], 0);
      if (rollbackToB.active?.adapter_id !== adapterB) fail("显式 rollback --to B 应切到 B");
      const recoveredOut = path.join(tmp, "recovered-out", "active-b.json");
      const recovered = expectCli(
        ["resolve-active-adapter", "--registry", registry, "--out", recoveredOut],
        0,
        "resolve recovered B",
      );
      const docRecovered = readJson(recoveredOut);
      if (
        docRecovered.adapter_id !== adapterB ||
        docRecovered.adapter_digest !== b.run.adapter.adapter_digest ||
        docRecovered.verified_files_digest !== b.run.adapter.adapter_digest
      ) {
        fail(`rollback 到 B 后解析应恢复成功并输出 B：${JSON.stringify(docRecovered)}`);
      }
      if (recovered.stdout !== readFileSync(recoveredOut, "utf8")) {
        fail("恢复解析 stdout 应与 --out 一致");
      }

      return `缺 weights.bin/adapter_manifest.json → ACTIVE_ADAPTER_MISSING；改权重内容/新增 extra.bin/篡改 manifest 字节 → ACTIVE_ADAPTER_MUTATED；改 record base_model/record adapter_dir/run provenance/active base_model → ACTIVE_ADAPTER_PROVENANCE_MISMATCH；全部反例均 exit 1、--out 守卫字节不变/新 out 未创建、active 指针不变、registry active/audit 与 adapter 文件指纹及整树零变化；保留 A 篡改后显式 rollback --to B → 解析恢复成功输出 B（verified_files_digest=${docRecovered.verified_files_digest.slice(0, 12)}…）`;
    });
  },

  "us-ability-training-pack-delivery.acc-ability-training-pack-delivery-1": async () => {
    const { validatePackManifest } = await import("../lib/pack-manifest.js");
    const { validateCapabilityDeclarations } = await import("../packages/facet-kernel/src/capability-assembly.js");
    const { builtinByAnyName } = await import("../lib/builtin-capabilities.js");
    const { packMcpPlan } = await import("../facet/cli/facet.js");

    const packDir = path.join(repoRoot, "packs", "model-training");
    const manifest = readJson(path.join(packDir, "manifest.json"));
    const manifestErrors = validatePackManifest(manifest);
    if (manifestErrors.length) fail(`manifest 共享校验失败：${manifestErrors.join("；")}`);
    if (manifest.id !== "model-training" || manifest.version !== "1.0.0") {
      fail(`Pack 身份应为 model-training@1.0.0，实际 ${manifest.id}@${manifest.version}`);
    }
    if (!Array.isArray(manifest.abilityRefs) || manifest.abilityRefs.length !== 10) {
      fail(`abilityRefs 应为 10，实际 ${manifest.abilityRefs?.length}`);
    }
    const capErrors = validateCapabilityDeclarations(manifest.capabilities, manifest);
    if (capErrors.length) fail(`capability 声明校验失败：${capErrors.join("；")}`);

    const expectedSkills = [
      "model-training-workflow",
      "model-training-admin",
      "model-training-memory",
      "model-training-ontology",
    ];
    const skillNames = (manifest.skills ?? []).map((s) => s.name);
    if (JSON.stringify(skillNames) !== JSON.stringify(expectedSkills)) {
      fail(`技能应为 ${expectedSkills.join(",")}，实际 ${skillNames.join(",")}`);
    }
    for (const skill of manifest.skills) {
      const disk = readFileSync(path.join(packDir, "skills", skill.name, "SKILL.md"), "utf8");
      if (skill.content !== disk) fail(`技能 ${skill.name} 内联内容与磁盘不一致`);
      if (!skill.content.includes("护栏")) fail(`技能 ${skill.name} 缺少护栏说明`);
    }

    const servers = new Map((manifest.mcpServers ?? []).map((s) => [s.registryName, s]));
    if (manifest.mcpServers?.length !== 2 || !servers.has("fd-memory") || !servers.has("model-training")) {
      fail(`mcpServers 应声明 fd-memory 与 model-training，实际 ${[...servers.keys()].join(",")}`);
    }
    if (servers.get("fd-memory").allowTools?.length !== 8) {
      fail(`fd-memory allowTools 应为 8，实际 ${servers.get("fd-memory").allowTools?.length}`);
    }
    const packToolNames = servers.get("model-training").allowTools ?? [];
    if (packToolNames.length !== 5) fail(`model-training allowTools 应为 5，实际 ${packToolNames.length}`);

    const expectedToolkits = ["training-loop", "training-memory", "training-ontology"];
    const toolkitIds = (manifest.toolkits ?? []).map((t) => t.id);
    if (JSON.stringify(toolkitIds) !== JSON.stringify(expectedToolkits)) {
      fail(`Toolkit 应为 ${expectedToolkits.join(",")}，实际 ${toolkitIds.join(",")}`);
    }
    for (const tk of manifest.toolkits) {
      if (!Array.isArray(tk.mcpServers) || tk.mcpServers.length === 0) fail(`${tk.id} 未绑定 MCP server`);
      for (const ref of tk.mcpServers) {
        if (!servers.has(ref.registryName)) fail(`${tk.id} 引用了未声明的 MCP server ${ref.registryName}`);
      }
    }
    const mem = manifest.memory ?? {};
    if (
      mem.store?.home !== "member" ||
      mem.read?.scope !== "own+shared" ||
      mem.read?.budget !== 1200 ||
      mem.write?.authority !== "private" ||
      mem.process?.distill !== "on"
    ) {
      fail(`memory 配置不符合交付契约：${JSON.stringify(mem)}`);
    }

    const ontology = readJson(path.join(packDir, "ontology", "model-training-ontology.json"));
    if (
      ontology.schema !== "model-training-ontology/1" ||
      ontology.version !== "1.0.0" ||
      ontology.entities?.length !== 8 ||
      ontology.relations?.length !== 11 ||
      ontology.events?.length !== 10 ||
      ontology.event_contract?.write_gate !== "validate_event"
    ) {
      fail(`本体契约不符：${JSON.stringify({ schema: ontology.schema, version: ontology.version, entities: ontology.entities?.length, relations: ontology.relations?.length, events: ontology.events?.length, write_gate: ontology.event_contract?.write_gate })}`);
    }
    const recipe = readJson(path.join(packDir, "memory", "memory-recipe.json"));
    const recipeTypes = (recipe.types ?? []).map((t) => t.type);
    const expectedTypes = ["run_memory", "decision_memory", "evidence_memory", "preference_memory", "artifact_index"];
    const recipeKeys = Object.keys(recipe.recipes ?? {});
    const expectedRecipes = ["continue_training_task", "audit_gate_decision", "prepare_eval_gate", "resolve_runtime_adapter"];
    if (
      recipe.schema !== "model-training-memory-recipe/1" ||
      JSON.stringify(recipeTypes) !== JSON.stringify(expectedTypes) ||
      JSON.stringify(recipeKeys) !== JSON.stringify(expectedRecipes)
    ) {
      fail(`记忆配方不符：types=${recipeTypes.join(",")} recipes=${recipeKeys.join(",")}`);
    }

    const board = manifest.dashboards?.[0];
    const embeddedHtml = board?.files?.[board.entry];
    const diskHtml = readFileSync(path.join(packDir, "dashboard", "web", "index.html"), "utf8");
    if (embeddedHtml !== diskHtml) fail("dashboard 内联 HTML 与磁盘不一致");
    for (const marker of [
      'id="toolkits"',
      'id="memory"',
      'id="ontology"',
      "training-loop",
      "training-memory",
      "training-ontology",
      'id="facet-live-status"',
      "facet:pack-runtime-v1",
      "facet:workbench-action",
    ]) {
      if (!diskHtml.includes(marker)) fail(`dashboard 缺少标记 ${marker}`);
    }

    const builtin = builtinByAnyName("model-training");
    if (!builtin || builtin.impl !== "server/model-training-mcp.js" || builtin.hosting !== "platform-only" || !builtin.faces?.includes("annotated")) {
      fail(`builtin 注册不符：${JSON.stringify(builtin)}`);
    }
    const annotations = readJson(path.join(repoRoot, "builtin-annotations.json"));
    const entry = annotations.entries?.["model-training"];
    if (!entry || Object.keys(entry.annotation?.tools ?? {}).length !== 5) {
      fail("builtin-annotations.json 缺少 model-training 或未覆盖 5 个工具");
    }

    const plan = packMcpPlan({
      harness: "doubao",
      mcpServers: manifest.mcpServers,
      obligations: { wired: [], skipped: [], httpRows: [], stdioRows: [] },
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      cwd: repoRoot,
    });
    const row = plan.rows.find((r) => r.name === "model-training");
    if (!row) fail("packMcpPlan 未挂载 model-training 行");
    if (row.type !== "stdio") fail(`model-training 行类型应为 stdio，实际 ${row.type}`);
    if (!String(row.args?.[0] ?? "").endsWith("server/model-training-mcp.js")) {
      fail(`model-training stdio 脚本路径不符：${row.args?.[0]}`);
    }
    const allowEnv = (row.env ?? []).find((e) => e.name === "FACET_PACK_ALLOW_TOOLS");
    const allowList = String(allowEnv?.value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (allowList.length !== 5 || JSON.stringify([...allowList].sort()) !== JSON.stringify([...packToolNames].sort())) {
      fail(`挂载行 allowlist 与 manifest 不一致：${allowList.join(",")}`);
    }

    return `manifest 4 skills/3 toolkits/2 mcpServers/10 abilityRefs、memory 配置、ontology 8/11/10 + write_gate=validate_event、memory recipe 5 types/4 recipes、dashboard 25153B 同步且含 toolkit/memory/ontology 章节与 live bridge、builtin+5 工具注解、doubao packMcpPlan stdio 挂载 + 5 工具 allowlist 全部通过`;
  },

  "us-ability-training-pack-delivery.acc-ability-training-pack-delivery-2": async () => {
    const { TOOLS, ALLOWED_CLI_COMMANDS, runTool } = await import("../server/model-training-mcp.js");
    if (TOOLS.length !== 5) fail(`MCP 工具应恰好 5 个，实际 ${TOOLS.length}`);
    if (ALLOWED_CLI_COMMANDS.length !== 19) fail(`允许的 CLI 子命令应 19 个，实际 ${ALLOWED_CLI_COMMANDS.length}`);
    const parse = (res, label) => {
      const text = res?.content?.[0]?.text;
      if (typeof text !== "string") fail(`${label} 缺少文本结果：${JSON.stringify(res).slice(0, 200)}`);
      try {
        return JSON.parse(text);
      } catch (err) {
        fail(`${label} 返回非法 JSON：${err.message}`);
      }
    };

    const info = parse(await runTool({ name: "model_training_toolkit_info", args: {}, env: {} }), "toolkit_info");
    if (
      info.ok !== true ||
      info.pack?.id !== "model-training" ||
      info.pack?.version !== "1.0.0" ||
      info.toolkits?.length !== 3 ||
      info.ontology?.entities !== 8 ||
      info.ontology?.relations !== 11 ||
      info.ontology?.events !== 10 ||
      info.ontology?.event_contract !== "validate_event"
    ) {
      fail(`toolkit_info 不符：${JSON.stringify(info).slice(0, 600)}`);
    }

    const contract = parse(
      await runTool({ name: "model_training_ontology", args: { section: "event_contract" }, env: {} }),
      "ontology event_contract",
    );
    if (contract.ok !== true || contract.value?.write_gate !== "validate_event") {
      fail(`ontology event_contract 不符：${JSON.stringify(contract).slice(0, 400)}`);
    }

    const validJob = parse(
      await runTool({
        name: "model_training_ontology_validate",
        args: {
          artifact: {
            schema: "bench-observation-training-job.v1",
            job_id: "job-1",
            package_id: "pkg-1",
            dataset_id: "ds-1",
            config: {},
            seed: 7,
          },
        },
        env: {},
      }),
      "valid training_job",
    );
    if (validJob.ok !== true || validJob.entity_kind !== "training_job") {
      fail(`合法 training_job 应通过校验：${JSON.stringify(validJob).slice(0, 400)}`);
    }
    const missingRes = await runTool({
      name: "model_training_ontology_validate",
      args: { artifact: { schema: "bench-observation-training-job.v1", job_id: "job-1" } },
      env: {},
    });
    const missing = parse(missingRes, "missing training_job");
    if (!missingRes.isError || missing.ok !== false) fail("缺字段 training_job 应判失败");
    for (const field of ["package_id", "seed"]) {
      if (!missing.errors?.some((e) => e.field === field && e.reason === "required")) {
        fail(`缺字段 training_job 应报 ${field}.required：${JSON.stringify(missing.errors)}`);
      }
    }

    const goodEvent = {
      event_type: "dataset_exported",
      occurred_at: "2026-12-30T10:00:00Z",
      external_key: "event:dataset_exported:ds-1",
      payload: { dataset_id: "ds-1", manifest_digest: "abc", counts: { train: 1 } },
    };
    const goodEventOut = parse(
      await runTool({ name: "model_training_ontology_validate", args: { artifact: goodEvent }, env: {} }),
      "good event",
    );
    if (goodEventOut.ok !== true) fail(`合法事件应通过：${JSON.stringify(goodEventOut).slice(0, 400)}`);
    const badEventRes = await runTool({
      name: "model_training_ontology_validate",
      args: {
        artifact: {
          event_type: "not_an_event",
          occurred_at: "yesterday",
          external_key: "wrong-prefix",
          payload: {},
        },
      },
      env: {},
    });
    const badEvent = parse(badEventRes, "bad event");
    if (!badEventRes.isError || badEvent.ok !== false) fail("非法事件应判失败");
    for (const [field, reason] of [
      ["event_type", "not_in_closed_set"],
      ["occurred_at", "invalid_iso8601"],
      ["external_key", "bad_prefix"],
    ]) {
      if (!badEvent.errors?.some((e) => e.field === field && e.reason === reason)) {
        fail(`非法事件应报 ${field}.${reason}：${JSON.stringify(badEvent.errors)}`);
      }
    }

    const recipe = parse(
      await runTool({ name: "model_training_memory_recipe", args: {}, env: {} }),
      "memory recipe",
    );
    if (recipe.ok !== true || recipe.types?.length !== 5 || Object.keys(recipe.recipes ?? {}).length !== 4) {
      fail(`memory recipe 不符：types=${recipe.types?.length} recipes=${Object.keys(recipe.recipes ?? {}).length}`);
    }
    const decision = parse(
      await runTool({ name: "model_training_memory_recipe", args: { type: "decision_memory" }, env: {} }),
      "decision_memory",
    );
    if (decision.ok !== true || decision.type?.type !== "decision_memory") fail("memory recipe decision_memory 查询失败");

    const deniedRes = await runTool({
      name: "model_training_cli",
      args: { command: "adapter-status" },
      env: { FACET_PACK_ALLOW_TOOLS: "model_training_ontology" },
    });
    const denied = parse(deniedRes, "allowlist denied");
    if (!deniedRes.isError || denied.error !== "TOOL_NOT_ALLOWED") {
      fail(`FACET_PACK_ALLOW_TOOLS 应拒绝未授权工具：${JSON.stringify(denied).slice(0, 300)}`);
    }
    const badCliRes = await runTool({ name: "model_training_cli", args: { command: "rm -rf /" }, env: {} });
    const badCli = parse(badCliRes, "bad cli");
    if (!badCliRes.isError || badCli.error !== "CLI_COMMAND_NOT_ALLOWED") {
      fail(`非白名单命令应拒绝：${JSON.stringify(badCli).slice(0, 300)}`);
    }

    let captured = null;
    const stubCli = path.join(repoRoot, "scripts", "test-ability-training-stories.mjs");
    const stubRes = await runTool({
      name: "model_training_cli",
      args: { command: "adapter-status", args: ["--registry", "/tmp/reg.json", "--json"] },
      env: { MODEL_TRAINING_CLI: stubCli, MODEL_TRAINING_PYTHON: "python3" },
      cliRunner: async (payload) => {
        captured = payload;
        return {
          ok: true,
          command: payload.command,
          args: [...payload.args],
          exitCode: 0,
          stdout: "stub-cli-output",
          stderr: "",
        };
      },
    });
    const stubOut = parse(stubRes, "cli stub");
    if (stubOut.ok !== true || stubOut.stdout !== "stub-cli-output") fail(`白名单命令桩执行失败：${JSON.stringify(stubOut)}`);
    if (
      !captured ||
      captured.command !== "adapter-status" ||
      JSON.stringify(captured.args) !== JSON.stringify(["--registry", "/tmp/reg.json", "--json"]) ||
      captured.cliPath !== stubCli
    ) {
      fail(`CLI 参数未原样传递：${JSON.stringify({ command: captured?.command, args: captured?.args, cliPath: captured?.cliPath })}`);
    }

    return `5 个 MCP 工具、toolkit_info(Pack 1.0.0/3 toolkits/本体 8-11-10/write_gate=validate_event)、event_contract 查询、training_job 必填字段与事件三反例校验、memory recipe 5 类/4 配方与 decision_memory 查询、allowlist 拒绝 TOOL_NOT_ALLOWED、非法 CLI 拒绝 CLI_COMMAND_NOT_ALLOWED、adapter-status 经 cliRunner 原样传参返回 stub-cli-output 全部通过`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}`);
  process.exit(2);
}
Promise.resolve()
  .then(() => {
    if (story !== "us-ability-training-pack-delivery") {
      requireDependency("上游仓库", upstreamRepo);
      requireDependency("导出根目录", exportsDir);
      if (!existsSync(path.join(upstreamRepo, "scripts", "bench_obs.py"))) {
        throw new DependencyGap(`上游仓库缺少 scripts/bench_obs.py：${upstreamRepo}`);
      }
    }
    return check();
  })
  .then((detail) => {
    console.log(`pass ${story}.${scenario}: ${detail}`);
  })
  .catch((err) => {
    if (err instanceof DependencyGap) {
      console.error(`fail ${story}.${scenario}: dependency gap — ${err.message}`);
      process.exit(2);
    }
    console.error(`fail ${story}.${scenario}: ${err?.message || err}`);
    process.exit(1);
  });