// lib/pack-identity.js — host seam onto the kernel-side pack format.
//
// The rule for how a pack name becomes an id lives once, in the published
// kernel capability route. This module re-exports it so the host's consumers
// (draft export route, plugin-package exporter, pack projection) keep importing
// `lib/pack-identity.js` while there is exactly one implementation — a second
// copy of this regex would keep working until one side changed.
//
// Pure: no IO, no env.

export * from "../packages/facet-kernel/src/capability.js";
