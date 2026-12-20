use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, PartialEq, Eq)]
pub enum IncomingKind {
    Request,
    Notification,
    Response,
    Invalid,
}

pub fn classify_incoming(v: &Value) -> IncomingKind {
    let Some(obj) = v.as_object() else {
        return IncomingKind::Invalid;
    };
    let has_method = obj.get("method").and_then(Value::as_str).is_some();
    let has_id = obj.get("id").is_some();
    let has_result = obj.get("result").is_some();
    let has_error = obj.get("error").is_some();

    if has_method && has_id {
        IncomingKind::Request
    } else if has_method {
        IncomingKind::Notification
    } else if has_id && (has_result || has_error) {
        IncomingKind::Response
    } else {
        IncomingKind::Invalid
    }
}

pub fn id_key(id: &Value) -> String {
    if let Some(i) = id.as_i64() {
        format!("n:{i}")
    } else if let Some(u) = id.as_u64() {
        format!("n:{u}")
    } else if let Some(s) = id.as_str() {
        format!("s:{s}")
    } else {
        "null".to_string()
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AcpStatus {
    pub connected: bool,
    pub binary: String,
    pub version: Option<String>,
    pub error: Option<String>,
}

struct AcpProcess {
    gen: u64,
    child: Child,
    tx: mpsc::UnboundedSender<String>,
    binary: String,
    version: Option<String>,
}

#[derive(Clone)]
pub struct AcpManager {
    inner: Arc<AsyncMutex<Option<AcpProcess>>>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>>,
    next_id: Arc<AtomicU64>,
    next_gen: Arc<AtomicU64>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl Default for AcpManager {
    fn default() -> Self {
        Self::new()
    }
}

impl AcpManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(AsyncMutex::new(None)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: Arc::new(AtomicU64::new(1)),
            next_gen: Arc::new(AtomicU64::new(1)),
            last_error: Arc::new(Mutex::new(None)),
        }
    }

    pub fn resolve_binary_with(
        env_bin: Option<PathBuf>,
        exe_path: Option<PathBuf>,
        cwd: Option<PathBuf>,
        home: Option<PathBuf>,
    ) -> PathBuf {
        let exe_name = if cfg!(windows) { "mora.exe" } else { "mora" };
        if let Some(p) = env_bin {
            if p.exists() {
                return p;
            }
        }
        // Sibling of the running mora-desktop executable
        if let Some(exe) = exe_path {
            if let Some(dir) = exe.parent() {
                let sibling = dir.join(exe_name);
                if sibling.exists() {
                    return sibling;
                }
            }
        }
        // Repo root binary (when running from desktop/)
        if let Some(cwd) = cwd {
            for candidate in [cwd.join("..").join(exe_name), cwd.join(exe_name)] {
                if candidate.exists() {
                    return candidate;
                }
            }
        }
        // Standard user install (%USERPROFILE%\bin\mora.exe)
        if let Some(home) = home {
            let installed = home.join("bin").join(exe_name);
            if installed.exists() {
                return installed;
            }
        }
        PathBuf::from("mora")
    }

    pub fn resolve_binary() -> PathBuf {
        Self::resolve_binary_with(
            std::env::var("MORA_BIN").ok().map(PathBuf::from),
            std::env::current_exe().ok(),
            std::env::current_dir().ok(),
            dirs::home_dir(),
        )
    }

    pub async fn status(&self) -> AcpStatus {
        let guard = self.inner.lock().await;
        let err = self.last_error.lock().unwrap().clone();
        match guard.as_ref() {
            Some(proc) => AcpStatus {
                connected: true,
                binary: proc.binary.clone(),
                version: proc.version.clone(),
                error: err,
            },
            None => AcpStatus {
                connected: false,
                binary: Self::resolve_binary().to_string_lossy().into_owned(),
                version: None,
                error: err,
            },
        }
    }

    pub async fn shutdown(&self) {
        let mut proc_opt = self.inner.lock().await.take();
        if let Some(ref mut proc) = proc_opt {
            let _ = proc.child.kill().await;
        }
        let mut pend = self.pending.lock().unwrap();
        for (_, tx) in pend.drain() {
            let _ = tx.send(Err("ACP process closed".to_string()));
        }
    }

    pub async fn ensure_started(&self, app: &AppHandle) -> Result<(), String> {
        {
            let mut guard = self.inner.lock().await;
            if let Some(proc) = guard.as_mut() {
                match proc.child.try_wait() {
                    Ok(None) => return Ok(()),
                    _ => {
                        *guard = None;
                    }
                }
            }
        }
        self.start(app).await
    }

    pub async fn start(&self, app: &AppHandle) -> Result<(), String> {
        self.shutdown().await;
        *self.last_error.lock().unwrap() = None;

        let my_gen = self.next_gen.fetch_add(1, Ordering::Relaxed);
        let bin_path = Self::resolve_binary();
        let bin_str = bin_path.to_string_lossy().into_owned();

        let mut cmd = Command::new(&bin_path);
        cmd.arg("acp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| {
            let msg = format!("Failed to start `{bin_str} acp`: {e}");
            *self.last_error.lock().unwrap() = Some(msg.clone());
            msg
        })?;

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open mora acp stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to open mora acp stdout".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Failed to open mora acp stderr".to_string())?;

        let (tx, mut rx) = mpsc::unbounded_channel::<String>();

        // Dedicated stdin writer task
        tokio::spawn(async move {
            while let Some(line) = rx.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
                if stdin.write_all(b"\n").await.is_err() {
                    break;
                }
                if stdin.flush().await.is_err() {
                    break;
                }
            }
        });

        // Dedicated stdout reader task
        let pending = self.pending.clone();
        let app_stdout = app.clone();
        let inner_ref = self.inner.clone();
        let err_ref = self.last_error.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    let _ = app_stdout.emit("acp:stderr", format!("invalid JSON from mora: {trimmed}"));
                    continue;
                };
                match classify_incoming(&val) {
                    IncomingKind::Response => {
                        if let Some(id) = val.get("id") {
                            let key = id_key(id);
                            let sender = pending.lock().unwrap().remove(&key);
                            if let Some(tx_resp) = sender {
                                if let Some(err) = val.get("error") {
                                    let msg = err
                                        .get("message")
                                        .and_then(Value::as_str)
                                        .unwrap_or("ACP error")
                                        .to_string();
                                    let _ = tx_resp.send(Err(msg));
                                } else {
                                    let res = val.get("result").cloned().unwrap_or(Value::Null);
                                    let _ = tx_resp.send(Ok(res));
                                }
                            }
                        }
                    }
                    IncomingKind::Notification => {
                        let method = val.get("method").and_then(Value::as_str).unwrap_or("");
                        let params = val.get("params").cloned().unwrap_or(json!({}));
                        if method == "session/update" {
                            let _ = app_stdout.emit("acp:update", params);
                        } else {
                            let _ = app_stdout.emit(
                                "acp:notification",
                                json!({ "method": method, "params": params }),
                            );
                        }
                    }
                    IncomingKind::Request => {
                        let _ = app_stdout.emit(
                            "acp:request",
                            json!({
                                "id": val.get("id").cloned().unwrap_or(Value::Null),
                                "method": val.get("method").and_then(Value::as_str).unwrap_or(""),
                                "params": val.get("params").cloned().unwrap_or(json!({})),
                            }),
                        );
                    }
                    IncomingKind::Invalid => {}
                }
            }
            // Process exited — only tear down if this reader still owns the active process
            let mut guard = inner_ref.lock().await;
            if guard.as_ref().map(|p| p.gen) == Some(my_gen) {
                {
                    let mut pend = pending.lock().unwrap();
                    for (_, tx_resp) in pend.drain() {
                        let _ = tx_resp.send(Err("mora acp disconnected".to_string()));
                    }
                }
                *guard = None;
                let _ = err_ref.lock().unwrap().get_or_insert_with(|| "mora acp exited".to_string());
                let _ = app_stdout.emit("acp:disconnected", json!({}));
            }
        });

        // Dedicated stderr reader task
        let app_stderr = app.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    let _ = app_stderr.emit("acp:stderr", line);
                }
            }
        });

        {
            let mut guard = self.inner.lock().await;
            *guard = Some(AcpProcess {
                gen: my_gen,
                child,
                tx,
                binary: bin_str.clone(),
                version: None,
            });
        }

        // Send ACP initialize handshake
        let init_res = self
            .call(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "_meta": {
                            "mora.askUser": true,
                            "mora.subagents": true,
                            "mora.artifacts": true
                        }
                    },
                    "clientInfo": {
                        "name": "mora-desktop",
                        "title": "mora",
                        "version": "0.1.0"
                    }
                }),
            )
            .await;

        match init_res {
            Ok(res) => {
                let ver = res
                    .get("agentInfo")
                    .and_then(|a| a.get("version"))
                    .and_then(Value::as_str)
                    .map(String::from);
                if let Some(proc) = self.inner.lock().await.as_mut() {
                    proc.version = ver;
                }
                let _ = app.emit("acp:connected", self.status().await);
                Ok(())
            }
            Err(e) => {
                *self.last_error.lock().unwrap() = Some(e.clone());
                self.shutdown().await;
                Err(e)
            }
        }
    }

    pub fn send_raw(&self, tx: &mpsc::UnboundedSender<String>, value: &Value) -> Result<(), String> {
        let line = serde_json::to_string(value).map_err(|e| e.to_string())?;
        tx.send(line).map_err(|e| format!("Failed to send to mora acp: {e}"))
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        let tx = {
            let guard = self.inner.lock().await;
            guard
                .as_ref()
                .ok_or_else(|| "mora acp is not connected".to_string())?
                .tx
                .clone()
        };
        self.send_raw(
            &tx,
            &json!({
                "jsonrpc": "2.0",
                "method": method,
                "params": params
            }),
        )
    }

    pub async fn reply(&self, id: Value, result: Value) -> Result<(), String> {
        let tx = {
            let guard = self.inner.lock().await;
            guard
                .as_ref()
                .ok_or_else(|| "mora acp is not connected".to_string())?
                .tx
                .clone()
        };
        self.send_raw(
            &tx,
            &json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": result
            }),
        )
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let tx = {
            let guard = self.inner.lock().await;
            guard
                .as_ref()
                .ok_or_else(|| "mora acp is not connected".to_string())?
                .tx
                .clone()
        };
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let key = format!("n:{id}");
        let (resp_tx, resp_rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(key.clone(), resp_tx);

        if let Err(e) = self.send_raw(
            &tx,
            &json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params
            }),
        ) {
            self.pending.lock().unwrap().remove(&key);
            return Err(e);
        }

        resp_rx
            .await
            .map_err(|_| "ACP response channel closed".to_string())?
    }
}

#[tauri::command]
pub async fn acp_status(state: State<'_, AcpManager>) -> Result<AcpStatus, String> {
    Ok(state.status().await)
}

#[tauri::command]
pub async fn acp_restart(app: AppHandle, state: State<'_, AcpManager>) -> Result<AcpStatus, String> {
    state.start(&app).await?;
    Ok(state.status().await)
}

#[tauri::command]
pub async fn acp_reload_config(
    app: AppHandle,
    state: State<'_, AcpManager>,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    state.call("_mora/reload_config", json!({})).await
}

#[tauri::command]
pub async fn acp_compact(
    app: AppHandle,
    state: State<'_, AcpManager>,
    session_id: String,
    focus: Option<String>,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    let mut params = json!({ "sessionId": session_id });
    if let Some(f) = focus {
        let trimmed = f.trim();
        if !trimmed.is_empty() {
            params["focus"] = json!(trimmed);
        }
    }
    state.call("_mora/compact", params).await
}

#[tauri::command]
pub async fn acp_fork_session(
    app: AppHandle,
    state: State<'_, AcpManager>,
    session_id: String,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    state
        .call("_mora/fork", json!({ "sessionId": session_id }))
        .await
}

#[tauri::command]
pub async fn acp_list_sessions(
    app: AppHandle,
    state: State<'_, AcpManager>,
    cwd: Option<String>,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    let params = match cwd {
        Some(c) if !c.is_empty() => json!({ "cwd": c }),
        _ => json!({}),
    };
    state.call("session/list", params).await
}

#[tauri::command]
pub async fn acp_new_session(
    app: AppHandle,
    state: State<'_, AcpManager>,
    cwd: String,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    state.call("session/new", json!({ "cwd": cwd })).await
}

#[tauri::command]
pub async fn acp_load_session(
    app: AppHandle,
    state: State<'_, AcpManager>,
    session_id: String,
    cwd: String,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    state
        .call("session/load", json!({ "sessionId": session_id, "cwd": cwd }))
        .await
}

#[tauri::command]
pub async fn acp_models(
    app: AppHandle,
    state: State<'_, AcpManager>,
    provider: Option<String>,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    let params = match provider {
        Some(p) if !p.is_empty() => json!({ "provider": p }),
        _ => json!({}),
    };
    state.call("_mora/models", params).await
}

#[tauri::command]
pub async fn acp_prompt(
    app: AppHandle,
    state: State<'_, AcpManager>,
    session_id: String,
    blocks: Vec<Value>,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    state
        .call(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": blocks
            }),
        )
        .await
}

#[tauri::command]
pub async fn acp_cancel(state: State<'_, AcpManager>, session_id: String) -> Result<(), String> {
    state
        .notify("session/cancel", json!({ "sessionId": session_id }))
        .await
}

#[tauri::command]
pub async fn acp_set_mode(
    app: AppHandle,
    state: State<'_, AcpManager>,
    session_id: String,
    mode_id: String,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    state
        .call(
            "session/set_mode",
            json!({ "sessionId": session_id, "modeId": mode_id }),
        )
        .await
}

#[tauri::command]
pub async fn acp_set_config_option(
    app: AppHandle,
    state: State<'_, AcpManager>,
    session_id: String,
    config_id: String,
    value: String,
) -> Result<Value, String> {
    state.ensure_started(&app).await?;
    state
        .call(
            "session/set_config_option",
            json!({ "sessionId": session_id, "configId": config_id, "value": value }),
        )
        .await
}

#[tauri::command]
pub async fn acp_close_session(
    state: State<'_, AcpManager>,
    session_id: String,
) -> Result<(), String> {
    let _ = state
        .call("session/close", json!({ "sessionId": session_id }))
        .await;
    Ok(())
}

#[tauri::command]
pub async fn acp_reply(
    state: State<'_, AcpManager>,
    id: Value,
    result: Value,
) -> Result<(), String> {
    state.reply(id, result).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_jsonrpc_messages() {
        assert_eq!(
            classify_incoming(&json!({"jsonrpc":"2.0","id":1,"method":"session/request_permission","params":{}})),
            IncomingKind::Request
        );
        assert_eq!(
            classify_incoming(&json!({"jsonrpc":"2.0","method":"session/update","params":{}})),
            IncomingKind::Notification
        );
        assert_eq!(
            classify_incoming(&json!({"jsonrpc":"2.0","id":1,"result":{}})),
            IncomingKind::Response
        );
        assert_eq!(
            classify_incoming(&json!({"jsonrpc":"2.0","id":"abc","error":{"code":-32600,"message":"bad"}})),
            IncomingKind::Response
        );
        assert_eq!(classify_incoming(&json!({"foo":"bar"})), IncomingKind::Invalid);
        assert_eq!(classify_incoming(&json!("hello")), IncomingKind::Invalid);
    }

    #[test]
    fn generates_distinct_id_keys() {
        assert_eq!(id_key(&json!(42)), "n:42");
        assert_eq!(id_key(&json!("42")), "s:42");
        assert_eq!(id_key(&Value::Null), "null");
    }

    #[test]
    fn resolve_binary_prefers_env_then_sibling_then_cwd_then_home() {
        let exe_name = if cfg!(windows) { "mora.exe" } else { "mora" };
        let tmp = std::env::temp_dir().join(format!("mora-resolve-{}", std::process::id()));
        let env_dir = tmp.join("env");
        let sib_dir = tmp.join("sib");
        let cwd_dir = tmp.join("cwd");
        let home_dir = tmp.join("home");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&env_dir).unwrap();
        std::fs::create_dir_all(&sib_dir).unwrap();
        std::fs::create_dir_all(&cwd_dir).unwrap();
        std::fs::create_dir_all(home_dir.join("bin")).unwrap();

        let env_bin = env_dir.join(exe_name);
        let sib_bin = sib_dir.join(exe_name);
        let cwd_bin = cwd_dir.join(exe_name);
        let home_bin = home_dir.join("bin").join(exe_name);
        std::fs::write(&home_bin, b"").unwrap();
        assert_eq!(
            AcpManager::resolve_binary_with(
                None,
                Some(sib_dir.join("mora-desktop.exe")),
                Some(cwd_dir.clone()),
                Some(home_dir.clone()),
            ),
            home_bin
        );

        std::fs::write(&cwd_bin, b"").unwrap();
        assert_eq!(
            AcpManager::resolve_binary_with(
                None,
                Some(sib_dir.join("mora-desktop.exe")),
                Some(cwd_dir.clone()),
                Some(home_dir.clone()),
            ),
            cwd_bin
        );

        std::fs::write(&sib_bin, b"").unwrap();
        assert_eq!(
            AcpManager::resolve_binary_with(
                None,
                Some(sib_dir.join("mora-desktop.exe")),
                Some(cwd_dir.clone()),
                Some(home_dir.clone()),
            ),
            sib_bin
        );

        std::fs::write(&env_bin, b"").unwrap();
        assert_eq!(
            AcpManager::resolve_binary_with(
                Some(env_bin.clone()),
                Some(sib_dir.join("mora-desktop.exe")),
                Some(cwd_dir),
                Some(home_dir),
            ),
            env_bin
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
