import { ChevronRight } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { api } from "../api";
import { syncApi } from "../api/sync";
import type { MemberState, SyncStatus } from "../api/types";
import i18n from "../i18n";
import { errorText, isCancelled } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { runJob } from "../lib/jobs";
import { afterSync, useSyncUi } from "../lib/sync";
import { useUi } from "../stores/ui";
import { DiffList } from "./DiffView";
import { Button, Modal, Icon } from "./ui";

export function SyncNoticeDialog() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { notice, setNotice } = useSyncUi();
  const showToast = useUi((state) => state.showToast);
  if (!notice || !notice.status.remote) return null;
  const { remote } = notice.status;

  const apply = async () => {
    if (notice.kind !== "available") return;
    setNotice(null);
    try {
      await runJob(t("group.syncing", { name: notice.groupName }), (jobId) => syncApi.pull(notice.groupId, jobId));
      showToast(t("group.synced", { name: notice.groupName }));
    } catch (error) {
      if (!isCancelled(error)) showToast(errorText(error));
    } finally {
      afterSync(queryClient, notice.groupId, notice.status.profileId);
    }
  };

  return (
    <Modal onClose={() => setNotice(null)} width={600}>
      <h2 className="mb-2 text-sm font-bold uppercase tracking-[0.25em] text-signal glow">
        <span className="term-only">{"> "}</span>{notice.kind === "applied" ? t("group.updatedTitle", { name: notice.groupName }) : t("group.availableTitle", { name: notice.groupName })}
      </h2>
      <p className="mb-4 text-xs text-ink-dim">
        {t("group.revisionBy", { rev: remote.rev, author: remote.author, when: formatDateTime(remote.createdAt) })}
        {remote.message && <span className="mt-1 block text-ink">«{remote.message}»</span>}
      </p>
      <DiffList diff={notice.status.diff} configChanges={notice.status.configChanges} />
      <div className="mt-6 flex justify-end gap-2">
        {notice.kind === "applied" ? (
          <Button variant="primary" onClick={() => setNotice(null)}>
            {t("common.ok")}
          </Button>
        ) : (
          <>
            <Button onClick={() => setNotice(null)}>{t("group.later")}</Button>
            <Button variant="primary" onClick={apply}>
              {t("group.apply")}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}

interface Preflight {
  profileId: string;
  groupId: string;
  groupName: string;
  status: SyncStatus;
  members: MemberState[];
}

const usePreflight = create<{ preflight: Preflight | null; set: (preflight: Preflight | null) => void }>((set) => ({
  preflight: null,
  set: (preflight) => set({ preflight }),
}));

/**
 * Before launching a group profile: is my build the group build, and do the online friends have it too?
 * Launches straight away when everything matches or the profile is not in a group.
 */
export async function launchWithPreflight(profileId: string | null) {
  const { showToast } = useUi.getState();
  const launch = async () => {
    try {
      await api.launchGame(profileId);
      showToast(i18n.t("play.started"));
    } catch (error) {
      showToast(errorText(error));
    }
  };
  if (!profileId) return launch();

  try {
    const marks = await syncApi.configMarks(profileId);
    if (!marks.groupId) return launch();
    const [status, presence, account] = await Promise.all([
      syncApi.status(marks.groupId),
      syncApi.presence(marks.groupId),
      syncApi.account(),
    ]);
    const others = presence.filter((member) => member.online && member.userId !== account?.userId);
    if (status.upToDate && others.every((member) => member.matchesBuild)) return launch();
    const groupName = account?.groups.find((group) => group.id === marks.groupId)?.name ?? "";
    usePreflight.getState().set({ profileId, groupId: marks.groupId, groupName, status, members: others });
  } catch {
    return launch();
  }
}

export function PreflightDialog() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { preflight, set } = usePreflight();
  const showToast = useUi((state) => state.showToast);
  if (!preflight) return null;

  const play = async () => {
    set(null);
    try {
      await api.launchGame(preflight.profileId);
      showToast(t("play.started"));
    } catch (error) {
      showToast(errorText(error));
    }
  };

  const syncAndPlay = async () => {
    set(null);
    try {
      await runJob(t("group.syncing", { name: preflight.groupName }), (jobId) => syncApi.pull(preflight.groupId, jobId));
      afterSync(queryClient, preflight.groupId, preflight.profileId);
      await api.launchGame(preflight.profileId);
      showToast(t("play.started"));
    } catch (error) {
      if (!isCancelled(error)) showToast(errorText(error));
    }
  };

  const outdated = preflight.members.filter((member) => !member.matchesBuild);
  const describe = (member: MemberState) =>
    member.mismatches.slice(0, 3).map((m) =>
      m.expected === null
        ? t("preflight.extra", { name: member.nickname, id: m.id, version: m.theirs })
        : m.theirs === null
          ? t("preflight.missing", { name: member.nickname, id: m.id })
          : t("preflight.outdated", { name: member.nickname, id: m.id, version: m.theirs, expected: m.expected }),
    );

  return (
    <Modal onClose={() => set(null)} width={600}>
      <h2 className="mb-4 text-sm font-bold uppercase tracking-[0.25em] text-signal glow"><span className="term-only">{"> "}</span>{t("preflight.title")}</h2>
      {!preflight.status.upToDate && (
        <div className="mb-4 border border-signal/50 bg-signal/10 p-3">
          <p className="mb-2 text-sm text-ink">{t("preflight.mineDiffers", { name: preflight.groupName })}</p>
          <DiffList diff={preflight.status.diff} configChanges={preflight.status.configChanges} />
        </div>
      )}
      {outdated.length > 0 && (
        <div className="border border-alarm/50 bg-alarm/10 p-3">
          <p className="mb-2 text-sm text-ink">{t("preflight.friendsDiffer")}</p>
          <ul className="space-y-1 text-sm text-alarm">
            {outdated.flatMap((member) => describe(member).map((line) => <li key={member.userId + line} className="flex items-center gap-1.5"><Icon icon={ChevronRight} size={13} />{line}</li>))}
          </ul>
        </div>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={() => set(null)}>{t("common.cancel")}</Button>
        <Button variant="outline" onClick={play}>
          {t("preflight.playAnyway")}
        </Button>
        {!preflight.status.upToDate && (
          <Button variant="primary" onClick={syncAndPlay}>
            {t("preflight.syncAndPlay")}
          </Button>
        )}
      </div>
    </Modal>
  );
}
