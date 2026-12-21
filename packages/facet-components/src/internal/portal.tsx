/**
 * Overlay host for the surfaces Base UI does not own yet.
 *
 * Dialogs and action menus no longer mount through this module: since
 * `component-library-base-ui` (design D2) their portal, backdrop, focus scope
 * and `Esc`/focus-return live in `@base-ui/react/dialog` and
 * `@base-ui/react/menu`. `Portal` remains for the master-detail drawer, which
 * is not a Base UI primitive yet and still mounts at `document.body` so a table
 * inside `overflow: auto` cannot clip it. Renders nothing during SSR or the
 * first client paint, which keeps hydration honest.
 */

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { canUseDOM } from "./dom";

export interface PortalProps {
  children: ReactNode;
  /** Mount target; defaults to `document.body`. */
  container?: Element | null;
}

export function Portal({ children, container }: PortalProps): ReactNode {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || !canUseDOM()) return null;
  return createPortal(children, container ?? document.body);
}
