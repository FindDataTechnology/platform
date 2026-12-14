// ── HarnessAdapter contract — canonical home is the kernel package ───────────
//
// The agent-level, harness-agnostic adapter contract now lives in
// @finddatatechnology/facet-kernel (openspec: extract-substrate-kernel-package).
// This file re-exports it so every existing importer keeps an unchanged path
// while the package is the single source of truth. Host adapters (dsh, ACP)
// stay in this directory; the contract does not.

export * from "../../packages/facet-kernel/src/harness.js";
