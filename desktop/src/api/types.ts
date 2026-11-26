export interface AppErrorPayload {
  code: string;
  message: string;
}

export interface GameInfo {
  gameDir: string | null;
  steamDir: string | null;
  doorstopInstalled: boolean;
  activeProfile: string | null;
}

export interface Profile {
  id: string;
  name: string;
  createdAt: number;
  modCount: number;
  lockHash: string;
  path: string;
}

export interface ProfileMod {
  id: string;
  version: string;
  enabled: boolean;
  isLoader: boolean;
  name: string;
  owner: string;
  description: string;
  icon: string;
  latest: string | null;
  isDeprecated: boolean;
  categories: string[];
  packageUrl: string | null;
  side: Side;
  sideOverridden: boolean;
}

export interface ModPaths {
  folder: string | null;
  configs: string[];
}

export interface LockedMod {
  id: string;
  version: string;
  sha256: string;
  enabled: boolean;
}

export interface Lock {
  schema: number;
  community: string;
  mods: LockedMod[];
  hash: string;
}

export interface LockDiff {
  added: LockedMod[];
  removed: LockedMod[];
  updated: { id: string; from: string; to: string }[];
  toggled: { id: string; enabled: boolean }[];
}

export type InstallWarning =
  | { kind: "missingPackage"; id: string; requiredBy: string | null }
  | { kind: "versionUnavailable"; id: string; requested: string; using: string }
  | { kind: "deprecated"; id: string };

export interface InstallPlan {
  diff: LockDiff;
  warnings: InstallWarning[];
  downloadBytes: number;
}

export interface InstallRequest {
  id: string;
  version?: string;
}

export type SortOrder = "popular" | "updated" | "rating";

export interface SearchQuery {
  text: string;
  categories: string[];
  sort: SortOrder;
  includeDeprecated: boolean;
  includeNsfw: boolean;
  offset: number;
  limit: number;
}

export interface PackageSummary {
  fullName: string;
  owner: string;
  name: string;
  description: string;
  icon: string;
  packageUrl: string;
  categories: string[];
  rating: number;
  downloads: number;
  dateUpdated: string;
  isDeprecated: boolean;
  latest: string;
}

export interface SearchPage {
  items: PackageSummary[];
  total: number;
}

export interface VersionInfo {
  version: string;
  dependencies: string[];
  downloadUrl: string;
  fileSize: number;
  downloads: number;
  dateCreated: string;
}

export interface PackageDetails {
  summary: PackageSummary;
  versions: VersionInfo[];
}

export interface ListingStatus {
  packages: number;
  updatedAt: number | null;
}

export interface RefreshResult {
  changed: boolean;
  packages: number;
}

export interface JobProgress {
  jobId: string;
  stage: string;
  detail: string | null;
  done: number;
  total: number;
}

export interface ImportedMod {
  id: string;
  version: string;
  enabled: boolean;
  status: "ok" | "missing" | "replaced";
  using: string | null;
}

export interface ImportPreview {
  token: string;
  profileName: string;
  suggestedName: string;
  mods: ImportedMod[];
  configFiles: number;
  plan: InstallPlan;
}

export type Side = "all" | "client";

export interface ModUpdate {
  id: string;
  current: string;
  latest: string;
}

export type ProfileIssue =
  | { kind: "deprecated"; id: string }
  | { kind: "missingDependency"; id: string; dependency: string }
  | { kind: "outdatedDependency"; id: string; dependency: string; required: string; installed: string }
  | { kind: "disabledDependency"; id: string; dependency: string }
  | { kind: "duplicateFile"; file: string; mods: string[] }
  | { kind: "sameName"; name: string; mods: string[] };

export interface ProfileReport {
  updates: ModUpdate[];
  issues: ProfileIssue[];
}

export interface Snapshot {
  id: string;
  createdAt: number;
  reason: "install" | "update" | "uninstall" | "rollback";
  modCount: number;
  lockHash: string;
}

export interface ConfigFileInfo {
  path: string;
  size: number;
}

export type ConfigValueKind = "boolean" | "integer" | "float" | "choice" | "flags" | "text";

export interface ConfigEntry {
  key: string;
  value: string;
  description: string;
  typeName: string | null;
  kind: ConfigValueKind;
  default: string | null;
  choices: string[];
  range: [number, number] | null;
}

export interface ConfigSection {
  name: string;
  entries: ConfigEntry[];
}

export interface ConfigFile {
  sections: ConfigSection[];
}

export interface ConfigChange {
  section: string;
  key: string;
  value: string;
}
