mod acp;
mod workspace;

use acp::AcpManager;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager, RunEvent, State};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LaunchTarget {
    pub cwd: Option<String>,
    pub session_id: Option<String>,
}

struct InitialLaunch(Mutex<Option<LaunchTarget>>);

fn resolve_target_path(raw: &str, base_cwd: Option<&Path>) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let p = Path::new(trimmed);
    let resolved: PathBuf = if p.is_absolute() {
        p.to_path_buf()
    } else if let Some(base) = base_cwd {
        base.join(p)
    } else {
        p.to_path_buf()
    };
    let s = resolved.to_string_lossy().into_owned();
    if cfg!(windows) {
        s.replace('/', "\\")
    } else {
        s
    }
}

/// Parses `--cwd <path>`, `--session <id>`, and a single positional path argument from argv.
/// Ignores `argv[0]` and unknown flags.
pub fn parse_launch_args(args: &[String], base_cwd: Option<&Path>) -> Option<LaunchTarget> {
    let mut cwd: Option<String> = None;
    let mut session_id: Option<String> = None;
    let mut positional: Option<String> = None;

    let mut i = 1usize;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--cwd" {
            if let Some(val) = args.get(i + 1) {
                let r = resolve_target_path(val, base_cwd);
                if !r.is_empty() {
                    cwd = Some(r);
                }
                i += 2;
                continue;
            }
        } else if let Some(val) = a.strip_prefix("--cwd=") {
            let r = resolve_target_path(val, base_cwd);
            if !r.is_empty() {
                cwd = Some(r);
            }
        } else if a == "--session" {
            if let Some(val) = args.get(i + 1) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    session_id = Some(trimmed.to_string());
                }
                i += 2;
                continue;
            }
        } else if let Some(val) = a.strip_prefix("--session=") {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                session_id = Some(trimmed.to_string());
            }
        } else if !a.starts_with('-') && positional.is_none() {
            let r = resolve_target_path(a, base_cwd);
            if !r.is_empty() {
                positional = Some(r);
            }
        }
        i += 1;
    }

    if cwd.is_none() {
        cwd = positional;
    }
    if cwd.is_none() && session_id.is_none() {
        None
    } else {
        Some(LaunchTarget { cwd, session_id })
    }
}

#[tauri::command]
fn take_launch_target(state: State<'_, InitialLaunch>) -> Option<LaunchTarget> {
    state.0.lock().ok().and_then(|mut g| g.take())
}

pub fn run() {
    let acp_manager = AcpManager::new();
    let raw_args: Vec<String> = std::env::args().collect();
    let base_cwd = std::env::current_dir().ok();
    let initial = InitialLaunch(Mutex::new(parse_launch_args(&raw_args, base_cwd.as_deref())));

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            let base = if cwd.trim().is_empty() {
                None
            } else {
                Some(Path::new(&cwd))
            };
            if let Some(target) = parse_launch_args(&argv, base) {
                let _ = app.emit("mora:open-target", target);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(acp_manager.clone())
        .manage(initial)
        .invoke_handler(tauri::generate_handler![
            take_launch_target,
            acp::acp_status,
            acp::acp_restart,
            acp::acp_reload_config,
            acp::acp_list_sessions,
            acp::acp_new_session,
            acp::acp_load_session,
            acp::acp_prompt,
            acp::acp_cancel,
            acp::acp_compact,
            acp::acp_fork_session,
            acp::acp_set_mode,
            acp::acp_set_config_option,
            acp::acp_models,
            acp::acp_close_session,
            acp::acp_reply,
            workspace::list_projects,
            workspace::add_project,
            workspace::remove_project,
            workspace::open_in_tui,
            workspace::get_session_meta,
            workspace::set_session_meta,
            workspace::delete_session_file,
            workspace::git_changes,
            workspace::git_commit,
            workspace::run_terminal_command,
            workspace::run_mora_review,
            workspace::list_project_files,
            workspace::read_project_file,
            workspace::read_attachment_file,
            workspace::read_mora_config,
            workspace::update_mora_setting,
            workspace::set_provider_key,
            workspace::remove_provider_key,
            workspace::set_project_trust,
            workspace::list_workspace_resources,
            workspace::list_memories,
            workspace::add_memory,
            workspace::delete_memory,
            workspace::list_artifacts,
            workspace::read_artifact_version,
            workspace::save_artifact,
            workspace::open_artifact_external,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let manager = app.state::<AcpManager>().inner().clone();
            tauri::async_runtime::spawn(async move {
                let _ = manager.start(&handle).await;
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building mora desktop application");

    let shutdown_mgr = acp_manager.clone();
    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            tauri::async_runtime::block_on(shutdown_mgr.shutdown());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_launch_args_handles_flags_and_positional() {
        let base = Path::new(r"E:\work");
        assert_eq!(parse_launch_args(&["mora-desktop.exe".into()], Some(base)), None);
        assert_eq!(
            parse_launch_args(
                &["mora-desktop.exe".into(), "--unknown".into(), "--cwd".into(), "proj".into(), "--session".into(), "abc123".into()],
                Some(base),
            ),
            Some(LaunchTarget {
                cwd: Some(resolve_target_path("proj", Some(base))),
                session_id: Some("abc123".into()),
            })
        );
        assert_eq!(
            parse_launch_args(&["mora-desktop.exe".into(), r"E:\desarrollo\mora".into()], Some(base)),
            Some(LaunchTarget {
                cwd: Some(r"E:\desarrollo\mora".into()),
                session_id: None,
            })
        );
        assert_eq!(
            parse_launch_args(&["mora-desktop.exe".into(), "--session=xyz".into()], Some(base)),
            Some(LaunchTarget {
                cwd: None,
                session_id: Some("xyz".into()),
            })
        );
    }
}
