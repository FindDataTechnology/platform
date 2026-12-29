#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "./generate-mode-docs.mjs";

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(checkModeDocs());
}
export function checkModeDocs(argv = process.argv.slice(2)) {
  return main(["--check", ...argv]);
}
export { main };
export { MODE_DOC_SECTIONS } from "./generate-mode-docs.mjs";
