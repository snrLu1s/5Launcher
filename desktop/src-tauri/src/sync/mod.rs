pub mod client;
pub mod configs;

use std::collections::BTreeMap;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, State};

use crate::error::{AppError, AppResult, SyncErrorKind};
use crate::install::materialize;
use crate::profiles::lock::{diff, Lock, LockDiff};
use crate::profiles::meta::{GroupLink, LocalKey, ProfileMeta};
use crate::profiles::{self, snapshots, transfer};
use crate::AppState;
use client::SyncClient;

const TOKEN_KEY: &str = "sync_token";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupSummary {
    pub id: String,
    pub name: String,
    pub role: String,
    pub rev: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub user_id: String,
    pub nickname: String,
    #[serde(default)]
    pub avatar: Option<String>,
    /// Telegram or Discord accounts this one signs in with; empty for an old nickname-only account.
    #[serde(default)]
    pub identities: Vec<Identity>,
    pub groups: Vec<GroupSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub provider: String,
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStart {
    login_id: String,
    url: String,
    expires_at: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthPoll {
    status: String,
    token: Option<String>,
    message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum AuthProgress {
    Pending,
    Done { account: Account },
    Failed { message: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceGrant {
    token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub user_id: String,
    pub nickname: String,
    #[serde(default)]
    pub avatar: Option<String>,
    pub role: String,
    pub joined_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupView {
    pub id: String,
    pub name: String,
    pub rev: i64,
    pub role: String,
    pub invite_code: Option<String>,
    pub members: Vec<Member>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Revision {
    rev: i64,
    lock: Lock,
    message: String,
    author: String,
    created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub rev: i64,
    pub lock_hash: String,
    pub message: String,
    pub created_at: i64,
    pub author: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceMod {
    pub id: String,
    pub version: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresenceEntry {
    user_id: String,
    nickname: String,
    status: String,
    lock_hash: String,
    online: bool,
    updated_at: i64,
    mods: Vec<PresenceMod>,
    #[serde(default)]
    lobby: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: String,
    pub package_id: String,
    pub version: String,
    pub note: String,
    pub status: String,
    pub created_at: i64,
    pub author: String,
    pub up: i64,
    pub down: i64,
    pub my_vote: i64,
}

pub(crate) fn client<'a>(state: &'a AppState, require_token: bool) -> AppResult<SyncClient<'a>> {
    let token = state.db.setting(TOKEN_KEY)?;
    if require_token && token.is_none() {
        return Err(AppError::Sync(SyncErrorKind::NotSignedIn, "Sign in to use groups.".into()));
    }
    Ok(SyncClient { http: &state.http, base: client::server_url(), token })
}

fn store_token(state: &AppState, token: &str) -> AppResult<()> {
    state.db.set_setting(TOKEN_KEY, token)
}

fn profile_ids(state: &AppState) -> AppResult<Vec<String>> {
    Ok(state
        .db
        .conn()
        .prepare("SELECT id FROM profiles")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// The local profile that mirrors a group's build, if one is linked.
fn bound_profile(state: &AppState, group_id: &str) -> AppResult<Option<(String, ProfileMeta)>> {
    for id in profile_ids(state)? {
        let meta = ProfileMeta::read(&state.paths.profile(&id))?;
        if meta.group.as_ref().is_some_and(|link| link.group_id == group_id) {
            return Ok(Some((id, meta)));
        }
    }
    Ok(None)
}

fn require_bound(state: &AppState, group_id: &str) -> AppResult<(String, ProfileMeta)> {
    bound_profile(state, group_id)?.ok_or_else(|| AppError::Other("No local profile is linked to this group.".into()))
}

fn bind(state: &AppState, group_id: &str, profile_id: &str) -> AppResult<()> {
    for id in profile_ids(state)? {
        let dir = state.paths.profile(&id);
        let mut meta = ProfileMeta::read(&dir)?;
        let linked_here = meta.group.as_ref().is_some_and(|link| link.group_id == group_id);
        if id == profile_id && !linked_here {
            meta.group = Some(GroupLink { group_id: group_id.to_string(), applied_rev: 0 });
            meta.write(&dir)?;
        } else if id != profile_id && linked_here {
            meta.group = None;
            meta.write(&dir)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn sync_account(state: State<'_, AppState>) -> AppResult<Option<Account>> {
    let client = client(&state, false)?;
    if client.token.is_none() {
        return Ok(None);
    }
    match client.get::<Account>("/v1/me").await {
        Err(AppError::Sync(SyncErrorKind::Unauthorized, _)) => {
            state.db.remove_setting(TOKEN_KEY)?;
            Ok(None)
        }
        other => other,
    }
}

#[derive(Serialize, Deserialize)]
pub struct Providers {
    providers: Vec<String>,
}

/// Which sign-in buttons to show; an older server without the endpoint offers none.
#[tauri::command]
pub async fn sync_auth_providers(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    match client(&state, false)?.get::<Providers>("/v1/auth/providers").await {
        Ok(found) => Ok(found.map(|p| p.providers).unwrap_or_default()),
        Err(AppError::Sync(_, _)) => Ok(Vec::new()),
        Err(err) => Err(err),
    }
}

/// Starts a Telegram or Discord sign-in. With `link` the identity is attached to the account
/// this device is already signed in to, so its groups stay.
#[tauri::command]
pub async fn sync_auth_start(state: State<'_, AppState>, provider: String, link: bool) -> AppResult<AuthStart> {
    client(&state, link)?.post("/v1/auth/start", &json!({ "provider": provider })).await
}

#[tauri::command]
pub async fn sync_auth_poll(state: State<'_, AppState>, login_id: String) -> AppResult<AuthProgress> {
    let poll: AuthPoll = client(&state, false)?.post("/v1/auth/poll", &json!({ "loginId": login_id })).await?;
    match poll.status.as_str() {
        "pending" => Ok(AuthProgress::Pending),
        "done" => {
            if let Some(token) = poll.token {
                store_token(&state, &token)?;
            }
            let account = client(&state, true)?.get("/v1/me").await?.ok_or_else(|| AppError::Other("Empty response".into()))?;
            Ok(AuthProgress::Done { account })
        }
        _ => Ok(AuthProgress::Failed { message: poll.message.unwrap_or_default() }),
    }
}

/// Nickname and avatar in one call; the avatar is a data URL, "telegram", "discord" or "none".
#[tauri::command]
pub async fn sync_update_profile(state: State<'_, AppState>, nickname: Option<String>, avatar: Option<String>) -> AppResult<Account> {
    let mut body = serde_json::Map::new();
    if let Some(nickname) = nickname {
        body.insert("nickname".into(), json!(nickname));
    }
    if let Some(avatar) = avatar {
        body.insert("avatar".into(), json!(avatar));
    }
    client(&state, true)?
        .send(Method::PATCH, "/v1/me", Some(&serde_json::Value::Object(body)))
        .await?
        .ok_or_else(|| AppError::Other("Empty response".into()))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCode {
    code: String,
    expires_at: i64,
}

#[tauri::command]
pub async fn sync_link_code(state: State<'_, AppState>) -> AppResult<LinkCode> {
    client(&state, true)?.post("/v1/devices/link", &json!({})).await
}

#[tauri::command]
pub async fn sync_claim_link(state: State<'_, AppState>, code: String) -> AppResult<Account> {
    let grant: DeviceGrant = client(&state, false)?.post("/v1/devices/link/claim", &json!({ "code": code })).await?;
    store_token(&state, &grant.token)?;
    client(&state, true)?.get("/v1/me").await?.ok_or_else(|| AppError::Other("Empty response".into()))
}

/// Deletes the account and all of its data on the server, then forgets it here.
#[tauri::command]
pub async fn sync_delete_account(state: State<'_, AppState>) -> AppResult<()> {
    client(&state, true)?.send::<serde_json::Value, serde::de::IgnoredAny>(Method::DELETE, "/v1/me", None).await?;
    state.db.remove_setting(TOKEN_KEY)
}

#[tauri::command(async)]
pub fn sync_sign_out(state: State<'_, AppState>) -> AppResult<()> {
    state.db.remove_setting(TOKEN_KEY)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDetails {
    pub group: GroupView,
    pub profile_id: Option<String>,
    pub applied_rev: i64,
}

async fn details(state: &AppState, group: GroupView) -> AppResult<GroupDetails> {
    let bound = bound_profile(state, &group.id)?;
    Ok(GroupDetails {
        applied_rev: bound.as_ref().and_then(|(_, meta)| meta.group.as_ref()).map_or(0, |link| link.applied_rev),
        profile_id: bound.map(|(id, _)| id),
        group,
    })
}

#[tauri::command]
pub async fn sync_create_group(state: State<'_, AppState>, name: String, profile_id: String) -> AppResult<GroupDetails> {
    profiles::require(&state.db, &profile_id)?;
    let group: GroupView = client(&state, true)?.post("/v1/groups", &json!({ "name": name })).await?;
    bind(&state, &group.id, &profile_id)?;
    details(&state, group).await
}

/// Joining creates a fresh local profile for the group; the first pull fills it.
#[tauri::command]
pub async fn sync_join_group(state: State<'_, AppState>, code: String) -> AppResult<GroupDetails> {
    let group: GroupView = client(&state, true)?.post("/v1/groups/join", &json!({ "code": code.trim() })).await?;
    if bound_profile(&state, &group.id)?.is_none() {
        let taken: Vec<String> = state
            .db
            .conn()
            .prepare("SELECT name FROM profiles")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let profile = profiles::create_named(&state, &transfer::unique_name(&group.name, &taken))?;
        bind(&state, &group.id, &profile)?;
    }
    details(&state, group).await
}

#[tauri::command]
pub async fn sync_group(state: State<'_, AppState>, group_id: String) -> AppResult<GroupDetails> {
    let group: GroupView = client(&state, true)?.get(&format!("/v1/groups/{group_id}")).await?.ok_or_else(|| AppError::Other("Empty response".into()))?;
    details(&state, group).await
}

#[tauri::command]
pub async fn sync_rotate_invite(state: State<'_, AppState>, group_id: String) -> AppResult<GroupDetails> {
    let group: GroupView = client(&state, true)?.post(&format!("/v1/groups/{group_id}/invite"), &json!({})).await?;
    details(&state, group).await
}

#[tauri::command]
pub async fn sync_set_role(state: State<'_, AppState>, group_id: String, user_id: String, role: String) -> AppResult<()> {
    client(&state, true)?.call(Method::PATCH, &format!("/v1/groups/{group_id}/members/{user_id}"), &json!({ "role": role })).await
}

/// Leaving keeps the local profile but unlinks it, so it stops following the group.
#[tauri::command]
pub async fn sync_remove_member(state: State<'_, AppState>, group_id: String, user_id: String) -> AppResult<()> {
    client(&state, true)?.call(Method::DELETE, &format!("/v1/groups/{group_id}/members/{user_id}"), &json!({})).await?;
    let me: Option<Account> = client(&state, true)?.get("/v1/me").await?;
    if me.is_some_and(|account| account.user_id == user_id) {
        if let Some((profile_id, mut meta)) = bound_profile(&state, &group_id)? {
            meta.group = None;
            meta.write(&state.paths.profile(&profile_id))?;
        }
    }
    Ok(())
}

#[tauri::command(async)]
pub fn sync_bind_profile(state: State<'_, AppState>, group_id: String, profile_id: String) -> AppResult<()> {
    profiles::require(&state.db, &profile_id)?;
    bind(&state, &group_id, &profile_id)
}

async fn latest(state: &AppState, group_id: &str) -> AppResult<Option<Revision>> {
    client(state, true)?.get(&format!("/v1/groups/{group_id}/revisions/latest")).await
}

async fn revision_configs(state: &AppState, group_id: &str, rev: i64) -> AppResult<configs::ConfigSet> {
    if rev == 0 {
        return Ok(configs::ConfigSet::new());
    }
    Ok(client(state, true)?.get(&format!("/v1/groups/{group_id}/revisions/{rev}/configs")).await?.unwrap_or_default())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBuild {
    pub rev: i64,
    pub author: String,
    pub message: String,
    pub created_at: i64,
    pub lock_hash: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub profile_id: String,
    pub applied_rev: i64,
    pub remote: Option<RemoteBuild>,
    /// From this player's profile to the group build.
    pub diff: LockDiff,
    pub config_changes: Vec<String>,
    pub up_to_date: bool,
}

#[tauri::command]
pub async fn sync_status(state: State<'_, AppState>, group_id: String) -> AppResult<SyncStatus> {
    let (profile_id, meta) = require_bound(&state, &group_id)?;
    let applied_rev = meta.group.as_ref().map_or(0, |link| link.applied_rev);
    let Some(remote) = latest(&state, &group_id).await? else {
        return Ok(SyncStatus { profile_id, applied_rev, remote: None, diff: LockDiff::default(), config_changes: vec![], up_to_date: true });
    };
    let dir = state.paths.profile(&profile_id);
    let local = Lock::read(&dir)?;
    let changes = diff(&local, &remote.lock);
    let current = configs::read_all(&dir)?;
    let incoming = configs::for_apply(&revision_configs(&state, &group_id, remote.rev).await?, &current, &meta)?;
    let config_changes = configs::changed_paths(&current, &incoming);
    Ok(SyncStatus {
        up_to_date: changes.is_empty() && config_changes.is_empty(),
        remote: Some(RemoteBuild {
            rev: remote.rev,
            author: remote.author,
            message: remote.message,
            created_at: remote.created_at,
            lock_hash: remote.lock.hash.clone(),
        }),
        profile_id,
        applied_rev,
        diff: changes,
        config_changes,
    })
}

/// Makes the linked profile exactly the group build: same archives (sha256 enforced), same shared configs.
#[tauri::command]
pub async fn sync_pull(app: AppHandle, state: State<'_, AppState>, group_id: String, job_id: String) -> AppResult<i64> {
    let (profile_id, _) = require_bound(&state, &group_id)?;
    let _busy = state.busy.claim(&profile_id)?;
    let remote = latest(&state, &group_id).await?.ok_or_else(|| AppError::Other("The group has no build yet.".into()))?;
    let remote_configs = revision_configs(&state, &group_id, remote.rev).await?;
    let dir = state.paths.profile(&profile_id);
    let target = profiles::target_from_lock(&state, &remote.lock)?;

    if !Lock::read(&dir)?.mods.is_empty() {
        snapshots::create(&dir, "sync")?;
    }
    let guard = state.jobs.start(&app, job_id);
    materialize(&state, &profile_id, &target, Vec::new(), &guard.job).await?;

    let mut meta = ProfileMeta::read(&dir)?;
    let current = configs::read_all(&dir)?;
    let incoming = configs::for_apply(&remote_configs, &current, &meta)?;
    configs::write_changed(&dir, &incoming, &current)?;
    meta.group = Some(GroupLink { group_id: group_id.clone(), applied_rev: remote.rev });
    meta.write(&dir)?;
    Ok(remote.rev)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishPreview {
    pub base_rev: i64,
    pub remote_rev: i64,
    /// From the group build to what would be published.
    pub diff: LockDiff,
    pub config_changes: Vec<String>,
}

async fn prepare_publish(state: &AppState, group_id: &str) -> AppResult<(String, ProfileMeta, Lock, configs::ConfigSet, PublishPreview)> {
    let (profile_id, meta) = require_bound(state, group_id)?;
    let dir = state.paths.profile(&profile_id);
    let local = Lock::read(&dir)?;
    let remote = latest(state, group_id).await?;
    let remote_rev = remote.as_ref().map_or(0, |r| r.rev);
    let remote_lock = remote.map(|r| r.lock).unwrap_or_default();
    let previous = revision_configs(state, group_id, remote_rev).await?;
    let outgoing = configs::for_publish(&configs::read_all(&dir)?, &previous, &meta)?;
    let preview = PublishPreview {
        base_rev: meta.group.as_ref().map_or(0, |link| link.applied_rev),
        remote_rev,
        diff: diff(&remote_lock, &local),
        config_changes: configs::changed_paths(&previous, &outgoing),
    };
    Ok((profile_id, meta, local, outgoing, preview))
}

#[tauri::command]
pub async fn sync_publish_preview(state: State<'_, AppState>, group_id: String) -> AppResult<PublishPreview> {
    Ok(prepare_publish(&state, &group_id).await?.4)
}

/// Publishes on top of the revision this profile last synced. If someone else published since,
/// the server answers 409 and the admin pulls first instead of silently overwriting their work.
#[tauri::command]
pub async fn sync_publish(state: State<'_, AppState>, group_id: String, message: String) -> AppResult<i64> {
    let (profile_id, mut meta, local, outgoing, preview) = prepare_publish(&state, &group_id).await?;
    if preview.base_rev != preview.remote_rev {
        return Err(AppError::Sync(SyncErrorKind::Conflict, "The group build changed since your last sync.".into()));
    }
    let published: serde_json::Value = client(&state, true)?
        .post(
            &format!("/v1/groups/{group_id}/revisions"),
            &json!({ "baseRev": preview.base_rev, "lock": local, "configs": outgoing, "message": message.trim() }),
        )
        .await?;
    let rev = published["rev"].as_i64().unwrap_or(preview.base_rev + 1);
    meta.group = Some(GroupLink { group_id, applied_rev: rev });
    meta.write(&state.paths.profile(&profile_id))?;
    Ok(rev)
}

#[tauri::command]
pub async fn sync_history(state: State<'_, AppState>, group_id: String) -> AppResult<Vec<HistoryItem>> {
    Ok(client(&state, true)?.get(&format!("/v1/groups/{group_id}/revisions")).await?.unwrap_or_default())
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FeedState {
    pub latest_event: i64,
    pub unread: i64,
    /// The group's presence, which newer servers send along so it need not be asked for separately.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<MemberState>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Heartbeat {
    latest_event: i64,
    unread: i64,
    #[serde(default)]
    rev: Option<i64>,
    #[serde(default)]
    presence: Option<Vec<PresenceEntry>>,
}

/// The latest build per group, kept until the group's revision moves on, so presence checks
/// do not fetch the same build again and again.
static BUILDS: std::sync::Mutex<Option<std::collections::HashMap<String, Revision>>> = std::sync::Mutex::new(None);

async fn latest_known(state: &AppState, group_id: &str, rev: Option<i64>) -> AppResult<Option<Revision>> {
    if let Some(rev) = rev {
        let cached = BUILDS.lock().unwrap().as_ref().and_then(|builds| builds.get(group_id).cloned());
        if let Some(found) = cached.filter(|found| found.rev == rev) {
            return Ok(Some(found));
        }
    }
    let fetched = latest(state, group_id).await?;
    if let Some(found) = &fetched {
        BUILDS.lock().unwrap().get_or_insert_with(std::collections::HashMap::new).insert(group_id.to_string(), found.clone());
    }
    Ok(fetched)
}

fn member_states(entries: Vec<PresenceEntry>, build: Option<&Lock>) -> Vec<MemberState> {
    entries
        .into_iter()
        .map(|entry| {
            let found = build.map(|lock| mismatches(lock, &entry.mods)).unwrap_or_default();
            MemberState {
                matches_build: build.is_none_or(|lock| lock.hash == entry.lock_hash || found.is_empty()),
                user_id: entry.user_id,
                nickname: entry.nickname,
                status: entry.status,
                online: entry.online,
                updated_at: entry.updated_at,
                mismatches: found,
                lobby: entry.lobby,
            }
        })
        .collect()
}

/// `seen_event` is the newest feed event this device has shown; the answer says how many came after it.
#[tauri::command]
pub async fn sync_heartbeat(
    state: State<'_, AppState>,
    group_id: String,
    playing: bool,
    seen_event: Option<i64>,
) -> AppResult<Option<FeedState>> {
    let Some((profile_id, _)) = bound_profile(&state, &group_id)? else { return Ok(None) };
    let lock = Lock::read(&state.paths.profile(&profile_id))?;
    let status = if playing { "playing" } else { "online" };
    let lobby = crate::companion::lobby_status(&state.paths.profile(&profile_id)).map(|lobby| {
        json!({ "id": lobby.id, "host": lobby.host, "joinable": lobby.joinable, "inRound": lobby.in_round, "members": lobby.members, "max": lobby.max })
    });
    let body = json!({ "status": status, "lock": lock, "seenEvent": seen_event, "lobby": lobby });
    let Some(beat): Option<Heartbeat> = client(&state, true)?.send(Method::PUT, &format!("/v1/groups/{group_id}/presence"), Some(&body)).await? else {
        return Ok(None);
    };
    let members = match beat.presence {
        Some(entries) => {
            let build = latest_known(&state, &group_id, beat.rev).await?;
            Some(member_states(entries, build.as_ref().map(|found| &found.lock)))
        }
        None => None,
    };
    Ok(Some(FeedState { latest_event: beat.latest_event, unread: beat.unread, members }))
}

/// One page of the group feed, newest first. Events are passed through as the server shapes them.
#[tauri::command]
pub async fn sync_events(state: State<'_, AppState>, group_id: String, before: Option<i64>) -> AppResult<Vec<serde_json::Value>> {
    let query = before.map(|id| format!("?before={id}")).unwrap_or_default();
    Ok(client(&state, true)?.get(&format!("/v1/groups/{group_id}/events{query}")).await?.unwrap_or_default())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mismatch {
    pub id: String,
    /// What this player has; `None` means the mod is missing or disabled for them.
    pub theirs: Option<String>,
    /// What the group build has; `None` means they have an extra mod the build does not.
    pub expected: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberState {
    pub user_id: String,
    pub nickname: String,
    pub status: String,
    pub online: bool,
    pub updated_at: i64,
    pub matches_build: bool,
    pub mismatches: Vec<Mismatch>,
    /// The Steam lobby the player is in, reported by the companion mod.
    pub lobby: Option<serde_json::Value>,
}

/// Only enabled mods matter for "can we play together"; a disabled mod is as good as missing.
pub fn mismatches(build: &Lock, theirs: &[PresenceMod]) -> Vec<Mismatch> {
    let enabled: BTreeMap<String, &PresenceMod> =
        theirs.iter().filter(|m| m.enabled).map(|m| (m.id.to_lowercase(), m)).collect();
    let expected: BTreeMap<String, &crate::profiles::lock::LockedMod> =
        build.mods.iter().filter(|m| m.enabled).map(|m| (m.id.to_lowercase(), m)).collect();
    let mut found = Vec::new();
    for (key, wanted) in &expected {
        match enabled.get(key) {
            Some(have) if have.version == wanted.version => {}
            Some(have) => found.push(Mismatch { id: wanted.id.clone(), theirs: Some(have.version.clone()), expected: Some(wanted.version.clone()) }),
            None => found.push(Mismatch { id: wanted.id.clone(), theirs: None, expected: Some(wanted.version.clone()) }),
        }
    }
    for (key, have) in &enabled {
        if !expected.contains_key(key) {
            found.push(Mismatch { id: have.id.clone(), theirs: Some(have.version.clone()), expected: None });
        }
    }
    found
}

#[tauri::command]
pub async fn sync_presence(state: State<'_, AppState>, group_id: String) -> AppResult<Vec<MemberState>> {
    let entries: Vec<PresenceEntry> = client(&state, true)?.get(&format!("/v1/groups/{group_id}/presence")).await?.unwrap_or_default();
    let build = latest_known(&state, &group_id, None).await?;
    Ok(member_states(entries, build.as_ref().map(|found| &found.lock)))
}

#[tauri::command]
pub async fn sync_proposals(state: State<'_, AppState>, group_id: String) -> AppResult<Vec<Proposal>> {
    Ok(client(&state, true)?.get(&format!("/v1/groups/{group_id}/proposals")).await?.unwrap_or_default())
}

#[tauri::command]
pub async fn sync_propose(state: State<'_, AppState>, group_id: String, package_id: String, version: String, note: String) -> AppResult<()> {
    let _: serde_json::Value = client(&state, true)?
        .post(&format!("/v1/groups/{group_id}/proposals"), &json!({ "packageId": package_id, "version": version, "note": note }))
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn sync_vote(state: State<'_, AppState>, proposal_id: String, value: i64) -> AppResult<()> {
    client(&state, true)?.call(Method::PUT, &format!("/v1/proposals/{proposal_id}/vote"), &json!({ "value": value })).await
}

#[tauri::command]
pub async fn sync_resolve(state: State<'_, AppState>, proposal_id: String, approve: bool) -> AppResult<()> {
    client(&state, true)?.call(Method::POST, &format!("/v1/proposals/{proposal_id}/resolve"), &json!({ "approve": approve })).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigMarks {
    pub files: Vec<String>,
    pub keys: Vec<LocalKey>,
    pub group_id: Option<String>,
}

#[tauri::command(async)]
pub fn config_marks(state: State<'_, AppState>, profile_id: String) -> AppResult<ConfigMarks> {
    profiles::require(&state.db, &profile_id)?;
    let meta = ProfileMeta::read(&state.paths.profile(&profile_id))?;
    Ok(ConfigMarks {
        files: meta.local_files.into_iter().collect(),
        keys: meta.local_keys.into_iter().collect(),
        group_id: meta.group.map(|link| link.group_id),
    })
}

/// `section` and `key` both set marks one setting; both empty marks the whole file.
#[tauri::command(async)]
pub fn set_config_local(
    state: State<'_, AppState>,
    profile_id: String,
    path: String,
    section: Option<String>,
    key: Option<String>,
    local: bool,
) -> AppResult<ConfigMarks> {
    profiles::require(&state.db, &profile_id)?;
    let dir = state.paths.profile(&profile_id);
    crate::profiles::config::resolve(&dir, &path)?;
    let mut meta = ProfileMeta::read(&dir)?;
    match (section, key) {
        (Some(section), Some(key)) => {
            let mark = LocalKey { path, section, key };
            if local {
                meta.local_keys.insert(mark);
            } else {
                meta.local_keys.remove(&mark);
            }
        }
        _ if local => {
            meta.local_files.insert(path);
        }
        _ => {
            meta.local_files.remove(&path);
        }
    }
    meta.write(&dir)?;
    config_marks(state, profile_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::lock::LockedMod;

    #[test]
    fn explains_how_a_player_differs_from_the_build() {
        let build = Lock::from_mods(vec![
            LockedMod { id: "A-LateCompany".into(), version: "1.0.4".into(), sha256: String::new(), enabled: true },
            LockedMod { id: "A-MoreCompany".into(), version: "1.14.0".into(), sha256: String::new(), enabled: true },
            LockedMod { id: "A-Off".into(), version: "1.0.0".into(), sha256: String::new(), enabled: false },
        ]);
        let theirs = vec![
            PresenceMod { id: "A-LateCompany".into(), version: "1.0.3".into(), enabled: true },
            PresenceMod { id: "A-MoreCompany".into(), version: "1.14.0".into(), enabled: false },
            PresenceMod { id: "A-Extra".into(), version: "2.0.0".into(), enabled: true },
        ];
        assert_eq!(
            mismatches(&build, &theirs),
            [
                Mismatch { id: "A-LateCompany".into(), theirs: Some("1.0.3".into()), expected: Some("1.0.4".into()) },
                Mismatch { id: "A-MoreCompany".into(), theirs: None, expected: Some("1.14.0".into()) },
                Mismatch { id: "A-Extra".into(), theirs: Some("2.0.0".into()), expected: None },
            ]
        );
    }
}
