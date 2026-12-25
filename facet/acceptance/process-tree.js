// Process-tree synchronous executor lives inside acceptance.js so the relocated
// engine stays a single node:-builtins-only mirror (see acceptance.test.mjs).
export { runProcessTreeSync } from "./acceptance.js";
