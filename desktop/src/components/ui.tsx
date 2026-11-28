import type { LucideIcon } from "lucide-react";
import { motion, useReducedMotion, type HTMLMotionProps } from "motion/react";
import { useEffect, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SPRING_FLOW, SPRING_PANEL, useDroplet } from "../lib/motion";
import { lastPress } from "../lib/pointer";
import { useRefraction } from "../lib/refraction";

type Variant = "primary" | "outline" | "ghost" | "danger" | "phosphor";
type Size = "sm" | "md";

const VARIANTS: Record<Variant, string> = {
  primary:
    "border-signal bg-signal text-on-signal font-semibold hover:bg-signal-bright hover:border-signal-bright",
  outline: "border-signal/50 bg-transparent text-signal hover:bg-signal/10 hover:border-signal",
  phosphor: "border-phosphor/40 bg-transparent text-phosphor hover:bg-phosphor/10 hover:border-phosphor",
  ghost: "border-line-bright bg-transparent text-ink-dim hover:border-ink-faint hover:text-ink hover:bg-panel-hover",
  danger: "border-alarm/50 bg-transparent text-alarm hover:bg-alarm hover:text-on-signal hover:border-alarm",
};

const SIZES: Record<Size, string> = {
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-3.5 text-[13px]",
};

/** One stroke width for every icon keeps the set looking like a single family. */
export const ICON_STROKE = 1.75;

export function Icon({ icon: Glyph, size = 16, className = "" }: { icon: LucideIcon; size?: number; className?: string }) {
  return <Glyph size={size} strokeWidth={ICON_STROKE} className={`shrink-0 ${className}`} aria-hidden />;
}

export function Button({
  variant = "ghost",
  size = "md",
  icon,
  className = "",
  children,
  ...props
}: HTMLMotionProps<"button"> & { variant?: Variant; size?: Size; icon?: LucideIcon; children?: ReactNode }) {
  const droplet = useDroplet();
  return (
    <motion.button
      {...props}
      {...droplet.handlers}
      style={droplet.style}
      className={`btn inline-flex touch-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-btn)] border transition-colors duration-150 disabled:pointer-events-none disabled:opacity-35 ${SIZES[size]} ${VARIANTS[variant]} ${className}`}
    >
      {icon && <Icon icon={icon} size={size === "sm" ? 13 : 15} />}
      {children}
    </motion.button>
  );
}

/** A square button that is only an icon; `label` is its tooltip and accessible name. */
export function IconButton({
  icon,
  label,
  variant = "ghost",
  className = "",
  ...props
}: HTMLMotionProps<"button"> & { icon: LucideIcon; label: string; variant?: Variant }) {
  const droplet = useDroplet(1.3);
  return (
    <motion.button
      {...props}
      {...droplet.handlers}
      style={droplet.style}
      title={label}
      aria-label={label}
      className={`inline-flex h-8 w-8 touch-none items-center justify-center rounded-[var(--radius-btn)] border transition-colors duration-150 disabled:pointer-events-none disabled:opacity-35 ${VARIANTS[variant]} ${className}`}
    >
      <Icon icon={icon} size={15} />
    </motion.button>
  );
}

export function SectionTitle({ children, icon }: { children: ReactNode; icon?: LucideIcon }) {
  return (
    <h2 className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-ink-dim">
      {icon ? <Icon icon={icon} size={15} /> : <span className="term-only">{">"}</span>}
      {children}
    </h2>
  );
}

/** Translucent without blur, so it is safe in long lists; big surfaces use `.glass` instead. */
export function Card({
  active = false,
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement> & { active?: boolean }) {
  return (
    <div
      {...props}
      className={`glass-card rounded-[var(--radius-lg)] transition-colors duration-150 ${active ? "border-signal/60 bg-signal/10" : "hover:bg-panel-raised"} ${className}`}
    />
  );
}

/** An empty list says so in one line where the content would be, with the next step beside it. */
export function EmptyState({ icon, title, hint, action }: { icon: LucideIcon; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 px-1 py-4">
      <Icon icon={icon} size={18} className="mt-0.5 text-ink-faint" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-ink">{title}</p>
        {hint && <p className="mt-0.5 max-w-xl text-xs text-ink-dim">{hint}</p>}
        {action && <div className="mt-2.5">{action}</div>}
      </div>
    </div>
  );
}

export function Notice({ icon, text, children }: { icon: LucideIcon; text: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 px-2 py-3 text-sm text-ink-dim">
      <Icon icon={icon} size={16} className="text-ink-faint" />
      <span className="flex-1">{text}</span>
      {children}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} />;
}

export function RowSkeletons({ count = 6, icon = 44 }: { count?: number; icon?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex gap-3 p-2.5">
          {icon > 0 && <div style={{ width: icon, height: icon }} className="skeleton shrink-0" />}
          <div className="flex-1 space-y-2 py-1">
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-2.5 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const percent = total > 0 ? Math.min(100, (done / total) * 100) : null;
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-panel-raised">
      {percent === null ? (
        <div className="skeleton h-full w-full rounded-full opacity-70" />
      ) : (
        <div
          className="h-full rounded-full bg-phosphor transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      )}
    </div>
  );
}

export function Modal({ children, onClose, width = 560 }: { children: ReactNode; onClose: () => void; width?: number }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const reduce = useReducedMotion();
  const [origin] = useState(() => ({ x: lastPress.x - window.innerWidth / 2, y: lastPress.y - window.innerHeight / 2 }));
  const glass = useRefraction<HTMLDivElement>({ blur: 16, strength: 58, band: 32 });
  // A portal keeps the overlay full-window even inside a card that is transformed on hover
  // (a transformed ancestor becomes the containing block of position: fixed).
  return createPortal(
    <div className="fixed inset-0 z-50 flex animate-fade items-center justify-center bg-void/45" onMouseDown={onClose}>
      {glass.filter}
      <motion.div
        ref={glass.ref}
        role="dialog"
        className="glass-strong max-h-[82vh] overflow-y-auto rounded-[var(--radius-pane)] p-5"
        style={{ width, ...glass.style }}
        initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.12, x: origin.x, y: origin.y }}
        animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
        transition={SPRING_PANEL}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </motion.div>
    </div>,
    document.body,
  );
}

/** Dialog heading: the terminal prompt only shows in the console theme. */
export function DialogTitle({ children, tone = "signal", icon }: { children: ReactNode; tone?: "signal" | "alarm"; icon?: LucideIcon }) {
  return (
    <h2 className={`mb-2 flex items-center gap-2 text-[15px] font-semibold uppercase tracking-[0.12em] ${tone === "alarm" ? "text-alarm" : "text-ink"}`}>
      {icon ? <Icon icon={icon} size={17} /> : <span className="term-only">{">"}</span>}
      <span>{children}</span>
    </h2>
  );
}

export function ModIcon({ src, size = 40 }: { src: string; size?: number }) {
  const radius = Math.round(size / 4.5);
  if (!src) {
    return <div className="shrink-0 border border-line bg-panel-raised" style={{ width: size, height: size, borderRadius: radius }} />;
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      className="shrink-0 border border-line bg-panel-raised object-cover"
      style={{ width: size, height: size, borderRadius: radius }}
    />
  );
}

export function Tag({ tone, children }: { tone: "signal" | "phosphor" | "alarm" | "dim"; children: ReactNode }) {
  const tones = {
    signal: "border-signal/35 text-signal bg-signal/8",
    phosphor: "border-phosphor/30 text-phosphor bg-transparent",
    alarm: "border-alarm/35 text-alarm bg-alarm/8",
    dim: "border-line-bright text-ink-dim bg-transparent",
  };
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-tag)] border px-1.5 text-[10.5px] leading-4 uppercase tracking-wide ${tones[tone]}`}>{children}</span>
  );
}

/** iOS-style switch with a label and an optional hint under it. */
export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors duration-300 ${
          checked ? "border-signal bg-signal" : "border-line-bright bg-panel-raised"
        }`}
      >
        <motion.span
          layout
          transition={SPRING_FLOW}
          whileTap={{ width: 24 }}
          className="absolute top-0.5 h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_4px_rgb(0_0_0/0.35)]"
          style={checked ? { right: 2 } : { left: 2 }}
        />
      </button>
      <button type="button" className="min-w-0 text-left" onClick={() => onChange(!checked)}>
        <span className="block text-sm text-ink">{label}</span>
        {hint && <span className="block text-xs text-ink-dim">{hint}</span>}
      </button>
    </div>
  );
}
