import { openUrl } from "@tauri-apps/plugin-opener";
import DOMPurify from "dompurify";

/** Package readmes and changelogs are third-party HTML: sanitized, and links open in the system browser. */
export function SafeHtml({ html, className = "" }: { html: string; className?: string }) {
  const clean = DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "iframe"] });
  return (
    <div
      className={`readme ${className}`}
      onClick={(event) => {
        const link = (event.target as HTMLElement).closest("a");
        if (!link) return;
        event.preventDefault();
        if (link.href.startsWith("http")) openUrl(link.href);
      }}
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}
