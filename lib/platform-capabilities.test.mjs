import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dump as dumpYaml, load as loadYaml } from "js-yaml";
import {
  PLATFORM_CAPABILITIES_FILE,
  capabilityEvidenceMatches,
  loadPlatformCapabilities,
  validatePlatformCapabilities,
} from "./platform-capabilities.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function registryFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "platform-capabilities-"));
  const srcFile = path.join(REPO_ROOT, PLATFORM_CAPABILITIES_FILE);
  const destFile = path.join(root, PLATFORM_CAPABILITIES_FILE);
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  fs.copyFileSync(srcFile, destFile);
  const doc = loadYaml(fs.readFileSync(srcFile, "utf8"));
  for (const capability of Object.values(doc.capabilities || {})) {
    for (const impl of capability?.implementations || []) {
      const src = path.join(REPO_ROOT, impl.path);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(root, impl.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.cpSync(src, dest, { recursive: true });
    }
  }
  return root;
}

test("real platform capabilities registry validates implementation paths and exported symbols", () => {
  const res = validatePlatformCapabilities({ root: REPO_ROOT });
  assert.equal(res.ok, true, res.errors.map((e) => `${e.code} ${e.message}`).join("\n"));
  assert.ok(res.counts.capabilities >= 12);
  assert.ok(res.counts.implementations >= 20);
  assert.ok(res.capabilityIds.includes("connector-ability"));
  assert.ok(res.capabilityIds.includes("audit-trail"));
});

test("registry validation rejects missing implementation paths and missing exported symbols", () => {
  const root = registryFixture();
  try {
    const file = path.join(root, PLATFORM_CAPABILITIES_FILE);
    const original = fs.readFileSync(file, "utf8");

    fs.rmSync(path.join(root, "lib/connector-ability.js"));
    const missing = validatePlatformCapabilities({ root });
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some((e) => e.code === "PLATFORM_CAPABILITY_PATH_MISSING" && e.message.includes("lib/connector-ability.js")));

    fs.writeFileSync(file, original, "utf8");
    fs.copyFileSync(path.join(REPO_ROOT, "lib/connector-ability.js"), path.join(root, "lib/connector-ability.js"));
    const doc = loadYaml(original);
    doc.capabilities["connector-ability"].implementations[0].exports.push("notActuallyExported");
    fs.writeFileSync(file, dumpYaml(doc), "utf8");
    const missingExport = validatePlatformCapabilities({ root });
    assert.equal(missingExport.ok, false);
    assert.ok(missingExport.errors.some((e) => e.code === "PLATFORM_CAPABILITY_EXPORT_MISSING" && e.message.includes("notActuallyExported")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("capabilityEvidenceMatches requires registered canonical implementation paths", () => {
  const { doc } = loadPlatformCapabilities({ root: REPO_ROOT });
  assert.equal(capabilityEvidenceMatches(doc, "connector-ability", ["path:lib/connector-ability.js"]).ok, true);
  assert.equal(capabilityEvidenceMatches(doc, "notification-router", ["path:lib/notification-channels"]).ok, true);

  const wrong = capabilityEvidenceMatches(doc, "connector-ability", ["path:lib/ability-manifest.js"]);
  assert.equal(wrong.ok, false);
  assert.match(wrong.reason, /未指向登记实现/);
  assert.match(wrong.reason, /lib\/connector-ability\.js/);

  const unknown = capabilityEvidenceMatches(doc, "not-registered", ["path:lib/connector-ability.js"]);
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /未在平台能力注册表登记/);
});
