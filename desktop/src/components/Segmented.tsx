import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./ui";

export interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  badge?: ReactNode;
}

/**
 * Tabs with one highlight that slides (with a little spring) to the active tab instead of
 * jumping, the way iOS segmented controls do.
 */
export function Segmented<T extends string>({
  items,
  value,
  onChange,
  size = "md",
}: {
  items: Segment<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
}) {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      const button = refs.current.get(value);
      if (button) setPill({ left: button.offsetLeft, width: button.offsetWidth });
    };
    measure();
    const observer = new ResizeObserver(measure);
    refs.current.forEach((button) => observer.observe(button));
    return () => observer.disconnect();
  }, [value, items]);

  const height = size === "sm" ? "h-8 text-xs" : "h-10 text-[13px]";
  return (
    <div role="tablist" className="relative flex items-center gap-0.5">
      {pill && (
        <span
          aria-hidden
          className="absolute top-0 rounded-full border border-signal/35 bg-signal/14 shadow-[inset_0_1px_0_var(--glass-highlight)] transition-[left,width] duration-500 ease-[var(--ease-spring)]"
          style={{ left: pill.left, width: pill.width, height: "100%" }}
        />
      )}
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(element) => {
              if (element) refs.current.set(item.value, element);
              else refs.current.delete(item.value);
            }}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={`press relative z-10 inline-flex items-center gap-2 rounded-full px-4 font-semibold uppercase tracking-[0.14em] ${height} ${
              active ? "text-signal glow" : "text-ink-dim hover:text-ink"
            }`}
          >
            {item.icon && <Icon icon={item.icon} size={size === "sm" ? 14 : 16} />}
            {item.label}
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}
