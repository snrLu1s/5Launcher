import { invoke } from "@tauri-apps/api/core";
import type {
  Account,
  ConfigMarks,
  GroupDetails,
  GroupEvent,
  HistoryItem,
  MemberPlaytime,
  MemberState,
  Proposal,
  PublishPreview,
  SyncStatus,
} from "./types";

export const syncApi = {
  account: () => invoke<Account | null>("sync_account"),
  register: (nickname: string) => invoke<Account>("sync_register", { nickname }),
  rename: (nickname: string) => invoke<Account>("sync_rename", { nickname }),
  updateProfile: (nickname: string | null, avatar: string | null) => invoke<Account>("sync_update_profile", { nickname, avatar }),
  linkCode: () => invoke<{ code: string; expiresAt: number }>("sync_link_code"),
  claimLink: (code: string) => invoke<Account>("sync_claim_link", { code }),
  signOut: () => invoke<void>("sync_sign_out"),

  createGroup: (name: string, profileId: string) => invoke<GroupDetails>("sync_create_group", { name, profileId }),
  joinGroup: (code: string) => invoke<GroupDetails>("sync_join_group", { code }),
  group: (groupId: string) => invoke<GroupDetails>("sync_group", { groupId }),
  rotateInvite: (groupId: string) => invoke<GroupDetails>("sync_rotate_invite", { groupId }),
  setRole: (groupId: string, userId: string, role: "admin" | "member") => invoke<void>("sync_set_role", { groupId, userId, role }),
  removeMember: (groupId: string, userId: string) => invoke<void>("sync_remove_member", { groupId, userId }),
  bindProfile: (groupId: string, profileId: string) => invoke<void>("sync_bind_profile", { groupId, profileId }),

  status: (groupId: string) => invoke<SyncStatus>("sync_status", { groupId }),
  pull: (groupId: string, jobId: string) => invoke<number>("sync_pull", { groupId, jobId }),
  publishPreview: (groupId: string) => invoke<PublishPreview>("sync_publish_preview", { groupId }),
  publish: (groupId: string, message: string) => invoke<number>("sync_publish", { groupId, message }),
  history: (groupId: string) => invoke<HistoryItem[]>("sync_history", { groupId }),

  heartbeat: (groupId: string, playing: boolean, seenEvent: number | null) =>
    invoke<{ latestEvent: number; unread: number } | null>("sync_heartbeat", { groupId, playing, seenEvent }),
  events: (groupId: string, before: number | null) => invoke<GroupEvent[]>("sync_events", { groupId, before }),
  addPlaytime: (groupId: string, seconds: number, together: number) => invoke<void>("sync_add_playtime", { groupId, seconds, together }),
  playtime: (groupId: string) => invoke<MemberPlaytime[]>("sync_playtime", { groupId }),
  presence: (groupId: string) => invoke<MemberState[]>("sync_presence", { groupId }),

  proposals: (groupId: string) => invoke<Proposal[]>("sync_proposals", { groupId }),
  propose: (groupId: string, packageId: string, version: string, note: string) =>
    invoke<void>("sync_propose", { groupId, packageId, version, note }),
  vote: (proposalId: string, value: -1 | 0 | 1) => invoke<void>("sync_vote", { proposalId, value }),
  resolve: (proposalId: string, approve: boolean) => invoke<void>("sync_resolve", { proposalId, approve }),

  configMarks: (profileId: string) => invoke<ConfigMarks>("config_marks", { profileId }),
  setConfigLocal: (profileId: string, path: string, section: string | null, key: string | null, local: boolean) =>
    invoke<ConfigMarks>("set_config_local", { profileId, path, section, key, local }),
};
