// recruitmentSourceCopy — §6.1 source/mode/anchor disclosure mapping.
// Pure (no React) so the four exact states can be asserted by node --test.

export type RecruitmentSourceMeta = {
  source?: string | null;
  captureMode?: string | null;
  capturedAt?: string | null;
  companyAnchor?: string | null;
  sourceTool?: string | null;
  sourceToolVersion?: string | null;
  officialApiGated?: boolean;
};

export type RecruitmentSourceNotice = "manualPaste" | "localTool" | "anchorRequired" | "gatedApi";

export function recruitmentSourceNotices(meta: RecruitmentSourceMeta): RecruitmentSourceNotice[] {
  const notices: RecruitmentSourceNotice[] = [];
  if (meta.captureMode === "manual_paste") notices.push("manualPaste");
  if (meta.captureMode === "local_mcp" || meta.captureMode === "local_cli") notices.push("localTool");
  if (meta.companyAnchor === "unresolved") notices.push("anchorRequired");
  // 未明确 gated 的官方 API 不冒充「已授权」。
  if (meta.officialApiGated === true) notices.push("gatedApi");
  return notices;
}
