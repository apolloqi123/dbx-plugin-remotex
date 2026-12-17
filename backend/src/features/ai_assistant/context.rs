//! Read-only file enumeration/reading for AI context attachments (`@file`).
//!
//! Remote paths go through the workbench SFTP session; local paths stay on the
//! DBX host. Only text bytes are returned — anything containing NUL bytes is
//! rejected so the panel never injects binary data into a prompt.

use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// Per-directory entry cap (matches the local folder picker).
pub(crate) const MAX_CONTEXT_ENTRIES: usize = 500;
/// Default and hard limits for one attachment read.
pub(crate) const DEFAULT_READ_BYTES: usize = 64 * 1024;
pub(crate) const MAX_READ_BYTES: usize = 256 * 1024;

pub(crate) fn home_dir() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

/// POSIX parent for remote paths (the plugin host may be Windows).
pub(crate) fn posix_parent(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let index = trimmed.rfind('/')?;
    if index == 0 {
        Some("/".to_string())
    } else {
        Some(trimmed[..index].to_string())
    }
}

pub(crate) fn posix_join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

fn resolve_local_dir(path: Option<&str>, cwd: Option<&str>) -> Result<PathBuf, String> {
    let candidate = path
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            cwd.map(str::trim)
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .filter(|dir| dir.is_absolute() && dir.is_dir())
        })
        .or_else(home_dir)
        .or_else(|| std::env::current_dir().ok())
        .ok_or_else(|| "ai: could not resolve a local directory".to_string())?;
    if !candidate.is_absolute() {
        return Err("ai: path must be absolute".to_string());
    }
    let metadata = std::fs::metadata(&candidate)
        .map_err(|error| format!("ai: cannot open '{}': {error}", candidate.display()))?;
    if !metadata.is_dir() {
        return Err(format!("ai: '{}' is not a directory", candidate.display()));
    }
    Ok(candidate)
}

struct LocalEntry {
    is_dir: bool,
    name: String,
    sort_name: String,
    path: PathBuf,
    size: Option<u64>,
}

/// Lists one local directory as `{path, parent, home, entries}`.
///
/// Entry type comes from `DirEntry::file_type()` (no extra stat on most
/// filesystems); sizes are fetched only for the retained file entries after
/// sorting/truncating, so huge directories stay responsive.
pub(crate) fn list_local_dir(path: Option<&str>, cwd: Option<&str>) -> Result<Value, String> {
    let dir = resolve_local_dir(path, cwd)?;
    let read = std::fs::read_dir(&dir)
        .map_err(|error| format!("ai: cannot read '{}': {error}", dir.display()))?;
    let mut entries: Vec<LocalEntry> = Vec::new();
    for entry in read.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let entry_path = entry.path();
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };
        let (is_dir, size) = if file_type.is_symlink() {
            // Follow symlinks so linked files/folders stay usable.
            match std::fs::metadata(&entry_path) {
                Ok(metadata) if metadata.is_dir() => (true, None),
                Ok(metadata) if metadata.is_file() => (false, Some(metadata.len())),
                _ => continue,
            }
        } else if file_type.is_dir() {
            (true, None)
        } else if file_type.is_file() {
            (false, None)
        } else {
            continue;
        };
        entries.push(LocalEntry {
            is_dir,
            sort_name: name.to_lowercase(),
            name,
            path: entry_path,
            size,
        });
    }
    // Directories first, then case-insensitive names.
    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.sort_name.cmp(&right.sort_name))
    });
    entries.truncate(MAX_CONTEXT_ENTRIES);
    for entry in &mut entries {
        if !entry.is_dir && entry.size.is_none() {
            entry.size = std::fs::metadata(&entry.path).ok().map(|meta| meta.len());
        }
    }
    Ok(json!({
        "path": dir.to_string_lossy(),
        "parent": dir.parent().map(|parent| parent.to_string_lossy()),
        "home": home_dir().map(|home| home.to_string_lossy().into_owned()),
        "entries": entries
            .into_iter()
            .map(|entry| json!({
                "name": entry.name,
                "path": entry.path.to_string_lossy(),
                "isDir": entry.is_dir,
                "size": if entry.is_dir { None } else { entry.size },
            }))
            .collect::<Vec<_>>(),
    }))
}

/// Reads a local text file up to `max_bytes` (+1 to detect truncation).
pub(crate) fn read_local_file(path: &str, max_bytes: usize) -> Result<Value, String> {
    if path.trim().is_empty() {
        return Err("ai: path is required".to_string());
    }
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("ai: path must be absolute".to_string());
    }
    let metadata = std::fs::metadata(path)
        .map_err(|error| format!("ai: cannot open '{}': {error}", path.display()))?;
    if !metadata.is_file() {
        return Err(format!("ai: '{}' is not a file", path.display()));
    }
    let file = std::fs::File::open(path)
        .map_err(|error| format!("ai: cannot read '{}': {error}", path.display()))?;
    let limit = u64::try_from(max_bytes.saturating_add(1)).unwrap_or(u64::MAX);
    let mut bytes = Vec::new();
    file.take(limit)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("ai: cannot read '{}': {error}", path.display()))?;
    // `bytes` includes the extra probe byte; `text_value` checks it for NUL
    // before truncating so a binary file cannot slip through on an edge byte.
    text_value(bytes, max_bytes)
}

/// Largest UTF-8 char boundary at or below `index`.
fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    if index >= text.len() {
        return text.len();
    }
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

/// Converts fetched bytes into the wire shape; rejects binary payloads.
///
/// NUL detection runs on the full buffer (including the truncation probe) and
/// non-UTF-8 data is rejected instead of being lossily converted. A truncated
/// buffer may end mid-character, so the cut is moved back to a char boundary
/// instead of rejecting otherwise valid UTF-8 text.
pub(crate) fn text_value(bytes: Vec<u8>, max_bytes: usize) -> Result<Value, String> {
    if bytes.contains(&0) {
        return Err("ai: this file looks binary, so it cannot be attached".to_string());
    }
    let truncated = bytes.len() > max_bytes;
    let content = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        // `error_len() == None` means the buffer ends in an incomplete
        // multi-byte sequence, which is expected when we stopped mid-char.
        Err(error) if truncated && error.error_len().is_none() => {
            std::str::from_utf8(&bytes[..error.valid_up_to()]).map_err(|_| {
                "ai: this file is not valid UTF-8 text, so it cannot be attached".to_string()
            })?
        }
        Err(_) => {
            return Err(
                "ai: this file is not valid UTF-8 text, so it cannot be attached".to_string(),
            )
        }
    };
    let limit = if truncated {
        floor_char_boundary(content, max_bytes.min(content.len()))
    } else {
        content.len()
    };
    let content = &content[..limit];
    Ok(json!({
        "content": content,
        "truncated": truncated,
        "size": content.len(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn posix_parent_handles_roots_and_trailing_slashes() {
        assert_eq!(
            posix_parent("/home/demo/a.txt").as_deref(),
            Some("/home/demo")
        );
        assert_eq!(posix_parent("/home/demo/").as_deref(), Some("/home"));
        assert_eq!(posix_parent("/home").as_deref(), Some("/"));
        assert_eq!(posix_parent("/"), None);
        assert_eq!(posix_parent(""), None);
        assert_eq!(posix_join("/", "etc"), "/etc");
        assert_eq!(posix_join("/home", "demo"), "/home/demo");
    }

    #[test]
    fn local_listing_puts_directories_first_and_skips_nothing_else() {
        let root = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(root.path().join("beta")).unwrap();
        std::fs::create_dir_all(root.path().join("Alpha")).unwrap();
        std::fs::write(root.path().join("file.txt"), "hello").unwrap();
        let listing = list_local_dir(Some(root.path().to_str().unwrap()), None).expect("list");
        let entries = listing["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["name"], "Alpha");
        assert_eq!(entries[1]["name"], "beta");
        assert_eq!(entries[2]["name"], "file.txt");
        assert_eq!(entries[2]["size"], 5);
    }

    #[test]
    fn local_listing_prefers_cwd_when_path_is_absent() {
        let root = tempfile::tempdir().expect("tempdir");
        std::fs::write(root.path().join("note.txt"), "hello").unwrap();
        let listing = list_local_dir(None, Some(root.path().to_str().unwrap())).expect("list");
        assert_eq!(listing["path"], root.path().to_str().unwrap());
        assert_eq!(listing["entries"][0]["name"], "note.txt");
        assert_eq!(listing["entries"][0]["size"], 5);
    }

    #[test]
    fn local_read_truncates_and_rejects_binary() {
        let root = tempfile::tempdir().expect("tempdir");
        let text = root.path().join("a.txt");
        std::fs::write(&text, "abcdef").unwrap();
        let read = read_local_file(text.to_str().unwrap(), 3).expect("read");
        assert_eq!(read["content"], "abc");
        assert_eq!(read["truncated"], true);

        let binary = root.path().join("b.bin");
        std::fs::write(&binary, [0_u8, 1, 2]).unwrap();
        assert!(read_local_file(binary.to_str().unwrap(), 10).is_err());
    }

    #[test]
    fn truncation_backs_off_to_a_utf8_char_boundary() {
        let root = tempfile::tempdir().expect("tempdir");
        let text = root.path().join("zh.txt");
        std::fs::write(&text, "中文内容".repeat(10)).unwrap();
        // 7 bytes cuts through the third 3-byte character.
        let read = read_local_file(text.to_str().unwrap(), 7).expect("read");
        let content = read["content"].as_str().unwrap();
        assert_eq!(read["truncated"], true);
        assert_eq!(content, "中文");
        assert!(content.len() <= 7);
    }

    #[test]
    fn read_rejects_a_nul_probe_byte_and_invalid_utf8() {
        let root = tempfile::tempdir().expect("tempdir");
        let probe = root.path().join("probe.txt");
        // The NUL sits exactly at the probe offset (max_bytes), so checking
        // after truncation would wrongly accept this file.
        std::fs::write(&probe, [b'a', b'b', b'c', 0, b'd']).unwrap();
        assert!(read_local_file(probe.to_str().unwrap(), 3).is_err());

        let invalid = root.path().join("invalid.txt");
        std::fs::write(&invalid, [0xff, 0xfe]).unwrap();
        assert!(read_local_file(invalid.to_str().unwrap(), 10).is_err());

        // An incomplete sequence at EOF is invalid when the file was not cut.
        let trailing = root.path().join("trailing.txt");
        std::fs::write(&trailing, [b'a', 0xe4]).unwrap();
        assert!(read_local_file(trailing.to_str().unwrap(), 10).is_err());
    }

    #[test]
    fn relative_paths_and_directories_are_rejected() {
        assert!(list_local_dir(Some("relative"), None).is_err());
        let root = tempfile::tempdir().expect("tempdir");
        assert!(read_local_file(root.path().to_str().unwrap(), 10).is_err());
    }
}
