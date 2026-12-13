//! File operations for the code editor: list a folder, rename, copy, move to a trash folder, search,
//! and write files that arrive as base64 text. Plain std code, so it can be tested without the app.
//! Every path given here has already been checked to be inside the workspace (see `inside` in main.rs).
use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// A listing stops at this many entries and says so.
pub const MAX_ENTRIES: usize = 5000;
/// Folders that hold other people's files or housekeeping. The search skips them.
const SKIP_DIRS: [&str; 4] = ["node_modules", "target", "__pycache__", ".git"];
const MAX_SEARCH_FILE: u64 = 1024 * 1024;
pub const MAX_HITS: usize = 300;
/// Copies stop above this size, so one click cannot fill the disk.
const MAX_COPY_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    /// Modified time in milliseconds since 1970 (0 when unknown).
    pub modified: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub path: String,
    pub line: usize,
    pub text: String,
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Information about one file or folder, or None when it does not exist.
pub fn stat(path: &Path) -> Option<Entry> {
    let meta = fs::metadata(path).ok()?;
    Some(Entry {
        name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        is_dir: meta.is_dir(),
        size: if meta.is_dir() { 0 } else { meta.len() },
        modified: modified_ms(&meta),
    })
}

/// The entries of one folder: folders first, then files, each sorted by name without regard to case.
/// The second value is true when the list was cut at MAX_ENTRIES.
pub fn readdir(dir: &Path) -> Result<(Vec<Entry>, bool), String> {
    let mut rows = Vec::new();
    let mut truncated = false;
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let Ok(entry) = entry else { continue };
        if rows.len() >= MAX_ENTRIES { truncated = true; break; }
        let Ok(meta) = entry.metadata() else { continue };
        rows.push(Entry {
            name: entry.file_name().to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified: modified_ms(&meta),
        });
    }
    rows.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.name.cmp(&b.name))));
    Ok((rows, truncated))
}

pub fn mkdir(path: &Path) -> Result<(), String> {
    if path.exists() && !path.is_dir() { return Err("A file with that name already exists.".into()); }
    fs::create_dir_all(path).map_err(|e| e.to_string())
}

fn copy_tree(from: &Path, to: &Path, total: &mut u64) -> Result<(), String> {
    let meta = fs::symlink_metadata(from).map_err(|e| format!("{}: {e}", from.display()))?;
    if meta.file_type().is_symlink() { return Ok(()); } // links are never followed or copied
    if meta.is_dir() {
        fs::create_dir_all(to).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(from).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_tree(&entry.path(), &to.join(entry.file_name()), total)?;
        }
    } else {
        *total += meta.len();
        if *total > MAX_COPY_BYTES { return Err("That is too large to copy from here (limit 1 GB).".into()); }
        fs::copy(from, to).map_err(|e| format!("{}: {e}", to.display()))?;
    }
    Ok(())
}

/// Copies a file or a whole folder. The target must not exist yet.
pub fn copy(from: &Path, to: &Path) -> Result<(), String> {
    if !from.exists() { return Err("The file or folder to copy was not found.".into()); }
    if to.exists() { return Err("Something with that name already exists there.".into()); }
    if from.is_dir() && to.starts_with(from) { return Err("A folder cannot be copied into itself.".into()); }
    if let Some(parent) = to.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let mut total = 0;
    copy_tree(from, to, &mut total)
}

/// Renames or moves a file or folder. The target must not exist yet.
pub fn rename(from: &Path, to: &Path) -> Result<(), String> {
    if !from.exists() { return Err("The file or folder was not found.".into()); }
    if to.exists() { return Err("Something with that name already exists there.".into()); }
    if from.is_dir() && to.starts_with(from) { return Err("A folder cannot be moved into itself.".into()); }
    if let Some(parent) = to.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    move_path(from, to)
}

/// Moves with a plain rename; when that is not possible (another drive) it copies and then removes.
fn move_path(from: &Path, to: &Path) -> Result<(), String> {
    if fs::rename(from, to).is_ok() { return Ok(()); }
    let mut total = 0;
    copy_tree(from, to, &mut total)?;
    if from.is_dir() { fs::remove_dir_all(from) } else { fs::remove_file(from) }.map_err(|e| e.to_string())
}

fn safe_id_part(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' }).collect();
    s.chars().take(60).collect()
}

/// A trash id is made only of letters, digits, dots, dashes and underscores.
pub fn valid_trash_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && !id.starts_with('.') && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

/// Moves a file or folder into the trash folder and remembers where it came from (`rel`, with / separators).
/// Returns the id to restore it with.
pub fn trash(path: &Path, trash_dir: &Path, rel: &str) -> Result<String, String> {
    if !path.exists() { return Err("The file or folder was not found.".into()); }
    fs::create_dir_all(trash_dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut id = format!("{stamp}-{}", safe_id_part(&name));
    let mut n = 1;
    while trash_dir.join(&id).exists() { id = format!("{stamp}-{n}-{}", safe_id_part(&name)); n += 1; }
    move_path(path, &trash_dir.join(&id))?;
    fs::write(trash_dir.join(format!("{id}.origin")), rel).map_err(|e| e.to_string())?;
    Ok(id)
}

/// Where a trashed item came from (path relative to the workspace).
pub fn trash_origin(trash_dir: &Path, id: &str) -> Result<String, String> {
    if !valid_trash_id(id) { return Err("That trash item name is not allowed.".into()); }
    fs::read_to_string(trash_dir.join(format!("{id}.origin"))).map_err(|_| "That item is no longer in the trash.".to_string())
}

/// Puts a trashed item back at `dest`, which must not exist.
pub fn restore(trash_dir: &Path, id: &str, dest: &Path) -> Result<(), String> {
    if !valid_trash_id(id) { return Err("That trash item name is not allowed.".into()); }
    let item = trash_dir.join(id);
    if !item.exists() { return Err("That item is no longer in the trash.".into()); }
    if dest.exists() { return Err("Something with the original name exists again, so it was not restored.".into()); }
    if let Some(parent) = dest.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    move_path(&item, dest)?;
    let _ = fs::remove_file(trash_dir.join(format!("{id}.origin")));
    Ok(())
}

pub fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b'\r' | b'\n' | b' ' => continue,
            _ => return Err("The data is not valid base64.".into()),
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 { bits -= 8; out.push((acc >> bits) as u8); acc &= (1 << bits) - 1; }
    }
    Ok(out)
}

/// Writes a file whose bytes arrive as base64 text (pictures and other files that are not text).
pub fn write_base64(path: &Path, data: &str) -> Result<usize, String> {
    let bytes = base64_decode(data)?;
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    fs::write(path, &bytes).map_err(|e| e.to_string())?;
    Ok(bytes.len())
}

fn looks_binary(bytes: &[u8]) -> bool { bytes.iter().take(8192).any(|b| *b == 0) }

/// Finds lines containing `query` in the text files under `root`, skipping housekeeping folders,
/// binary files and files over 1 MB. The second value is true when the list was cut at MAX_HITS.
pub fn search(root: &Path, query: &str, match_case: bool) -> Result<(Vec<Hit>, bool), String> {
    if query.is_empty() { return Ok((Vec::new(), false)); }
    let needle = if match_case { query.to_string() } else { query.to_lowercase() };
    let mut hits = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        let Ok((entries, _)) = readdir(&dir) else { continue };
        // the files of this folder are searched first; its sub-folders are visited afterwards, in name order
        let mut sub = Vec::new();
        for e in entries {
            let path = if rel.is_empty() { e.name.clone() } else { format!("{rel}/{}", e.name) };
            if e.is_dir {
                if SKIP_DIRS.contains(&e.name.as_str()) { continue; }
                sub.push((dir.join(&e.name), path));
                continue;
            }
            if e.size > MAX_SEARCH_FILE { continue; }
            let Ok(mut file) = fs::File::open(dir.join(&e.name)) else { continue };
            let mut bytes = Vec::new();
            if file.read_to_end(&mut bytes).is_err() || looks_binary(&bytes) { continue; }
            let text = String::from_utf8_lossy(&bytes);
            for (i, line) in text.lines().enumerate() {
                let found = if match_case { line.contains(&needle) } else { line.to_lowercase().contains(&needle) };
                if found {
                    if hits.len() >= MAX_HITS { return Ok((hits, true)); }
                    hits.push(Hit { path: path.clone(), line: i + 1, text: line.trim().chars().take(200).collect() });
                }
            }
        }
        sub.reverse();
        stack.extend(sub);
    }
    Ok((hits, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("khan_editor_fs_test_{name}"));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn lists_folders_first_and_sorted() {
        let d = temp("list");
        fs::create_dir_all(d.join("zeta")).unwrap();
        fs::create_dir_all(d.join("Alpha")).unwrap();
        fs::write(d.join("b.txt"), "bb").unwrap();
        fs::write(d.join("A.txt"), "a").unwrap();
        let (rows, cut) = readdir(&d).unwrap();
        let names: Vec<&str> = rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "zeta", "A.txt", "b.txt"]);
        assert!(rows[0].is_dir && !rows[2].is_dir && rows[3].size == 2 && !cut);
        assert!(readdir(&d.join("missing")).is_err());
    }

    #[test]
    fn stat_reports_files_and_missing() {
        let d = temp("stat");
        fs::write(d.join("a.txt"), "hello").unwrap();
        let e = stat(&d.join("a.txt")).unwrap();
        assert_eq!((e.name.as_str(), e.is_dir, e.size), ("a.txt", false, 5));
        assert!(e.modified > 0);
        assert!(stat(&d).unwrap().is_dir);
        assert!(stat(&d.join("nope")).is_none());
    }

    #[test]
    fn mkdir_makes_nested_folders_and_refuses_a_file() {
        let d = temp("mkdir");
        mkdir(&d.join("a/b/c")).unwrap();
        assert!(d.join("a/b/c").is_dir());
        mkdir(&d.join("a/b/c")).unwrap(); // already there is fine
        fs::write(d.join("f"), "x").unwrap();
        assert!(mkdir(&d.join("f")).is_err());
    }

    #[test]
    fn rename_moves_and_refuses_to_overwrite() {
        let d = temp("rename");
        fs::create_dir_all(d.join("src")).unwrap();
        fs::write(d.join("src/a.txt"), "one").unwrap();
        fs::write(d.join("b.txt"), "two").unwrap();
        rename(&d.join("src/a.txt"), &d.join("docs/deep/a2.txt")).unwrap();
        assert_eq!(fs::read_to_string(d.join("docs/deep/a2.txt")).unwrap(), "one");
        assert!(!d.join("src/a.txt").exists());
        assert!(rename(&d.join("b.txt"), &d.join("docs/deep/a2.txt")).is_err());
        assert_eq!(fs::read_to_string(d.join("docs/deep/a2.txt")).unwrap(), "one");
        assert!(rename(&d.join("docs"), &d.join("docs/deep/inner")).is_err());
        assert!(rename(&d.join("missing"), &d.join("x")).is_err());
    }

    #[test]
    fn copy_copies_folders_and_refuses_bad_targets() {
        let d = temp("copy");
        fs::create_dir_all(d.join("a/sub")).unwrap();
        fs::write(d.join("a/one.txt"), "1").unwrap();
        fs::write(d.join("a/sub/two.txt"), "2").unwrap();
        copy(&d.join("a"), &d.join("b")).unwrap();
        assert_eq!(fs::read_to_string(d.join("b/sub/two.txt")).unwrap(), "2");
        assert!(d.join("a/one.txt").exists());
        assert!(copy(&d.join("a"), &d.join("b")).is_err());
        assert!(copy(&d.join("a"), &d.join("a/inside")).is_err());
        copy(&d.join("a/one.txt"), &d.join("c/one-copy.txt")).unwrap();
        assert_eq!(fs::read_to_string(d.join("c/one-copy.txt")).unwrap(), "1");
    }

    #[test]
    fn trash_and_restore_round_trip() {
        let d = temp("trash");
        let (ws, bin) = (d.join("ws"), d.join("bin"));
        fs::create_dir_all(ws.join("dir")).unwrap();
        fs::write(ws.join("dir/a.txt"), "keep me").unwrap();
        let id = trash(&ws.join("dir"), &bin, "dir").unwrap();
        assert!(valid_trash_id(&id));
        assert!(!ws.join("dir").exists());
        assert_eq!(trash_origin(&bin, &id).unwrap(), "dir");
        // a second item with the same name gets its own id
        fs::create_dir_all(ws.join("dir")).unwrap();
        let id2 = trash(&ws.join("dir"), &bin, "dir").unwrap();
        assert_ne!(id, id2);
        restore(&bin, &id, &ws.join("dir")).unwrap();
        assert_eq!(fs::read_to_string(ws.join("dir/a.txt")).unwrap(), "keep me");
        assert!(restore(&bin, &id2, &ws.join("dir")).is_err()); // original name is taken again
        assert!(restore(&bin, "../etc", &ws.join("x")).is_err());
        assert!(trash_origin(&bin, "a/b").is_err());
        assert!(trash(&ws.join("nope"), &bin, "nope").is_err());
    }

    #[test]
    fn base64_decodes_and_writes() {
        assert_eq!(base64_decode("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(base64_decode("aGVs\nbG8gd29ybGQ=").unwrap(), b"hello world");
        assert_eq!(base64_decode("").unwrap(), Vec::<u8>::new());
        assert_eq!(base64_decode("_-8=").unwrap(), vec![0xff, 0xef]); // url-safe letters work too
        assert!(base64_decode("a$b").is_err());
        let d = temp("b64");
        assert_eq!(write_base64(&d.join("new/dir/f.bin"), "AAEC").unwrap(), 3);
        assert_eq!(fs::read(d.join("new/dir/f.bin")).unwrap(), vec![0, 1, 2]);
    }

    #[test]
    fn search_finds_lines_and_skips_junk() {
        let d = temp("search");
        fs::create_dir_all(d.join("src")).unwrap();
        fs::create_dir_all(d.join("node_modules/x")).unwrap();
        fs::create_dir_all(d.join(".git")).unwrap();
        fs::write(d.join("src/a.js"), "let one = 1;\nconst Needle = 2;\n").unwrap();
        fs::write(d.join("b.md"), "a needle here\n").unwrap();
        fs::write(d.join("node_modules/x/i.js"), "needle").unwrap();
        fs::write(d.join(".git/config"), "needle").unwrap();
        fs::write(d.join("bin.dat"), [0u8, 1, 2, b'n', b'e', b'e', b'd', b'l', b'e']).unwrap();
        let (hits, cut) = search(&d, "needle", false).unwrap();
        let found: Vec<(String, usize)> = hits.iter().map(|h| (h.path.clone(), h.line)).collect();
        // files of a folder come before the folders inside it
        assert_eq!(found, vec![("b.md".to_string(), 1), ("src/a.js".to_string(), 2)]);
        assert!(!cut);
        assert_eq!(hits[1].text, "const Needle = 2;");
        let (cased, _) = search(&d, "needle", true).unwrap();
        assert_eq!(cased.len(), 1);
        assert!(search(&d, "", false).unwrap().0.is_empty());
    }

    #[test]
    fn search_stops_at_the_limit() {
        let d = temp("limit");
        let many: String = (0..MAX_HITS + 20).map(|_| "hit\n").collect();
        fs::write(d.join("a.txt"), many).unwrap();
        let (hits, cut) = search(&d, "hit", false).unwrap();
        assert!(cut);
        assert_eq!(hits.len(), MAX_HITS);
    }
}
