#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

mod editor_fs;
mod files;
mod sandbox;
#[allow(dead_code)]
mod vm;

/// The sandbox's virtual machine on Windows and Mac (started on first use, stopped on exit or reset).
static VM: std::sync::Mutex<Option<vm::Vm>> = std::sync::Mutex::new(None);
fn stop_vm() { if let Ok(mut g) = VM.lock() { if let Some(mut v) = g.take() { v.stop(); } } }

const MAX_OUT: usize = 20_000;

fn clip(mut text: String) -> String {
    if text.len() > MAX_OUT {
        let mut cut = MAX_OUT;
        while !text.is_char_boundary(cut) { cut -= 1; }
        text.truncate(cut);
        text.push_str("\n…(output cut)");
    }
    text
}

/// Turns a path written by the assistant into a real path that must stay inside the workspace folder.
fn inside(root: &str, rel: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = Path::new(root).canonicalize().map_err(|e| format!("Workspace folder not found: {e}"))?;
    if !root.is_dir() { return Err("The workspace is not a folder.".into()); }
    let rel = Path::new(rel);
    let mut full = root.clone();
    for part in rel.components() {
        match part {
            Component::Normal(p) => full.push(p),
            Component::CurDir => {}
            _ => return Err("Paths must be inside the workspace folder (no .. and no full paths).".into()),
        }
    }
    // Follow links on the part that exists, so a link cannot lead outside.
    let mut probe = full.clone();
    while !probe.exists() {
        if !probe.pop() { break; }
    }
    let real = probe.canonicalize().map_err(|e| e.to_string())?;
    if !real.starts_with(&root) { return Err("That path leads outside the workspace folder.".into()); }
    Ok((root, full))
}

#[tauri::command]
fn ws_list(root: String, path: String) -> Result<String, String> {
    let (_, dir) = inside(&root, &path)?;
    let mut rows: Vec<String> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if e.path().is_dir() { format!("{name}/") } else { name }
        })
        .collect();
    rows.sort();
    Ok(clip(rows.join("\n")))
}

#[tauri::command]
fn ws_read(root: String, path: String) -> Result<String, String> {
    let (_, file) = inside(&root, &path)?;
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    Ok(clip(String::from_utf8_lossy(&bytes).to_string()))
}

#[tauri::command]
fn ws_write(root: String, path: String, content: String) -> Result<String, String> {
    let (_, file) = inside(&root, &path)?;
    if let Some(parent) = file.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    std::fs::write(&file, content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(format!("Wrote {} bytes to {}", content.len(), path))
}

/// Lists a folder's files with their modified time and size, so the app can see which files a command made.
#[tauri::command]
async fn ws_snapshot(root: String) -> Result<String, String> {
    let root = Path::new(&root).canonicalize().map_err(|e| format!("Workspace folder not found: {e}"))?;
    if !root.is_dir() { return Err("The workspace is not a folder.".into()); }
    let snap = files::snapshot(&root);
    let list: serde_json::Map<String, serde_json::Value> = snap.files.into_iter()
        .map(|(path, modified, size)| (path, serde_json::json!([modified, size])))
        .collect();
    Ok(serde_json::json!({ "truncated": snap.truncated, "files": list }).to_string())
}

const MAX_FILE_BYTES: u64 = 25 * 1024 * 1024;

/// Reads one file inside the workspace as raw bytes, for the file preview and Save buttons.
#[tauri::command]
async fn ws_read_bytes(root: String, path: String) -> Result<tauri::ipc::Response, String> {
    let (_, file) = inside(&root, &path)?;
    let meta = std::fs::metadata(&file).map_err(|e| e.to_string())?;
    if !meta.is_file() { return Err("That is not a file.".into()); }
    if meta.len() > MAX_FILE_BYTES { return Err("This file is larger than 25 MB, so it cannot be shown or saved from here.".into()); }
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// How long one command may run: 60 seconds on the user's computer, 90 seconds in the KHAN Sandbox.
const HOST_LIMIT_SECS: u64 = 60;
const SANDBOX_LIMIT_SECS: u64 = 90;

/// Runs a prepared command, stops it after `secs` seconds, and returns its output as text.
fn run_limited(cmd: &mut Command, secs: u64) -> Result<String, String> {
    // On Windows a command started from a window app would flash a black console window; this keeps it hidden.
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }   // CREATE_NO_WINDOW
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let t1 = std::thread::spawn(move || { let mut s = Vec::new(); let _ = out.read_to_end(&mut s); s });
    let t2 = std::thread::spawn(move || { let mut s = Vec::new(); let _ = err.read_to_end(&mut s); s });
    let start = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(s) => break Some(s),
            None if start.elapsed() > Duration::from_secs(secs) => { let _ = child.kill(); let _ = child.wait(); timed_out = true; break None; }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    };
    let stdout = String::from_utf8_lossy(&t1.join().unwrap_or_default()).to_string();
    let stderr = String::from_utf8_lossy(&t2.join().unwrap_or_default()).to_string();
    let mut text = String::new();
    if timed_out { text.push_str(&format!("The command was stopped after {secs} seconds.\n")); }
    if let Some(s) = status { text.push_str(&format!("Exit code: {}\n", s.code().map(|c| c.to_string()).unwrap_or("none".into()))); }
    if !stdout.is_empty() { text.push_str(&format!("Output:\n{stdout}\n")); }
    if !stderr.is_empty() { text.push_str(&format!("Errors:\n{stderr}\n")); }
    Ok(clip(text))
}

#[tauri::command]
async fn ws_run(root: String, command: String) -> Result<String, String> {
    inside(&root, "")?; // checks the folder exists (cmd.exe cannot start in a \\?\ path, so the typed path is used)
    #[cfg(windows)]
    let mut cmd = { let mut c = Command::new("cmd"); c.args(["/C", &command]); c };
    #[cfg(not(windows))]
    let mut cmd = { let mut c = Command::new("sh"); c.args(["-c", &command]); c };
    cmd.current_dir(Path::new(&root));
    run_limited(&mut cmd, HOST_LIMIT_SECS)
}

// ---------- Code editor: file management inside the workspace folder ----------

fn entry_json(e: &editor_fs::Entry) -> serde_json::Value {
    serde_json::json!({ "name": e.name, "dir": e.is_dir, "size": e.size, "modified": e.modified })
}

/// The workspace folder itself can never be renamed, copied over, moved or deleted from the editor.
fn not_root(root: &Path, full: &Path) -> Result<(), String> {
    if full == root { Err("The workspace folder itself cannot be changed from here.".into()) } else { Ok(()) }
}

/// A path as the editor writes it: / separators, no leading ./ or /.
fn rel_of(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").trim_matches('/').to_string()
}

#[tauri::command]
async fn ws_readdir(root: String, path: String) -> Result<String, String> {
    let (_, dir) = inside(&root, &path)?;
    let (rows, truncated) = editor_fs::readdir(&dir)?;
    let list: Vec<serde_json::Value> = rows.iter().map(entry_json).collect();
    Ok(serde_json::json!({ "entries": list, "truncated": truncated }).to_string())
}

/// Size and modified time of one file or folder, or the text "null" when it does not exist.
#[tauri::command]
async fn ws_stat(root: String, path: String) -> Result<String, String> {
    let (_, full) = inside(&root, &path)?;
    Ok(match editor_fs::stat(&full) { Some(e) => entry_json(&e).to_string(), None => "null".to_string() })
}

#[tauri::command]
async fn ws_mkdir(root: String, path: String) -> Result<String, String> {
    let (r, full) = inside(&root, &path)?;
    not_root(&r, &full)?;
    editor_fs::mkdir(&full)?;
    Ok(format!("Made folder {path}"))
}

#[tauri::command]
async fn ws_rename(root: String, from: String, to: String) -> Result<String, String> {
    let (r, a) = inside(&root, &from)?;
    let (_, b) = inside(&root, &to)?;
    not_root(&r, &a)?;
    not_root(&r, &b)?;
    editor_fs::rename(&a, &b)?;
    Ok(format!("Moved {from} to {to}"))
}

#[tauri::command]
async fn ws_copy(root: String, from: String, to: String) -> Result<String, String> {
    let (r, a) = inside(&root, &from)?;
    let (_, b) = inside(&root, &to)?;
    not_root(&r, &b)?;
    editor_fs::copy(&a, &b)?;
    Ok(format!("Copied {from} to {to}"))
}

fn trash_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_root(app)?.join("trash"))
}

/// Moves a file or folder to the app's trash folder (not deleted for good). Returns the id that restores it.
#[tauri::command]
async fn ws_trash(app: tauri::AppHandle, root: String, path: String) -> Result<String, String> {
    let (r, full) = inside(&root, &path)?;
    not_root(&r, &full)?;
    editor_fs::trash(&full, &trash_dir(&app)?, &rel_of(&path))
}

/// Puts a trashed item back where it came from. Returns that path.
#[tauri::command]
async fn ws_restore(app: tauri::AppHandle, root: String, id: String) -> Result<String, String> {
    let dir = trash_dir(&app)?;
    let origin = editor_fs::trash_origin(&dir, &id)?;
    let (_, dest) = inside(&root, &origin)?;
    editor_fs::restore(&dir, &id, &dest)?;
    Ok(origin)
}

/// Writes a file whose bytes come as base64 text (pictures and other files that are not text).
#[tauri::command]
async fn ws_write_base64(root: String, path: String, data: String) -> Result<String, String> {
    let (r, full) = inside(&root, &path)?;
    not_root(&r, &full)?;
    let n = editor_fs::write_base64(&full, &data)?;
    Ok(format!("Wrote {n} bytes to {path}"))
}

/// Finds lines that contain the text in the workspace's text files.
#[tauri::command]
async fn ws_search(root: String, query: String, match_case: bool) -> Result<String, String> {
    let (r, _) = inside(&root, "")?;
    let (hits, truncated) = editor_fs::search(&r, &query, match_case)?;
    let list: Vec<serde_json::Value> = hits.iter()
        .map(|h| serde_json::json!({ "path": h.path, "line": h.line, "text": h.text }))
        .collect();
    Ok(serde_json::json!({ "hits": list, "truncated": truncated }).to_string())
}

// ---------- Packages (optional add-ons the user downloads in Settings > Packages) ----------

fn pkg_dir(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("That package name is not allowed.".into());
    }
    let legacy = app.path().app_data_dir().map_err(|e| e.to_string())?.join("packages").join(id);
    // A package already installed in the old place keeps working; new downloads go next to the app.
    if legacy.exists() { return Ok(legacy); }
    Ok(data_root(app)?.join("packages").join(id))
}

/// Where the app keeps packages and downloads. On Windows this is a "data" folder next to the
/// installed app, when that folder can be written to; otherwise (or on other systems) the usual
/// app data folder.
fn data_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = install_data_dir() { return Ok(dir); }
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn install_data_dir() -> Option<PathBuf> {
    if !cfg!(windows) { return None; }
    let dir = std::env::current_exe().ok()?.parent()?.join("data");
    std::fs::create_dir_all(&dir).ok()?;
    let probe = dir.join(".write-test");
    std::fs::write(&probe, b"ok").ok()?;
    let _ = std::fs::remove_file(&probe);
    Some(dir)
}

/// Moves a finished, checked file into place and records what is installed.
fn pkg_finish(dir: &Path, part: &Path, version: &str, hash: &str) -> Result<String, String> {
    let size = std::fs::metadata(part).map_err(|e| e.to_string())?.len();
    let target = dir.join("package.bin");
    let _ = std::fs::remove_file(&target);
    std::fs::rename(part, &target).map_err(|e| e.to_string())?;
    let manifest = serde_json::json!({ "version": version, "sha256": hash, "size": size });
    std::fs::write(dir.join("manifest.json"), manifest.to_string()).map_err(|e| e.to_string())?;
    Ok(version.to_string())
}

#[tauri::command]
async fn pkg_install(app: tauri::AppHandle, id: String, version: String, url: String, sha256: String) -> Result<String, String> {
    if !url.starts_with("https://") { return Err("Packages must come from an https address.".into()); }
    let dir = pkg_dir(&app, &id)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let part = dir.join("download.part");
    let mut res = tauri_plugin_http::reqwest::get(&url).await.map_err(|e| format!("Could not download: {e}"))?;
    if !res.status().is_success() { return Err(format!("The download failed (status {}).", res.status().as_u16())); }
    let total = res.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let (mut done, mut last) = (0u64, 0u64);
    while let Some(chunk) = res.chunk().await.map_err(|e| format!("The download was interrupted: {e}"))? {
        hasher.update(&chunk);
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        if done - last > 524_288 {
            last = done;
            let _ = app.emit("pkg-progress", serde_json::json!({ "id": id, "done": done, "total": total }));
        }
    }
    drop(file);
    let got = format!("{:x}", hasher.finalize());
    if !sha256.eq_ignore_ascii_case(&got) {
        let _ = std::fs::remove_file(&part);
        return Err("The downloaded file does not match its checksum, so it was not installed.".into());
    }
    pkg_finish(&dir, &part, &version, &got)
}

#[tauri::command]
fn pkg_import(app: tauri::AppHandle, id: String, version: String, path: String, sha256: String) -> Result<String, String> {
    let dir = pkg_dir(&app, &id)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let part = dir.join("download.part");
    let mut src = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = src.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
    }
    drop(out);
    let got = format!("{:x}", hasher.finalize());
    if !sha256.eq_ignore_ascii_case(&got) {
        let _ = std::fs::remove_file(&part);
        return Err("That file does not match the package checksum, so it was not installed.".into());
    }
    pkg_finish(&dir, &part, &version, &got)
}

/// Returns a JSON text: { "<id>": { version, size } } for every installed package.
#[tauri::command]
fn pkg_list(app: tauri::AppHandle) -> Result<String, String> {
    let mut bases = vec![data_root(&app)?.join("packages")];
    if let Ok(old) = app.path().app_data_dir() { bases.push(old.join("packages")); }
    let mut all = serde_json::Map::new();
    for base in bases {
        if let Ok(rows) = std::fs::read_dir(&base) {
            for row in rows.flatten() {
                let id = row.file_name().to_string_lossy().to_string();
                if all.contains_key(&id) { continue; }
                if let Ok(text) = std::fs::read_to_string(row.path().join("manifest.json")) {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) { all.insert(id, v); }
                }
            }
        }
    }
    Ok(serde_json::Value::Object(all).to_string())
}

/// Reads one file out of an installed package (a .tar.gz kept as package.bin) and returns its bytes.
#[tauri::command]
async fn pkg_read_file(app: tauri::AppHandle, id: String, name: String) -> Result<tauri::ipc::Response, String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-') || name.starts_with('.') {
        return Err("That file name is not allowed.".into());
    }
    let bin = pkg_dir(&app, &id)?.join("package.bin");
    let file = std::fs::File::open(&bin).map_err(|_| format!("The {id} package is not installed. Open Settings, Packages and download it."))?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path().map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/");
        if path.trim_start_matches("./") == name {
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            return Ok(tauri::ipc::Response::new(bytes));
        }
    }
    Err(format!("The {id} package does not contain {name}. Remove it and download it again."))
}

#[tauri::command]
fn pkg_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if id == "sandbox" { stop_vm(); }
    let dir = pkg_dir(&app, &id)?;
    if dir.exists() { std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?; }
    // Also clear a copy left in the other location, so nothing is half-removed.
    let other = data_root(&app)?.join("packages").join(&id);
    if other.exists() { std::fs::remove_dir_all(&other).map_err(|e| e.to_string())?; }
    Ok(())
}

// ---------- KHAN Sandbox (Linux for now) ----------

fn sbx_paths(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf, PathBuf, PathBuf, PathBuf), String> {
    let dir = pkg_dir(app, "sandbox")?;
    Ok((dir.join("root"), dir.join("work"), dir.join("baseline.txt"), dir.join("synced-for.txt"), dir))
}

/// Unpacks the downloaded package so it can be used. Safe to run again.
#[tauri::command]
async fn sbx_prepare(app: tauri::AppHandle, version: String) -> Result<String, String> {
    let (root, _, _, _, dir) = sbx_paths(&app)?;
    let ready = root.join(".ready");
    if std::fs::read_to_string(&ready).map(|v| v == version).unwrap_or(false) { return Ok("ready".into()); }
    let file = std::fs::File::open(dir.join("package.bin")).map_err(|e| format!("The sandbox package is not downloaded: {e}"))?;
    if root.exists() { std::fs::remove_dir_all(&root).map_err(|e| e.to_string())?; }
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
    archive.set_preserve_permissions(true);
    archive.unpack(&root).map_err(|e| format!("Could not unpack the sandbox: {e}"))?;
    // The jail mounts onto these places, so they must already exist in the read-only system.
    for d in ["work", "tmp", "proc", "dev", "etc"] { let _ = std::fs::create_dir_all(root.join(d)); }
    let resolv = root.join("etc/resolv.conf");
    if !resolv.exists() { let _ = std::fs::write(&resolv, ""); }
    std::fs::write(&ready, version).map_err(|e| e.to_string())?;
    Ok("ready".into())
}

/// Makes sure the sandbox's work folder matches the workspace the user allowed (or holds no copy at all).
fn sbx_sync(app: &tauri::AppHandle, workspace: &Option<String>) -> Result<PathBuf, String> {
    let (root, work, baseline, marker, _) = sbx_paths(app)?;
    if !root.join(".ready").exists() { return Err("The sandbox is not set up. Open Settings, Packages and add it to KHAN Chat.".into()); }
    match workspace {
        Some(ws) => {
            let ws = Path::new(ws).canonicalize().map_err(|e| format!("Workspace folder not found: {e}"))?;
            let want = ws.to_string_lossy().to_string();
            if std::fs::read_to_string(&marker).ok().as_deref() != Some(want.as_str()) {
                sandbox::sync_in(&ws, &work, &baseline)?;
                std::fs::write(&marker, want).map_err(|e| e.to_string())?;
            }
        }
        None => {
            // Workspace access is off: make sure no copy of it is left inside the sandbox.
            if marker.exists() { let _ = std::fs::remove_dir_all(&work); let _ = std::fs::remove_file(&marker); let _ = std::fs::remove_file(&baseline); }
        }
    }
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    Ok(work)
}

/// The folder the sandbox works in (used for the file tools while the sandbox is selected).
#[tauri::command]
fn sbx_work(app: tauri::AppHandle, workspace: Option<String>) -> Result<String, String> {
    Ok(sbx_sync(&app, &workspace)?.to_string_lossy().to_string())
}

fn outcome_text(code: i32, out: &[u8], err: &[u8]) -> String {
    let (o, e) = (String::from_utf8_lossy(out), String::from_utf8_lossy(err));
    let mut text = String::new();
    if code == 124 || code == 137 { text.push_str(&format!("The command was stopped after {SANDBOX_LIMIT_SECS} seconds.\n")); }
    text.push_str(&format!("Exit code: {code}\n"));
    if !o.is_empty() { text.push_str(&format!("Output:\n{o}\n")); }
    if !e.is_empty() { text.push_str(&format!("Errors:\n{e}\n")); }
    clip(text)
}

#[tauri::command]
async fn sbx_run(app: tauri::AppHandle, command: String, network: bool, workspace: Option<String>) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        let work = sbx_sync(&app, &workspace)?;
        let (root, _, _, _, _) = sbx_paths(&app)?;
        let libs = format!("{}:{}", root.join("lib").display(), root.join("usr/lib").display());
        let mut cmd = Command::new(root.join("lib/ld-musl-x86_64.so.1"));
        cmd.arg("--library-path").arg(libs).arg(root.join("usr/bin/bwrap"))
            .args(sandbox::jail_args(&root, &work, network, Some(Path::new("/etc/resolv.conf"))))
            .args(["/bin/sh", "-c", &format!("ulimit -t 180; ulimit -f 2097152; {command}")]);
        let mut text = run_limited(&mut cmd, SANDBOX_LIMIT_SECS)?;
        if text.contains("uid map") || text.contains("No permissions to create") || text.contains("Operation not permitted") {
            text.push_str("\nThis computer blocks the isolation the sandbox needs (unprivileged user namespaces). On Ubuntu 24.04 you can allow it with: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0");
        }
        Ok(text)
    }
    #[cfg(not(target_os = "linux"))]
    {
        // Windows and Mac: the commands run inside a small virtual machine. The work folder is copied in and back.
        let work = sbx_sync(&app, &workspace)?;
        let (root, _, _, _, _) = sbx_paths(&app)?;
        let mut guard = VM.lock().map_err(|_| "The sandbox is busy.".to_string())?;
        let restart = match guard.as_mut() { Some(v) => !v.alive() || v.network != network, None => true };
        if restart {
            if let Some(mut old) = guard.take() { old.stop(); }
            *guard = Some(vm::Vm::start(&root, network)?);
        }
        let v = guard.as_mut().unwrap();
        v.put_dir(&work)?;
        let r = v.run(&command)?;
        v.get_into(&work)?;
        Ok(outcome_text(r.code, &r.out, &r.err))
    }
}

/// What the sandbox changed in its copy of the workspace (JSON).
#[tauri::command]
fn sbx_changes(app: tauri::AppHandle) -> Result<String, String> {
    let (_, work, baseline, marker, _) = sbx_paths(&app)?;
    if !marker.exists() { return Ok(sandbox::Changes::default().to_json()); }
    Ok(sandbox::changes(&work, &baseline)?.to_json())
}

/// approve = true copies the changes into the real workspace; false undoes them in the sandbox.
#[tauri::command]
fn sbx_resolve(app: tauri::AppHandle, approve: bool) -> Result<String, String> {
    let (_, work, baseline, marker, _) = sbx_paths(&app)?;
    let ws = std::fs::read_to_string(&marker).map_err(|_| "The sandbox has no workspace copy.".to_string())?;
    Ok(sandbox::resolve(Path::new(&ws), &work, &baseline, approve)?.to_json())
}

#[tauri::command]
fn sbx_reset(app: tauri::AppHandle) -> Result<(), String> {
    stop_vm();
    let (_, work, baseline, marker, _) = sbx_paths(&app)?;
    let _ = std::fs::remove_dir_all(&work); let _ = std::fs::remove_file(&marker); let _ = std::fs::remove_file(&baseline);
    Ok(())
}

fn main() {
    // Updates download and unpack through the temp folder; keep it next to the app (Windows) so
    // it does not fill the C: drive. Only if that folder can be written to.
    if let Some(dir) = install_data_dir() {
        let tmp = dir.join("temp");
        if std::fs::create_dir_all(&tmp).is_ok() {
            std::env::set_var("TEMP", &tmp);
            std::env::set_var("TMP", &tmp);
        }
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![ws_list, ws_read, ws_write, ws_snapshot, ws_read_bytes, ws_run, ws_readdir, ws_stat, ws_mkdir, ws_rename, ws_copy, ws_trash, ws_restore, ws_write_base64, ws_search, pkg_install, pkg_import, pkg_list, pkg_read_file, pkg_remove, sbx_prepare, sbx_work, sbx_run, sbx_changes, sbx_resolve, sbx_reset]);

    #[cfg(feature = "updater")]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .build(tauri::generate_context!())
        .expect("error while building KHAN Chat")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event { stop_vm(); }
        });
}
