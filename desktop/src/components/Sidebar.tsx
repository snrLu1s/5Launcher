import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Profile } from "../api/types";
import { errorText, isCancelled } from "../lib/errors";
import { runJob } from "../lib/jobs";
import { useUi } from "../stores/ui";
import { Button } from "./ui";

export function useProfiles() {
  return useQuery({ queryKey: ["profiles"], queryFn: api.listProfiles });
}

export function Sidebar() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { profileId, setProfileId, setScreen, showToast } = useUi();
  const profiles = useProfiles();
  const [newName, setNewName] = useState("");

  const select = (profile: Profile) => {
    setProfileId(profile.id);
    setScreen("mods");
    api.setActiveProfile(profile.id).catch(() => {});
  };

  const create = useMutation({
    mutationFn: async (name: string) => {
      const profile = await api.createProfile(name);
      setProfileId(profile.id);
      setScreen("mods");
      await queryClient.invalidateQueries({ queryKey: ["profiles"] });
      await runJob(t("profiles.installingLoader"), (jobId) => api.installMods(profile.id, [], jobId));
      return profile;
    },
    onSuccess: () => setNewName(""),
    onError: (error) => {
      if (!isCancelled(error)) showToast(errorText(error));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["profiles"] }).then(() =>
      queryClient.invalidateQueries({ queryKey: ["profileMods"] }),
    ),
  });

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex items-center gap-3 border-b border-line px-4 py-4">
        <img src="/logo.png" alt="" className="h-10 w-10" />
        <div>
          <div className="text-lg font-bold tracking-[0.2em] text-signal glow">5LAUNCHER</div>
          <div className="text-[10px] uppercase tracking-[0.3em] text-ink-dim">lethal company</div>
        </div>
      </div>

      <div className="px-4 pb-1 pt-4 text-[10px] uppercase tracking-[0.3em] text-ink-dim">{t("profiles.title")}</div>
      <nav className="flex-1 overflow-y-auto">
        {profiles.data?.length === 0 && <p className="px-4 py-2 text-xs text-ink-dim">{t("profiles.empty")}</p>}
        {profiles.data?.map((profile) => {
          const active = profile.id === profileId;
          return (
            <button
              key={profile.id}
              onClick={() => select(profile)}
              className={`block w-full border-l-2 px-4 py-2 text-left transition-colors ${
                active ? "border-signal bg-panel-raised text-signal" : "border-transparent text-ink hover:bg-panel-raised"
              }`}
            >
              <div className={`truncate ${active ? "glow" : ""}`}>{active ? `▸ ${profile.name}` : profile.name}</div>
              <div className="text-xs text-ink-dim">{t("profiles.mods", { count: profile.modCount })}</div>
            </button>
          );
        })}
      </nav>

      <form
        className="flex gap-2 border-t border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (newName.trim()) create.mutate(newName.trim());
        }}
      >
        <input
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          placeholder={t("profiles.namePlaceholder")}
          maxLength={48}
          className="min-w-0 flex-1 border border-line bg-void px-2 py-1 text-sm outline-none focus:border-signal"
        />
        <Button type="submit" variant="primary" disabled={!newName.trim() || create.isPending}>
          +
        </Button>
      </form>
    </aside>
  );
}
