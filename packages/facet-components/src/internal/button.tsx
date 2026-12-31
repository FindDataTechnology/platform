/**
 * The one button. Internal — not exported from the package root, because hosts
 * have their own Button and should keep using it for their own chrome. Every
 * facet component that needs a button uses this one so that `--fc-*` variables
 * reach all of them consistently.
 *
 * `forwardRef` is deliberate: the package supports React 18, where a `ref` on a
 * function component is still not a plain prop.
 */

import { forwardRef } from "react";
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";
import { Icon } from "./icons";
import { useFocus, useHover } from "./interaction";
import { CONTROL_RESET, FOCUS_RING, font, mergeStyle, radius, sp, v } from "./theme";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive";
export type ButtonSize = "sm" | "md";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  loading?: boolean;
  fullWidth?: boolean;
  testId?: string;
  type?: "button" | "submit" | "reset";
}

interface Palette {
  bg: string;
  hoverBg: string;
  fg: string;
  border: string;
}

function palette(variant: ButtonVariant): Palette {
  switch (variant) {
    case "primary":
      return {
        bg: v("color-primary"),
        hoverBg: v("color-primary-hover"),
        fg: v("color-primary-fg"),
        border: "transparent",
      };
    case "destructive":
      return {
        bg: v("color-destructive"),
        hoverBg: v("color-destructive-hover"),
        fg: v("color-destructive-fg"),
        border: "transparent",
      };
    case "ghost":
      return {
        bg: "transparent",
        hoverBg: v("color-surface-hover"),
        fg: v("color-text"),
        border: "transparent",
      };
    default:
      return {
        bg: v("color-surface"),
        hoverBg: v("color-surface-hover"),
        fg: v("color-text"),
        border: v("color-border-strong"),
      };
  }
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    icon,
    loading = false,
    fullWidth = false,
    testId,
    type = "button",
    disabled,
    children,
    style,
    ...rest
  },
  ref
) {
  const [hovered, hoverHandlers] = useHover(disabled || loading);
  const [focused, focusHandlers] = useFocus();
  const colors = palette(variant);
  const height = size === "sm" ? "var(--fc-control-height-sm)" : "var(--fc-control-height)";
  const paddingX = size === "sm" ? sp(1) : `var(--fc-control-padding-x)`;

  const base: CSSProperties = {
    ...CONTROL_RESET,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: sp(0.75),
    height,
    padding: `0 ${paddingX}`,
    borderRadius: radius(1),
    border: `1px solid ${colors.border}`,
    background: hovered ? colors.hoverBg : colors.bg,
    color: colors.fg,
    cursor: disabled || loading ? "not-allowed" : "pointer",
    opacity: disabled ? 0.55 : 1,
    transition: "background var(--fc-transition), border-color var(--fc-transition)",
    whiteSpace: "nowrap",
    width: fullWidth ? "100%" : undefined,
    ...font(size === "sm" ? "sm" : "md", 500),
    ...(focused ? FOCUS_RING : null),
  };

  return (
    <button
      {...rest}
      {...hoverHandlers}
      {...focusHandlers}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      data-fc="button"
      data-variant={variant}
      data-testid={testId}
      aria-busy={loading || undefined}
      style={mergeStyle(base, style)}
    >
      {loading ? (
        <Icon
          name="spinner"
          size={14}
          style={{ animation: "fc-spin var(--fc-motion-duration, 150ms) linear infinite" }}
        />
      ) : (
        icon
      )}
      {children}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, "fullWidth"> {
  /** Accessible name; required because the content is a glyph. */
  label: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = "sm", ...rest },
  ref
) {
  return (
    <Button
      {...rest}
      ref={ref}
      size={size}
      variant={rest.variant ?? "ghost"}
      aria-label={label}
      title={label}
      style={mergeStyle(
        {
          padding: 0,
          width: size === "sm" ? "var(--fc-control-height-sm)" : "var(--fc-control-height)",
        },
        rest.style
      )}
    />
  );
});
