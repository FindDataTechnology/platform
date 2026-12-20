// Minimal host demo: assemble a kernel with a stub adapter and print routes.
// Run: node examples/host-demo.mjs
import { createKernel, kernelSummary } from "../src/index.js";

const stubAdapter = {
  name: "stub",
  start: async () => ({}),
  turn: async () => "OK",
  stop: async () => {},
  pid: () => 1,
  capabilities: () => ({ stream: true }),
};

const kernel = createKernel({ adapters: { stub: () => stubAdapter } });
console.log("summary:", kernelSummary());
const adapter = kernel.harness.create("stub");
console.log("turn:", await adapter.turn("s1", "ping"));
