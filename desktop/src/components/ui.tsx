import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "ghost" | "danger" | "phosphor";

const VARIANTS: Record<Variant, string> = {
  primary: "border-signal text-signal hover:bg-signal hover:text-void",
  phosphor: "border-phosphor-dim text-phosphor hover:bg-phosphor hover:text-void",
  ghost: "border-line text-ink-dim hover:border-ink-dim hover:text-ink",
  danger: "border-alarm/60 text-alarm hover:bg-alarm hover:text-void",
};

export function Button({
  variant = "ghost",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...props}
      className={`border px-3 py-1 text-xs uppercase tracking-widest transition-colors disabled:pointer-events-none disabled:opacity-40 ${VARIANTS[variant]} ${className}`}
    />
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mb-3 text-xs uppercase tracking-[0.3em] text-signal glow">{`> ${children}`}</h2>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-ink-dim">{children}</p>;
}

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const percent = total > 0 ? Math.min(100, (done / total) * 100) : null;
  return (
    <div className="h-2 w-full border border-phosphor-dim bg-void">
      <div
        className={`h-full bg-phosphor ${percent === null ? "w-1/3 animate-pulse" : ""}`}
        style={percent === null ? undefined : { width: `${percent}%` }}
      />
    </div>
  );
}

export function Modal({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-void/80" onMouseDown={onClose}>
      <div
        className="max-h-[80vh] w-[560px] overflow-y-auto border border-signal-dim bg-panel p-5 shadow-[0_0_30px_rgb(255_138_30/0.15)]"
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
  return <img src={src} alt="" loading="lazy" className="shrink-0 border border-line" style={{ width: size, height: size }} />;
}
