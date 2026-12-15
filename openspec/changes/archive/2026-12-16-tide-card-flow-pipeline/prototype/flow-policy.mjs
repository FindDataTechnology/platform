// Re-export shim: the module now lives in lib/ because the public snapshot
// excludes openspec/changes/, and scripts/test-flow-policy-rollback.mjs (which
// SHIPS in the snapshot) imported it from here — shard red measured 2026-12-14
// (ERR_MODULE_NOT_FOUND). This path stays for the change-local prototype test.
export * from "../../../../lib/flow-policy.mjs";
