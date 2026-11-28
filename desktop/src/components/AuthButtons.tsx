import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { type Provider, cancelSignIn, signIn, useAuth, useProviders } from "../lib/auth";
import { useAccount } from "../lib/sync";
import { BRAND_COLORS, BrandIcon } from "./BrandIcons";
import { Button, DialogTitle, Icon, Modal } from "./ui";


/** "Sign in with Telegram" / "with Discord"; while the browser half runs, the button says so and can be cancelled. */
export function AuthButtons({ link = false, providers }: { link?: boolean; providers?: Provider[] }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const pending = useAuth((state) => state.pending);
  const fetched = useProviders().data;
  const available = providers ?? fetched ?? [];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {available.map((provider) => (
          <button
            key={provider}
            disabled={!!pending}
            onClick={() => signIn(queryClient, provider, link)}
            style={{ background: BRAND_COLORS[provider] }}
            className="inline-flex h-9 min-w-48 items-center gap-2.5 rounded-[var(--radius-btn)] px-3.5 text-[13px] font-semibold text-white transition-[filter,opacity] hover:brightness-110 active:brightness-95 disabled:opacity-60"
          >
            {pending === provider ? <Icon icon={Loader2} size={18} className="animate-spin" /> : <BrandIcon brand={provider} size={18} />}
            {t(link ? "auth.linkWith" : "auth.signInWith", { provider: t(`auth.${provider}`) })}
          </button>
        ))}
      </div>
      {pending && (
        <p className="text-xs text-ink-dim">
          {t("auth.waiting", { provider: t(`auth.${pending}`) })}{" "}
          <button className="text-signal hover:underline" onClick={cancelSignIn}>
            {t("common.cancel")}
          </button>
        </p>
      )}
    </div>
  );
}

/** Asked once of accounts made before sign-in providers existed, so they keep their groups on a new PC. */
export function LinkPrompt() {
  const { t } = useTranslation();
  const account = useAccount().data;
  const providers = useProviders().data ?? [];
  const { linkAsked, setLinkAsked, pending } = useAuth();
  if (!account || account.identities?.length || linkAsked || providers.length === 0) return null;
  return (
    <Modal onClose={setLinkAsked} width={480}>
      <DialogTitle>{t("auth.linkTitle")}</DialogTitle>
      <p className="mb-4 text-sm text-ink">{t("auth.linkHint", { name: account.nickname })}</p>
      <AuthButtons link providers={providers} />
      <div className="mt-5 flex justify-end">
        <Button onClick={setLinkAsked} disabled={!!pending}>
          {t("auth.later")}
        </Button>
      </div>
    </Modal>
  );
}
