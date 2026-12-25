use std::path::Path;
use tauri::State;
use crate::{AppError, AppState};
use crate::models::bridge::BridgeRun;
use crate::models::project::Project;
use crate::core::{project_manager, bridge_engine, vault_manager};

fn find_project(project_id: &str, data_dir: &Path) -> Result<Project, AppError> {
    project_manager::get_project(project_id, data_dir)
        .ok_or_else(|| AppError::ProjectNotFound(project_id.to_string()))
}

/// 取得可寫入流程檔的專案；寫入型 command（開始、推進、中止）一律先過此閘，get 為只讀，不擋。
fn writable_project(project_id: &str, data_dir: &Path) -> Result<Project, AppError> {
    let project = find_project(project_id, data_dir)?;
    // 防守深度（2026-07-03 事故）：存量「path 在 vault 內」的專案，bridge 會在 vault 內建 .amagi/state
    vault_manager::ensure_project_path_outside_vault(&project.path, data_dir)?;
    if !project_manager::is_initialized(&project.path) {
        return Err(AppError::InvalidPath(format!("專案「{}」尚未初始化，請先到「專案管理」初始化再執行流程", project.name)));
    }
    Ok(project)
}

/// 開始一個新的 File Bridge 流程
#[tauri::command]
pub async fn start_bridge_run(
    project_id: String,
    workflow_id: String,
    task: String,
    state: State<'_, AppState>,
) -> Result<BridgeRun, AppError> {
    start(&project_id, &workflow_id, &task, &state.data_dir)
}

pub(crate) fn start(project_id: &str, workflow_id: &str, task: &str, data_dir: &Path) -> Result<BridgeRun, AppError> {
    let project = writable_project(project_id, data_dir)?;
    bridge_engine::start_run(project_id, &project.path, workflow_id, task)
}

/// 讀取 result.md 並推進到下一步
#[tauri::command]
pub async fn advance_bridge_run(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<BridgeRun, AppError> {
    advance(&project_id, &state.data_dir)
}

pub(crate) fn advance(project_id: &str, data_dir: &Path) -> Result<BridgeRun, AppError> {
    bridge_engine::advance_run(&writable_project(project_id, data_dir)?.path)
}

/// 取得目前進行中的流程（無則回傳 null）
#[tauri::command]
pub async fn get_bridge_run(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<Option<BridgeRun>, AppError> {
    get(&project_id, &state.data_dir)
}

pub(crate) fn get(project_id: &str, data_dir: &Path) -> Result<Option<BridgeRun>, AppError> {
    bridge_engine::get_run(&find_project(project_id, data_dir)?.path)
}

/// 中止目前流程
#[tauri::command]
pub async fn cancel_bridge_run(
    project_id: String,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    cancel(&project_id, &state.data_dir)
}

pub(crate) fn cancel(project_id: &str, data_dir: &Path) -> Result<(), AppError> {
    bridge_engine::cancel_run(&writable_project(project_id, data_dir)?.path)
}
