#!/usr/bin/env node
// Verify workflow path isolation for facet vs paas image pipelines (tide-facet-paas-separation 1.3).
// This test asserts YAML-level path filters — it does NOT run GitHub Actions, it only parses
// the workflow files and checks the path predicates match the spec.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(fileURLToPath(import.meta.url), "../..");

function loadYaml(path) {
  const content = readFileSync(path, "utf8");
  // Simple YAML parser for the subset we need (on: push: paths/path-ignore)
  // We only need to extract the paths arrays under on.push
  const lines = content.split("\n");
  let inOn = false;
  let inPush = false;
  let inPaths = false;
  let inPathsIgnore = false;
  let paths = [];
  let pathsIgnore = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const indent = line.match(/^(\s*)/)[1].length;

    if (line.trim().startsWith("on:")) {
      inOn = true;
      inPush = false;
      continue;
    }
    if (inOn && line.trim().startsWith("push:")) {
      inPush = true;
      continue;
    }
    if (inPush && line.trim().startsWith("paths:")) {
      inPaths = true;
      inPathsIgnore = false;
      continue;
    }
    if (inPush && line.trim().startsWith("paths-ignore:")) {
      inPathsIgnore = true;
      inPaths = false;
      continue;
    }
    if (inPush && indent === 4 && !line.trim().startsWith("#")) {
      // Back to a new key at push level
      inPaths = false;
      inPathsIgnore = false;
    }

    if (inPaths && line.trim().startsWith("- ")) {
      paths.push(line.trim().slice(2).replace(/^["']|["']$/g, ""));
    }
    if (inPathsIgnore && line.trim().startsWith("- ")) {
      pathsIgnore.push(line.trim().slice(2).replace(/^["']|["']$/g, ""));
    }
  }
  return { paths, pathsIgnore };
}

const FACET_IMAGE = resolve(REPO, ".github/workflows/facet-image.yml");
const IMAGE_PUBLISH = resolve(REPO, ".github/workflows/image-publish.yml");

const facet = loadYaml(FACET_IMAGE);
const paas = loadYaml(IMAGE_PUBLISH);

// Test 1: facet-image.yml exists and triggers on facet/**
console.log("Facet paths:", facet.paths);
console.log("Paas paths-ignore:", paas.pathsIgnore);

assert.ok(facet.paths.includes("facet/**"), "facet-image.yml must have paths: ['facet/**', ...]");
assert.ok(facet.paths.includes(".github/workflows/facet-image.yml"), "facet-image.yml must also watch its own workflow file");

// Test 2: image-publish.yml ignores facet/**
assert.ok(paas.pathsIgnore.includes("facet/**"), "image-publish.yml must have paths-ignore: ['facet/**', ...]");
assert.ok(paas.pathsIgnore.includes(".github/workflows/facet-image.yml"), "image-publish.yml must also ignore the facet workflow file");

// Test 3: Verify both workflows exist
assert.ok(facet.paths.length > 0, "facet-image.yml must be parsed successfully");
assert.ok(paas.pathsIgnore.length > 0, "image-publish.yml must be parsed successfully");

console.log("All workflow path filter assertions passed.");