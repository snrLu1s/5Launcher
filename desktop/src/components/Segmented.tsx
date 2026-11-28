import type { LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { useId, type ReactNode } from "react";
import { SPRING_FLOW, useDroplet } from "../lib/motion";
import { Icon } from "./ui";

export interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  badge?: ReactNode;
}

/**
 * Tabs with one highlight that flows to the active tab: a shared layout element, so Motion
 * animates it from the old tab's box to the new one on a spring and it overshoots a little,
 * like a drop of liquid settling.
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
  const group = useId();
  return (
    <div role="tablist" className="flex items-center gap-0.5">
      {items.map((item) => (
        <SegmentButton key={item.value} group={group} item={item} active={item.value === value} size={size} onSelect={() => onChange(item.value)} />
      ))}
    </div>
  );
}

function SegmentButton<T extends string>({
  group,
  item,
  active,
  size,
  onSelect,
}: {
  group: string;
  item: Segment<T>;
  active: boolean;
  size: "sm" | "md";
  onSelect: () => void;
}) {
  const droplet = useDroplet(0.6);
  const height = size === "sm" ? "h-8 text-xs" : "h-10 text-[13px]";
  return (
    <motion.button
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      {...droplet.handlers}
      style={droplet.style}
      className={`relative isolate inline-flex touch-none items-center gap-2 rounded-[var(--radius-btn)] px-3 font-semibold uppercase tracking-[0.1em] transition-colors duration-150 ${height} ${
        active ? "text-signal" : "text-ink-dim hover:text-ink"
      }`}
    >
      {active && (
        <motion.span
          layoutId={`segment-${group}`}
          transition={SPRING_FLOW}
          className="liquid-pill absolute inset-0 -z-10 rounded-[var(--radius-btn)]"
        />
      )}
      {item.icon && <Icon icon={item.icon} size={size === "sm" ? 14 : 16} />}
      {item.label}
      {item.badge}
    </motion.button>
  );
}
