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

export interface Playtime {
  seconds: number;
  /** Seconds in the same lobby as members of the profile's group. */
  together: number;
  lastPlayed: number | null;
  crashed: boolean;
}

export interface Profile {
  id: string;
  name: string;
  createdAt: number;
  modCount: number;
  lockHash: string;
  path: string;
  playtime: Playtime;
  groupId: string | null;
  appliedRev: number;
}

export interface Cover {
  custom: string | null;
  icons: string[];
}

export interface MemberPlaytime {
  userId: string;
  nickname: string;
  seconds: number;
  together: number;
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

export type SortOrder = "popular" | "trendingWeek" | "trendingMonth" | "updated" | "rating";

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
  growth: number | null;
}

export interface SearchPage {
  items: PackageSummary[];
  total: number;
  historyPending: boolean;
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

export type GroupRole = "owner" | "admin" | "member";

export interface GroupSummary {
  id: string;
  name: string;
  role: GroupRole;
  rev: number;
}

export interface Account {
  userId: string;
  nickname: string;
  avatar?: string | null;
  identities?: { provider: "telegram" | "discord"; name: string; avatar?: string | null }[];
  groups: GroupSummary[];
}

export interface GroupMember {
  userId: string;
  nickname: string;
  avatar?: string | null;
  role: GroupRole;
  joinedAt: number;
}

export interface GroupDetails {
  group: { id: string; name: string; rev: number; role: GroupRole; inviteCode: string | null; members: GroupMember[] };
  profileId: string | null;
  appliedRev: number;
}

export interface SyncStatus {
  profileId: string;
  appliedRev: number;
  remote: { rev: number; author: string; message: string; createdAt: number; lockHash: string } | null;
  diff: LockDiff;
  configChanges: string[];
  upToDate: boolean;
}

export interface PublishPreview {
  baseRev: number;
  remoteRev: number;
  diff: LockDiff;
  configChanges: string[];
}

export interface HistoryItem {
  rev: number;
  lockHash: string;
  message: string;
  createdAt: number;
  author: string;
}

export interface Mismatch {
  id: string;
  theirs: string | null;
  expected: string | null;
}

export interface MemberState {
  userId: string;
  nickname: string;
  status: "online" | "playing";
  online: boolean;
  updatedAt: number;
  matchesBuild: boolean;
  mismatches: Mismatch[];
  lobby: LobbyInfo | null;
}

/** A Steam lobby as the companion mod reports it. */
export interface LobbyInfo {
  id: string;
  host: boolean;
  joinable: boolean;
  inRound: boolean;
  members: number;
  max: number;
}

export interface Proposal {
  id: string;
  packageId: string;
  version: string;
  note: string;
  status: "open" | "approved" | "rejected";
  createdAt: number;
  author: string;
  up: number;
  down: number;
  myVote: number;
}

export interface LocalKey {
  path: string;
  section: string;
  key: string;
}

export interface ConfigMarks {
  files: string[];
  keys: LocalKey[];
  groupId: string | null;
}

export type Problem =
  | { kind: "missingDependency"; plugin: string; dependencies: string }
  | { kind: "incompatible"; plugin: string; with: string }
  | { kind: "loadFailed"; plugin: string; error: string }
  | { kind: "patchFailed"; detail: string }
  | { kind: "exception"; exception: string; message: string }
  | { kind: "olderDuplicate"; plugin: string }
  | { kind: "gameCrashed" }
  | { kind: "outOfMemory" };

export type Finding = Problem & {
  severity: "error" | "warning";
  modId: string | null;
  count: number;
  line: number;
  excerpt: string;
};

export interface CrashReport {
  logPath: string;
  playerLogPath: string | null;
  exists: boolean;
  writtenAt: number | null;
  pluginsLoaded: number;
  findings: Finding[];
}

export interface CacheUsage {
  archivesBytes: number;
  extractedBytes: number;
  packages: number;
  unusedPackages: number;
  unusedBytes: number;
  tempBytes: number;
  logsBytes: number;
}

export interface GameRun {
  profileId: string | null;
  running: boolean;
  startedAt: number | null;
  exited: boolean;
}

export interface DiscordPresence {
  details: string;
  state: string | null;
  startedAt: number | null;
  button: string | null;
}

export interface FeedDiff {
  added: { id: string; version: string }[];
  removed: { id: string; version: string }[];
  updated: { id: string; from: string; to: string }[];
  toggled: { id: string; enabled: boolean }[];
  configs: string[];
  counts: { added: number; removed: number; updated: number; toggled: number; configs: number };
}

export type GroupEventData =
  | { kind: "created"; data: { name: string } }
  | { kind: "joined" | "left"; data: Record<string, never> }
  | { kind: "removed"; data: { targetId: string; targetName: string } }
  | { kind: "role"; data: { targetId: string; targetName: string; role: "admin" | "member" } }
  | { kind: "published"; data: FeedDiff & { rev: number; message: string } }
  | { kind: "proposed"; data: { proposalId: string; packageId: string; version: string; note: string } }
  | { kind: "resolved"; data: { proposalId: string; packageId: string; version: string; approved: boolean; up: number; down: number } };

export type GroupEvent = GroupEventData & { id: number; actorId: string; actor: string; createdAt: number };
