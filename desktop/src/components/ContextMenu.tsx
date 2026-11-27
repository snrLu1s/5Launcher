import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { create } from "zustand";
import { motion } from "motion/react";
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
      onSelect?: () => void;
      children?: MenuItem[];
    };

type ActionItem = Exclude<MenuItem, { separator: true }>;

interface MenuState {
  menu: { x: number; y: number; items: MenuItem[] } | null;
  open: (x: number, y: number, items: MenuItem[]) => void;
  close: () => void;
}

export const useContextMenu = create<MenuState>((set) => ({
  menu: null,
  open: (x, y, items) => set({ menu: { x, y, items } }),
  close: () => set({ menu: null }),
}));

/** Builds the items lazily so menus always reflect the latest data. */
export function contextMenuHandler(build: () => MenuItem[]) {
  return (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    useContextMenu.getState().open(event.clientX, event.clientY, build());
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
  items,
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
    const height = element.offsetHeight;
    const margin = 6;
    setPosition({
      left: x + width + margin > window.innerWidth ? Math.max(margin, x - width) : x,
      top: y + height + margin > window.innerHeight ? Math.max(margin, window.innerHeight - height - margin) : y,
    });
    if (autoFocus) element.focus();
  }, [x, y, autoFocus]);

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
  const submenuAnchor = openSubmenu !== null ? ref.current?.children[openSubmenu]?.getBoundingClientRect() : undefined;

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
        className="glass-strong fixed min-w-56 p-1.5 outline-none"
        style={{ left: position.left, top: position.top, transformOrigin: `${x - position.left}px ${y - position.top}px`, ...glass.style }}
      >
        {items.map((item, index) =>
          isAction(item) ? (
            <button
              key={index}
              role="menuitem"
              disabled={item.disabled}
              onMouseMove={() => {
                if (active === index) return;
                setActive(index);
                openWith(item.children ? index : null, false);
                if (!item.children) ref.current?.focus();
              }}
              onClick={() => activate(index)}
              className={`flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-1.5 text-left text-[13px] transition-colors duration-100 disabled:opacity-35 ${
                active === index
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
              {item.checked && <Icon icon={Check} size={14} className="text-phosphor" />}
              {item.children && <Icon icon={ChevronRight} size={14} className="opacity-70" />}
            </button>
          ) : (
            <div key={index} className="mx-2 my-1 border-t border-line" />
          ),
        )}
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
