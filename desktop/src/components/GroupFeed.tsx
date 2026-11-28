import { Activity, ChevronDown } from "lucide-react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { syncApi } from "../api/sync";
import type { FeedDiff, GroupEvent } from "../api/types";
import { useFeed } from "../lib/feed";
import { formatRelative } from "../lib/format";
import { DiffList } from "./DiffView";
import { Card, Icon, RowSkeletons, SectionTitle } from "./ui";

const AVATAR_COLORS = ["#ff8a00", "#5cff8f", "#7aa2ff", "#ff6fae", "#ffd166", "#b388ff", "#4dd0e1"];

function colorFor(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function Avatar({ id, name }: { id: string; name: string }) {
  const color = colorFor(id);
  return (
    <span
      className="flex h-8 w-8 shrink-0 items-center justify-center border text-sm font-bold uppercase"
      style={{ color, borderColor: `${color}99`, background: `${color}1a` }}
    >
      {[...name.trim()][0] ?? "?"}
    </span>
  );
}

export function GroupFeed({ groupId }: { groupId: string }) {
  const { t } = useTranslation();
  const markSeen = useFeed((state) => state.markSeen);
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const feed = useInfiniteQuery({
    queryKey: ["events", groupId],
    queryFn: ({ pageParam }) => syncApi.events(groupId, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => (last.length ? last[last.length - 1].id : undefined),
    refetchInterval: 5 * 60_000,
  });
  const events = feed.data?.pages.flat() ?? [];
  const newest = events[0]?.id;

  // Looking at the feed is what makes it read.
  useEffect(() => {
    if (newest) markSeen(groupId, newest);
  }, [groupId, newest, markSeen]);

  useEffect(() => {
    const target = sentinel.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && feed.hasNextPage && !feed.isFetchingNextPage) feed.fetchNextPage();
      },
      { root: scroller.current, rootMargin: "120px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [feed]);

  return (
    <Card className="p-5">
      <SectionTitle icon={Activity}>{t("feed.title")}</SectionTitle>
      {feed.isPending && <RowSkeletons count={3} icon={0} />}
      {feed.isSuccess && events.length === 0 && <p className="text-sm text-ink-dim">{t("feed.empty")}</p>}
      <div ref={scroller} className="max-h-[28rem] space-y-1 overflow-y-auto pr-1">
        {events.map((event) => (
          <FeedItem key={event.id} event={event} />
        ))}
        <div ref={sentinel} className="h-1" />
        {feed.isFetchingNextPage && <RowSkeletons count={1} icon={0} />}
      </div>
    </Card>
  );
}

function FeedItem({ event }: { event: GroupEvent }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const published = event.kind === "published" ? event.data : null;

  return (
    <div className="border-b border-line/50 py-2 last:border-0">
      <div className="flex items-start gap-3">
        <Avatar id={event.actorId} name={event.actor} />
        <div className="min-w-0 flex-1 text-sm">
          <span className="font-bold text-ink">{event.actor || t("feed.someone")}</span>{" "}
          <span className="text-ink-dim">{describe(event, t)}</span>
          {published && (
            <button className="mt-0.5 block text-left text-xs text-signal hover:underline" onClick={() => setOpen(!open)}>
              <span className="inline-flex items-center gap-1">
                {summary(published, t) || t("diff.nothing")}
                <Icon icon={ChevronDown} size={13} className={`transition-transform duration-300 ${open ? "rotate-180" : ""}`} />
              </span>
            </button>
          )}
          {published?.message && <div className="mt-0.5 text-xs text-ink">«{published.message}»</div>}
        </div>
        <span className="shrink-0 text-[11px] text-ink-faint" title={new Date(event.createdAt * 1000).toLocaleString()}>
          {formatRelative(event.createdAt)}
        </span>
      </div>
      {open && published && (
        <div className="mt-2 pl-11">
          <DiffList
            diff={{
              added: published.added.map((m) => ({ ...m, sha256: "", enabled: true })),
              removed: published.removed.map((m) => ({ ...m, sha256: "", enabled: true })),
              updated: published.updated,
              toggled: published.toggled,
            }}
            configChanges={published.configs}
          />
          {hidden(published) > 0 && <p className="mt-1 text-xs text-ink-faint">{t("feed.more", { count: hidden(published) })}</p>}
        </div>
      )}
    </div>
  );
}

type T = TFunction;

export function describe(event: GroupEvent, t: T): string {
  switch (event.kind) {
    case "created":
      return t("feed.created", { name: event.data.name });
    case "joined":
      return t("feed.joined");
    case "left":
      return t("feed.left");
    case "removed":
      return t("feed.removed", { name: event.data.targetName });
    case "role":
      return t(event.data.role === "admin" ? "feed.promoted" : "feed.demoted", { name: event.data.targetName });
    case "published":
      return t("feed.published", { rev: event.data.rev });
    case "proposed":
      return t("feed.proposed", { id: event.data.packageId, version: event.data.version });
    case "resolved":
      return t(event.data.approved ? "feed.approved" : "feed.rejected", {
        id: event.data.packageId,
        up: event.data.up,
        down: event.data.down,
      });
  }
}

function summary(diff: FeedDiff, t: T) {
  const { counts } = diff;
  return [
    counts.added && t("diff.added", { count: counts.added }),
    counts.removed && t("diff.removed", { count: counts.removed }),
    counts.updated && t("diff.updated", { count: counts.updated }),
    counts.toggled && t("diff.toggled", { count: counts.toggled }),
    counts.configs && t("diff.configs", { count: counts.configs }),
  ]
    .filter(Boolean)
    .join(", ");
}

function hidden(diff: FeedDiff) {
  const { counts } = diff;
  const total = counts.added + counts.removed + counts.updated + counts.toggled + counts.configs;
  const shown = diff.added.length + diff.removed.length + diff.updated.length + diff.toggled.length + diff.configs.length;
  return total - shown;
}
