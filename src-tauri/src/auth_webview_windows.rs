//! Встроенный официальный вход Zvuk в отдельном WebView2 без IPC-разрешений приложения.
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::webview::{PageLoadEvent, PermissionResponse, WebviewBuilder};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    Rect, State, WebviewUrl, WindowEvent,
};

use crate::{auth_json, authenticate_token, data_dir, err, ApiError, App};

const LABEL: &str = "zvuk-auth";
const EVENT: &str = "auth:embedded";
const HOME: &str = "https://id.zvuk.com/?redirect_url=https%3A%2F%2Fzvuk.com%2F";
const HEADER: f64 = 76.0;

/// Домены, на которых разрешён вход. Окно входа грузит чужой сайт, а команды приложения
/// доступны любому вебвью, поэтому уводить его на посторонний хост нельзя.
/// sber.ru добавлен, потому что официальный вход Zvuk уводит на Sber ID (id.sber.ru).
const ALLOWED_HOSTS: [&str; 4] = ["zvuk.com", "zvooq.com", "sbercloud.ru", "sber.ru"];

/// Разрешена ли навигация окна входа: только HTTPS на доменах Zvuk и about:blank.
pub(crate) fn allowed_url(url: &url::Url) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    ALLOWED_HOSTS
        .iter()
        .any(|base| host == *base || host.ends_with(&format!(".{base}")))
}

/// Сообщаем интерфейсу о заблокированном переходе, чтобы пользователь не видел молчащую кнопку.
fn blocked(handle: &AppHandle, url: &url::Url) {
    emit(
        handle,
        "blocked",
        url.host_str().map(String::from),
        Some("Страница входа попыталась перейти на чужой домен — переход заблокирован.".into()),
    );
}

pub struct EmbeddedAuth {
    generation: AtomicU64,
    probing: AtomicU64,
}

impl Default for EmbeddedAuth {
    fn default() -> Self {
        Self {
            generation: AtomicU64::new(0),
            probing: AtomicU64::new(0),
        }
    }
}

fn emit(handle: &AppHandle, state: &str, host: Option<String>, message: Option<String>) {
    let mut payload = json!({ "state": state });
    if let Some(host) = host {
        payload["host"] = json!(host);
    }
    if let Some(message) = message {
        payload["message"] = json!(message);
    }
    let _ = handle.emit(EVENT, payload);
}

pub fn bind_window(handle: &AppHandle, window: &tauri::WebviewWindow) {
    let h = handle.clone();
    let _ = window.scale_factor();
    if let Some(raw) = handle.get_window("main") {
        raw.on_window_event(move |event| {
            if matches!(event, WindowEvent::Resized(_)) {
                resize(&h);
            }
        });
    }
}

pub fn resize(handle: &AppHandle) {
    let (Some(window), Some(webview)) = (handle.get_window("main"), handle.get_webview(LABEL))
    else {
        return;
    };
    let Ok(size) = window.inner_size() else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let top = (HEADER * scale).round() as u32;
    let height = size.height.saturating_sub(top);
    let _ = webview.set_bounds(Rect {
        position: PhysicalPosition::new(0, top as i32).into(),
        size: PhysicalSize::new(size.width, height).into(),
    });
}

fn token_from_profile(text: &str) -> Option<(String, bool)> {
    if text.len() > 1_048_576 {
        return None;
    }
    let root: Value = serde_json::from_str(text).ok()?;
    let result = root
        .get("result")
        .filter(|v| v.is_object())
        .unwrap_or(&root);
    let profile = result
        .get("profile")
        .filter(|v| v.is_object())
        .unwrap_or(result);
    let anonymous = result
        .get("is_anonymous")
        .or_else(|| profile.get("is_anonymous"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let token = result
        .get("token")
        .or_else(|| profile.get("token"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| {
            t.len() >= 16
                && t.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        })?;
    Some((token.to_string(), anonymous))
}

// Синхронная часть возвращает текущий результат; сетевой запрос продолжается после eval.
// Поэтому ExecuteScript не сериализует Promise и не теряет тело ответа.
const PROBE_JS: &str = r#"(() => {
  if (location.protocol !== 'https:' || location.hostname !== 'zvuk.com') return { state: 'idle' };
  const key = '__zgNovaAuthProbe';
  if (!window[key]) {
    window[key] = { state: 'loading' };
    fetch('/api/tiny/profile', { credentials: 'include', cache: 'no-store' })
      .then(async r => ({ status: r.status, text: await r.text() }))
      .then(x => { window[key] = { state: 'done', status: x.status, text: x.text }; })
      .catch(() => { window[key] = { state: 'error' }; });
  }
  const p = window[key];
  if (p.state === 'done') {
    window[key] = null;
    return { state: 'done', status: p.status, text: p.text };
  }
  if (p.state === 'error') {
    window[key] = null;
    return { state: 'error' };
  }
  return { state: 'loading' };
})()"#;

fn probe_result(app: std::sync::Arc<App>, handle: AppHandle, generation: u64, raw: String) {
    if app.embedded_auth.generation.load(Ordering::SeqCst) != generation {
        return;
    }
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    match value.get("state").and_then(Value::as_str) {
        Some("done") if value.get("status").and_then(Value::as_u64) == Some(200) => {
            let Some((token, anonymous)) = value
                .get("text")
                .and_then(Value::as_str)
                .and_then(token_from_profile)
            else {
                return;
            };
            if anonymous {
                return;
            }
            emit(&handle, "checking", Some("zvuk.com".into()), None);
            tauri::async_runtime::spawn(async move {
                if app.embedded_auth.generation.load(Ordering::SeqCst) != generation {
                    return;
                }
                match authenticate_token(&app, token).await {
                    Ok(session) => {
                        if app.embedded_auth.generation.load(Ordering::SeqCst) != generation {
                            return;
                        }
                        app.embedded_auth.generation.fetch_add(1, Ordering::SeqCst);
                        if let Some(webview) = handle.get_webview(LABEL) {
                            let _ = webview.close();
                        }
                        let _ =
                            handle.emit(EVENT, json!({ "state": "success", "session": session }));
                    }
                    Err(error) if error.code == "ANON" => {}
                    Err(error) => emit(
                        &handle,
                        "ready",
                        Some("zvuk.com".into()),
                        Some(format!(
                            "Вход выполнен на сайте, но проверка пока не удалась: {}",
                            error.message
                        )),
                    ),
                }
            });
        }
        Some("done") if matches!(value.get("status").and_then(Value::as_u64), Some(418 | 429)) => {
            emit(
                &handle,
                "ready",
                Some("zvuk.com".into()),
                Some("Завершите проверку браузера на открытой странице.".into()),
            );
        }
        Some("error") => emit(
            &handle,
            "ready",
            Some("zvuk.com".into()),
            Some("Сеть временно недоступна. Можно продолжить вход на странице.".into()),
        ),
        _ => {}
    }
}

fn ensure_probe(app: std::sync::Arc<App>, handle: AppHandle, generation: u64) {
    if app.embedded_auth.probing.swap(generation, Ordering::SeqCst) == generation {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            if app.embedded_auth.generation.load(Ordering::SeqCst) != generation {
                break;
            }
            let Some(webview) = handle.get_webview(LABEL) else {
                break;
            };
            let app2 = app.clone();
            let h2 = handle.clone();
            if webview
                .eval_with_callback(PROBE_JS, move |raw| {
                    probe_result(app2.clone(), h2.clone(), generation, raw)
                })
                .is_err()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(2600)).await;
        }
        let _ = app.embedded_auth.probing.compare_exchange(
            generation,
            0,
            Ordering::SeqCst,
            Ordering::SeqCst,
        );
    });
}

#[tauri::command]
pub async fn auth_embedded_start(
    app: State<'_, std::sync::Arc<App>>,
    handle: AppHandle,
) -> Result<Value, ApiError> {
    let generation = app.embedded_auth.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let app_arc = app.inner().clone();
    if let Some(webview) = handle.get_webview(LABEL) {
        resize(&handle);
        let _ = webview.show();
        let host = webview
            .url()
            .ok()
            .and_then(|url| url.host_str().map(String::from));
        emit(&handle, "ready", host, None);
        ensure_probe(app_arc, handle, generation);
        return Ok(json!({ "state": "ready" }));
    }

    let window = handle
        .get_window("main")
        .ok_or_else(|| err("AUTH_WINDOW", "Окно входа ещё не готово"))?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let logical: LogicalSize<f64> = window
        .inner_size()
        .map_err(|e| err("AUTH_WINDOW", e.to_string()))?
        .to_logical(scale);
    let reset = app
        .store
        .get("embeddedAuthReset")
        .as_bool()
        .unwrap_or(false);
    let initial = if reset { "about:blank" } else { HOME };
    let directory = data_dir(&handle, &app.args).join("auth-webview");
    let h = handle.clone();
    let builder = WebviewBuilder::new(
        LABEL,
        WebviewUrl::External(
            initial
                .parse()
                .map_err(|_| err("AUTH_URL", "Неверный адрес входа"))?,
        ),
    )
    .data_directory(directory)
    .background_color(tauri::window::Color(11, 13, 18, 255))
    .zoom_hotkeys_enabled(false)
    .disable_drag_drop_handler()
    .on_navigation({
        let h = handle.clone();
        move |url| {
            if allowed_url(url) {
                return true;
            }
            blocked(&h, url);
            false
        }
    })
    .on_new_window({
        let h = handle.clone();
        move |url, _| {
            if allowed_url(&url) {
                if let Some(webview) = h.get_webview(LABEL) {
                    let _ = webview.navigate(url.clone());
                }
            } else {
                blocked(&h, &url);
            }
            tauri::webview::NewWindowResponse::Deny
        }
    })
    .on_page_load(move |webview, payload| {
        let host = payload.url().host_str().map(String::from);
        match payload.event() {
            PageLoadEvent::Started => emit(&h, "loading", host, None),
            PageLoadEvent::Finished => {
                resize(&h);
                let _ = webview.show();
                emit(&h, "ready", host, None);
            }
        }
    })
    .on_permission_request(|_, _| PermissionResponse::Deny);

    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(0.0, HEADER),
            LogicalSize::new(logical.width, (logical.height - HEADER).max(1.0)),
        )
        .map_err(|e| err("AUTH_WEBVIEW", e.to_string()))?;
    resize(&handle);
    if reset {
        let _ = webview.clear_all_browsing_data();
        app.store.set("embeddedAuthReset", json!(false));
        let h = handle.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(450)).await;
            if let Some(webview) = h.get_webview(LABEL) {
                let _ = webview.navigate(HOME.parse().unwrap());
            }
        });
    }
    emit(&handle, "loading", Some("zvuk.com".into()), None);
    ensure_probe(app_arc, handle, generation);
    Ok(json!({ "state": "loading" }))
}

#[tauri::command]
pub fn auth_embedded_stop(app: State<'_, std::sync::Arc<App>>, handle: AppHandle) {
    app.embedded_auth.generation.fetch_add(1, Ordering::SeqCst);
    if let Some(webview) = handle.get_webview(LABEL) {
        let _ = webview.close();
    }
}

#[tauri::command]
pub fn auth_embedded_reload(handle: AppHandle) -> Result<Value, ApiError> {
    let webview = handle
        .get_webview(LABEL)
        .ok_or_else(|| err("AUTH_WEBVIEW", "Встроенный вход ещё не открыт"))?;
    webview
        .reload()
        .map_err(|e| err("AUTH_WEBVIEW", e.to_string()))?;
    emit(&handle, "loading", None, None);
    Ok(auth_json(&app_from_handle(&handle)))
}

fn app_from_handle(handle: &AppHandle) -> std::sync::Arc<App> {
    handle
        .try_state::<std::sync::Arc<App>>()
        .map(|s| s.inner().clone())
        .expect("app state")
}

pub fn logout(handle: &AppHandle, app: &App) {
    app.embedded_auth.generation.fetch_add(1, Ordering::SeqCst);
    if let Some(webview) = handle.get_webview(LABEL) {
        let _ = webview.clear_all_browsing_data();
        let _ = webview.close();
    }
    app.store.set("embeddedAuthReset", json!(true));
}

#[cfg(test)]
mod tests {
    use super::token_from_profile;

    #[test]
    fn reads_authorized_and_anonymous_profiles_without_exposing_tokens() {
        let authorized = r#"{"result":{"token":"authorized-token-123456","is_anonymous":false}}"#;
        let anonymous =
            r#"{"result":{"profile":{"token":"anonymous-token-123456","is_anonymous":true}}}"#;
        assert_eq!(
            token_from_profile(authorized),
            Some(("authorized-token-123456".into(), false))
        );
        assert_eq!(
            token_from_profile(anonymous),
            Some(("anonymous-token-123456".into(), true))
        );
        assert!(token_from_profile("not json").is_none());
        assert!(token_from_profile(r#"{"result":{"token":"short"}}"#).is_none());
    }
}
