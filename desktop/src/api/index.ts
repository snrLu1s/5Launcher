import { invoke } from "@tauri-apps/api/core";
import type {
  ConfigChange,
  ConfigFile,
  ConfigFileInfo,
  Cover,
  GameInfo,
  ImportPreview,
  InstallPlan,
  InstallRequest,
  ListingStatus,
  Lock,
  ModPaths,
  PackageDetails,
  Profile,
  ProfileMod,
  ProfileReport,
  RefreshResult,
  SearchPage,
  SearchQuery,
  Side,
  Snapshot,
} from "./types";

export const api = {
  gameInfo: () => invoke<GameInfo>("game_info"),
  setGameDir: (path: string) => invoke<GameInfo>("set_game_dir", { path }),
  setActiveProfile: (id: string) => invoke<void>("set_active_profile", { id }),
  launchGame: (profileId: string | null) => invoke<void>("launch_game", { profileId }),
  removeDoorstop: () => invoke<void>("remove_doorstop"),

  listProfiles: () => invoke<Profile[]>("list_profiles"),
  createProfile: (name: string) => invoke<Profile>("create_profile", { name }),
  renameProfile: (id: string, name: string) => invoke<Profile>("rename_profile", { id, name }),
  cloneProfile: (id: string, name: string, jobId: string) => invoke<Profile>("clone_profile", { id, name, jobId }),
  deleteProfile: (id: string) => invoke<void>("delete_profile", { id }),
  profileMods: (id: string) => invoke<ProfileMod[]>("profile_mods", { id }),
  profileLock: (id: string) => invoke<Lock>("profile_lock", { id }),
  modPaths: (profileId: string, id: string) => invoke<ModPaths>("mod_paths", { profileId, id }),
  exportProfileCode: (profileId: string) => invoke<string>("export_profile_code", { profileId }),
  exportProfileFile: (profileId: string, path: string) => invoke<void>("export_profile_file", { profileId, path }),
  previewImportCode: (code: string) => invoke<ImportPreview>("preview_import_code", { code }),
  previewImportFile: (path: string) => invoke<ImportPreview>("preview_import_file", { path }),
  importProfile: (token: string, name: string, jobId: string) => invoke<Profile>("import_profile", { token, name, jobId }),

  listingStatus: () => invoke<ListingStatus>("listing_status"),
  refreshListing: (jobId: string) => invoke<RefreshResult>("refresh_listing", { jobId }),
  searchPackages: (query: SearchQuery) => invoke<SearchPage>("search_packages", { query }),
  packageCategories: () => invoke<string[]>("package_categories"),
  packageDetails: (fullName: string) => invoke<PackageDetails>("package_details", { fullName }),
  packageDocument: (owner: string, name: string, version: string, document: "readme" | "changelog") =>
    invoke<string | null>("package_document", { owner, name, version, document }),

  previewInstall: (profileId: string, requests: InstallRequest[]) =>
    invoke<InstallPlan>("preview_install", { profileId, requests }),
  installMods: (profileId: string, requests: InstallRequest[], jobId: string) =>
    invoke<InstallPlan>("install_mods", { profileId, requests, jobId }),
  uninstallMod: (profileId: string, id: string) => invoke<void>("uninstall_mod", { profileId, id }),
  setModEnabled: (profileId: string, id: string, enabled: boolean) =>
    invoke<void>("set_mod_enabled", { profileId, id, enabled }),
  setAllModsEnabled: (profileId: string, enabled: boolean) => invoke<void>("set_all_mods_enabled", { profileId, enabled }),
  removeDisabledMods: (profileId: string) => invoke<number>("remove_disabled_mods", { profileId }),
  addTogetherTime: (profileId: string, seconds: number) => invoke<void>("add_together_time", { profileId, seconds }),
  setProfileCrashed: (profileId: string, crashed: boolean) => invoke<void>("set_profile_crashed", { profileId, crashed }),
  profileCover: (profileId: string) => invoke<Cover>("profile_cover", { profileId }),
  setProfileCover: (profileId: string, path: string | null) => invoke<void>("set_profile_cover", { profileId, path }),
  cancelJob: (jobId: string) => invoke<boolean>("cancel_job", { jobId }),

  launcherLogDir: () => invoke<string>("launcher_log_dir"),

  profileReport: (profileId: string) => invoke<ProfileReport>("profile_report", { profileId }),
  setModSide: (profileId: string, id: string, side: Side | null) => invoke<void>("set_mod_side", { profileId, id, side }),
  listSnapshots: (profileId: string) => invoke<Snapshot[]>("list_snapshots", { profileId }),
  deleteSnapshot: (profileId: string, snapshotId: string) => invoke<void>("delete_snapshot", { profileId, snapshotId }),
  restoreSnapshot: (profileId: string, snapshotId: string, jobId: string) =>
    invoke<Profile>("restore_snapshot", { profileId, snapshotId, jobId }),
  listConfigs: (profileId: string) => invoke<ConfigFileInfo[]>("list_configs", { profileId }),
  readConfig: (profileId: string, path: string) => invoke<ConfigFile>("read_config", { profileId, path }),
  saveConfig: (profileId: string, path: string, changes: ConfigChange[]) =>
    invoke<ConfigFile>("save_config", { profileId, path, changes }),
  modConfigPaths: (profileId: string, id: string) => invoke<string[]>("mod_config_paths", { profileId, id }),
};
