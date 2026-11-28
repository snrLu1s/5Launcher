import type { Profile } from "../api/types";
import { useCover } from "../lib/library";

/** Muted tints for the initials tile, picked by name so a profile keeps its colour. */
const TINTS = ["#c08a2e", "#c0634f", "#5f9a63", "#5a8fa0", "#8a72b0", "#9a8a5a"];

function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.replace(/[^\p{L}\p{N}+]/gu, "").slice(0, 2);
  return (letters || "?").toUpperCase();
}

function tint(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return TINTS[Math.abs(hash) % TINTS.length];
}

/**
 * The profile's picture: the user's own, or a 2×2 of its biggest mods' icons, or its initials
 * while there is nothing to show yet.
 */
export function ProfileCover({ profile, size }: { profile: Profile; size: number | "fill" }) {
  const cover = useCover(profile.id).data;
  const box = size === "fill" ? "aspect-square w-full" : "";
  const style = size === "fill" ? undefined : { width: size, height: size };
  const frame = `cover shrink-0 overflow-hidden rounded-[var(--radius-md)] border border-line ${box}`;

  if (cover?.custom) return <img src={cover.custom} alt="" draggable={false} className={`${frame} object-cover`} style={style} />;
  if (cover && cover.icons.length >= 3) {
    return (
      <div className={`${frame} grid grid-cols-2 grid-rows-2 bg-panel-raised`} style={style}>
        {cover.icons.slice(0, 4).map((icon) => (
          <img key={icon} src={icon} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
        ))}
      </div>
    );
  }
  const color = tint(profile.name);
  const fontSize = size === "fill" ? 28 : Math.round(size * 0.36);
  return (
    <div
      className={`${frame} flex items-center justify-center font-display font-bold`}
      style={{ ...style, color, fontSize, background: `color-mix(in srgb, ${color} 16%, var(--glass-solid))` }}
    >
      {initials(profile.name)}
    </div>
  );
}
