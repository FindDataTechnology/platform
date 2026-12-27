// Declarative storyboard / caption / motion renderer (story us-vg-declarative-cut).
//
// Public API:
//   renderProject({ projectPath, outDir })  -> real video + manifest
//   prepareProject(source, { file, rootDir }) -> parse + preflight resources
//   parseProjectDeclaration(source, { file }) -> JS + declaration line map
//   MissingResourceError / DeclarationError / DeclarationSyntaxError

export {
  AviWriter,
} from "./avi.js";
export {
  DEFAULT_FONT,
  FONT_SCHEMA,
  drawText,
  normalizeFontDeclaration,
} from "./font.js";
export {
  DeclarationSyntaxError,
  jsonPointer,
  lineForPointer,
  parseJsonWithLines,
} from "./json-lines.js";
export {
  decodeImage,
  formatColor,
  parseColor,
} from "./media.js";
export {
  DeclarationError,
  MANIFEST_SCHEMA,
  MissingResourceError,
  PROJECT_SCHEMA,
  parseProjectDeclaration,
  prepareProject,
} from "./project.js";
export {
  OUTPUT_MANIFEST_NAME,
  OUTPUT_VIDEO_NAME,
  buildRenderPlan,
  motionStateAt,
  renderProject,
} from "./render.js";