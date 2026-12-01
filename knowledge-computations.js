// Pure metadata for the attested-computation registry
// (openspec: attested-knowledge). No IO: lint and the UI can read it without
// loading the executor or the database.

export const COMPUTATION_RUNTIMES = ["bundle-stats", "daas"];

export const COMPUTATION_SPECS = {
  "bundle.concept-count": { runtime: "bundle-stats", params: {} },
  "bundle.type-count": {
    runtime: "bundle-stats",
    params: { type: { type: "string", required: true } },
  },
  "bundle.trust-count": {
    runtime: "bundle-stats",
    params: {
      trust: {
        type: "enum",
        values: ["unverified", "machine-confirmed", "human-reviewed"],
        required: true,
      },
    },
  },
  "bundle.link-count": { runtime: "bundle-stats", params: {} },
};

export function listComputationSpecs() {
  return Object.entries(COMPUTATION_SPECS).map(([id, c]) => ({ id, ...c }));
}
