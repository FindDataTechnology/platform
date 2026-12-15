// Re-export shim (facet-market-boundary): the pack registry + routes now live
// in packages/facet-market/src/packs.js. This file keeps the old path working
// for one release so in-repo consumers migrate imports gracefully instead of a
// hard cut; consumer imports should point at the package.
export * from "../packages/facet-market/src/packs.js";