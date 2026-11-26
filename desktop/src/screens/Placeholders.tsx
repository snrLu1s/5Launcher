import { openPath } from "@tauri-apps/plugin-opener";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { Button, EmptyState } from "../components/ui";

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
