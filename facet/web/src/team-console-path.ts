// Pure pathname → team-slug parsing for the path-addressed team console
// (`/t/<slug>`). Lives in its own tiny module so the facet shell entry
// (App.tsx) can decide "is this a share page?" without statically importing
// TeamConsoleView and its console/conversation chunks — those load lazily
// only when the path really matches.
export function slugFromPath(pathname: string): string | null {
  const match = /^\/t\/([^/?#]+)\/?$/.exec(pathname);
  return match ? decodeURIComponent(match[1]) : null;
}
