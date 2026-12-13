/**
 * Overlay host. Dialogs, drawers and action menus mount at `document.body` so
 * a table inside `overflow: auto` cannot clip them. Renders nothing during SSR
 * or the first client paint, which keeps hydration honest.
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
