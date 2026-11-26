use std::collections::HashMap;

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    Error,
    Warning,
}

/// What went wrong, in a shape the UI can translate; `excerpt` keeps the original lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Problem {
    #[serde(rename_all = "camelCase")]
    MissingDependency { plugin: String, dependencies: String },
    #[serde(rename_all = "camelCase")]
    Incompatible { plugin: String, with: String },
    #[serde(rename_all = "camelCase")]
    LoadFailed { plugin: String, error: String },
    #[serde(rename_all = "camelCase")]
    PatchFailed { detail: String },
    #[serde(rename_all = "camelCase")]
    Exception { exception: String, message: String },
    #[serde(rename_all = "camelCase")]
    OlderDuplicate { plugin: String },
    GameCrashed,
    OutOfMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    #[serde(flatten)]
    pub problem: Problem,
    pub severity: Severity,
    /// Thunderstore id of the mod that is most likely at fault.
    pub mod_id: Option<String>,
    pub count: usize,
    pub line: usize,
    pub excerpt: String,
}

/// Names a log can use for a mod (plugin name, log source, DLL name, root namespace),
/// normalised and mapped back to the Thunderstore id.
#[derive(Debug, Default)]
pub struct ModIndex(HashMap<String, String>);

impl ModIndex {
    pub fn add(&mut self, alias: &str, mod_id: &str) {
        let key = normalize(alias);
        if key.len() >= 3 && !IGNORED_ALIASES.contains(&key.as_str()) {
            self.0.entry(key).or_insert_with(|| mod_id.to_string());
        }
    }

    pub fn lookup(&self, name: &str) -> Option<&str> {
        self.0.get(&normalize(name)).map(String::as_str)
    }

    /// Stack frames name the namespace, which is usually the DLL or plugin name; the first one
    /// that belongs to a mod (not the game, Unity or Harmony) is the best guess at the culprit.
    fn from_stack<'a>(&self, frames: impl Iterator<Item = &'a str>) -> Option<&str> {
        frames.filter_map(frame_namespace).find_map(|namespace| {
            let mut parts = namespace.split('.');
            let first = parts.next()?;
            let two = parts.next().map(|second| format!("{first}{second}"));
            two.as_deref().and_then(|two| self.lookup(two)).or_else(|| self.lookup(first))
        })
    }
}

/// The loader and game frameworks show up in almost every trace and say nothing about the culprit.
const IGNORED_ALIASES: &[&str] = &["bepinex", "bepinexpack", "harmony", "harmonyx", "monomod", "unity", "unityengine", "system"];

fn normalize(name: &str) -> String {
    name.chars().filter(|c| c.is_ascii_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// `  at Foo.Bar.Baz (args)` (Mono) or `Foo.Bar.Baz (args) (at file:line)` (Unity).
fn frame_namespace(line: &str) -> Option<&str> {
    let line = line.trim();
    let line = line.strip_prefix("at ").unwrap_or(line);
    let line = line.strip_prefix("(wrapper dynamic-method) ").unwrap_or(line);
    let symbol = line.split([' ', '(']).next()?;
    let symbol = symbol.strip_prefix("DMD<").unwrap_or(symbol);
    let namespace = symbol.rsplit_once('.')?.0;
    let namespace = namespace.rsplit_once('.').map_or(namespace, |(ns, _class)| ns);
    (!namespace.is_empty() && namespace.chars().next()?.is_ascii_alphabetic()).then_some(namespace)
}

struct Entry<'a> {
    level: &'a str,
    source: &'a str,
    text: &'a str,
    /// Continuation lines (stack traces) up to the next `[Level : Source]` header.
    tail: Vec<&'a str>,
    line: usize,
}

/// `[Error  : Unity Log] text` → ("Error", "Unity Log", "text").
fn header(line: &str) -> Option<(&str, &str, &str)> {
    let rest = line.strip_prefix('[')?;
    let (inside, text) = rest.split_once(']')?;
    let (level, source) = inside.split_once(':')?;
    let level = level.trim();
    matches!(level, "Fatal" | "Error" | "Warning" | "Message" | "Info" | "Debug").then(|| (level, source.trim(), text.trim()))
}

fn entries(log: &str) -> Vec<Entry<'_>> {
    let mut entries: Vec<Entry> = Vec::new();
    for (index, line) in log.lines().enumerate() {
        match header(line) {
            Some((level, source, text)) => entries.push(Entry { level, source, text, tail: Vec::new(), line: index + 1 }),
            None => {
                if let Some(last) = entries.last_mut() {
                    if !line.trim().is_empty() && last.tail.len() < 40 {
                        last.tail.push(line);
                    }
                }
            }
        }
    }
    entries
}

/// `Could not load [LethalThings 0.10.7] because ...` → `LethalThings`.
fn bracketed_plugin(text: &str) -> Option<&str> {
    let inside = text.split_once('[')?.1.split_once(']')?.0;
    Some(inside.rsplit_once(' ').filter(|(_, version)| version.starts_with(|c: char| c.is_ascii_digit())).map_or(inside, |(name, _)| name))
}

fn excerpt(entry: &Entry) -> String {
    let mut lines = vec![format!("[{}: {}] {}", entry.level, entry.source, entry.text)];
    lines.extend(entry.tail.iter().take(12).map(|line| line.to_string()));
    lines.join("\n")
}

pub fn analyze_bepinex(log: &str, index: &ModIndex) -> Vec<Finding> {
    let mut findings: Vec<Finding> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();

    for entry in entries(log) {
        let Some((problem, severity, mod_id)) = classify(&entry, index) else { continue };
        // The same exception thrown every frame is one problem, not a thousand.
        let key = format!("{problem:?}{mod_id:?}");
        if let Some(&at) = seen.get(&key) {
            findings[at].count += 1;
            continue;
        }
        seen.insert(key, findings.len());
        findings.push(Finding { problem, severity, mod_id, count: 1, line: entry.line, excerpt: excerpt(&entry) });
    }

    findings.sort_by_key(|finding| (finding.severity != Severity::Error, finding.line));
    findings
}

fn classify(entry: &Entry, index: &ModIndex) -> Option<(Problem, Severity, Option<String>)> {
    let text = entry.text;
    let plugin_mod = |plugin: &str| index.lookup(plugin).map(str::to_string);

    if entry.source == "BepInEx" || entry.source == "Preloader" {
        if let Some((_, deps)) = text.split_once("because it has missing dependencies:") {
            let plugin = bracketed_plugin(text)?.to_string();
            let mod_id = plugin_mod(&plugin);
            return Some((Problem::MissingDependency { plugin, dependencies: deps.trim().to_string() }, Severity::Error, mod_id));
        }
        if let Some((_, with)) = text.split_once("because it is incompatible with:") {
            let plugin = bracketed_plugin(text)?.to_string();
            let mod_id = plugin_mod(&plugin);
            return Some((Problem::Incompatible { plugin, with: with.trim().to_string() }, Severity::Error, mod_id));
        }
        if text.starts_with("Error loading [") {
            let plugin = bracketed_plugin(text)?.to_string();
            let error = text.split_once("]").map_or("", |(_, rest)| rest).trim_start_matches([' ', ':']).trim();
            let error = if error.is_empty() { entry.tail.first().map_or("", |line| line.trim()) } else { error };
            let mod_id = plugin_mod(&plugin);
            return Some((Problem::LoadFailed { plugin, error: first_line(error) }, Severity::Error, mod_id));
        }
        if text.starts_with("Skipping [") && text.contains("newer version exists") {
            let plugin = bracketed_plugin(text)?.to_string();
            let mod_id = plugin_mod(&plugin);
            return Some((Problem::OlderDuplicate { plugin }, Severity::Warning, mod_id));
        }
    }

    if !matches!(entry.level, "Error" | "Fatal") {
        return None;
    }
    let frames = entry.tail.iter().copied();
    let from_stack = || index.from_stack(entry.tail.iter().copied()).map(str::to_string);

    if entry.source.starts_with("Harmony") || text.contains("Failed to patch") || text.contains("Patching exception") {
        let mod_id = from_stack().or_else(|| index.lookup(entry.source).map(str::to_string));
        return Some((Problem::PatchFailed { detail: first_line(text) }, Severity::Error, mod_id));
    }
    if text.contains("OutOfMemoryException") {
        return Some((Problem::OutOfMemory, Severity::Error, None));
    }

    let exception_text = if looks_like_exception(text) { Some(text) } else { frames.clone().map(str::trim).find(|line| looks_like_exception(line)) };
    let exception_text = exception_text?;
    let (exception, message) = exception_text.split_once(':').map_or((exception_text, ""), |(kind, message)| (kind, message));
    let mod_id = from_stack().or_else(|| index.lookup(entry.source).map(str::to_string));
    Some((
        Problem::Exception { exception: short_type(exception.trim()).to_string(), message: first_line(message.trim()) },
        Severity::Error,
        mod_id,
    ))
}

fn looks_like_exception(text: &str) -> bool {
    let head = text.split([':', ' ']).next().unwrap_or("");
    head.ends_with("Exception") || head.ends_with("Error") && head.contains('.')
}

fn short_type(name: &str) -> &str {
    name.rsplit('.').next().unwrap_or(name)
}

fn first_line(text: &str) -> String {
    let line = text.lines().next().unwrap_or("").trim();
    match line.char_indices().nth(240) {
        Some((cut, _)) => format!("{}…", &line[..cut]),
        None => line.to_string(),
    }
}

/// Unity's own log: a native crash leaves `Crash!!!` and a stack dump; mods rarely log there.
pub fn analyze_player_log(log: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for (index, line) in log.lines().enumerate() {
        let problem = if line.contains("Crash!!!") {
            Problem::GameCrashed
        } else if line.contains("Could not allocate memory") || line.contains("OutOfMemoryException") {
            Problem::OutOfMemory
        } else {
            continue;
        };
        if findings.iter().any(|finding: &Finding| finding.problem == problem) {
            continue;
        }
        let excerpt = log.lines().skip(index).take(12).collect::<Vec<_>>().join("\n");
        findings.push(Finding { problem, severity: Severity::Error, mod_id: None, count: 1, line: index + 1, excerpt });
    }
    findings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index() -> ModIndex {
        let mut index = ModIndex::default();
        index.add("LethalThings", "Evaisa-LethalThings");
        index.add("MoreCompany", "notnotnotswipez-MoreCompany");
        index.add("LethalLib", "Evaisa-LethalLib");
        index.add("BepInEx", "BepInEx-BepInExPack");
        index
    }

    #[test]
    fn reports_missing_dependencies_and_load_errors() {
        let log = "\
[Info   :   BepInEx] Loading [MoreCompany 1.14.0]
[Error  :   BepInEx] Could not load [LethalThings 0.10.7] because it has missing dependencies: evaisa.lethallib (v0.16.0 or newer)
[Error  :   BepInEx] Error loading [MoreCompany 1.14.0] : System.TypeLoadException: Could not load type 'Foo'
[Warning:   BepInEx] Skipping [LethalLib 0.15.0] because a newer version exists (LethalLib 0.16.0)
";
        let findings = analyze_bepinex(log, &index());
        assert_eq!(findings.len(), 3);
        assert_eq!(
            findings[0].problem,
            Problem::MissingDependency { plugin: "LethalThings".into(), dependencies: "evaisa.lethallib (v0.16.0 or newer)".into() }
        );
        assert_eq!(findings[0].mod_id.as_deref(), Some("Evaisa-LethalThings"));
        assert_eq!(
            findings[1].problem,
            Problem::LoadFailed { plugin: "MoreCompany".into(), error: "System.TypeLoadException: Could not load type 'Foo'".into() }
        );
        assert_eq!(findings[2].severity, Severity::Warning);
        assert_eq!(findings[2].mod_id.as_deref(), Some("Evaisa-LethalLib"));
    }

    #[test]
    fn groups_repeated_exceptions_and_blames_the_mod_in_the_stack() {
        let trace = "\
[Error  : Unity Log] NullReferenceException: Object reference not set to an instance of an object
Stack trace:
GameNetcodeStuff.PlayerControllerB.Update () (at <abc>:0)
MoreCompany.Patches.HudPatch.Postfix (HUDManager __instance) (at <def>:0)
";
        let log = format!("[Info   : Unity Log] ok\n{trace}{trace}{trace}");
        let findings = analyze_bepinex(&log, &index());
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].count, 3);
        assert_eq!(findings[0].mod_id.as_deref(), Some("notnotnotswipez-MoreCompany"));
        assert_eq!(
            findings[0].problem,
            Problem::Exception { exception: "NullReferenceException".into(), message: "Object reference not set to an instance of an object".into() }
        );
    }

    #[test]
    fn exceptions_inside_a_mod_log_source_are_attributed_to_it() {
        let log = "[Error  :LethalThings] System.IO.FileNotFoundException: Could not find file 'x.bundle'\n  at System.IO.File.Open ()\n";
        let findings = analyze_bepinex(log, &index());
        assert_eq!(findings[0].mod_id.as_deref(), Some("Evaisa-LethalThings"));
        assert!(matches!(&findings[0].problem, Problem::Exception { exception, .. } if exception == "FileNotFoundException"));
    }

    #[test]
    fn harmony_failures_and_clean_logs() {
        let log = "[Error  :HarmonyX] Failed to patch void HUDManager::Update(): System.Exception\n  at LethalLib.Modules.Items.Patch ()\n";
        let findings = analyze_bepinex(log, &index());
        assert!(matches!(findings[0].problem, Problem::PatchFailed { .. }));
        assert_eq!(findings[0].mod_id.as_deref(), Some("Evaisa-LethalLib"));

        assert!(analyze_bepinex("[Info   :   BepInEx] Chainloader startup complete\n[Warning: Unity Log] meh\n", &index()).is_empty());
    }

    #[test]
    fn loader_names_never_take_the_blame() {
        let log = "[Error  : Unity Log] InvalidOperationException: boom\n  at BepInEx.Bootstrap.Chainloader.Start ()\n";
        assert_eq!(analyze_bepinex(log, &index())[0].mod_id, None);
    }

    #[test]
    fn native_crash_in_player_log() {
        let findings = analyze_player_log("Loading...\nCrash!!!\nSymInit: ok\n");
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].problem, Problem::GameCrashed);
        assert_eq!(findings[0].line, 2);
    }
}
