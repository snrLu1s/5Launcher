import type { ComponentProps, HTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "outline" | "ghost" | "danger" | "phosphor";
type Size = "sm" | "md";

const VARIANTS: Record<Variant, string> = {
  primary:
    "border-signal bg-signal text-void font-bold hover:bg-signal-bright hover:border-signal-bright hover:shadow-[0_0_18px_rgb(255_138_0/0.55)]",
  outline: "border-signal/70 text-signal hover:bg-signal/15 hover:border-signal hover:shadow-[0_0_14px_rgb(255_138_0/0.3)]",
  phosphor: "border-phosphor/60 text-phosphor hover:bg-phosphor/12 hover:border-phosphor hover:shadow-[0_0_14px_rgb(92_255_143/0.3)]",
  ghost: "border-line-bright text-ink-dim hover:border-ink-dim hover:text-ink hover:bg-panel-hover",
  danger: "border-alarm/70 text-alarm hover:bg-alarm hover:text-void hover:shadow-[0_0_14px_rgb(255_79_61/0.45)]",
};

const SIZES: Record<Size, string> = {
  sm: "px-2.5 py-1 text-[11px]",
  md: "px-3.5 py-1.5 text-xs",
};

export function Button({
  variant = "ghost",
  size = "md",
  className = "",
  ...props
}: ComponentProps<"button"> & { variant?: Variant; size?: Size }) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 border uppercase tracking-[0.16em] transition-all duration-150 active:translate-y-px disabled:pointer-events-none disabled:opacity-35 ${SIZES[size]} ${VARIANTS[variant]} ${className}`}
    />
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mb-3 text-xs font-bold uppercase tracking-[0.3em] text-signal glow">{`> ${children}`}</h2>;
}

export function Card({
  active = false,
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement> & { active?: boolean }) {
  return (
    <div
      {...props}
      className={`border transition-colors duration-150 ${
        active ? "border-signal/70 bg-signal/10" : "border-line bg-panel hover:border-line-bright hover:bg-panel-raised"
      } ${className}`}
    />
  );
}

export function EmptyState({ icon, title, hint, action }: { icon: string; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex animate-enter flex-col items-center px-6 py-16 text-center">
      <pre className="mb-4 text-2xl leading-none text-signal/80 glow">{icon}</pre>
      <p className="text-base text-ink">{title}</p>
      {hint && <p className="mt-2 max-w-md text-sm text-ink-dim">{hint}</p>}
      {action && <div className="mt-5">{action}</div>}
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
        <div key={index} className="flex gap-3 border border-line/60 p-3">
          <div style={{ width: icon, height: icon }} className="skeleton shrink-0" />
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
    <div className="h-2 w-full overflow-hidden border border-phosphor/40 bg-void">
      {percent === null ? (
        <div className="skeleton h-full w-full opacity-70" />
      ) : (
        <div
          className="h-full bg-phosphor shadow-[0_0_10px_rgb(92_255_143/0.6)] transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      )}
    </div>
  );
}

export function Modal({ children, onClose, width = 560 }: { children: ReactNode; onClose: () => void; width?: number }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-void/75 backdrop-blur-[2px]"
      onMouseDown={onClose}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      <div
        role="dialog"
        className="max-h-[80vh] animate-enter overflow-y-auto border border-signal/70 bg-panel p-6 shadow-[0_0_40px_rgb(255_138_0/0.18)]"
        style={{ width }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export function ModIcon({ src, size = 40 }: { src: string; size?: number }) {
  if (!src) {
    return <div className="shrink-0 border border-line bg-panel-raised" style={{ width: size, height: size }} />;
  }
  return (
    <img src={src} alt="" loading="lazy" className="shrink-0 border border-line bg-panel-raised" style={{ width: size, height: size }} />
  );
}

export function Tag({ tone, children }: { tone: "signal" | "phosphor" | "alarm" | "dim"; children: ReactNode }) {
  const tones = {
    signal: "border-signal/50 text-signal bg-signal/10",
    phosphor: "border-phosphor/50 text-phosphor bg-phosphor/10",
    alarm: "border-alarm/50 text-alarm bg-alarm/10",
    dim: "border-line-bright text-ink-dim",
  };
  return <span className={`border px-1.5 text-[10px] uppercase tracking-wider ${tones[tone]}`}>{children}</span>;
}
