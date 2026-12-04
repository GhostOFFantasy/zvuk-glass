//! На Android встроенный Windows-вход недоступен: используется проверенный ручной токен.
use serde_json::{json, Value};
use tauri::{AppHandle, State};

use crate::{err, ApiError, App};

#[derive(Default)]
pub struct EmbeddedAuth;

pub fn bind_window(_: &AppHandle, _: &tauri::WebviewWindow) {}
pub fn resize(_: &AppHandle) {}
pub fn logout(_: &AppHandle, _: &App) {}

#[tauri::command]
pub async fn auth_embedded_start() -> Result<Value, ApiError> {
    Err(err(
        "AUTH_UNSUPPORTED",
        "На этой платформе используйте вход токеном",
    ))
}

#[tauri::command]
pub fn auth_embedded_stop() {}

#[tauri::command]
pub fn auth_embedded_reload() -> Result<Value, ApiError> {
    Err(err(
        "AUTH_UNSUPPORTED",
        "Встроенный вход недоступен на этой платформе",
    ))
}

// Сохраняем совместимость сигнатур generate_handler на всех платформах.
#[allow(dead_code)]
fn _state_type(_: State<'_, std::sync::Arc<App>>) {
    let _ = json!({});
}
