use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};

use crate::error::{AppError, AppResult};

const MAX_ENTRIES: usize = 50_000;
const MAX_UNPACKED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const S_IFMT: u32 = 0o170000;
const S_IFLNK: u32 = 0o120000;

/// Some Thunderstore zips use backslashes, so both separators are accepted.
/// Anything that could leave the destination folder is rejected outright rather than sanitized.
pub fn safe_entry_path(name: &str) -> AppResult<Option<PathBuf>> {
    let normalized = name.replace('\\', "/");
    let unsafe_path = || AppError::UnsafePath(name.to_string());

    if normalized.starts_with('/') || normalized.contains(':') || normalized.contains('\0') {
        return Err(unsafe_path());
    }
    let mut path = PathBuf::new();
    for part in normalized.split('/') {
        match part {
            "" | "." => continue,
            ".." => return Err(unsafe_path()),
            _ => {}
        }
        let mut components = Path::new(part).components();
        if !matches!((components.next(), components.next()), (Some(Component::Normal(_)), None)) {
            return Err(unsafe_path());
        }
        path.push(part);
    }
    Ok((!path.as_os_str().is_empty()).then_some(path))
}

pub fn extract_zip(archive: &Path, dest: &Path) -> AppResult<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive)?)?;
    if zip.len() > MAX_ENTRIES {
        return Err(AppError::CorruptArchive(format!("too many files ({})", zip.len())));
    }
    fs::create_dir_all(dest)?;
    let mut unpacked: u64 = 0;

    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        if entry.unix_mode().is_some_and(|mode| mode & S_IFMT == S_IFLNK) {
            return Err(AppError::UnsafePath(entry.name().to_string()));
        }
        let Some(relative) = safe_entry_path(entry.name())? else { continue };
        let target = dest.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = fs::File::create(&target)?;
        let budget = MAX_UNPACKED_BYTES.saturating_sub(unpacked);
        let written = io::copy(&mut (&mut entry).take(budget + 1), &mut out)?;
        unpacked += written;
        if unpacked > MAX_UNPACKED_BYTES {
            return Err(AppError::CorruptArchive("unpacked size is too large".into()));
        }
    }
    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make_zip(dir: &Path, entries: &[(&str, &[u8])]) -> PathBuf {
        let path = dir.join("test.zip");
        let mut writer = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
        path
    }

    #[test]
    fn accepts_normal_paths_with_either_separator() {
        assert_eq!(safe_entry_path("BepInEx/plugins/a.dll").unwrap(), Some(PathBuf::from("BepInEx/plugins/a.dll")));
        assert_eq!(safe_entry_path("plugins\\x\\a.dll").unwrap(), Some(PathBuf::from("plugins/x/a.dll")));
        assert_eq!(safe_entry_path("./README.md").unwrap(), Some(PathBuf::from("README.md")));
        assert_eq!(safe_entry_path("folder/").unwrap(), Some(PathBuf::from("folder")));
        assert_eq!(safe_entry_path("").unwrap(), None);
    }

    #[test]
    fn rejects_traversal_and_absolute_paths() {
        for name in ["../evil.dll", "a/../../evil.dll", "..\\evil.dll", "/etc/passwd", "C:/Windows/x.dll", "C:evil", "a/b:stream"] {
            assert!(matches!(safe_entry_path(name), Err(AppError::UnsafePath(_))), "{name} should be rejected");
        }
    }

    #[test]
    fn extracts_files_and_refuses_traversal_archives() {
        let dir = tempfile::tempdir().unwrap();
        let good = make_zip(dir.path(), &[("manifest.json", b"{}"), ("plugins\\Mod.dll", b"dll")]);
        let out = dir.path().join("out");
        extract_zip(&good, &out).unwrap();
        assert_eq!(fs::read(out.join("plugins").join("Mod.dll")).unwrap(), b"dll");

        let bad = make_zip(dir.path(), &[("ok.txt", b"1"), ("../escape.txt", b"2")]);
        let out = dir.path().join("out2");
        assert!(matches!(extract_zip(&bad, &out), Err(AppError::UnsafePath(_))));
        assert!(!dir.path().join("escape.txt").exists());
    }

    #[test]
    fn reports_damaged_archives() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("broken.zip");
        fs::write(&path, b"PK\x03\x04 not really a zip").unwrap();
        assert!(matches!(extract_zip(&path, &dir.path().join("out")), Err(AppError::CorruptArchive(_))));
    }
}
