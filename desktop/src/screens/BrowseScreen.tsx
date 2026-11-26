import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import DOMPurify from "dompurify";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { PackageSummary, SortOrder } from "../api/types";
import { requestInstall } from "../components/InstallDialog";
import { Button, Empty, ModIcon } from "../components/ui";
import { formatBytes, formatCount, formatDate, formatDateTime } from "../lib/format";
import { useListingRefresh } from "../lib/listing";
import { useUi } from "../stores/ui";

const PAGE_SIZE = 50;
const SORTS: SortOrder[] = ["popular", "updated", "rating"];

export function BrowseScreen() {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [sort, setSort] = useState<SortOrder>("popular");
  const [category, setCategory] = useState("");
  const [includeDeprecated, setIncludeDeprecated] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const deferredText = useDeferredValue(text);
  const status = useQuery({ queryKey: ["listingStatus"], queryFn: api.listingStatus });
  const categories = useQuery({ queryKey: ["categories"], queryFn: api.packageCategories });
  const refresh = useListingRefresh();

  const filters = { text: deferredText, categories: category ? [category] : [], sort, includeDeprecated };
  const results = useInfiniteQuery({
    queryKey: ["search", filters, status.data?.updatedAt],
    queryFn: ({ pageParam }) =>
      api.searchPackages({ ...filters, includeNsfw: false, offset: pageParam, limit: PAGE_SIZE }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
  });
  const items = results.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="flex h-full">
      <section className="flex w-[46%] min-w-[380px] flex-col border-r border-line">
        <div className="space-y-2 border-b border-line p-3">
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={t("browse.search")}
            className="w-full border border-line bg-void px-3 py-2 outline-none focus:border-signal"
          />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {SORTS.map((option) => (
              <Button key={option} variant={sort === option ? "primary" : "ghost"} onClick={() => setSort(option)}>
                {t(`browse.sort.${option}`)}
              </Button>
            ))}
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="border border-line bg-void px-2 py-1 text-xs uppercase tracking-widest text-ink-dim outline-none"
            >
              <option value="">{t("browse.allCategories")}</option>
              {categories.data?.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1 text-ink-dim">
              <input
                type="checkbox"
                checked={includeDeprecated}
                onChange={(event) => setIncludeDeprecated(event.target.checked)}
                className="accent-signal"
              />
              {t("browse.showDeprecated")}
            </label>
          </div>
          <div className="flex items-center justify-between text-xs text-ink-dim">
            <span>
              {t("browse.status", {
                count: status.data?.packages ?? 0,
                when: status.data?.updatedAt ? formatDateTime(status.data.updatedAt) : t("browse.never"),
              })}
            </span>
            <Button onClick={refresh.start} disabled={refresh.running}>
              {t("browse.refresh")}
            </Button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {status.data?.packages === 0 && <Empty>{t("browse.emptyListing")}</Empty>}
          {status.data?.packages !== 0 && results.isSuccess && items.length === 0 && <Empty>{t("browse.noResults")}</Empty>}
          {items.map((item) => (
            <PackageRow key={item.fullName} item={item} active={item.fullName === selected} onSelect={setSelected} />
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
        {selected ? <PackagePanel fullName={selected} /> : <Empty>{t("browse.pickPackage")}</Empty>}
      </section>
    </div>
  );
}

function PackageRow({ item, active, onSelect }: { item: PackageSummary; active: boolean; onSelect: (name: string) => void }) {
  return (
    <button
      onClick={() => onSelect(item.fullName)}
      className={`flex w-full gap-3 border-b border-line/60 px-3 py-2 text-left ${active ? "bg-panel-raised" : "hover:bg-panel"}`}
    >
      <ModIcon src={item.icon} size={44} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={`truncate ${active ? "text-signal glow" : "text-ink"}`}>{item.name}</span>
          <span className="truncate text-xs text-ink-dim">{item.owner}</span>
        </div>
        <div className="truncate text-xs text-ink-dim">{item.description}</div>
        <div className="mt-0.5 flex gap-3 text-[11px] text-phosphor-dim">
          <span>↓ {formatCount(item.downloads)}</span>
          <span>★ {item.rating}</span>
          <span>{formatDate(item.dateUpdated)}</span>
          {item.isDeprecated && <span className="text-alarm">deprecated</span>}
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
    return null;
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
    <div className="p-6">
      <div className="flex gap-4">
        <ModIcon src={summary.icon} size={88} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl text-signal glow">{summary.name}</h1>
          <div className="text-xs text-ink-dim">{summary.owner} · {summary.categories.join(", ")}</div>
          <p className="mt-2 text-sm">{summary.description}</p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select
          value={chosen.version}
          onChange={(event) => setVersion(event.target.value)}
          className="border border-line bg-void px-2 py-1 text-sm outline-none"
        >
          {details.data?.versions.map((v) => (
            <option key={v.version} value={v.version}>
              {v.version} · {formatDate(v.dateCreated)}
            </option>
          ))}
        </select>
        <Button variant="primary" onClick={install} disabled={installed?.version === chosen.version}>
          {installed?.version === chosen.version
            ? t("browse.installed", { version: installed.version })
            : t("browse.installVersion", { version: chosen.version })}
        </Button>
        <Button onClick={() => openUrl(summary.packageUrl)}>{t("browse.openOnSite")}</Button>
        <span className="text-xs text-ink-dim">
          {formatBytes(chosen.fileSize)} · {formatCount(chosen.downloads)} {t("browse.downloads")}
        </span>
      </div>

      <div className="mt-5">
        <div className="mb-1 text-xs uppercase tracking-widest text-ink-dim">{t("browse.dependencies")}</div>
        {chosen.dependencies.length === 0 ? (
          <div className="text-xs text-ink-dim">{t("browse.noDependencies")}</div>
        ) : (
          <ul className="text-xs text-phosphor-dim">
            {chosen.dependencies.map((dependency) => (
              <li key={dependency}>• {dependency}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-6 flex gap-2 border-b border-line">
        {(["readme", "changelog"] as const).map((name) => (
          <button
            key={name}
            onClick={() => setTab(name)}
            className={`-mb-px border-b-2 px-3 py-2 text-xs uppercase tracking-widest ${
              tab === name ? "border-signal text-signal" : "border-transparent text-ink-dim"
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
    return <p className="py-4 text-ink-dim">…</p>;
  }
  if (!html) {
    return <p className="py-4 text-ink-dim">{emptyText}</p>;
  }
  const clean = DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "iframe"] });
  return (
    <div
      className="readme py-4 text-sm"
      onClick={(event) => {
        const link = (event.target as HTMLElement).closest("a");
        if (link?.href.startsWith("http")) {
          event.preventDefault();
          openUrl(link.href);
        }
      }}
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}
