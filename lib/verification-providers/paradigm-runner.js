// provider: paradigm-runner · 内置实现 passthrough（v1 只透传参数，不解算）
export function createPassthroughRunner() {
  return {
    kind: "paradigm-runner",
    id: "passthrough",
    run(paradigmId, params) {
      return { ok: true, output: { paradigm: paradigmId ?? null, params: params ?? null } };
    },
  };
}
