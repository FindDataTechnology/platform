#!/usr/bin/env node
// CLI shim for the content-addressed facet/web dist id.
//
// The logic (WEB_DIST_INPUT_PATHS / webDistContentId) lives in
// scripts/facet-runtime.mjs: the promoted manager in ~/.facet/runtime/bin/ is
// a single self-contained file and cannot import a sibling module, so the id
// computation has to travel with it. This shim is what
// .github/workflows/facet-web-dist.yml runs to name the artifact:
//
//   node scripts/facet-web-dist-id.mjs --repo . --rev HEAD
//
// See the comment above WEB_DIST_INPUT_PATHS for why the id is built from git
// tree ids instead of commit shas.

import { pathToFileURL } from "node:url";
import { WEB_DIST_ARTIFACT_PREFIX, WEB_DIST_INPUT_PATHS, webDistContentId } from "./facet-runtime.mjs";

export { WEB_DIST_ARTIFACT_PREFIX, WEB_DIST_INPUT_PATHS, webDistContentId };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let repo = process.cwd();
  let rev = "HEAD";
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--repo") repo = args[++i];
    else if (args[i] === "--rev") rev = args[++i];
    else if (args[i] === "--help" || args[i] === "-h") {
      console.log("usage: facet-web-dist-id.mjs [--repo <dir>] [--rev <rev>]");
      process.exit(0);
    } else {
      console.error(`unknown argument: ${args[i]}`);
      process.exit(2);
    }
  }
  console.log(webDistContentId({ repo, rev }));
}
