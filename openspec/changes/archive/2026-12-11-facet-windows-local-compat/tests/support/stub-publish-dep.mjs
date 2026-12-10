// Support hook for the spawn tests: this working tree ships no node_modules, and
// facet/cli/facet.js has exactly one bare import that only `facet publish` needs
// (@finddatatechnology/run-card). Resolve normally; stub that single specifier
// only when it is genuinely absent. When the package IS installed (CI) the stub
// never engages, so a broken dependency cannot hide behind it.
import { registerHooks } from "node:module";

const PUBLISH_ONLY_DEP = "@finddatatechnology/run-card";
const STUB = "data:text/javascript," + encodeURIComponent("export const validateListing = () => ({ ok: true, errors: [] });");

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier === PUBLISH_ONLY_DEP && err?.code === "ERR_MODULE_NOT_FOUND") {
        return { url: STUB, shortCircuit: true };
      }
      throw err;
    }
  },
});
