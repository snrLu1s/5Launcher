import { ArrowUpCircle, Search, Copy, Download, ExternalLink, FolderInput, Power, RefreshCw, SearchX, Star, Check, Users, CloudDownload, ChevronRight, Loader2, X } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AnimatePresence, motion } from "motion/react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { syncApi } from "../api/sync";
import type { PackageSummary, SortOrder } from "../api/types";
import { contextMenuHandler, type MenuItem, useContextMenu } from "../components/ContextMenu";
import { requestInstall } from "../components/InstallDialog";
import { SafeHtml } from "../components/SafeHtml";
import { useProfiles } from "../components/Sidebar";
import { Button, Icon, IconButton, ModIcon, Notice, RowSkeletons, Skeleton, Tag } from "../components/ui";
import { copyText, modActions } from "../lib/actions";
import { formatBytes, formatCount, formatDate, formatDateTime } from "../lib/format";
import { errorText } from "../lib/errors";
import { useListingProgress, useListingRefresh } from "../lib/listing";
import { useAccount } from "../lib/sync";
import { useUi } from "../stores/ui";

const PAGE_SIZE = 50;
const SORTS: SortOrder[] = ["popular", "trendingWeek", "trendingMonth", "updated", "rating"];

function usePackageMenu() {
  const { t } = useTranslation();
  const profiles = useProfiles().data ?? [];
  const { profileId, showToast } = useUi();
  const current = profiles.find((profile) => profile.id === profileId);
  const groups = useAccount().data?.groups ?? [];
  const propose = async (groupId: string, groupName: string, item: PackageSummary) => {
    try {
      await syncApi.propose(groupId, item.fullName, item.latest, "");
      showToast(t("browse.proposed", { name: groupName }));
    } catch (error) {
      showToast(errorText(error));
    }
  };

  return (item: PackageSummary): MenuItem[] => [
    {
      label: current ? t("browse.installInto", { name: current.name }) : t("browse.install"),
      icon: Download,
      disabled: !current,
      onSelect: () => current && requestInstall(current.id, [{ id: item.fullName }]),
    },
    {
      label: t("browse.installIntoProfile"),
      icon: FolderInput,
      disabled: profiles.length === 0,
      children: profiles.map((profile) => ({
        label: profile.name,
        icon: profile.id === profileId ? ChevronRight : undefined,
        onSelect: () => requestInstall(profile.id, [{ id: item.fullName }]),
      })),
    },
    ...(groups.length
      ? [
          {
            label: t("browse.propose"),
            icon: Users,
            children: groups.map((group) => ({ label: group.name, onSelect: () => propose(group.id, group.name, item) })),
          },
        ]
      : []),
    { separator: true },
    { label: t("browse.openOnSite"), icon: ExternalLink, onSelect: () => modActions.openOnSite(item.packageUrl) },
    {
      label: t("browse.copyId"),
      icon: Copy,
      onSelect: () => copyText(item.fullName).catch(() => showToast(item.fullName)),
    },
  ];
}

const ROW_HEIGHT = 68;
const PANEL_WIDTH = 440;
const PANEL_MIN = 320;
/** Narrower than this and the search row and sort tabs no longer fit. */
const LIST_MIN = 420;

/**
 * How wide the details panel is: it shares the row with the list while both fit, and in a narrow
 * window it lies over the list instead of squeezing it.
 */
function usePanelWidth(ref: React.RefObject<HTMLDivElement | null>) {
  const [width, setWidth] = useState(1200);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  const side = Math.min(PANEL_WIDTH, width - LIST_MIN);
  return side >= PANEL_MIN ? { width: side, overlay: false } : { width: Math.min(PANEL_WIDTH, width - 24), overlay: true };
}

/** What the current profile has of a package, for the marks in the list and the panel. */
export type InstallState = { version: string; enabled: boolean; update: string | null } | null;

function useInstalled() {
  const profileId = useUi((state) => state.profileId);
  const mods = useQuery({ queryKey: ["profileMods", profileId], queryFn: () => api.profileMods(profileId!), enabled: !!profileId });
  const byId = new Map((mods.data ?? []).map((mod) => [mod.id.toLowerCase(), mod]));
  return (fullName: string, latest?: string): InstallState => {
    const mod = byId.get(fullName.toLowerCase());
    if (!mod) return null;
    return { version: mod.version, enabled: mod.enabled, update: latest && latest !== mod.version ? latest : null };
  };
}

export function BrowseScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [sort, setSort] = useState<SortOrder>(() => useUi.getState().browseSort);
  const [category, setCategory] = useState("");
  const [includeDeprecated, setIncludeDeprecated] = useState(false);
  const [hideInstalled, setHideInstalled] = useState(false);
  const [selected, setSelected] = useState<string | null>(() => useUi.getState().browseSelect);
  // Taken once; cleared after mounting so the next visit opens with nothing selected.
  useEffect(() => {
    useUi.setState({ browseSelect: null });
  }, []);
  const deferredText = useDeferredValue(text);
  const status = useQuery({ queryKey: ["listingStatus"], queryFn: api.listingStatus });
  const categories = useQuery({ queryKey: ["categories"], queryFn: api.packageCategories });
  const refresh = useListingRefresh();
  const progress = useListingProgress();
  const installed = useInstalled();
  const listRef = useRef<HTMLDivElement>(null);
  const firstLoad = progress?.stage === "chunks";
  const loaded = progress && progress.total > 0 && progress.stage !== "store" ? progress.done : null;

  // On the very first download every stored chunk is shown at once. The visible list only
  // refreshes while it is scrolled to the top, so nothing jumps under the reader.
  useEffect(() => {
    if (!firstLoad || !progress?.done) return;
    queryClient.invalidateQueries({ queryKey: ["listingStatus"] });
    queryClient.invalidateQueries({ queryKey: ["categories"] });
    if ((listRef.current?.scrollTop ?? 0) < 40) queryClient.invalidateQueries({ queryKey: ["search"] });
  }, [firstLoad, progress?.done, queryClient]);

  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && !useContextMenu.getState().menu && setSelected(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);
  const packageMenu = usePackageMenu();

  const filters = { text: deferredText, categories: category ? [category] : [], sort, includeDeprecated };
  const results = useInfiniteQuery({
    queryKey: ["search", filters, status.data?.updatedAt],
    queryFn: ({ pageParam }) => api.searchPackages({ ...filters, includeNsfw: false, offset: pageParam, limit: PAGE_SIZE }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
  });
  const all = results.data?.pages.flatMap((page) => page.items) ?? [];
  const items = hideInstalled ? all.filter((item) => !installed(item.fullName)) : all;
  const listingEmpty = status.data?.packages === 0;
  const historyPending = results.data?.pages[0]?.historyPending ?? false;
  const growthLabel = sort === "trendingMonth" ? t("browse.perMonth") : t("browse.perWeek");

  const rows = useVirtualizer({ count: items.length, getScrollElement: () => listRef.current, estimateSize: () => ROW_HEIGHT, overscan: 8 });
  const virtualRows = rows.getVirtualItems();
  const lastIndex = virtualRows.at(-1)?.index ?? 0;
  useEffect(() => {
    if (lastIndex >= items.length - 10 && results.hasNextPage && !results.isFetchingNextPage) results.fetchNextPage();
  }, [lastIndex, items.length, results.hasNextPage, results.isFetchingNextPage]);

  const toggle = (name: string) => setSelected((current) => (current === name ? null : name));
  const rootRef = useRef<HTMLDivElement>(null);
  const panel = usePanelWidth(rootRef);

  return (
    <div ref={rootRef} className="relative flex h-full">
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="space-y-2 border-b border-line px-4 pb-2.5 pt-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Icon icon={Search} size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={t("browse.search")}
                className="h-8 w-full border border-line-bright pl-8 pr-3 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-signal"
              />
            </div>
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="h-8 max-w-48 border border-line-bright px-2 text-xs text-ink-dim outline-none hover:border-ink-faint focus:border-signal"
            >
              <option value="">{t("browse.allCategories")}</option>
              {categories.data?.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <IconButton
              icon={RefreshCw}
              label={t("browse.refresh")}
              onClick={refresh.start}
              disabled={refresh.running}
              className={refresh.running ? "[&_svg]:animate-spin" : ""}
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <div className="flex">
              {SORTS.map((option) => (
                <button
                  key={option}
                  onClick={() => setSort(option)}
                  className={`whitespace-nowrap border-b-2 px-2 py-1 transition-colors ${sort === option ? "border-signal text-ink" : "border-transparent text-ink-dim hover:text-ink"}`}
                >
                  {t(`browse.sort.${option}`)}
                </button>
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-ink-dim hover:text-ink">
              <input type="checkbox" checked={includeDeprecated} onChange={(event) => setIncludeDeprecated(event.target.checked)} className="accent-signal" />
              {t("browse.showDeprecated")}
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-ink-dim hover:text-ink">
              <input type="checkbox" checked={hideInstalled} onChange={(event) => setHideInstalled(event.target.checked)} className="accent-signal" />
              {t("browse.hideInstalled")}
            </label>
            <span className="ml-auto text-ink-faint">
              {t("browse.status", {
                count: status.data?.packages ?? 0,
                when: status.data?.updatedAt ? formatDateTime(status.data.updatedAt) : t("browse.never"),
              })}
              {loaded !== null && (
                <span className="ml-2 inline-flex items-center gap-1 text-signal">
                  <Icon icon={Loader2} size={12} className="animate-spin" />
                  {t("browse.loadedChunks", { done: loaded, total: progress!.total })}
                </span>
              )}
            </span>
          </div>
          {historyPending && (
            <p className="text-[11px] text-ink-faint" title={t("browse.historyPendingHint")}>
              {t("browse.historyPending", { days: sort === "trendingMonth" ? 30 : 7 })}
            </p>
          )}
        </div>
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
          {(status.isPending || (results.isPending && !listingEmpty)) && <RowSkeletons count={8} />}
          {listingEmpty && (
            <Notice icon={CloudDownload} text={refresh.running ? t("browse.loadingHint") : t("browse.emptyListing")}>
              {!refresh.running && (
                <Button size="sm" variant="primary" onClick={refresh.start}>
                  {t("browse.refresh")}
                </Button>
              )}
            </Notice>
          )}
          {!listingEmpty && results.isSuccess && items.length === 0 && <Notice icon={SearchX} text={t("browse.noResults")} />}
          <div className="relative" style={{ height: rows.getTotalSize() }}>
            {virtualRows.map((row) => {
              const item = items[row.index];
              return (
                <div key={item.fullName} className="absolute inset-x-0" style={{ top: row.start, height: ROW_HEIGHT }}>
                  <PackageRow
                    item={item}
                    state={installed(item.fullName, item.latest)}
                    growthLabel={growthLabel}
                    active={item.fullName === selected}
                    onSelect={toggle}
                    onContextMenu={contextMenuHandler(() => packageMenu(item))}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </section>
      <AnimatePresence initial={false}>
        {selected && (
          <motion.section
            key="panel"
            initial={{ width: 0 }}
            animate={{ width: panel.width }}
            exit={{ width: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className={`shrink-0 overflow-hidden border-l border-line ${
              panel.overlay ? "glass-strong absolute inset-y-0 right-0 z-10 shadow-[var(--shadow)]" : ""
            }`}
          >
            <div className="h-full overflow-y-auto" style={{ width: panel.width }}>
              <PackagePanel key={selected} fullName={selected} onClose={() => setSelected(null)} />
            </div>
          </motion.section>
        )}
      </AnimatePresence>
    </div>
  );
}

export function InstallMark({ state }: { state: InstallState }) {
  const { t } = useTranslation();
  if (!state) return null;
  if (state.update) return <Tag tone="signal">{t("browse.updateMark", { from: state.version, to: state.update })}</Tag>;
  if (!state.enabled) return <Tag tone="dim">{t("browse.disabledMark", { version: state.version })}</Tag>;
  return (
    <Tag tone="phosphor">
      <Icon icon={Check} size={10} />
      {t("browse.installedMark", { version: state.version })}
    </Tag>
  );
}

function PackageRow({
  item,
  state,
  growthLabel,
  active,
  onSelect,
  onContextMenu,
}: {
  item: PackageSummary;
  state: InstallState;
  growthLabel: string;
  active: boolean;
  onSelect: (name: string) => void;
  onContextMenu: (event: React.MouseEvent) => void;
}) {
  return (
    <button
      onClick={() => onSelect(item.fullName)}
      onContextMenu={onContextMenu}
      className={`flex h-full w-full items-center gap-3 rounded-[var(--radius-item)] px-2.5 text-left transition-colors duration-100 ${
        active ? "bg-signal/12" : "hover:bg-panel-hover"
      }`}
    >
      <ModIcon src={item.icon} size={44} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className={`truncate text-[13.5px] font-semibold ${active ? "text-signal" : "text-ink"}`}>{item.name}</span>
          <span className="truncate text-xs text-ink-faint">{item.owner}</span>
          <InstallMark state={state} />
          {item.isDeprecated && <Tag tone="alarm">deprecated</Tag>}
        </div>
        <div className="truncate text-xs text-ink-dim">{item.description}</div>
        <div className="mt-0.5 flex gap-3 text-[11px] text-ink-faint">
          <span className="inline-flex items-center gap-1">
            <Icon icon={Download} size={11} />
            {formatCount(item.downloads)}
          </span>
          {item.growth !== null && item.growth > 0 && (
            <span className="text-phosphor-dim">
              +{formatCount(item.growth)} {growthLabel}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Icon icon={Star} size={11} />
            {item.rating}
          </span>
          <span>{formatDate(item.dateUpdated)}</span>
        </div>
      </div>
    </button>
  );
}

function PackagePanel({ fullName, onClose }: { fullName: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const profileId = useUi((state) => state.profileId);
  const showToast = useUi((state) => state.showToast);
  const [tab, setTab] = useState<"readme" | "changelog">("readme");
  const [version, setVersion] = useState<string | null>(null);
  const details = useQuery({ queryKey: ["package", fullName], queryFn: () => api.packageDetails(fullName) });
  const installedMods = useQuery({
    queryKey: ["profileMods", profileId],
    queryFn: () => api.profileMods(profileId!),
    enabled: !!profileId,
  });

  const summary = details.data?.summary;
  const chosen = details.data?.versions.find((v) => v.version === version) ?? details.data?.versions[0];
  const document = useQuery({
    queryKey: ["document", fullName, chosen?.version, tab],
    queryFn: () => api.packageDocument(summary!.owner, summary!.name, chosen!.version, tab),
    enabled: !!summary && !!chosen,
    staleTime: Infinity,
  });

  if (!summary || !chosen) {
    return (
      <div className="space-y-4 p-6">
        <div className="flex gap-4">
          <Skeleton className="h-24 w-24" />
          <div className="flex-1 space-y-3 py-2">
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const installed = installedMods.data?.find((mod) => mod.id.toLowerCase() === fullName.toLowerCase());
  const latest = details.data?.versions[0]?.version;
  const install = () => {
    if (!profileId) {
      showToast(t("browse.selectProfileFirst"));
      return;
    }
    const isLatest = chosen.version === latest;
    requestInstall(profileId, [{ id: fullName, version: isLatest && !installed ? undefined : chosen.version }]);
  };
  const action = !installed
    ? { label: t("browse.installVersion", { version: chosen.version }), icon: Download, run: install, disabled: false }
    : !installed.enabled
      ? { label: t("browse.enable"), icon: Power, run: () => profileId && modActions.toggle(profileId, installed, queryClient), disabled: false }
      : installed.version !== chosen.version
        ? { label: t("browse.updateTo", { version: chosen.version }), icon: ArrowUpCircle, run: install, disabled: false }
        : { label: t("browse.installed", { version: installed.version }), icon: Check, run: () => {}, disabled: true };
  const mark: InstallState = installed
    ? { version: installed.version, enabled: installed.enabled, update: latest && latest !== installed.version ? latest : null }
    : null;

  return (
    <div className="p-5">
      <div className="flex gap-4">
        <ModIcon src={summary.icon} size={72} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <h1 className="min-w-0 flex-1 truncate text-xl font-bold text-ink">{summary.name}</h1>
            <IconButton icon={X} label={t("common.close")} onClick={onClose} />
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-dim">
            <span>
              {summary.owner} · {summary.categories.join(", ")}
            </span>
            <InstallMark state={mark} />
          </div>
          <p className="mt-2 text-sm leading-relaxed text-ink">{summary.description}</p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select
          value={chosen.version}
          onChange={(event) => setVersion(event.target.value)}
          className="h-8 border border-line-bright px-2 text-sm text-ink outline-none focus:border-signal"
        >
          {details.data?.versions.map((v) => (
            <option key={v.version} value={v.version}>
              {v.version} · {formatDate(v.dateCreated)}
            </option>
          ))}
        </select>
        <Button variant="primary" icon={action.icon} onClick={action.run} disabled={action.disabled}>
          {action.label}
        </Button>
        <Button icon={ExternalLink} onClick={() => openUrl(summary.packageUrl)}>
          {t("browse.openOnSite")}
        </Button>
        <span className="text-xs text-ink-dim">
          {formatBytes(chosen.fileSize)} · {formatCount(chosen.downloads)} {t("browse.downloads")}
        </span>
      </div>

      <div className="mt-6 border border-line bg-panel/60 p-4">
        <div className="mb-2 text-[11px] font-bold uppercase tracking-widest text-ink-dim">{t("browse.dependencies")}</div>
        {chosen.dependencies.length === 0 ? (
          <div className="text-xs text-ink-faint">{t("browse.noDependencies")}</div>
        ) : (
          <ul className="space-y-0.5 text-xs text-phosphor">
            {chosen.dependencies.map((dependency) => (
              <li key={dependency} className="flex items-center gap-1.5">
                <Icon icon={ChevronRight} size={12} className="text-ink-faint" />
                {dependency}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-6 flex gap-1 border-b border-line">
        {(["readme", "changelog"] as const).map((name) => (
          <button
            key={name}
            onClick={() => setTab(name)}
            className={`-mb-px border-b-2 px-4 py-2 text-xs font-bold uppercase tracking-widest transition-colors ${
              tab === name ? "border-signal text-signal glow" : "border-transparent text-ink-dim hover:text-ink"
            }`}
          >
            {t(`browse.${name}`)}
          </button>
        ))}
      </div>
      <Document html={document.data} loading={document.isLoading} emptyText={t("browse.noChangelog")} />
    </div>
  );
}

function Document({ html, loading, emptyText }: { html: string | null | undefined; loading: boolean; emptyText: string }) {
  if (loading) {
    return (
      <div className="space-y-2 py-4">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-5/6" />
        <Skeleton className="h-3 w-4/6" />
      </div>
    );
  }
  if (!html) {
    return <p className="py-6 text-sm text-ink-dim">{emptyText}</p>;
  }
  return <SafeHtml html={html} className="py-4 text-sm" />;
}
