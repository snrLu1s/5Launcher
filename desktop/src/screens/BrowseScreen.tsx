import { Search, Copy, Download, ExternalLink, FolderInput, MousePointerClick, RefreshCw, SearchX, Star, Check, Users, CloudDownload, ChevronRight, Loader2 } from "lucide-react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { syncApi } from "../api/sync";
import type { PackageSummary, SortOrder } from "../api/types";
import { contextMenuHandler, type MenuItem } from "../components/ContextMenu";
import { requestInstall } from "../components/InstallDialog";
import { SafeHtml } from "../components/SafeHtml";
import { useProfiles } from "../components/Sidebar";
import { Button, EmptyState, Icon, ModIcon, RowSkeletons, Skeleton, Tag } from "../components/ui";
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

export function BrowseScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [sort, setSort] = useState<SortOrder>("popular");
  const [category, setCategory] = useState("");
  const [includeDeprecated, setIncludeDeprecated] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const deferredText = useDeferredValue(text);
  const status = useQuery({ queryKey: ["listingStatus"], queryFn: api.listingStatus });
  const categories = useQuery({ queryKey: ["categories"], queryFn: api.packageCategories });
  const refresh = useListingRefresh();
  const progress = useListingProgress();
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
  const items = results.data?.pages.flatMap((page) => page.items) ?? [];
  const listingEmpty = status.data?.packages === 0;
  const historyPending = results.data?.pages[0]?.historyPending ?? false;
  const growthLabel = sort === "trendingMonth" ? t("browse.perMonth") : t("browse.perWeek");

  return (
    <div className="flex h-full animate-enter">
      <section className="flex w-[46%] min-w-[400px] flex-col border-r border-line">
        <div className="space-y-3 border-b border-line bg-panel/50 p-4">
          <div className="relative">
            <Icon icon={Search} size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-signal" />
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={t("browse.search")}
              className="w-full border border-line-bright py-2 pl-9 pr-3 text-ink outline-none transition-all placeholder:text-ink-faint focus:border-signal focus:shadow-[0_0_14px_color-mix(in_srgb,var(--signal)_22%,transparent)]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {SORTS.map((option) => (
              <Button key={option} size="sm" variant={sort === option ? "outline" : "ghost"} onClick={() => setSort(option)}>
                {t(`browse.sort.${option}`)}
              </Button>
            ))}
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="border border-line-bright bg-void px-2 py-1 text-[11px] uppercase tracking-widest text-ink-dim outline-none transition-colors hover:border-ink-dim focus:border-signal"
            >
              <option value="">{t("browse.allCategories")}</option>
              {categories.data?.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-dim hover:text-ink">
              <input
                type="checkbox"
                checked={includeDeprecated}
                onChange={(event) => setIncludeDeprecated(event.target.checked)}
                className="accent-signal"
              />
              {t("browse.showDeprecated")}
            </label>
          </div>
          {historyPending && (
            <p className="text-[11px] text-ink-faint" title={t("browse.historyPendingHint")}>
              {t("browse.historyPending", { days: sort === "trendingMonth" ? 30 : 7 })}
            </p>
          )}
          <div className="flex items-center justify-between gap-3 text-xs text-ink-dim">
            <span>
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
            <Button size="sm" onClick={refresh.start} disabled={refresh.running}>
              <Icon icon={RefreshCw} size={13} className={refresh.running ? "animate-spin" : ""} />
              {t("browse.refresh")}
            </Button>
          </div>
        </div>
        <div ref={listRef} className="flex-1 space-y-1.5 overflow-y-auto p-3">
          {(status.isPending || (results.isPending && !listingEmpty)) && <RowSkeletons count={8} />}
          {listingEmpty && (
            <EmptyState
              icon={CloudDownload}
              title={t("browse.emptyListing")}
              hint={refresh.running ? t("browse.loadingHint") : undefined}
              action={
                !refresh.running && (
                  <Button variant="primary" onClick={refresh.start}>
                    {t("browse.refresh")}
                  </Button>
                )
              }
            />
          )}
          {!listingEmpty && results.isSuccess && items.length === 0 && (
            <EmptyState icon={SearchX} title={t("browse.noResults")} hint={t("browse.noResultsHint")} />
          )}
          {items.map((item) => (
            <PackageRow
              key={item.fullName}
              item={item}
              growthLabel={growthLabel}
              active={item.fullName === selected}
              onSelect={setSelected}
              onContextMenu={contextMenuHandler(() => packageMenu(item))}
            />
          ))}
          {results.hasNextPage && (
            <div className="p-3 text-center">
              <Button onClick={() => results.fetchNextPage()} disabled={results.isFetchingNextPage}>
                {t("browse.more")}
              </Button>
            </div>
          )}
        </div>
      </section>
      <section className="flex-1 overflow-y-auto">
        {selected ? (
          <PackagePanel key={selected} fullName={selected} />
        ) : (
          <EmptyState icon={MousePointerClick} title={t("browse.pickPackage")} hint={t("browse.pickPackageHint")} />
        )}
      </section>
    </div>
  );
}

function PackageRow({
  item,
  growthLabel,
  active,
  onSelect,
  onContextMenu,
}: {
  item: PackageSummary;
  growthLabel: string;
  active: boolean;
  onSelect: (name: string) => void;
  onContextMenu: (event: React.MouseEvent) => void;
}) {
  return (
    <button
      onClick={() => onSelect(item.fullName)}
      onContextMenu={onContextMenu}
      className={`press flex w-full gap-3 rounded-[var(--radius-md)] border px-3 py-2.5 text-left ${
        active
          ? "border-signal/70 bg-signal/12 shadow-[inset_0_0_20px_color-mix(in_srgb,var(--signal)_10%,transparent)]"
          : "border-transparent hover:border-line-bright hover:bg-panel-hover"
      }`}
    >
      <ModIcon src={item.icon} size={48} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={`truncate font-bold ${active ? "text-signal glow" : "text-ink"}`}>{item.name}</span>
          <span className="truncate text-xs text-ink-faint">{item.owner}</span>
        </div>
        <div className="truncate text-xs text-ink-dim">{item.description}</div>
        <div className="mt-1 flex gap-3 text-[11px] text-phosphor-dim">
          <span className="inline-flex items-center gap-1">
            <Icon icon={Download} size={11} />
            {formatCount(item.downloads)}
          </span>
          {item.growth !== null && item.growth > 0 && (
            <span className="text-signal">
              +{formatCount(item.growth)} {growthLabel}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Icon icon={Star} size={11} />
            {item.rating}
          </span>
          <span>{formatDate(item.dateUpdated)}</span>
          {item.isDeprecated && <Tag tone="alarm">deprecated</Tag>}
        </div>
      </div>
    </button>
  );
}

function PackagePanel({ fullName }: { fullName: string }) {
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
  const installed = installedMods.data?.find((mod) => mod.id === fullName);
  const install = () => {
    if (!profileId) {
      showToast(t("browse.selectProfileFirst"));
      return;
    }
    const isLatest = chosen.version === details.data?.versions[0]?.version;
    requestInstall(profileId, [{ id: fullName, version: isLatest && !installed ? undefined : chosen.version }]);
  };

  return (
    <div className="animate-enter p-6">
      <div className="flex gap-5">
        <ModIcon src={summary.icon} size={96} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold text-signal glow">{summary.name}</h1>
          <div className="mt-0.5 text-xs text-ink-dim">
            {summary.owner} · {summary.categories.join(", ")}
          </div>
          <p className="mt-2 text-sm leading-relaxed text-ink">{summary.description}</p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <select
          value={chosen.version}
          onChange={(event) => setVersion(event.target.value)}
          className="border border-line-bright bg-void px-2 py-1.5 text-sm text-ink outline-none focus:border-signal"
        >
          {details.data?.versions.map((v) => (
            <option key={v.version} value={v.version}>
              {v.version} · {formatDate(v.dateCreated)}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          icon={installed?.version === chosen.version ? Check : Download}
          onClick={install}
          disabled={installed?.version === chosen.version}
        >
          {installed?.version === chosen.version
            ? t("browse.installed", { version: installed.version })
            : t("browse.installVersion", { version: chosen.version })}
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
