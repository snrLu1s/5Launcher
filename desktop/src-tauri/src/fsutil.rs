use std::fs;
use std::io::Write;
use std::path::Path;

use crate::error::AppResult;

pub fn write_atomic(path: &Path, contents: &[u8]) -> AppResult<()> {
    let parent = path.parent().expect("file path has a parent");
    fs::create_dir_all(parent)?;
    let temp = parent.join(format!(".{}.tmp", uuid::Uuid::new_v4().simple()));
    {
        let mut file = fs::File::create(&temp)?;
        file.write_all(contents)?;
        file.sync_all()?;
    }
    if let Err(err) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(err.into());
    }
    Ok(())
}

/// Hard links keep one copy of a mod on disk no matter how many profiles use it.
/// Falls back to a copy when the cache and the profile sit on different volumes.
pub fn link_or_copy(source: &Path, dest: &Path) -> AppResult<()> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    if dest.exists() {
        fs::remove_file(dest)?;
    }
    if fs::hard_link(source, dest).is_err() {
        fs::copy(source, dest)?;
    }
    Ok(())
}

pub fn copy_file(source: &Path, dest: &Path) -> AppResult<()> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(source, dest)?;
    Ok(())
}

pub fn copy_dir(source: &Path, dest: &Path) -> AppResult<()> {
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let target = dest.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Renames first so a half-deleted folder never stays at the original path.
pub fn remove_dir(path: &Path, trash_root: &Path) -> AppResult<()> {
    if !path.exists() {
        return Ok(());
    }
    fs::create_dir_all(trash_root)?;
    let trash = trash_root.join(uuid::Uuid::new_v4().simple().to_string());
    fs::rename(path, &trash)?;
    let _ = fs::remove_dir_all(&trash);
    Ok(())
}

pub fn files_recursive(root: &Path) -> AppResult<Vec<std::path::PathBuf>> {
    let mut files = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                pending.push(entry.path());
            } else {
                files.push(entry.path());
            }
        }
    }
    files.sort();
    Ok(files)
}
