import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * Displacement map for one pane: red shifts pixels sideways, green up and down, 128 means "stay".
 * The ramps live in a band of `band` pixels along each edge and are flat inside it, so the rim
 * bends and slightly magnifies what is behind it like the thick edge of a lens, while the middle,
 * where text sits, is left alone.
 */
function displacementMap(width: number, height: number, band: number) {
  const ramp = (id: string, size: number, horizontal: boolean) => {
    const edge = Math.min(45, (band / size) * 100);
    const color = (value: number) => (horizontal ? `rgb(${value},0,0)` : `rgb(0,${value},0)`);
    const stops: [number, number][] = [
      [0, 255],
      [edge * 0.35, 196],
      [edge, 140],
      [50, 128],
      [100 - edge, 116],
      [100 - edge * 0.35, 60],
      [100, 0],
    ];
    return `<linearGradient id="${id}" x1="0" y1="0" x2="${horizontal ? 1 : 0}" y2="${horizontal ? 0 : 1}">${stops
      .map(([offset, value]) => `<stop offset="${offset.toFixed(2)}%" stop-color="${color(value)}"/>`)
      .join("")}</linearGradient>`;
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<defs>${ramp("h", width, true)}${ramp("v", height, false)}</defs>
<rect width="100%" height="100%" fill="black"/>
<rect width="100%" height="100%" fill="url(#h)"/>
<rect width="100%" height="100%" fill="url(#v)" style="mix-blend-mode:screen"/>
</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

let host: SVGSVGElement | null = null;
function filterHost() {
  if (!host) {
    host = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    host.setAttribute("width", "0");
    host.setAttribute("height", "0");
    host.setAttribute("aria-hidden", "true");
    host.style.position = "absolute";
    document.body.appendChild(host);
  }
  return host;
}

/**
 * Liquid-glass refraction for one large pane. Chromium (WebView2) accepts an SVG filter in
 * `backdrop-filter`; the filter is rebuilt for the pane's exact size so the bent rim is equally
 * wide on every side. Meant for a handful of panes, not for list items.
 */
export function useRefraction<T extends HTMLElement>({
  blur = 10,
  strength = 26,
  band = 22,
  ref: external,
}: { blur?: number; strength?: number; band?: number; ref?: RefObject<T | null> } = {}) {
  const own = useRef<T>(null);
  const ref = external ?? own;
  const id = `lg-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.borderBoxSize?.[0];
      const width = Math.round(box ? box.inlineSize : element.offsetWidth);
      const height = Math.round(box ? box.blockSize : element.offsetHeight);
      setSize((current) => (current && current.width === width && current.height === height ? current : { width, height }));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  const map = useMemo(() => (size ? displacementMap(size.width, size.height, band) : null), [size, band]);

  const filter: ReactNode =
    size && map
      ? createPortal(
          <filter id={id} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feImage href={map} x="0" y="0" width={size.width} height={size.height} preserveAspectRatio="none" result="map" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={strength} xChannelSelector="R" yChannelSelector="G" />
          </filter>,
          filterHost(),
        )
      : null;

  const style: CSSProperties | undefined = size ? { backdropFilter: `blur(${blur}px) url(#${id}) saturate(175%)` } : undefined;
  return { ref, style, filter };
}
