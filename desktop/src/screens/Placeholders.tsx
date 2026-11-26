import { openPath } from "@tauri-apps/plugin-opener";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { Button, Empty, SectionTitle } from "../components/ui";

export function GroupScreen() {
  const { t } = useTranslation();
  return <Empty>{t("group.soon")}</Empty>;
}

export function LogsScreen() {
  const { t } = useTranslation();
  return (
    <div className="p-6">
      <SectionTitle>{t("logs.launcherLogs")}</SectionTitle>
      <Button onClick={async () => openPath(await api.launcherLogDir())}>{t("logs.open")}</Button>
      <Empty>{t("logs.soon")}</Empty>
    </div>
  );
}
