// NavMenu.tsx — 主行里「一组入口」的菜单形态。
//
// 为什么需要它：IA 收紧后，一组里仍有多个去处（能力目录 / 能力看板；素材目录 /
// 市场 / 领域方案 / 方案对象；控制台九项）。把它们全都摊进主行，会让主行重新变成
// 旧的那种「实现顺序列表」；把它们藏进账号菜单，又会把一个团队级工作面塞进个人
// 设置里——两处都错。
//
// 行为与账号菜单同纪律：点外部/按 Esc 关闭，aria-haspopup/aria-expanded 可读，
// 当前视图所在项 aria-current。面板左对齐且有视口夹取，窄屏不会被切掉首字。
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NavEntry } from "./nav-model";

const PANEL_GUTTER = 8;

/** 面板左边界：优先贴齐 chip，右侧放不下就右对齐，最后夹在视口里。 */
export function navMenuLeft(chip: { left: number; right: number; width: number }, panelWidth: number, viewportWidth: number): number {
  const rightAligned = chip.right - panelWidth;
  if (rightAligned >= PANEL_GUTTER) return rightAligned;
  const leftAligned = chip.left;
  if (leftAligned + panelWidth <= viewportWidth - PANEL_GUTTER) return leftAligned;
  return Math.max(PANEL_GUTTER, viewportWidth - panelWidth - PANEL_GUTTER);
}

export interface NavMenuProps {
  label: string;
  testId: string;
  items: NavEntry[];
  /** 当前视图所属的导航 id（用于点亮）。 */
  activeId: string | null;
  /** 点父项或子项：由宿主 go() 写 hash。 */
  onSelect: (item: NavEntry) => void;
  /** 无障碍说明（例如「更多工作面」）。 */
  hint?: string;
  /** 视觉位置：主行（默认）或右侧控制台（ghost）。 */
  tone?: "primary" | "ghost";
  /** 面板宽度，px。子项文字长短不同，宿主按组传。 */
  panelWidth?: number;
}

export function NavMenu({ label, testId, items, activeId, onSelect, hint, tone = "primary", panelWidth = 224 }: NavMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = activeId !== null && items.some((item) => item.id === activeId || (item.children ?? []).some((c) => c.id === activeId));
  const toneClass =
    tone === "ghost"
      ? "border-transparent text-muted-foreground hover:text-foreground"
      : active
        ? "border-primary text-primary"
        : "border-transparent text-muted-foreground hover:text-foreground";

  return (
    <div className="relative shrink-0" ref={wrapRef}>
      <button
        type="button"
        ref={chipRef}
        data-testid={testId}
        title={hint ?? label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-current={active ? "page" : undefined}
        onClick={() => {
          if (open) {
            setOpen(false);
            return;
          }
          const chip = chipRef.current?.getBoundingClientRect();
          const wrapper = wrapRef.current?.getBoundingClientRect();
          if (chip && wrapper) {
            setLeft(navMenuLeft(chip, panelWidth, document.documentElement.clientWidth) - wrapper.left);
          }
          setOpen(true);
        }}
        className={`flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-sm font-medium transition-colors md:px-3 md:py-1.5 ${
          tone === "ghost" ? "border border-transparent" : "border-b-2"
        } ${toneClass}`}
      >
        <span>{label}</span>
        <svg
          aria-hidden
          viewBox="0 0 12 12"
          className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          role="menu"
          data-testid={`${testId}-panel`}
          style={{ left, width: panelWidth }}
          className="absolute z-30 mt-1 rounded-md border border-border bg-background p-1 shadow-sm"
        >
          {items.map((item) => (
            <button
              key={`${item.id}-${item.hash}`}
              type="button"
              role="menuitem"
              data-testid={`${item.testId}-menu-item`}
              aria-current={activeId === item.id ? "page" : undefined}
              onClick={() => {
                setOpen(false);
                onSelect(item);
              }}
              className={`block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted ${
                activeId === item.id ? "text-primary" : ""
              }`}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default NavMenu;
