// provider: ontology · 内置实现 static-map（v1 只做量纲/单位/父子关系的静态映射）
const DEFAULT_MAP = {
  "rotating-machinery.axial-fan": { id: "rotating-machinery.axial-fan", unit: "m3/h", parents: ["rotating-machinery"] },
  airflow: { id: "rotating-machinery.airflow", unit: "m3/h", parents: ["rotating-machinery", "fluid-dynamics"] },
};

export function createStaticMapOntology(map = DEFAULT_MAP) {
  return {
    kind: "ontology",
    id: "static-map",
    resolve(term) {
      const key = String(term ?? "");
      if (Object.hasOwn(map, key)) return map[key];
      return { id: key, unit: null, parents: [] };
    },
  };
}
