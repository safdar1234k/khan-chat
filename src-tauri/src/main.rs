#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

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

#[tauri::command]
fn ws_run(root: String, command: String) -> Result<String, String> {
    inside(&root, "")?; // checks the folder exists (cmd.exe cannot start in a \\?\ path, so the typed path is used)
    #[cfg(windows)]
    let mut cmd = { let mut c = Command::new("cmd"); c.args(["/C", &command]); c };
    #[cfg(not(windows))]
    let mut cmd = { let mut c = Command::new("sh"); c.args(["-c", &command]); c };
    let mut child = cmd
        .current_dir(Path::new(&root))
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
            None if start.elapsed() > Duration::from_secs(60) => { let _ = child.kill(); let _ = child.wait(); timed_out = true; break None; }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    };
    let stdout = String::from_utf8_lossy(&t1.join().unwrap_or_default()).to_string();
    let stderr = String::from_utf8_lossy(&t2.join().unwrap_or_default()).to_string();
    let mut text = String::new();
    if timed_out { text.push_str("The command was stopped after 60 seconds.\n"); }
    if let Some(s) = status { text.push_str(&format!("Exit code: {}\n", s.code().map(|c| c.to_string()).unwrap_or("none".into()))); }
    if !stdout.is_empty() { text.push_str(&format!("Output:\n{stdout}\n")); }
    if !stderr.is_empty() { text.push_str(&format!("Errors:\n{stderr}\n")); }
    Ok(clip(text))
}

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![ws_list, ws_read, ws_write, ws_run]);

    #[cfg(feature = "updater")]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running KHAN Chat");
}
