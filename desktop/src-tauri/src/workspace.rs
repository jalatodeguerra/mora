use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn mora_home() -> PathBuf {
    if let Ok(custom) = std::env::var("MORA_HOME") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".mora")
}

fn projects_file() -> PathBuf {
    mora_home().join("desktop-projects.json")
}

fn session_meta_file() -> PathBuf {
    mora_home().join("desktop-session-meta.json")
}

fn config_file() -> PathBuf {
    mora_home().join("config.json")
}

fn artifacts_root() -> PathBuf {
    mora_home().join("artifacts")
}

fn now_iso() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format!("{secs}")
}

fn random_hex6() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos();
    let pid = std::process::id();
    format!("{:06x}", (nanos ^ pid.wrapping_mul(2654435761)) & 0x00ff_ffff)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectEntry {
    pub id: String,
    pub name: String,
    pub path: String,
}

fn load_projects_from(file: &Path) -> Vec<ProjectEntry> {
    if let Ok(text) = fs::read_to_string(file) {
        if let Ok(list) = serde_json::from_str::<Vec<ProjectEntry>>(&text) {
            return list;
        }
    }
    let mut seed = Vec::new();
    let default_mora = PathBuf::from(r"E:\desarrollo\mora");
    if default_mora.is_dir() {
        seed.push(ProjectEntry {
            id: "mora".to_string(),
            name: "mora".to_string(),
            path: default_mora.to_string_lossy().into_owned(),
        });
    }
    seed
}

fn save_projects_to(file: &Path, projects: &[ProjectEntry]) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json_text = serde_json::to_string_pretty(projects).map_err(|e| e.to_string())?;
    fs::write(file, json_text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_projects() -> Vec<ProjectEntry> {
    load_projects_from(&projects_file())
}

#[tauri::command]
pub fn add_project(path: String) -> Result<Vec<ProjectEntry>, String> {
    let p = PathBuf::from(path.trim());
    if !p.is_dir() {
        return Err(format!("Not a directory: {path}"));
    }
    let canonical = p.to_string_lossy().into_owned();
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| canonical.clone());
    let file = projects_file();
    let mut list = load_projects_from(&file);
    if !list.iter().any(|x| x.path.eq_ignore_ascii_case(&canonical)) {
        list.push(ProjectEntry {
            id: format!("{}-{}", name.to_lowercase().replace(' ', "-"), random_hex6()),
            name,
            path: canonical,
        });
        save_projects_to(&file, &list)?;
    }
    Ok(list)
}

#[tauri::command]
pub fn remove_project(path: String) -> Result<Vec<ProjectEntry>, String> {
    let file = projects_file();
    let mut list = load_projects_from(&file);
    list.retain(|x| !x.path.eq_ignore_ascii_case(path.trim()));
    save_projects_to(&file, &list)?;
    Ok(list)
}

#[tauri::command]
pub fn open_in_tui(cwd: String, session_id: Option<String>) -> Result<(), String> {
    let target_dir = cwd.trim();
    if target_dir.is_empty() || !Path::new(target_dir).is_dir() {
        return Err(format!("Directory does not exist: {cwd}"));
    }
    let mora_bin = crate::acp::AcpManager::resolve_binary();
    let mut mora_args: Vec<String> = Vec::new();
    if let Some(sid) = session_id {
        let trimmed = sid.trim();
        if !trimmed.is_empty() {
            mora_args.push("--session".to_string());
            mora_args.push(trimmed.to_string());
        }
    }

    #[cfg(windows)]
    {
        let mut wt = Command::new("wt.exe");
        wt.arg("-d").arg(target_dir).arg(&mora_bin);
        for a in &mora_args {
            wt.arg(a);
        }
        if wt.spawn().is_ok() {
            return Ok(());
        }
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", "/D", target_dir])
            .arg(&mora_bin);
        for a in &mora_args {
            cmd.arg(a);
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to open mora TUI: {e}"))?;
        return Ok(());
    }

    #[cfg(not(windows))]
    {
        let mut cmd = Command::new(&mora_bin);
        cmd.current_dir(target_dir);
        for a in &mora_args {
            cmd.arg(a);
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to open mora TUI: {e}"))?;
        Ok(())
    }
}

// ---------------- GIT CHANGES ----------------

#[derive(Debug, Clone, Serialize)]
pub struct DiffLine {
    pub kind: String, // "ctx" | "add" | "del" | "hunk"
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileChange {
    pub path: String,
    pub status: String,
    pub add: i64,
    pub del: i64,
    pub diff: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitChanges {
    pub branch: String,
    pub total_add: i64,
    pub total_del: i64,
    pub files: Vec<FileChange>,
}

fn run_git(cwd: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(cwd);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().map_err(|e| format!("git error: {e}"))?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[tauri::command]
pub fn git_changes(cwd: String) -> Result<GitChanges, String> {
    if !Path::new(&cwd).is_dir() {
        return Err("Directory does not exist".to_string());
    }
    let branch = run_git(&cwd, &["rev-parse", "--abbrev-ref", "HEAD"])
        .unwrap_or_default()
        .trim()
        .to_string();

    let status_out = run_git(&cwd, &["status", "--porcelain"])?;
    let numstat_out = run_git(&cwd, &["diff", "--numstat"]).unwrap_or_default();

    let mut stats: HashMap<String, (i64, i64)> = HashMap::new();
    for line in numstat_out.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() >= 3 {
            let add = parts[0].parse::<i64>().unwrap_or(0);
            let del = parts[1].parse::<i64>().unwrap_or(0);
            stats.insert(parts[2].to_string(), (add, del));
        }
    }

    let mut files = Vec::new();
    let mut total_add = 0i64;
    let mut total_del = 0i64;

    for line in status_out.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line[..2].trim().to_string();
        let file_path = line[3..].trim().trim_matches('"').to_string();
        // Skip noisy untracked mora*.exe binaries
        if file_path.ends_with(".exe") && file_path.starts_with("mora") {
            continue;
        }
        let (add, del) = stats.get(&file_path).copied().unwrap_or((0, 0));
        total_add += add;
        total_del += del;

        let diff_raw = if code != "??" {
            run_git(&cwd, &["diff", "--unified=3", "--", &file_path]).unwrap_or_default()
        } else {
            String::new()
        };
        let mut diff_lines = Vec::new();
        for dl in diff_raw.lines() {
            if dl.starts_with("diff --git")
                || dl.starts_with("index ")
                || dl.starts_with("--- ")
                || dl.starts_with("+++ ")
            {
                continue;
            }
            if dl.starts_with("@@") {
                diff_lines.push(DiffLine {
                    kind: "hunk".into(),
                    text: dl.to_string(),
                });
            } else if let Some(rest) = dl.strip_prefix('+') {
                diff_lines.push(DiffLine {
                    kind: "add".into(),
                    text: rest.to_string(),
                });
            } else if let Some(rest) = dl.strip_prefix('-') {
                diff_lines.push(DiffLine {
                    kind: "del".into(),
                    text: rest.to_string(),
                });
            } else {
                let rest = dl.strip_prefix(' ').unwrap_or(dl);
                diff_lines.push(DiffLine {
                    kind: "ctx".into(),
                    text: rest.to_string(),
                });
            }
            if diff_lines.len() >= 180 {
                break;
            }
        }

        files.push(FileChange {
            path: file_path,
            status: code,
            add,
            del,
            diff: diff_lines,
        });
        if files.len() >= 80 {
            break;
        }
    }

    Ok(GitChanges {
        branch,
        total_add,
        total_del,
        files,
    })
}

// ---------------- PROJECT FILES (with path-traversal guard) ----------------

pub fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() {
        return Err("Absolute paths are not allowed".to_string());
    }
    for comp in rel_path.components() {
        if matches!(comp, Component::ParentDir | Component::Prefix(_) | Component::RootDir) {
            return Err("Path traversal is not allowed".to_string());
        }
    }
    let canon_root = root.canonicalize().map_err(|e| e.to_string())?;
    let candidate = canon_root.join(rel_path);
    let canon_target = candidate.canonicalize().map_err(|e| e.to_string())?;
    if !canon_target.starts_with(&canon_root) {
        return Err("Path escapes project directory".to_string());
    }
    Ok(canon_target)
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<FileEntry>, depth: usize) {
    if depth > 4 || out.len() >= 300 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        if matches!(
            name.as_str(),
            ".git" | "node_modules" | "target" | "dist" | ".mora" | ".agents" | "__pycache__"
        ) {
            continue;
        }
        if name.ends_with(".exe") {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if meta.is_dir() {
            collect_files(root, &path, out, depth + 1);
        } else {
            out.push(FileEntry {
                path: rel_str,
                is_dir: false,
                size: meta.len(),
            });
        }
        if out.len() >= 300 {
            return;
        }
    }
}

#[tauri::command]
pub fn list_project_files(cwd: String) -> Result<Vec<FileEntry>, String> {
    let root = PathBuf::from(&cwd);
    if !root.is_dir() {
        return Err("Not a directory".to_string());
    }
    let mut out = Vec::new();
    collect_files(&root, &root, &mut out, 0);
    Ok(out)
}

#[tauri::command]
pub fn read_project_file(cwd: String, rel_path: String) -> Result<String, String> {
    let target = safe_join(Path::new(&cwd), &rel_path)?;
    let bytes = fs::read(&target).map_err(|e| e.to_string())?;
    let cap = 128 * 1024;
    if bytes.len() > cap {
        let mut s = String::from_utf8_lossy(&bytes[..cap]).into_owned();
        s.push_str("\n\n… (truncated at 128 KB)");
        Ok(s)
    } else {
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
}

// ---------------- MORA CONFIG (never touches auth.json) ----------------

fn strip_sensitive(v: &mut Value) {
    if let Some(map) = v.as_object_mut() {
        let keys_to_drop: Vec<String> = map
            .keys()
            .filter(|k| {
                let low = k.to_lowercase();
                low.contains("api_key") || low.contains("apikey") || low.contains("secret") || low.contains("token")
            })
            .cloned()
            .collect();
        for k in keys_to_drop {
            map.remove(&k);
        }
        for (_, child) in map.iter_mut() {
            strip_sensitive(child);
        }
    } else if let Some(arr) = v.as_array_mut() {
        for item in arr.iter_mut() {
            strip_sensitive(item);
        }
    }
}

#[tauri::command]
pub fn read_mora_config() -> Value {
    let path = config_file();
    let Ok(text) = fs::read_to_string(path) else {
        return json!({});
    };
    let mut val = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({}));
    strip_sensitive(&mut val);
    val
}

#[tauri::command]
pub fn update_mora_setting(key_path: Vec<String>, value: Value) -> Result<Value, String> {
    if key_path.is_empty() {
        return Err("Empty setting key path".to_string());
    }
    let path = config_file();
    let mut root = fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .unwrap_or_else(|| json!({}));

    let mut cur = &mut root;
    for key in &key_path[..key_path.len() - 1] {
        if !cur.is_object() {
            *cur = json!({});
        }
        let obj = cur.as_object_mut().unwrap();
        cur = obj.entry(key.clone()).or_insert_with(|| json!({}));
    }
    if !cur.is_object() {
        *cur = json!({});
    }
    cur.as_object_mut()
        .unwrap()
        .insert(key_path.last().unwrap().clone(), value);

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&path, serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    strip_sensitive(&mut root);
    Ok(root)
}

// ---------------- MEMORY JSONL (matches mora/memory/store.colibri) ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryNote {
    pub id: String,
    pub ts: String,
    pub scope: String,
    pub content: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
}

pub fn read_jsonl_notes(file: &Path, scope: &str) -> Vec<MemoryNote> {
    let Ok(text) = fs::read_to_string(file) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(mut note) = serde_json::from_str::<MemoryNote>(trimmed) {
            note.scope = scope.to_string();
            out.push(note);
        }
    }
    out
}

pub fn append_jsonl_note(file: &Path, scope: &str, content: &str) -> Result<MemoryNote, String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let note = MemoryNote {
        id: random_hex6(),
        ts: now_iso(),
        scope: scope.to_string(),
        content: content.trim().to_string(),
        tags: Vec::new(),
        pinned: false,
    };
    let mut line = serde_json::to_string(&note).map_err(|e| e.to_string())?;
    line.push('\n');
    let mut existing = fs::read_to_string(file).unwrap_or_default();
    existing.push_str(&line);
    fs::write(file, existing).map_err(|e| e.to_string())?;
    Ok(note)
}

pub fn delete_jsonl_note(file: &Path, id: &str) -> Result<(), String> {
    let Ok(text) = fs::read_to_string(file) else {
        return Ok(());
    };
    let mut kept = String::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(note) = serde_json::from_str::<MemoryNote>(trimmed) {
            if note.id == id {
                continue;
            }
        }
        kept.push_str(trimmed);
        kept.push('\n');
    }
    fs::write(file, kept).map_err(|e| e.to_string())
}

fn memory_path(cwd: Option<&str>, scope: &str) -> Result<PathBuf, String> {
    if scope == "global" {
        Ok(mora_home().join("memory.jsonl"))
    } else if scope == "project" {
        let dir = cwd.ok_or_else(|| "Project path required for project memory".to_string())?;
        Ok(PathBuf::from(dir).join(".mora").join("memory.jsonl"))
    } else {
        Err(format!("Invalid memory scope: {scope}"))
    }
}

#[tauri::command]
pub fn list_memories(cwd: Option<String>) -> Vec<MemoryNote> {
    let mut out = Vec::new();
    if let Some(ref c) = cwd {
        out.extend(read_jsonl_notes(&PathBuf::from(c).join(".mora").join("memory.jsonl"), "project"));
    }
    out.extend(read_jsonl_notes(&mora_home().join("memory.jsonl"), "global"));
    out
}

#[tauri::command]
pub fn add_memory(cwd: Option<String>, scope: String, content: String) -> Result<MemoryNote, String> {
    if content.trim().is_empty() {
        return Err("Memory content cannot be empty".to_string());
    }
    let path = memory_path(cwd.as_deref(), &scope)?;
    append_jsonl_note(&path, &scope, &content)
}

#[tauri::command]
pub fn delete_memory(cwd: Option<String>, scope: String, id: String) -> Result<(), String> {
    let path = memory_path(cwd.as_deref(), &scope)?;
    delete_jsonl_note(&path, &id)
}

// ---------------- ARTIFACTS (stored strictly in %USERPROFILE%\.mora\artifacts\) ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactVersionMeta {
    pub n: u32,
    pub created_at: String,
    pub bytes: usize,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactMeta {
    pub id: String,
    pub title: String,
    pub kind: String, // "html" | "markdown" | "svg"
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub session_id: String,
    pub updated_at: String,
    pub versions: Vec<ArtifactVersionMeta>,
}

fn assert_safe_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid artifact id".to_string());
    }
    Ok(())
}

fn artifact_ext(kind: &str) -> &'static str {
    match kind {
        "markdown" => "md",
        "svg" => "svg",
        _ => "html",
    }
}

#[tauri::command]
pub fn list_artifacts() -> Vec<ArtifactMeta> {
    let root = artifacts_root();
    let Ok(rd) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let meta_path = entry.path().join("meta.json");
        if let Ok(text) = fs::read_to_string(meta_path) {
            if let Ok(meta) = serde_json::from_str::<ArtifactMeta>(&text) {
                out.push(meta);
            }
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

#[tauri::command]
pub fn read_artifact_version(id: String, version: u32) -> Result<String, String> {
    assert_safe_id(&id)?;
    let dir = artifacts_root().join(&id);
    let meta_text = fs::read_to_string(dir.join("meta.json")).map_err(|e| e.to_string())?;
    let meta: ArtifactMeta = serde_json::from_str(&meta_text).map_err(|e| e.to_string())?;
    let file = dir.join(format!("v{version}.{}", artifact_ext(&meta.kind)));
    fs::read_to_string(file).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_artifact(
    id: Option<String>,
    title: String,
    kind: String,
    folder: String,
    session_id: String,
    note: String,
    content: String,
) -> Result<ArtifactMeta, String> {
    let art_id = match id {
        Some(existing) if !existing.is_empty() => {
            assert_safe_id(&existing)?;
            existing
        }
        _ => {
            let slug: String = title
                .to_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect::<String>()
                .trim_matches('-')
                .chars()
                .take(40)
                .collect();
            let base = if slug.is_empty() { "artifact" } else { &slug };
            format!("{base}-{}", random_hex6())
        }
    };
    let dir = artifacts_root().join(&art_id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let meta_path = dir.join("meta.json");
    let mut meta = fs::read_to_string(&meta_path)
        .ok()
        .and_then(|t| serde_json::from_str::<ArtifactMeta>(&t).ok())
        .unwrap_or(ArtifactMeta {
            id: art_id.clone(),
            title: title.clone(),
            kind: kind.clone(),
            folder: folder.clone(),
            session_id: session_id.clone(),
            updated_at: now_iso(),
            versions: Vec::new(),
        });

    let next_n = meta.versions.last().map(|v| v.n + 1).unwrap_or(1);
    let file = dir.join(format!("v{next_n}.{}", artifact_ext(&meta.kind)));
    fs::write(&file, &content).map_err(|e| e.to_string())?;
    meta.updated_at = now_iso();
    meta.versions.push(ArtifactVersionMeta {
        n: next_n,
        created_at: meta.updated_at.clone(),
        bytes: content.len(),
        note,
    });
    fs::write(&meta_path, serde_json::to_string_pretty(&meta).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    Ok(meta)
}

#[tauri::command]
pub fn read_attachment_file(path: String) -> Result<Value, String> {
    use base64::Engine;
    let p = PathBuf::from(path.trim());
    if !p.is_file() {
        return Err(format!("Not a file: {path}"));
    }
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    let ext = p
        .extension()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    };
    if let Some(mime_type) = mime {
        let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
        if meta.len() > 10 * 1024 * 1024 {
            return Err("Image is larger than 10 MB".to_string());
        }
        let bytes = fs::read(&p).map_err(|e| e.to_string())?;
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(json!({
            "kind": "image",
            "name": name,
            "mimeType": mime_type,
            "data": data,
            "path": path,
        }));
    }
    let norm = path.replace('\\', "/");
    let uri = if norm.starts_with('/') {
        format!("file://{norm}")
    } else {
        format!("file:///{norm}")
    };
    Ok(json!({
        "kind": "file",
        "name": name,
        "uri": uri,
        "path": path,
    }))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SessionMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub pinned: bool,
}

fn load_session_meta_from(file: &Path) -> HashMap<String, SessionMeta> {
    if let Ok(text) = fs::read_to_string(file) {
        if let Ok(map) = serde_json::from_str::<HashMap<String, SessionMeta>>(&text) {
            return map;
        }
    }
    HashMap::new()
}

fn save_session_meta_to(file: &Path, map: &HashMap<String, SessionMeta>) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    fs::write(file, text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_session_meta() -> HashMap<String, SessionMeta> {
    load_session_meta_from(&session_meta_file())
}

#[tauri::command]
pub fn set_session_meta(
    session_id: String,
    title: Option<String>,
    archived: Option<bool>,
    pinned: Option<bool>,
) -> Result<HashMap<String, SessionMeta>, String> {
    assert_safe_id(&session_id)?;
    let file = session_meta_file();
    let mut map = load_session_meta_from(&file);
    let entry = map.entry(session_id.clone()).or_default();
    if let Some(t) = title {
        let trimmed = t.trim().to_string();
        entry.title = if trimmed.is_empty() { None } else { Some(trimmed) };
    }
    if let Some(a) = archived {
        entry.archived = a;
    }
    if let Some(p) = pinned {
        entry.pinned = p;
    }
    if entry.title.is_none() && !entry.archived && !entry.pinned {
        map.remove(&session_id);
    }
    save_session_meta_to(&file, &map)?;
    Ok(map)
}

#[tauri::command]
pub fn delete_session_file(session_id: String) -> Result<bool, String> {
    assert_safe_id(&session_id)?;
    let suffix = format!("_{session_id}.jsonl");
    let mut removed = false;
    let sessions_root = mora_home().join("sessions");
    if let Ok(slugs) = fs::read_dir(&sessions_root) {
        for slug in slugs.flatten() {
            if !slug.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            if let Ok(files) = fs::read_dir(slug.path()) {
                for f in files.flatten() {
                    if !f.file_type().map(|t| t.is_file()).unwrap_or(false) {
                        continue;
                    }
                    let name = f.file_name().to_string_lossy().into_owned();
                    if name.ends_with(&suffix) {
                        fs::remove_file(f.path()).map_err(|e| e.to_string())?;
                        removed = true;
                    }
                }
            }
        }
    }
    let meta_file = session_meta_file();
    let mut map = load_session_meta_from(&meta_file);
    if map.remove(&session_id).is_some() {
        save_session_meta_to(&meta_file, &map)?;
    }
    Ok(removed)
}

fn is_mora_exe(path: &str) -> bool {
    let lower = path.to_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    let file_name = file_name.rsplit('\\').next().unwrap_or(file_name);
    file_name.starts_with("mora") && file_name.ends_with(".exe")
}

pub fn filter_commit_paths(porcelain: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in porcelain.lines() {
        if line.len() < 4 {
            continue;
        }
        let raw = line[3..].trim();
        if raw.is_empty() {
            continue;
        }
        if let Some((old_p, new_p)) = raw.split_once(" -> ") {
            for part in [old_p, new_p] {
                let p = part.trim().trim_matches('"').to_string();
                if !p.is_empty() && !is_mora_exe(&p) {
                    out.push(p);
                }
            }
            continue;
        }
        let p = raw.trim_matches('"').to_string();
        if p.is_empty() || is_mora_exe(&p) {
            continue;
        }
        out.push(p);
    }
    out
}

#[tauri::command]
pub fn git_commit(cwd: String, message: String, stage_all: bool) -> Result<String, String> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err("Commit message cannot be empty".to_string());
    }
    if !Path::new(&cwd).is_dir() {
        return Err("Directory does not exist".to_string());
    }
    if stage_all {
        let porcelain = run_git(&cwd, &["status", "--porcelain"])?;
        let paths = filter_commit_paths(&porcelain);
        if paths.is_empty() {
            return Err("No eligible changes to commit".to_string());
        }
        let mut add_cmd = Command::new("git");
        add_cmd.arg("add").arg("--").args(&paths).current_dir(&cwd);
        #[cfg(windows)]
        add_cmd.creation_flags(CREATE_NO_WINDOW);
        let add_out = add_cmd.output().map_err(|e| format!("git add failed: {e}"))?;
        if !add_out.status.success() {
            return Err(String::from_utf8_lossy(&add_out.stderr).trim().to_string());
        }
    }
    let mut cmd = Command::new("git");
    cmd.args(["commit", "-m", msg]).current_dir(&cwd);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().map_err(|e| format!("git commit failed: {e}"))?;
    if !out.status.success() {
        let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let out_txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Err(if !err_txt.is_empty() { err_txt } else { out_txt });
    }
    let sha = run_git(&cwd, &["rev-parse", "--short", "HEAD"])
        .unwrap_or_default()
        .trim()
        .to_string();
    Ok(format!("{sha} {msg}"))
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalOutput {
    pub command: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub duration_ms: u64,
}

#[tauri::command]
pub async fn run_terminal_command(cwd: String, command: String) -> Result<TerminalOutput, String> {
    if !Path::new(&cwd).is_dir() {
        return Err("Directory does not exist".to_string());
    }
    if command.trim().is_empty() {
        return Err("Command cannot be empty".to_string());
    }
    let start = std::time::Instant::now();
    let mut cmd = if cfg!(windows) {
        let git_bash = Path::new(r"C:\Program Files\Git\bin\bash.exe");
        if git_bash.exists() {
            let mut c = tokio::process::Command::new(git_bash);
            c.arg("-lc").arg(&command);
            c
        } else {
            let mut c = tokio::process::Command::new("cmd");
            c.arg("/C").arg(&command);
            c
        }
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.arg("-c").arg(&command);
        c
    };
    cmd.current_dir(&cwd);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().await.map_err(|e| format!("Failed to run command: {e}"))?;
    let elapsed = start.elapsed().as_millis() as u64;
    Ok(TerminalOutput {
        command,
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        exit_code: out.status.code().unwrap_or(-1),
        duration_ms: elapsed,
    })
}

#[tauri::command]
pub async fn run_mora_review(cwd: String, target: String) -> Result<Value, String> {
    if !Path::new(&cwd).is_dir() {
        return Err("Directory does not exist".to_string());
    }
    let bin = crate::acp::AcpManager::resolve_binary();
    let mut cmd = tokio::process::Command::new(&bin);
    cmd.current_dir(&cwd).arg("review");
    if target == "main" {
        cmd.args(["--base", "main"]);
    }
    cmd.arg("--json");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().await.map_err(|e| format!("Failed to run mora review: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    if let Ok(parsed) = serde_json::from_str::<Value>(stdout.trim()) {
        return Ok(parsed);
    }
    // Extract trailing JSON object if stdout included preamble lines
    if let Some(pos) = stdout.find('{') {
        if let Ok(parsed) = serde_json::from_str::<Value>(stdout[pos..].trim()) {
            return Ok(parsed);
        }
    }
    if !out.status.success() {
        return Err(if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            format!("mora review exited with {}", out.status.code().unwrap_or(-1))
        });
    }
    Ok(json!({
        "verdict": "correct",
        "summary": stdout.trim(),
        "findings": []
    }))
}

// ---------------- WRITE-ONLY PROVIDER KEYS (auth.json) ----------------

fn auth_file_path() -> PathBuf {
    mora_home().join("auth.json")
}

fn trust_file_path() -> PathBuf {
    mora_home().join("trust.json")
}

fn restrict_private_file(path: &Path) {
    #[cfg(windows)]
    {
        if let Ok(user) = std::env::var("USERNAME") {
            let mut cmd = Command::new("icacls");
            cmd.arg(path)
                .arg("/inheritance:r")
                .arg("/grant:r")
                .arg(format!("{user}:(R,W)"));
            cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd.output();
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
}

pub fn set_provider_key_in(auth_file: &Path, provider_id: &str, api_key: &str) -> Result<(), String> {
    assert_safe_id(provider_id)?;
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("API key cannot be empty".to_string());
    }
    let mut root = if auth_file.exists() {
        let raw = fs::read_to_string(auth_file).map_err(|_| "Could not read auth store".to_string())?;
        let val: Value = serde_json::from_str(&raw).map_err(|_| "auth.json is not valid JSON; fix it first".to_string())?;
        if !val.is_object() {
            return Err("auth.json is not a JSON object; fix it first".to_string());
        }
        val
    } else {
        json!({})
    };

    root.as_object_mut()
        .unwrap()
        .insert(provider_id.to_string(), json!({ "type": "api", "key": trimmed }));

    if let Some(parent) = auth_file.parent() {
        fs::create_dir_all(parent).map_err(|_| "Could not create mora home directory".to_string())?;
    }
    let tmp = auth_file.with_extension(format!("tmp-{}", random_hex6()));
    let encoded = serde_json::to_string_pretty(&root).map_err(|_| "Failed to serialize auth store".to_string())?;
    fs::write(&tmp, encoded).map_err(|_| "Failed to write temp auth file".to_string())?;
    restrict_private_file(&tmp);
    fs::rename(&tmp, auth_file).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        "Failed to replace auth.json".to_string()
    })?;
    restrict_private_file(auth_file);
    Ok(())
}

pub fn remove_provider_key_in(auth_file: &Path, provider_id: &str) -> Result<(), String> {
    assert_safe_id(provider_id)?;
    if !auth_file.exists() {
        return Ok(());
    }
    let raw = fs::read_to_string(auth_file).map_err(|_| "Could not read auth store".to_string())?;
    let mut root: Value = serde_json::from_str(&raw).map_err(|_| "auth.json is not valid JSON; fix it first".to_string())?;
    let Some(map) = root.as_object_mut() else {
        return Err("auth.json is not a JSON object; fix it first".to_string());
    };
    if map.remove(provider_id).is_none() {
        return Ok(());
    }
    let tmp = auth_file.with_extension(format!("tmp-{}", random_hex6()));
    let encoded = serde_json::to_string_pretty(&root).map_err(|_| "Failed to serialize auth store".to_string())?;
    fs::write(&tmp, encoded).map_err(|_| "Failed to write temp auth file".to_string())?;
    restrict_private_file(&tmp);
    fs::rename(&tmp, auth_file).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        "Failed to replace auth.json".to_string()
    })?;
    restrict_private_file(auth_file);
    Ok(())
}

#[tauri::command]
pub fn set_provider_key(provider_id: String, api_key: String) -> Result<(), String> {
    set_provider_key_in(&auth_file_path(), &provider_id, &api_key)
}

#[tauri::command]
pub fn remove_provider_key(provider_id: String) -> Result<(), String> {
    remove_provider_key_in(&auth_file_path(), &provider_id)
}

// ---------------- PROJECT TRUST & MCP / SKILLS ----------------

fn normalize_slash_path(raw: &str) -> String {
    let norm = raw.replace('\\', "/");
    if norm == "/" {
        return norm;
    }
    let bytes = norm.as_bytes();
    if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        return norm;
    }
    let trimmed = norm.trim_end_matches('/');
    if trimmed.len() == 2 && trimmed.as_bytes()[0].is_ascii_alphabetic() && trimmed.as_bytes()[1] == b':' {
        return format!("{trimmed}/");
    }
    if trimmed.is_empty() && norm.starts_with('/') {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn project_root_key(cwd: &str) -> String {
    let start = Path::new(cwd.trim());
    let mut dir = start;
    loop {
        if dir.join(".git").exists() {
            return normalize_slash_path(&dir.to_string_lossy());
        }
        match dir.parent() {
            Some(up) if up != dir && !up.as_os_str().is_empty() => dir = up,
            _ => break,
        }
    }
    normalize_slash_path(cwd.trim())
}

pub fn load_trust_strict(file: &Path) -> Result<HashMap<String, String>, String> {
    if !file.exists() {
        return Ok(HashMap::new());
    }
    let raw = fs::read_to_string(file).map_err(|e| format!("Could not read trust.json: {e}"))?;
    let val: Value = serde_json::from_str(&raw)
        .map_err(|_| "trust.json is not valid JSON; fix it first".to_string())?;
    if !val.is_object() {
        return Err("trust.json is not valid JSON; fix it first".to_string());
    }
    let mut out = HashMap::new();
    if let Some(projects) = val.get("projects").and_then(Value::as_object) {
        for (k, v) in projects {
            if let Some(s) = v.as_str() {
                out.insert(k.clone(), s.to_string());
            }
        }
    }
    Ok(out)
}

pub fn load_trust_from(file: &Path) -> HashMap<String, String> {
    load_trust_strict(file).unwrap_or_default()
}

pub fn save_trust_to(file: &Path, projects: &HashMap<String, String>) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let val = json!({ "projects": projects });
    let encoded = serde_json::to_string_pretty(&val).map_err(|e| e.to_string())?;
    let tmp = file.with_extension(format!("tmp-{}", random_hex6()));
    fs::write(&tmp, encoded).map_err(|e| e.to_string())?;
    fs::rename(&tmp, file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct ResourceItem {
    pub name: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceResources {
    pub project_root: String,
    pub trust_state: String,
    pub mcp_servers: Vec<ResourceItem>,
    pub skills: Vec<ResourceItem>,
}

fn read_mcp_names(file: &Path, source: &str, out: &mut Vec<ResourceItem>) {
    let Ok(raw) = fs::read_to_string(file) else {
        return;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    if let Some(servers) = val.get("mcpServers").and_then(Value::as_object) {
        for name in servers.keys() {
            out.push(ResourceItem {
                name: name.clone(),
                source: source.to_string(),
            });
        }
    }
}

fn read_skill_names(dir: &Path, source: &str, out: &mut Vec<ResourceItem>) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        if entry.path().is_dir() && entry.path().join("SKILL.md").exists() {
            out.push(ResourceItem {
                name: entry.file_name().to_string_lossy().into_owned(),
                source: source.to_string(),
            });
        }
    }
}

#[tauri::command]
pub fn set_project_trust(cwd: String, trusted: bool) -> Result<String, String> {
    let file = trust_file_path();
    let mut map = load_trust_strict(&file)?;
    let key = project_root_key(&cwd);
    let state = if trusted { "trusted" } else { "untrusted" };
    map.insert(key, state.to_string());
    save_trust_to(&file, &map)?;
    Ok(state.to_string())
}

#[tauri::command]
pub fn list_workspace_resources(cwd: String) -> WorkspaceResources {
    let key = project_root_key(&cwd);
    let map = load_trust_from(&trust_file_path());
    let trust_state = map.get(&key).cloned().unwrap_or_else(|| "unknown".to_string());

    let mut mcp_servers = Vec::new();
    read_mcp_names(&mora_home().join("mcp.json"), "global", &mut mcp_servers);
    if !cwd.trim().is_empty() {
        read_mcp_names(&Path::new(&cwd).join(".mcp.json"), "project", &mut mcp_servers);
    }

    let mut skills = Vec::new();
    read_skill_names(&mora_home().join("skills"), "global", &mut skills);
    if !cwd.trim().is_empty() {
        read_skill_names(&Path::new(&cwd).join(".agents").join("skills"), "project", &mut skills);
    }

    WorkspaceResources {
        project_root: key,
        trust_state,
        mcp_servers,
        skills,
    }
}

#[tauri::command]
pub fn open_artifact_external(id: String, version: u32) -> Result<String, String> {
    assert_safe_id(&id)?;
    let dir = artifacts_root().join(&id);
    let meta_text = fs::read_to_string(dir.join("meta.json")).map_err(|e| e.to_string())?;
    let meta: ArtifactMeta = serde_json::from_str(&meta_text).map_err(|e| e.to_string())?;
    let file = dir.join(format!("v{version}.{}", artifact_ext(&meta.kind)));
    if !file.exists() {
        return Err("Artifact version file not found".to_string());
    }
    Ok(file.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_join_blocks_traversal() {
        let tmp = std::env::temp_dir().join(format!("mora-test-{}", random_hex6()));
        fs::create_dir_all(tmp.join("sub")).unwrap();
        let ok_file = tmp.join("sub").join("a.txt");
        fs::write(&ok_file, "hi").unwrap();

        assert!(safe_join(&tmp, "sub/a.txt").is_ok());
        assert!(safe_join(&tmp, "../secret.txt").is_err());
        assert!(safe_join(&tmp, "sub/../../secret.txt").is_err());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn memory_jsonl_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("mora-mem-{}", random_hex6()));
        let file = tmp.join("memory.jsonl");
        let n1 = append_jsonl_note(&file, "project", "First note").unwrap();
        let n2 = append_jsonl_note(&file, "project", "Second note").unwrap();
        let notes = read_jsonl_notes(&file, "project");
        assert_eq!(notes.len(), 2);
        assert_eq!(notes[0].content, "First note");

        delete_jsonl_note(&file, &n1.id).unwrap();
        let remaining = read_jsonl_notes(&file, "project");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, n2.id);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn session_meta_roundtrip_and_safe_id() {
        assert!(assert_safe_id("abc123-def_4").is_ok());
        assert!(assert_safe_id("../evil").is_err());
        assert!(assert_safe_id("a/b").is_err());
        assert!(assert_safe_id("").is_err());

        let tmp = std::env::temp_dir().join(format!("mora-smeta-{}", random_hex6()));
        let file = tmp.join("desktop-session-meta.json");
        let mut map = HashMap::new();
        map.insert(
            "sess1234".to_string(),
            SessionMeta {
                title: Some("Custom title".to_string()),
                archived: true,
                pinned: false,
            },
        );
        save_session_meta_to(&file, &map).unwrap();
        let loaded = load_session_meta_from(&file);
        assert_eq!(loaded.get("sess1234").and_then(|m| m.title.as_deref()), Some("Custom title"));
        assert!(loaded.get("sess1234").map(|m| m.archived).unwrap_or(false));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn filter_commit_paths_excludes_mora_binaries() {
        let porcelain = " M acp/server.colibri\n?? mora-abc123.exe\n?? mora.exe\n?? desktop/src/App.tsx\nR  old.txt -> new.txt\nR  a.txt -> mora-test.exe\n";
        let paths = filter_commit_paths(porcelain);
        assert_eq!(
            paths,
            vec!["acp/server.colibri", "desktop/src/App.tsx", "old.txt", "new.txt", "a.txt"]
        );
    }

    #[test]
    fn auth_json_write_and_remove_preserves_other_entries() {
        let tmp = std::env::temp_dir().join(format!("mora-auth-{}", random_hex6()));
        fs::create_dir_all(&tmp).unwrap();
        let file = tmp.join("auth.json");
        fs::write(&file, r#"{"other":{"type":"api","key":"keep-me"}}"#).unwrap();

        set_provider_key_in(&file, "test-prov", "sk-demo-123").unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(v["other"]["key"], "keep-me");
        assert_eq!(v["test-prov"]["key"], "sk-demo-123");

        remove_provider_key_in(&file, "test-prov").unwrap();
        let v2: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(v2["other"]["key"], "keep-me");
        assert!(v2.get("test-prov").is_none());
        assert!(set_provider_key_in(&file, "../bad", "k").is_err());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn trust_json_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("mora-trust-{}", random_hex6()));
        let file = tmp.join("trust.json");
        let mut map = HashMap::new();
        map.insert("E:/desarrollo/mora".to_string(), "trusted".to_string());
        save_trust_to(&file, &map).unwrap();
        let loaded = load_trust_from(&file);
        assert_eq!(loaded.get("E:/desarrollo/mora").map(String::as_str), Some("trusted"));

        // Invalid JSON is rejected by strict loader
        fs::write(&file, "{ not valid json").unwrap();
        assert!(load_trust_strict(&file).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn project_root_key_finds_git_root() {
        let tmp = std::env::temp_dir().join(format!("mora-root-{}", random_hex6()));
        let repo = tmp.join("repo");
        let sub = repo.join("a").join("b");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(&sub).unwrap();
        let expected = normalize_slash_path(&repo.to_string_lossy());
        assert_eq!(project_root_key(&sub.to_string_lossy()), expected);
        assert_eq!(project_root_key(&repo.to_string_lossy()), expected);
        let _ = fs::remove_dir_all(&tmp);
    }
}
