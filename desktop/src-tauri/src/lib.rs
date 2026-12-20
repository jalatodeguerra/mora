mod acp;
mod workspace;

use acp::AcpManager;
use tauri::{Manager, RunEvent};

pub fn run() {
    let acp_manager = AcpManager::new();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(acp_manager.clone())
        .invoke_handler(tauri::generate_handler![
            acp::acp_status,
            acp::acp_restart,
            acp::acp_list_sessions,
            acp::acp_new_session,
            acp::acp_load_session,
            acp::acp_prompt,
            acp::acp_cancel,
            acp::acp_set_mode,
            acp::acp_set_config_option,
            acp::acp_models,
            acp::acp_close_session,
            acp::acp_reply,
            workspace::list_projects,
            workspace::add_project,
            workspace::remove_project,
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
