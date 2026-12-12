//! A quick listing of a folder (path, modified time, size) that the app compares before and after
//! a command, so it can show a card for every file the command made or changed.
use std::path::Path;
use std::time::UNIX_EPOCH;

/// Folders that hold other people's files or housekeeping, not things the assistant made for the user.
const SKIP_DIRS: [&str; 3] = ["node_modules", "target", "__pycache__"];
/// Above this many files the listing stops and says so, and the app shows no cards for that command.
pub const MAX_FILES: usize = 5000;

pub struct Snapshot {
    /// (path with / separators, modified time in milliseconds, size in bytes)
    pub files: Vec<(String, u64, u64)>,
    pub truncated: bool,
}

pub fn snapshot(root: &Path) -> Snapshot {
    let mut files = Vec::new();
    let mut truncated = false;
    let mut stack = vec![(root.to_path_buf(), String::new())];
    'walk: while let Some((dir, rel)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(kind) = entry.file_type() else { continue };
            let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if kind.is_dir() {
                if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) { continue; }
                stack.push((entry.path(), path));
            } else if kind.is_file() {
                if name.ends_with(".pyc") { continue; }
                if files.len() >= MAX_FILES { truncated = true; break 'walk; }
                let Ok(meta) = entry.metadata() else { continue };
                let modified = meta.modified().ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                files.push((path, modified, meta.len()));
            }
        }
    }
    files.sort();
    Snapshot { files, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("khan_files_test_{name}"));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn lists_files_and_skips_housekeeping() {
        let d = temp("list");
        fs::create_dir_all(d.join("src/deep")).unwrap();
        fs::create_dir_all(d.join("node_modules/x")).unwrap();
        fs::create_dir_all(d.join(".git")).unwrap();
        fs::create_dir_all(d.join("__pycache__")).unwrap();
        fs::write(d.join("a.txt"), "hello").unwrap();
        fs::write(d.join("src/deep/b.md"), "# hi").unwrap();
        fs::write(d.join("node_modules/x/skip.js"), "x").unwrap();
        fs::write(d.join(".git/config"), "x").unwrap();
        fs::write(d.join("__pycache__/m.pyc"), "x").unwrap();
        fs::write(d.join("run.pyc"), "x").unwrap();
        let s = snapshot(&d);
        let names: Vec<&str> = s.files.iter().map(|f| f.0.as_str()).collect();
        assert_eq!(names, vec!["a.txt", "src/deep/b.md"]);
        assert_eq!(s.files[0].2, 5);
        assert!(!s.truncated);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_changed_file_has_a_different_size_or_time() {
        let d = temp("change");
        fs::write(d.join("a.txt"), "one").unwrap();
        let before = snapshot(&d);
        fs::write(d.join("a.txt"), "one two three").unwrap();
        fs::write(d.join("new.csv"), "a,b").unwrap();
        let after = snapshot(&d);
        assert_eq!(before.files.len(), 1);
        assert_eq!(after.files.len(), 2);
        assert_ne!(before.files[0].2, after.files[0].2);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn stops_at_the_limit() {
        let d = temp("limit");
        for i in 0..(MAX_FILES + 3) { fs::write(d.join(format!("f{i}.txt")), "x").unwrap(); }
        let s = snapshot(&d);
        assert!(s.truncated);
        assert_eq!(s.files.len(), MAX_FILES);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_missing_folder_gives_an_empty_listing() {
        let s = snapshot(Path::new("/this/folder/does/not/exist"));
        assert!(s.files.is_empty() && !s.truncated);
    }
}
