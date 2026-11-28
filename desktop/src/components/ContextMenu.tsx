import { Check, ChevronRight, Ellipsis, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { create } from "zustand";
import { motion } from "motion/react";
import i18n from "../i18n";
import { SPRING_PANEL } from "../lib/motion";
import { useRefraction } from "../lib/refraction";
import { Icon } from "./ui";

export type MenuItem =
  | { separator: true }
  | {
      separator?: false;
      label: string;
      icon?: LucideIcon;
      /** Shows a check mark, e.g. for the current version in a list. */
      checked?: boolean;
      danger?: boolean;
      disabled?: boolean;
      /** Why it is disabled, or a keyboard shortcut; shown as a tooltip. */
      title?: string;
      /** Small text on the right, e.g. a shortcut. */
      hint?: string;
      /** Keeps the menu open and swaps in these items instead (the "Show more" entry). */
      expand?: MenuItem[];
      onSelect?: () => void;
      children?: MenuItem[];
    };

const MARGIN = 6;
/** p-1.5 on both sides plus the 1px border. */
const MENU_CHROME = 14;

type ActionItem = Exclude<MenuItem, { separator: true }>;

interface MenuState {
  menu: { x: number; y: number; items: MenuItem[] } | null;
  open: (x: number, y: number, items: MenuItem[], more?: MenuItem[]) => void;
  close: () => void;
}

export const useContextMenu = create<MenuState>((set) => ({
  menu: null,
  open: (x, y, items, more) => set({ menu: { x, y, items: more ? withMore(items, more) : items } }),
  close: () => set({ menu: null }),
}));

/** A short menu ending in "Show more", like the Windows 11 context menu. */
function withMore(items: MenuItem[], more: MenuItem[]): MenuItem[] {
  return [...items, { separator: true }, { label: i18n.t("menu.more"), icon: Ellipsis, hint: "Shift+F10", expand: more }];
}

/**
 * Builds the items lazily so menus always reflect the latest data. With `buildMore` the menu opens
 * short and expands on request; Shift+right-click opens the full list straight away.
 */
export function contextMenuHandler(build: () => MenuItem[], buildMore?: () => MenuItem[]) {
  return (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const { open } = useContextMenu.getState();
    if (buildMore && event.shiftKey) open(event.clientX, event.clientY, buildMore());
    else open(event.clientX, event.clientY, build(), buildMore?.());
  };
}

function isAction(item: MenuItem): item is ActionItem {
  return !item.separator;
}

export function ContextMenuHost() {
  const { menu, close } = useContextMenu();

  useEffect(() => {
    if (!menu) return;
    const onBlur = () => close();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, close]);

  if (!menu) return null;
  return (
    <div
      className="fixed inset-0 z-[60]"
      onMouseDown={close}
      onContextMenu={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <MenuList key={`${menu.x}:${menu.y}`} items={menu.items} x={menu.x} y={menu.y} onDone={close} onBack={close} autoFocus />
    </div>
  );
}

function MenuList({
  items: initialItems,
  x,
  y,
  onDone,
  onBack,
  autoFocus,
}: {
  items: MenuItem[];
  x: number;
  y: number;
  onDone: () => void;
  onBack: () => void;
  autoFocus: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState(initialItems);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const glass = useRefraction<HTMLDivElement>({ blur: 16, strength: 48, band: 26, ref });
  const [position, setPosition] = useState({ left: x, top: y });
  const firstEnabled = items.findIndex((item) => isAction(item) && !item.disabled);
  const [active, setActive] = useState(autoFocus ? firstEnabled : -1);
  const [openSubmenu, setOpenSubmenu] = useState<number | null>(null);
  const [submenuFromKeyboard, setSubmenuFromKeyboard] = useState(false);
  const openWith = (index: number | null, keyboard: boolean) => {
    setOpenSubmenu(index);
    setSubmenuFromKeyboard(keyboard);
  };

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // offsetWidth ignores the opening scale animation; the bounding box would be a third of the size.
    const width = element.offsetWidth;
    // Measured from the list itself: after "Show more" the menu still has its old height for a frame.
    const height = fittedHeight();
    setPosition({
      left: x + width + MARGIN > window.innerWidth ? Math.max(MARGIN, x - width) : x,
      top: y + height + MARGIN > window.innerHeight ? Math.max(MARGIN, window.innerHeight - height - MARGIN) : y,
    });
    if (autoFocus) element.focus();
  }, [x, y, autoFocus, items]);

  /** The list plus padding and border, capped at the window; a taller list scrolls inside the menu. */
  const fittedHeight = () => Math.min((inner.current?.offsetHeight ?? 0) + MENU_CHROME, window.innerHeight - MARGIN * 2);

  const expand = (more: MenuItem[]) => {
    // Grow from the current height to the new one instead of jumping.
    setHeight(ref.current?.offsetHeight);
    setItems(more);
    setActive(-1);
    openWith(null, false);
    requestAnimationFrame(() => setHeight(fittedHeight()));
  };

  const move = (step: number) => {
    if (items.length === 0) return;
    let next = active;
    for (let i = 0; i < items.length; i++) {
      next = (next + step + items.length) % items.length;
      const item = items[next];
      if (isAction(item) && !item.disabled) break;
    }
    setActive(next);
  };

  const activate = (index: number) => {
    const item = items[index];
    if (!isAction(item) || item.disabled) return;
    if (item.expand) {
      expand(item.expand);
      return;
    }
    if (item.children) {
      setActive(index);
      openWith(index, true);
      return;
    }
    onDone();
    item.onSelect?.();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (openSubmenu !== null) return;
    if (event.key === "F10" && event.shiftKey) {
      const more = items.find((item) => isAction(item) && item.expand);
      if (more && isAction(more) && more.expand) {
        event.preventDefault();
        expand(more.expand);
      }
      return;
    }
    const handlers: Record<string, () => void> = {
      ArrowDown: () => move(1),
      ArrowUp: () => move(-1),
      Home: () => setActive(firstEnabled),
      Enter: () => activate(active),
      " ": () => activate(active),
      ArrowRight: () => {
        const item = items[active];
        if (item && isAction(item) && item.children) openWith(active, true);
      },
      ArrowLeft: onBack,
      Escape: onDone,
    };
    const handler = handlers[event.key];
    if (!handler) return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };

  const submenuItem = openSubmenu !== null ? items[openSubmenu] : null;
  const submenuAnchor = openSubmenu !== null ? inner.current?.children[openSubmenu]?.getBoundingClientRect() : undefined;

  return (
    <>
      {glass.filter}
      <motion.div
        ref={ref}
        role="menu"
        initial={{ opacity: 0, scale: 0.35, borderRadius: 40 }}
        animate={{ opacity: 1, scale: 1, borderRadius: 14 }}
        transition={SPRING_PANEL}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        className="glass-strong menu fixed min-w-56 overflow-y-auto overflow-x-hidden p-1.5 outline-none"
        style={{
          left: position.left,
          top: position.top,
          height,
          maxHeight: `calc(100vh - ${MARGIN * 2}px)`,
          transition: "height 160ms var(--ease-out), top 160ms var(--ease-out)",
          transformOrigin: `${x - position.left}px ${y - position.top}px`,
          ...glass.style,
        }}
      >
        <div ref={inner}>
        {items.map((item, index) =>
          isAction(item) ? (
            <button
              key={index}
              role="menuitem"
              aria-disabled={item.disabled}
              title={item.title}
              onMouseMove={() => {
                if (active === index) return;
                setActive(index);
                openWith(item.children ? index : null, false);
                if (!item.children) ref.current?.focus();
              }}
              onClick={() => activate(index)}
              className={`flex w-full items-center gap-2.5 rounded-[var(--radius-item)] px-2.5 py-1.5 text-left text-[13px] transition-colors duration-100 aria-disabled:opacity-40 ${
                item.disabled
                  ? "text-ink"
                  : active === index
                  ? item.danger
                    ? "bg-alarm text-on-signal"
                    : "bg-signal/18 text-signal"
                  : item.danger
                    ? "text-alarm"
                    : "text-ink"
              }`}
            >
              <span className="flex w-4 justify-center opacity-85">{item.icon && <Icon icon={item.icon} size={15} />}</span>
              <span className="flex-1">{item.label}</span>
              {item.hint && <span className="text-[11px] text-ink-faint">{item.hint}</span>}
              {item.checked && <Icon icon={Check} size={14} className="text-phosphor" />}
              {item.children && <Icon icon={ChevronRight} size={14} className="opacity-70" />}
            </button>
          ) : (
            <div key={index} className="mx-2 my-1 border-t border-line" />
          ),
        )}
        </div>
      </motion.div>
      {submenuItem && isAction(submenuItem) && submenuItem.children && submenuAnchor && (
        <MenuList
          key={openSubmenu}
          items={submenuItem.children}
          x={submenuAnchor.right + 2}
          y={submenuAnchor.top - 5}
          onDone={onDone}
          onBack={() => {
            setOpenSubmenu(null);
            ref.current?.focus();
          }}
          autoFocus={submenuFromKeyboard}
        />
      )}
    </>
  );
}
