import { Clock, CircleAlert, CloudDownload, CloudUpload, Equal, ThumbsDown, ThumbsUp, UserMinus, UsersRound, Check, Copy, Link, RefreshCw, ShieldCheck, ShieldMinus, LogOut, Smartphone, Package, UserRound, Vote, Mail, LogIn } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { syncApi } from "../api/sync";
import type { Account, GroupDetails, GroupMember, LobbyInfo, MemberState, Proposal, PublishPreview } from "../api/types";
import { joinFriend, lobbyBlocker } from "../lib/quickJoin";
import { confirmAction } from "../components/Dialogs";
import { DiffList, DiffSummary } from "../components/DiffView";
import { GroupFeed } from "../components/GroupFeed";
import { requestInstall } from "../components/InstallDialog";
import { useProfiles } from "../components/Sidebar";
import { Button, Card, DialogTitle, EmptyState, Icon, IconButton, Modal, RowSkeletons, SectionTitle, Tag } from "../components/ui";
import { copyText, refreshProfiles } from "../lib/actions";
import { errorText, isCancelled } from "../lib/errors";
import { formatDateTime, formatDuration } from "../lib/format";
import { runJob } from "../lib/jobs";
import { afterSync, useAccount, useSyncUi } from "../lib/sync";
import { useUi } from "../stores/ui";
import { AuthButtons } from "../components/AuthButtons";
import { useProviders } from "../lib/auth";

const inputClass =
  "min-w-0 flex-1 border border-line-bright bg-void px-3 py-2 text-ink outline-none placeholder:text-ink-faint focus:border-signal";

function useReport() {
  const showToast = useUi((state) => state.showToast);
  return (error: unknown) => {
    if (!isCancelled(error)) showToast(errorText(error));
  };
}

export function GroupScreen() {
  const { t } = useTranslation();
  const account = useAccount();
  const [selected, setSelected] = useState<string | null>(null);
  const joinCode = useSyncUi((state) => state.joinCode);

  if (account.isPending) {
    return (
      <div className="p-6">
        <RowSkeletons count={3} icon={0} />
      </div>
    );
  }
  if (!account.data) return <SignIn />;

  const groups = account.data.groups;
  const current = groups.find((group) => group.id === selected) ?? groups[0];
  return (
    <div className="flex h-full animate-enter">
      <aside className="flex w-72 shrink-0 flex-col border-r border-line">
        <AccountCard account={account.data} />
        <div className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
          {groups.map((group) => (
            <button
              key={group.id}
              onClick={() => setSelected(group.id)}
              className={`press block w-full rounded-[var(--radius-md)] border px-3 py-2 text-left ${
                group.id === current?.id ? "border-signal bg-signal/12 text-signal" : "border-transparent text-ink hover:bg-panel-hover"
              }`}
            >
              <div className="truncate font-bold">{group.name}</div>
              <div className="text-xs text-ink-dim">{`${group.role} · rev ${group.rev}`}</div>
            </button>
          ))}
        </div>
        <JoinOrCreate initialCode={joinCode} onDone={setSelected} />
      </aside>
      <section className="min-w-0 flex-1 overflow-y-auto">
        {current ? (
          <GroupPanel key={current.id} groupId={current.id} account={account.data} />
        ) : (
          <EmptyState icon={UsersRound} title={t("group.noGroups")} hint={t("group.noGroupsHint")} />
        )}
      </section>
    </div>
  );
}

function SignIn() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const report = useReport();
  const [nickname, setNickname] = useState("");
  const [code, setCode] = useState("");
  const done = (account: Account) => queryClient.setQueryData(["account"], account);
  const register = useMutation({ mutationFn: () => syncApi.register(nickname.trim()), onSuccess: done, onError: report });
  const providers = useProviders();
  const claim = useMutation({ mutationFn: () => syncApi.claimLink(code.trim()), onSuccess: done, onError: report });

  return (
    <div className="mx-auto max-w-xl animate-enter space-y-4 p-8">
      <EmptyState icon={UsersRound} title={t("group.signInTitle")} hint={t("group.signInHint")} />
      <Card className="p-5">
        <SectionTitle icon={UserRound}>{t("group.newAccount")}</SectionTitle>
        {providers.isPending ? null : providers.data?.length ? (
          <AuthButtons providers={providers.data} />
        ) : (
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), nickname.trim() && register.mutate())}>
          <input className={inputClass} value={nickname} maxLength={32} placeholder={t("group.nickname")} onChange={(e) => setNickname(e.target.value)} />
          <Button type="submit" variant="primary" disabled={!nickname.trim() || register.isPending}>
            {t("group.start")}
          </Button>
        </form>
        )}
      </Card>
      <Card className="p-5">
        <SectionTitle icon={Smartphone}>{t("group.linkDevice")}</SectionTitle>
        <p className="mb-3 text-xs text-ink-dim">{t("group.linkDeviceHint")}</p>
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), code.trim() && claim.mutate())}>
          <input className={inputClass} value={code} maxLength={16} placeholder="ABCDEFGH23" onChange={(e) => setCode(e.target.value)} />
          <Button type="submit" disabled={!code.trim() || claim.isPending}>
            {t("group.link")}
          </Button>
        </form>
      </Card>
      <p className="text-center text-xs text-ink-faint">{t("group.privacy")}</p>
    </div>
  );
}

function AccountCard({ account }: { account: Account }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const report = useReport();
  const [linkCode, setLinkCode] = useState<string | null>(null);

  const rename = async () => {
    const nickname = window.prompt(t("group.renamePrompt"), account.nickname)?.trim();
    if (!nickname || nickname === account.nickname) return;
    try {
      queryClient.setQueryData(["account"], await syncApi.rename(nickname));
    } catch (error) {
      report(error);
    }
  };

  return (
    <div className="border-b border-line p-4">
      <div className="text-[10px] uppercase tracking-[0.3em] text-ink-dim">{t("group.you")}</div>
      <button className="truncate text-lg font-bold text-signal glow hover:underline" onClick={rename} title={t("group.rename")}>
        {account.nickname}
      </button>
      <div className="mt-2 flex gap-2">
        <Button
          size="sm"
          icon={Smartphone}
          onClick={async () => {
            try {
              setLinkCode((await syncApi.linkCode()).code);
            } catch (error) {
              report(error);
            }
          }}
        >
          {t("group.anotherDevice")}
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={async () => {
            const ok = await confirmAction({ title: t("group.signOut"), message: t("group.signOutMessage"), confirmLabel: t("group.signOut"), danger: true });
            if (!ok) return;
            await syncApi.signOut();
            queryClient.setQueryData(["account"], null);
          }}
        >
          {t("group.signOut")}
        </Button>
      </div>
      {!account.identities?.length && (
        <div className="mt-3 border-t border-line pt-3">
          <p className="mb-2 text-xs text-ink-dim">{t("auth.linkShort")}</p>
          <AuthButtons link />
        </div>
      )}
      {!!account.identities?.length && (
        <p className="mt-2 text-xs text-ink-faint">{account.identities.map((id) => `${t(`auth.${id.provider}`)}: ${id.name}`).join(" · ")}</p>
      )}
      {linkCode && (
        <p className="mt-2 text-xs text-ink-dim">
          {t("group.linkCodeHint")} <code className="select-all text-phosphor">{linkCode}</code>
        </p>
      )}
    </div>
  );
}

function JoinOrCreate({ initialCode, onDone }: { initialCode: string | null; onDone: (groupId: string) => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const report = useReport();
  const profiles = useProfiles().data ?? [];
  const { profileId, setScreen, setProfileId } = useUi();
  const setJoinCode = useSyncUi((state) => state.setJoinCode);
  const [code, setCode] = useState(initialCode ?? "");
  const [name, setName] = useState("");
  const [source, setSource] = useState(profileId ?? "");

  useEffect(() => {
    if (initialCode) setCode(initialCode);
  }, [initialCode]);

  const finish = async (details: GroupDetails) => {
    await queryClient.invalidateQueries({ queryKey: ["account"] });
    refreshProfiles(queryClient);
    onDone(details.group.id);
    return details;
  };

  const join = useMutation({
    mutationFn: async () => {
      const details = await finish(await syncApi.joinGroup(code.trim()));
      setJoinCode(null);
      setCode("");
      if (details.group.rev > 0 && details.profileId) {
        await runJob(t("group.syncing", { name: details.group.name }), (jobId) => syncApi.pull(details.group.id, jobId));
      }
      afterSync(queryClient, details.group.id, details.profileId);
      if (details.profileId) setProfileId(details.profileId);
      setScreen("group");
    },
    onError: report,
  });
  const createGroup = useMutation({
    mutationFn: async () => {
      await finish(await syncApi.createGroup(name.trim(), source));
      setName("");
    },
    onError: report,
  });

  return (
    <div className="space-y-3 border-t border-line p-3">
      <form className="space-y-1" onSubmit={(e) => (e.preventDefault(), code.trim() && join.mutate())}>
        <label className="text-[10px] uppercase tracking-[0.25em] text-ink-dim">{t("group.joinByCode")}</label>
        <div className="flex gap-2">
          <input className={`${inputClass} py-1.5 text-sm uppercase ${initialCode ? "border-signal glow-box" : ""}`} value={code} maxLength={16} placeholder="ABCD2345" onChange={(e) => setCode(e.target.value)} />
          <Button type="submit" size="sm" variant={initialCode ? "primary" : "outline"} disabled={!code.trim() || join.isPending}>
            {t("group.join")}
          </Button>
        </div>
      </form>
      <form className="space-y-1" onSubmit={(e) => (e.preventDefault(), name.trim() && source && createGroup.mutate())}>
        <label className="text-[10px] uppercase tracking-[0.25em] text-ink-dim">{t("group.create")}</label>
        <input className={`${inputClass} w-full py-1.5 text-sm`} value={name} maxLength={48} placeholder={t("group.groupName")} onChange={(e) => setName(e.target.value)} />
        <div className="flex gap-2">
          <select value={source} onChange={(e) => setSource(e.target.value)} className={`${inputClass} py-1 text-xs`}>
            <option value="">{t("group.pickProfile")}</option>
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </select>
          <Button type="submit" size="sm" disabled={!name.trim() || !source || createGroup.isPending}>
            +
          </Button>
        </div>
      </form>
    </div>
  );
}

function GroupPanel({ groupId, account }: { groupId: string; account: Account }) {
  const { t } = useTranslation();
  const details = useQuery({ queryKey: ["group", groupId], queryFn: () => syncApi.group(groupId), refetchInterval: 60_000 });
  if (details.isPending) {
    return (
      <div className="p-6">
        <RowSkeletons count={4} icon={0} />
      </div>
    );
  }
  if (details.isError) return <EmptyState icon={CircleAlert} title={errorText(details.error)} />;
  const { group } = details.data;
  const canEdit = group.role !== "member";

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-center gap-3">
        <h1 className="min-w-0 flex-1 truncate text-2xl font-bold text-signal glow">{group.name}</h1>
        <Tag tone={canEdit ? "signal" : "dim"}>{t(`group.roles.${group.role}`)}</Tag>
      </div>
      {group.inviteCode && <InviteCard groupId={groupId} code={group.inviteCode} />}
      <BuildCard details={details.data} canEdit={canEdit} />
      <MembersCard details={details.data} account={account} />
      <PlaytimeCard groupId={details.data.group.id} />
      <ProposalsCard groupId={groupId} profileId={details.data.profileId} canEdit={canEdit} />
      <GroupFeed groupId={groupId} />
    </div>
  );
}

function InviteCard({ groupId, code }: { groupId: string; code: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const report = useReport();
  const link = `5launcher://join/${code}`;
  return (
    <Card className="flex flex-wrap items-center gap-3 px-4 py-3">
      <span className="inline-flex items-center gap-1.5 text-xs uppercase tracking-widest text-ink-dim">
        <Icon icon={Mail} size={14} />
        {t("group.invite")}
      </span>
      <code className="select-all text-lg font-bold tracking-[0.2em] text-phosphor glow">{code}</code>
      <span className="flex-1" />
      <Button size="sm" icon={Copy} onClick={() => copyText(code)}>
        {t("group.copyCode")}
      </Button>
      <Button size="sm" icon={Link} onClick={() => copyText(link)}>
        {t("group.copyLink")}
      </Button>
      <Button
        size="sm"
        variant="danger"
        icon={RefreshCw}
        onClick={async () => {
          const ok = await confirmAction({ title: t("group.rotate"), message: t("group.rotateMessage"), confirmLabel: t("group.rotate"), danger: true });
          if (!ok) return;
          try {
            queryClient.setQueryData(["group", groupId], await syncApi.rotateInvite(groupId));
          } catch (error) {
            report(error);
          }
        }}
      >
        {t("group.rotate")}
      </Button>
    </Card>
  );
}

function BuildCard({ details, canEdit }: { details: GroupDetails; canEdit: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const report = useReport();
  const profiles = useProfiles().data ?? [];
  const { group, profileId } = details;
  const [publishing, setPublishing] = useState<PublishPreview | null>(null);
  const status = useQuery({
    queryKey: ["syncStatus", group.id],
    queryFn: () => syncApi.status(group.id),
    enabled: !!profileId,
  });
  const profile = profiles.find((p) => p.id === profileId);

  const refresh = () => {
    afterSync(queryClient, group.id, profileId);
  };

  const pull = async () => {
    try {
      await runJob(t("group.syncing", { name: group.name }), (jobId) => syncApi.pull(group.id, jobId));
    } catch (error) {
      report(error);
    }
    refresh();
  };

  const startPublish = async () => {
    try {
      setPublishing(await syncApi.publishPreview(group.id));
    } catch (error) {
      report(error);
    }
  };

  return (
    <Card className="p-5">
      <SectionTitle icon={Package}>{t("group.build")}</SectionTitle>
      <div className="mb-3 flex items-center gap-2 text-sm">
        <span className="text-ink-dim">{t("group.localProfile")}:</span>
        <select
          value={profileId ?? ""}
          onChange={async (e) => {
            try {
              await syncApi.bindProfile(group.id, e.target.value);
            } catch (error) {
              report(error);
            }
            refresh();
          }}
          className="border border-line-bright bg-void px-2 py-1 text-sm outline-none focus:border-signal"
        >
          {!profileId && <option value="">{t("group.pickProfile")}</option>}
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {!profileId && <p className="text-sm text-ink-dim">{t("group.bindHint")}</p>}
      {profileId && status.isPending && <RowSkeletons count={1} icon={0} />}
      {status.isError && <p className="text-sm text-alarm">{errorText(status.error)}</p>}
      {status.data && (
        <div className="space-y-3">
          {!status.data.remote ? (
            <p className="text-sm text-ink-dim">{canEdit ? t("group.noBuildAdmin") : t("group.noBuild")}</p>
          ) : (
            <p className="text-xs text-ink-dim">
              {t("group.revisionBy", {
                rev: status.data.remote.rev,
                author: status.data.remote.author,
                when: formatDateTime(status.data.remote.createdAt),
              })}
              {status.data.remote.message && <span className="ml-1 text-ink">«{status.data.remote.message}»</span>}
            </p>
          )}
          {status.data.remote && (
            <div className={`flex items-center gap-3 rounded-[var(--radius-md)] border px-3 py-2 text-sm ${status.data.upToDate ? "border-phosphor/40 bg-phosphor/8 text-phosphor" : "border-signal/50 bg-signal/8 text-signal"}`}>
              <Icon icon={status.data.upToDate ? Check : Equal} size={18} className="glow" />
              <span className="flex-1">
                {status.data.upToDate ? (
                  t("group.inSync", { name: profile?.name ?? "" })
                ) : (
                  <>
                    {t("group.differs")} <DiffSummary diff={status.data.diff} configChanges={status.data.configChanges} />
                  </>
                )}
              </span>
              {!status.data.upToDate && (
                <Button size="sm" variant="primary" icon={CloudDownload} onClick={pull}>
                  {t("group.pull")}
                </Button>
              )}
            </div>
          )}
          {canEdit && (
            <div className="flex items-center gap-3">
              <Button variant="outline" icon={CloudUpload} onClick={startPublish}>
                {t("group.publish")}
              </Button>
              <span className="text-xs text-ink-dim">{t("group.publishHint", { name: profile?.name ?? "" })}</span>
            </div>
          )}
        </div>
      )}
      {publishing && <PublishDialog groupId={group.id} preview={publishing} onClose={() => setPublishing(null)} onDone={refresh} />}
    </Card>
  );
}

function PublishDialog({ groupId, preview, onClose, onDone }: { groupId: string; preview: PublishPreview; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const report = useReport();
  const showToast = useUi((state) => state.showToast);
  const [message, setMessage] = useState("");
  const stale = preview.baseRev !== preview.remoteRev;
  const empty =
    preview.diff.added.length + preview.diff.removed.length + preview.diff.updated.length + preview.diff.toggled.length + preview.configChanges.length === 0;

  const publish = async () => {
    try {
      const rev = await syncApi.publish(groupId, message);
      showToast(t("group.published", { rev }));
      onClose();
      onDone();
    } catch (error) {
      report(error);
    }
  };

  return (
    <Modal onClose={onClose} width={620}>
      <DialogTitle icon={CloudUpload}>{t("group.publishTitle")}</DialogTitle>
      {stale ? (
        <p className="border border-alarm/50 bg-alarm/10 p-3 text-sm text-alarm">{t("group.publishStale")}</p>
      ) : (
        <>
          <DiffList diff={preview.diff} configChanges={preview.configChanges} />
          <input
            className={`${inputClass} mt-4 w-full`}
            value={message}
            maxLength={200}
            placeholder={t("group.publishMessage")}
            onChange={(e) => setMessage(e.target.value)}
          />
        </>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={stale || empty} onClick={publish}>
          {t("group.publish")}
        </Button>
      </div>
    </Modal>
  );
}

function MembersCard({ details, account }: { details: GroupDetails; account: Account }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const report = useReport();
  const { group } = details;
  const presence = useQuery({ queryKey: ["presence", group.id], queryFn: () => syncApi.presence(group.id), refetchInterval: 30_000 });
  const byUser = new Map((presence.data ?? []).map((state) => [state.userId, state]));
  const rank = { owner: 2, admin: 1, member: 0 } as const;

  const remove = async (member: GroupMember) => {
    const self = member.userId === account.userId;
    const ok = await confirmAction({
      title: self ? t("group.leave") : t("group.kick"),
      message: self ? t("group.leaveMessage", { name: group.name }) : t("group.kickMessage", { name: member.nickname }),
      confirmLabel: self ? t("group.leave") : t("group.kick"),
      danger: true,
    });
    if (!ok) return;
    try {
      await syncApi.removeMember(group.id, member.userId);
    } catch (error) {
      report(error);
    }
    queryClient.invalidateQueries({ queryKey: ["group", group.id] });
    queryClient.invalidateQueries({ queryKey: ["account"] });
  };

  const setRole = async (member: GroupMember, role: "admin" | "member") => {
    try {
      await syncApi.setRole(group.id, member.userId, role);
    } catch (error) {
      report(error);
    }
    queryClient.invalidateQueries({ queryKey: ["group", group.id] });
  };

  return (
    <Card className="p-5">
      <SectionTitle icon={UsersRound}>{t("group.members", { count: group.members.length })}</SectionTitle>
      <div className="space-y-1">
        {group.members.map((member) => {
          const state = byUser.get(member.userId);
          const self = member.userId === account.userId;
          return (
            <div key={member.userId} className="flex items-center gap-3 border-b border-line/60 py-2 last:border-0">
              <span
                className={`h-2.5 w-2.5 shrink-0 ${state?.online ? "bg-phosphor shadow-[0_0_8px_color-mix(in_srgb,var(--phosphor)_75%,transparent)]" : "bg-line-bright"}`}
                title={state?.online ? t("group.online") : t("group.offline")}
              />
              <span className="font-bold text-ink">{member.nickname}</span>
              {self && <span className="text-xs text-ink-faint">({t("group.you")})</span>}
              <Tag tone={member.role === "member" ? "dim" : "signal"}>{t(`group.roles.${member.role}`)}</Tag>
              <span className="min-w-0 flex-1 truncate text-xs">
                <PresenceNote state={state} />
              </span>
              {!self && state?.lobby && details.profileId && (
                <JoinButton details={details} lobby={state.lobby} friend={member.nickname} />
              )}
              {group.role === "owner" && member.role !== "owner" && (
                <Button
                  size="sm"
                  icon={member.role === "admin" ? ShieldMinus : ShieldCheck}
                  onClick={() => setRole(member, member.role === "admin" ? "member" : "admin")}
                >
                  {member.role === "admin" ? t("group.demote") : t("group.promote")}
                </Button>
              )}
              {(self ? member.role !== "owner" : rank[group.role] > rank[member.role]) && (
                self ? (
                  <Button size="sm" variant="danger" icon={LogOut} onClick={() => remove(member)}>
                    {t("group.leave")}
                  </Button>
                ) : (
                  <IconButton variant="danger" icon={UserMinus} label={t("group.kick")} onClick={() => remove(member)} />
                )
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function JoinButton({ details, lobby, friend }: { details: GroupDetails; lobby: LobbyInfo; friend: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const blocker = lobbyBlocker(lobby);
  return (
    <Button
      size="sm"
      variant="primary"
      icon={LogIn}
      disabled={!!blocker}
      title={blocker ?? t("quickJoin.hint", { members: lobby.members, max: lobby.max })}
      onClick={() => joinFriend(queryClient, details.group.id, details.group.name, details.profileId!, lobby, friend)}
    >
      {blocker ?? t("quickJoin.join")}
    </Button>
  );
}

function PresenceNote({ state }: { state: MemberState | undefined }) {
  const { t } = useTranslation();
  if (!state) return <span className="text-ink-faint">{t("group.neverSeen")}</span>;
  if (state.matchesBuild) return <span className="text-phosphor">{t("group.matches")}</span>;
  const first = state.mismatches[0];
  const text =
    first.expected === null
      ? t("preflight.extra", { name: state.nickname, id: first.id, version: first.theirs })
      : first.theirs === null
        ? t("preflight.missing", { name: state.nickname, id: first.id })
        : t("preflight.outdated", { name: state.nickname, id: first.id, version: first.theirs, expected: first.expected });
  const more = state.mismatches.length - 1;
  return (
    <span className="text-alarm" title={state.mismatches.map((m) => `${m.id}: ${m.theirs ?? "—"} / ${m.expected ?? "—"}`).join("\n")}>
      {text}
      {more > 0 && ` (+${more})`}
    </span>
  );
}

function ProposalsCard({ groupId, profileId, canEdit }: { groupId: string; profileId: string | null; canEdit: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const report = useReport();
  const proposals = useQuery({ queryKey: ["proposals", groupId], queryFn: () => syncApi.proposals(groupId), refetchInterval: 60_000 });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["proposals", groupId] });

  const vote = async (proposal: Proposal, value: -1 | 1) => {
    try {
      await syncApi.vote(proposal.id, proposal.myVote === value ? 0 : value);
    } catch (error) {
      report(error);
    }
    refresh();
  };

  const resolve = async (proposal: Proposal, approve: boolean) => {
    try {
      await syncApi.resolve(proposal.id, approve);
      if (approve && profileId) await requestInstall(profileId, [{ id: proposal.packageId, version: proposal.version }]);
    } catch (error) {
      report(error);
    }
    refresh();
  };

  return (
    <Card className="p-5">
      <SectionTitle icon={Vote}>{t("group.proposals")}</SectionTitle>
      {proposals.data?.length === 0 && <p className="text-sm text-ink-dim">{t("group.noProposals")}</p>}
      <div className="space-y-1">
        {proposals.data?.map((proposal) => (
          <div key={proposal.id} className="flex items-center gap-3 border-b border-line/60 py-2 last:border-0">
            <div className="min-w-0 flex-1">
              <div className="truncate">
                <span className="font-bold text-ink">{proposal.packageId}</span>{" "}
                <span className="text-xs text-phosphor">{proposal.version}</span>
              </div>
              <div className="truncate text-xs text-ink-dim">
                {proposal.author}
                {proposal.note && ` · «${proposal.note}»`}
              </div>
            </div>
            {proposal.status === "open" ? (
              <>
                <Button size="sm" variant={proposal.myVote === 1 ? "phosphor" : "ghost"} icon={ThumbsUp} onClick={() => vote(proposal, 1)}>
                  {proposal.up}
                </Button>
                <Button size="sm" variant={proposal.myVote === -1 ? "danger" : "ghost"} icon={ThumbsDown} onClick={() => vote(proposal, -1)}>
                  {proposal.down}
                </Button>
                {canEdit && (
                  <>
                    <Button size="sm" variant="primary" onClick={() => resolve(proposal, true)}>
                      {t("group.approve")}
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => resolve(proposal, false)}>
                      {t("group.reject")}
                    </Button>
                  </>
                )}
              </>
            ) : (
              <Tag tone={proposal.status === "approved" ? "phosphor" : "alarm"}>{t(`group.status.${proposal.status}`)}</Tag>
            )}
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-ink-faint">{t("group.proposeHint")}</p>
    </Card>
  );
}

/** Who played the group's build the most; numbers come from each member's launcher. */
function PlaytimeCard({ groupId }: { groupId: string }) {
  const { t } = useTranslation();
  const rows = useQuery({ queryKey: ["playtime", groupId], queryFn: () => syncApi.playtime(groupId), staleTime: 60_000, retry: false });
  const list = rows.data ?? [];
  if (rows.isError || list.length === 0) return null;
  const total = list.reduce((sum, row) => sum + row.seconds, 0);
  const together = list.reduce((sum, row) => sum + row.together, 0);
  return (
    <Card className="p-5">
      <SectionTitle icon={Clock}>{t("stats.groupTitle")}</SectionTitle>
      <p className="mb-2 text-sm text-ink">{t("stats.groupTotal", { total: formatDuration(total), together: formatDuration(together) })}</p>
      <ol className="space-y-1 text-sm">
        {list.slice(0, 5).map((row, index) => (
          <li key={row.userId} className="flex items-baseline gap-2">
            <span className="w-4 text-right text-xs text-ink-faint">{index + 1}</span>
            <span className="flex-1 truncate text-ink">{row.nickname}</span>
            <span className="text-xs text-ink-dim">{formatDuration(row.seconds)}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
