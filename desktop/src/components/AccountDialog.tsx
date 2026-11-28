import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { ImageMinus, ImagePlus, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { syncApi } from "../api/sync";
import type { Account } from "../api/types";
import { type Provider, useProviders } from "../lib/auth";
import { errorText } from "../lib/errors";
import { useAccount } from "../lib/sync";
import { useUi } from "../stores/ui";
import { AuthButtons } from "./AuthButtons";
import { BRAND_COLORS, BrandIcon } from "./BrandIcons";
import { confirmAction } from "./Dialogs";
import { Button, DialogTitle, Modal } from "./ui";

export const useAccountDialog = create<{ open: boolean; show: (open: boolean) => void }>((set) => ({ open: false, show: (open) => set({ open }) }));

/** The account's picture, or its first letter on a quiet disc. */
export function UserAvatar({ name, src, size = 28 }: { name: string; src?: string | null; size?: number }) {
  if (src) return <img src={src} alt="" draggable={false} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full bg-panel-raised font-bold text-ink"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    >
      {(name || "?").slice(0, 1).toUpperCase()}
    </div>
  );
}

/** Opened from the name at the bottom of the sidebar: sign in, or change the nickname, avatar and linked accounts. */
export function AccountDialog() {
  const { open, show } = useAccountDialog();
  const account = useAccount().data;
  if (!open) return null;
  return (
    <Modal onClose={() => show(false)} width={460}>
      {account ? <Profile account={account} onClose={() => show(false)} /> : <SignedOut onClose={() => show(false)} />}
    </Modal>
  );
}

function SignedOut({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const setScreen = useUi((state) => state.setScreen);
  const account = useAccount().data;
  useEffect(() => {
    if (account) onClose();
  }, [account, onClose]);
  return (
    <>
      <DialogTitle>{t("account.signInTitle")}</DialogTitle>
      <p className="mb-4 text-sm text-ink-dim">{t("account.signInHint")}</p>
      <AuthButtons />
      <button
        className="mt-4 text-xs text-signal hover:underline"
        onClick={() => {
          setScreen("group");
          onClose();
        }}
      >
        {t("account.haveCode")}
      </button>
    </>
  );
}

function Profile({ account, onClose }: { account: Account; onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useUi((state) => state.showToast);
  const providers = useProviders().data ?? [];
  const [nickname, setNickname] = useState(account.nickname);
  const [busy, setBusy] = useState(false);
  const linked = account.identities ?? [];
  const missing = providers.filter((provider) => !linked.some((identity) => identity.provider === provider));

  const update = async (change: { nickname?: string; avatar?: string }) => {
    setBusy(true);
    try {
      queryClient.setQueryData(["account"], await syncApi.updateProfile(change.nickname ?? null, change.avatar ?? null));
      queryClient.invalidateQueries({ queryKey: ["group"] });
    } catch (error) {
      showToast(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const upload = async () => {
    const path = await open({ multiple: false, filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp"] }] });
    if (!path) return;
    try {
      await update({ avatar: await invoke<string>("prepare_avatar", { path }) });
    } catch (error) {
      showToast(errorText(error));
    }
  };

  const signOut = async () => {
    const ok = await confirmAction({ title: t("group.signOut"), message: t("group.signOutMessage"), confirmLabel: t("group.signOut"), danger: true });
    if (!ok) return;
    await syncApi.signOut();
    queryClient.setQueryData(["account"], null);
    onClose();
  };

  return (
    <>
      <DialogTitle>{t("account.title")}</DialogTitle>
      <div className="mt-3 flex items-center gap-4">
        <UserAvatar name={account.nickname} src={account.avatar} size={64} />
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" icon={ImagePlus} disabled={busy} onClick={upload}>
            {t("account.upload")}
          </Button>
          {linked
            .filter((identity) => identity.avatar)
            .map((identity) => (
              <Button key={identity.provider} size="sm" disabled={busy || account.avatar === identity.avatar} onClick={() => update({ avatar: identity.provider })}>
                {t("account.fromProvider", { provider: t(`auth.${identity.provider}`) })}
              </Button>
            ))}
          {account.avatar && (
            <Button size="sm" icon={ImageMinus} disabled={busy} onClick={() => update({ avatar: "none" })}>
              {t("account.removeAvatar")}
            </Button>
          )}
        </div>
      </div>

      <form
        className="mt-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (nickname.trim() && nickname.trim() !== account.nickname) update({ nickname: nickname.trim() });
        }}
      >
        <label className="mb-1 block text-xs text-ink-dim">{t("account.nickname")}</label>
        <div className="flex gap-2">
          <input
            value={nickname}
            maxLength={32}
            onChange={(event) => setNickname(event.target.value)}
            className="h-8 min-w-0 flex-1 border border-line-bright px-2.5 text-sm text-ink outline-none focus:border-signal"
          />
          <Button type="submit" variant="primary" disabled={busy || !nickname.trim() || nickname.trim() === account.nickname}>
            {t("account.save")}
          </Button>
        </div>
      </form>

      <div className="mt-5">
        <div className="mb-1.5 text-xs text-ink-dim">{t("account.linked")}</div>
        {linked.length === 0 && <p className="mb-2 text-xs text-ink-faint">{t("account.noneLinked")}</p>}
        <ul className="mb-2 space-y-1">
          {linked.map((identity) => (
            <li key={identity.provider} className="flex items-center gap-2 text-sm">
              <span style={{ color: BRAND_COLORS[identity.provider] }} title={t(`auth.${identity.provider}`)}>
                <BrandIcon brand={identity.provider} size={16} />
              </span>
              <UserAvatar name={identity.name} src={identity.avatar} size={20} />
              <span className="text-ink">{identity.name}</span>
            </li>
          ))}
        </ul>
        {missing.length > 0 && <AuthButtons link providers={missing as Provider[]} />}
      </div>

      <div className="mt-6 flex justify-between">
        <Button variant="danger" icon={LogOut} onClick={signOut}>
          {t("group.signOut")}
        </Button>
        <Button onClick={onClose}>{t("common.close")}</Button>
      </div>
    </>
  );
}
