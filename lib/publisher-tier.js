// Publisher tier (surface-publisher-type-and-vendor-tier) — the ONE place
// official|vendor|community is derived, so /api/packs, marketplace.json and
// catalog.json can never disagree.
//   official = author is on the deployment's OFFICIAL_AUTHOR_EMAILS roster —
//     authors cannot self-declare; an empty roster means everyone is community.
//   vendor   = the version carries a vendor stamp whose slug resolves to a
//     live vendor_profiles row (attributionName already nulls dead slugs, so
//     a removed profile degrades to community rather than impersonating one).
//   community = the rest.
export function publisherOf({ authorEmail, vendor }, officialAuthors = []) {
  const email = String(authorEmail ?? "").trim().toLowerCase();
  const roster = (Array.isArray(officialAuthors) ? officialAuthors : [])
    .map((e) => String(e).trim().toLowerCase())
    .filter(Boolean);
  if (email && roster.includes(email)) return { type: "official" };
  if (vendor && typeof vendor?.slug === "string" && vendor.slug) {
    return {
      type: "vendor",
      vendorSlug: vendor.slug,
      vendorName: typeof vendor.name === "string" && vendor.name ? vendor.name : vendor.slug,
    };
  }
  return { type: "community" };
}