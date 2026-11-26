import { openPath } from "@tauri-apps/plugin-opener";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { Button, EmptyState } from "../components/ui";

export function GroupScreen() {
  const { t } = useTranslation();
  return <EmptyState icon={"(o)─(o)\n  │\n (o)"} title={t("group.soon")} hint={t("group.soonHint")} />;
}

export function LogsScreen() {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon="[ LOG ]"
      title={t("logs.soon")}
      action={<Button onClick={async () => openPath(await api.launcherLogDir())}>{t("logs.open")}</Button>}
    />
  );
}
