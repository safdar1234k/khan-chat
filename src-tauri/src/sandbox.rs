//! Helpers for the KHAN Sandbox package. Plain std code, so it can be tested without the app.
//! The sandbox keeps its own copy of the workspace folder. Changes made there only reach the real
//! folder after the user approves them.
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const SKIP_DIRS: [&str; 2] = ["node_modules", "target"];
const MAX_FILES: usize = 20_000;
const MAX_BYTES: u64 = 300 * 1024 * 1024;

#[derive(Default, Debug, PartialEq)]
pub struct Changes {
    pub added: Vec<String>,
    pub modified: Vec<String>,
    pub deleted: Vec<String>,
}
impl Changes {
    pub fn is_empty(&self) -> bool { self.added.is_empty() && self.modified.is_empty() && self.deleted.is_empty() }
    pub fn to_json(&self) -> String {
        let list = |v: &Vec<String>| v.iter().map(|s| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))).collect::<Vec<_>>().join(",");
        format!("{{\"added\":[{}],\"modified\":[{}],\"deleted\":[{}]}}", list(&self.added), list(&self.modified), list(&self.deleted))
    }
}

/// A small, stable fingerprint of a file (FNV-1a). Used only to notice changes.
fn fingerprint(path: &Path) -> Result<u64, String> {
    let mut f = fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut hash: u64 = 0xcbf29ce484222325;
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        for b in &buf[..n] { hash ^= *b as u64; hash = hash.wrapping_mul(0x100000001b3); }
    }
    Ok(hash)
}

/// Lists regular files under `root` as "a/b.txt" -> full path. Links are never followed.
fn walk(root: &Path, with_git: bool) -> Result<(BTreeMap<String, PathBuf>, u64), String> {
    let mut out = BTreeMap::new();
    let mut bytes = 0u64;
    let mut stack = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = stack.pop() {
        for entry in fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            if kind.is_symlink() { continue; }
            if kind.is_dir() {
                if SKIP_DIRS.contains(&name.as_str()) || (name == ".git" && !with_git) { continue; }
                stack.push((entry.path(), rel));
            } else if kind.is_file() {
                bytes += entry.metadata().map_err(|e| e.to_string())?.len();
                if out.len() >= MAX_FILES || bytes > MAX_BYTES {
                    return Err("The workspace is too large for the sandbox (limit: 20,000 files or 300 MB). Choose a smaller folder.".into());
                }
                out.insert(rel, entry.path());
            }
        }
    }
    Ok((out, bytes))
}

fn write_baseline(path: &Path, map: &BTreeMap<String, u64>) -> Result<(), String> {
    let text: String = map.iter().map(|(k, v)| format!("{v:x}\t{k}\n")).collect();
    fs::write(path, text).map_err(|e| e.to_string())
}
fn read_baseline(path: &Path) -> Result<BTreeMap<String, u64>, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("The sandbox copy has not been set up yet: {e}"))?;
    let mut map = BTreeMap::new();
    for line in text.lines() {
        if let Some((h, k)) = line.split_once('\t') {
            map.insert(k.to_string(), u64::from_str_radix(h, 16).map_err(|e| e.to_string())?);
        }
    }
    Ok(map)
}

fn copy_to(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    if fs::symlink_metadata(to).map(|m| m.file_type().is_symlink()).unwrap_or(false) { return Ok(()); } // never write through a link
    fs::copy(from, to).map(|_| ()).map_err(|e| format!("{}: {e}", to.display()))
}

/// Replaces the sandbox's work folder with a fresh copy of the workspace and remembers what it looked like.
pub fn sync_in(workspace: &Path, work: &Path, baseline: &Path) -> Result<(), String> {
    let (files, _) = walk(workspace, true)?;
    if work.exists() { fs::remove_dir_all(work).map_err(|e| e.to_string())?; }
    fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let mut base = BTreeMap::new();
    for (rel, full) in &files {
        copy_to(full, &work.join(rel))?;
        if !rel.starts_with(".git/") { base.insert(rel.clone(), fingerprint(full)?); }
    }
    write_baseline(baseline, &base)
}

/// What the sandbox changed in its copy since the last sync or approval.
pub fn changes(work: &Path, baseline: &Path) -> Result<Changes, String> {
    let base = read_baseline(baseline)?;
    let (now, _) = walk(work, false)?;
    let mut ch = Changes::default();
    for (rel, full) in &now {
        match base.get(rel) {
            None => ch.added.push(rel.clone()),
            Some(h) if *h != fingerprint(full)? => ch.modified.push(rel.clone()),
            _ => {}
        }
    }
    for rel in base.keys() { if !now.contains_key(rel) { ch.deleted.push(rel.clone()); } }
    Ok(ch)
}

/// Approve: copy the changes into the real workspace. Deny: undo them in the sandbox copy.
pub fn resolve(workspace: &Path, work: &Path, baseline: &Path, approve: bool) -> Result<Changes, String> {
    let ch = changes(work, baseline)?;
    let mut base = read_baseline(baseline)?;
    for rel in ch.added.iter().chain(ch.modified.iter()) {
        if approve {
            copy_to(&work.join(rel), &workspace.join(rel))?;
            base.insert(rel.clone(), fingerprint(&work.join(rel))?);
        } else if ch.added.contains(rel) { let _ = fs::remove_file(work.join(rel)); }
        else { copy_to(&workspace.join(rel), &work.join(rel))?; }
    }
    for rel in &ch.deleted {
        if approve {
            let target = workspace.join(rel);
            if !fs::symlink_metadata(&target).map(|m| m.file_type().is_symlink()).unwrap_or(false) { let _ = fs::remove_file(target); }
            base.remove(rel);
        } else { copy_to(&workspace.join(rel), &work.join(rel))?; }
    }
    write_baseline(baseline, &base)?;
    Ok(ch)
}

/// The bubblewrap options that shut the command into the sandbox.
pub fn jail_args(rootfs: &Path, work: &Path, network: bool, resolv: Option<&Path>) -> Vec<String> {
    let s = |p: &Path| p.to_string_lossy().to_string();
    let mut a: Vec<String> = ["--unshare-all", "--die-with-parent", "--new-session"].iter().map(|x| x.to_string()).collect();
    if network {
        a.push("--share-net".into());
    }
    a.extend(["--ro-bind".into(), s(rootfs), "/".into(), "--proc".into(), "/proc".into(), "--dev".into(), "/dev".into(), "--tmpfs".into(), "/tmp".into()]);
    if let (true, Some(r)) = (network, resolv) { a.extend(["--ro-bind".into(), s(r), "/etc/resolv.conf".into()]); }
    a.extend(["--bind".into(), s(work), "/work".into(), "--chdir".into(), "/work".into()]);
    for (k, v) in [("HOME", "/work"), ("PATH", "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"), ("TERM", "dumb"), ("LANG", "C.UTF-8")] {
        a.extend(["--setenv".into(), k.into(), v.into()]);
    }
    a
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn flow() {
        let d = std::env::temp_dir().join("khan_sbx_test"); let _ = fs::remove_dir_all(&d);
        let (ws, work, base) = (d.join("ws"), d.join("work"), d.join("base.txt"));
        fs::create_dir_all(ws.join("src")).unwrap(); fs::create_dir_all(ws.join("node_modules/x")).unwrap();
        fs::write(ws.join("a.txt"), "one").unwrap(); fs::write(ws.join("src/b.txt"), "two").unwrap(); fs::write(ws.join("node_modules/x/i.js"), "skip").unwrap();
        sync_in(&ws, &work, &base).unwrap();
        assert!(work.join("src/b.txt").exists() && !work.join("node_modules").exists());
        assert!(changes(&work, &base).unwrap().is_empty());
        fs::write(work.join("a.txt"), "ONE").unwrap(); fs::write(work.join("new.txt"), "n").unwrap(); fs::remove_file(work.join("src/b.txt")).unwrap();
        let c = changes(&work, &base).unwrap();
        assert_eq!((c.added.clone(), c.modified.clone(), c.deleted.clone()), (vec!["new.txt".into()], vec!["a.txt".into()], vec!["src/b.txt".into()]));
        // deny: sandbox is reverted, workspace untouched
        resolve(&ws, &work, &base, false).unwrap();
        assert_eq!(fs::read_to_string(work.join("a.txt")).unwrap(), "one"); assert!(!work.join("new.txt").exists()); assert!(work.join("src/b.txt").exists());
        assert_eq!(fs::read_to_string(ws.join("a.txt")).unwrap(), "one");
        assert!(changes(&work, &base).unwrap().is_empty());
        // approve
        fs::write(work.join("a.txt"), "ONE").unwrap(); fs::write(work.join("new.txt"), "n").unwrap(); fs::remove_file(work.join("src/b.txt")).unwrap();
        resolve(&ws, &work, &base, true).unwrap();
        assert_eq!(fs::read_to_string(ws.join("a.txt")).unwrap(), "ONE"); assert!(ws.join("new.txt").exists()); assert!(!ws.join("src/b.txt").exists());
        assert!(ws.join("node_modules/x/i.js").exists());
        assert!(changes(&work, &base).unwrap().is_empty());
        println!("{}", c.to_json());
        let a = jail_args(Path::new("/r"), Path::new("/w"), false, None);
        assert!(!a.contains(&"--share-net".to_string()) && a.contains(&"--unshare-all".to_string()));
        assert!(jail_args(Path::new("/r"), Path::new("/w"), true, Some(Path::new("/etc/resolv.conf"))).contains(&"--share-net".to_string()));
    }
}
