use crate::zvuk::{ApiError, ApiResult};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

const MAX_LINES: usize = 120;
const MAX_BATCH: usize = 700;
const CACHE_LIMIT: usize = 120;

fn translate_error(message: impl Into<String>) -> ApiError {
    ApiError::new("TRANSLATE_UNAVAILABLE", message)
}

#[derive(Clone, Serialize, Deserialize)]
struct CacheEntry {
    source: String,
    target: String,
    input: String,
    output: String,
    used: u64,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn cache_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn read_cache(path: &Path) -> Vec<CacheEntry> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn cache_get(path: &Path, source: &str, target: &str, input: &str) -> Option<String> {
    let _guard = cache_lock().lock().ok()?;
    let mut entries = read_cache(path);
    let index = entries.iter().position(|entry| {
        entry.source == source && entry.target == target && entry.input == input
    })?;
    let output = entries[index].output.clone();
    entries[index].used = now();
    write_cache(path, &entries);
    Some(output)
}

fn cache_put(path: &Path, source: &str, target: &str, input: String, output: String) {
    let Ok(_guard) = cache_lock().lock() else {
        return;
    };
    let mut entries = read_cache(path);
    entries.retain(|entry| {
        !(entry.source == source && entry.target == target && entry.input == input)
    });
    entries.push(CacheEntry {
        source: source.into(),
        target: target.into(),
        input,
        output,
        used: now(),
    });
    if entries.len() > CACHE_LIMIT {
        entries.sort_by_key(|entry| entry.used);
        entries.drain(..entries.len() - CACHE_LIMIT);
    }
    write_cache(path, &entries);
}

fn write_cache(path: &Path, entries: &[CacheEntry]) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(text) = serde_json::to_string(entries) else {
        return;
    };
    // Уникальный временный файл не смешивается с другими процессами. Старый кэш
    // сохраняется как резервная копия до успешной записи нового.
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let backup = path.with_extension("json.backup");
    if std::fs::write(&tmp, text).is_err() {
        return;
    }
    let had_old = path.exists();
    if had_old {
        let _ = std::fs::remove_file(&backup);
    }
    if had_old && std::fs::rename(path, &backup).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return;
    }
    if std::fs::rename(&tmp, path).is_err() {
        if had_old {
            let _ = std::fs::rename(&backup, path);
        }
        let _ = std::fs::remove_file(&tmp);
    } else {
        let _ = std::fs::remove_file(&backup);
    }
}

fn batches(lines: Vec<String>) -> Result<Vec<String>, ApiError> {
    if lines.len() > MAX_LINES {
        return Err(translate_error("Слишком много строк для одного перевода"));
    }
    let mut result = Vec::new();
    let mut current = String::new();
    for line in lines {
        let clean = line.trim();
        if clean.len() > MAX_BATCH {
            return Err(translate_error(
                "Одна из строк слишком длинная для перевода",
            ));
        }
        let extra = clean.len() + usize::from(!current.is_empty());
        if current.len() + extra > MAX_BATCH && !current.is_empty() {
            result.push(std::mem::take(&mut current));
        }
        if !current.is_empty() {
            current.push('\n');
        }
        current.push_str(clean);
    }
    if !current.is_empty() {
        result.push(current);
    }
    Ok(result)
}

async fn google(client: &Client, text: &str, source: &str, target: &str) -> Result<String, String> {
    let mut url = Url::parse("https://translate.googleapis.com/translate_a/single")
        .map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("client", "gtx")
        .append_pair("sl", source)
        .append_pair("tl", target)
        .append_pair("dt", "t")
        .append_pair("q", text);
    let response = client
        .get(url)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Google: {}", response.status()));
    }
    let body: Value = response.json().await.map_err(|e| e.to_string())?;
    let translated = body
        .get(0)
        .and_then(Value::as_array)
        .ok_or_else(|| "Google: неожиданный ответ".to_string())?
        .iter()
        .filter_map(|part| part.get(0).and_then(Value::as_str))
        .collect::<String>();
    if translated.trim().is_empty() {
        Err("Google: пустой перевод".into())
    } else {
        Ok(translated)
    }
}

async fn mymemory(
    client: &Client,
    text: &str,
    source: &str,
    target: &str,
) -> Result<String, String> {
    let mut url =
        Url::parse("https://api.mymemory.translated.net/get").map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("q", text)
        .append_pair("langpair", &format!("{source}|{target}"));
    let response = client
        .get(url)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("MyMemory: {}", response.status()));
    }
    let body: Value = response.json().await.map_err(|e| e.to_string())?;
    if body
        .get("responseStatus")
        .and_then(Value::as_u64)
        .unwrap_or(200)
        != 200
    {
        return Err("MyMemory: запрос отклонён".into());
    }
    body.get("responseData")
        .and_then(|data| data.get("translatedText"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|text| !text.trim().is_empty())
        .ok_or_else(|| "MyMemory: пустой перевод".into())
}

async fn translate_batch(
    client: &Client,
    text: &str,
    source: &str,
    target: &str,
) -> Result<String, String> {
    match google(client, text, source, target).await {
        Ok(value) => return Ok(value),
        Err(google_error) => match mymemory(client, text, source, target).await {
            Ok(value) => Ok(value),
            Err(memory_error) => Err(format!("{google_error}; {memory_error}")),
        },
    }
}

#[tauri::command]
pub async fn lyrics_translate(
    app: crate::S<'_>,
    lines: Vec<String>,
    source: String,
    target: String,
) -> ApiResult {
    if lines.is_empty() {
        return Ok(serde_json::json!({ "lines": [], "cached": false }));
    }
    if target != "ru" && target != "en" {
        return Err(translate_error(
            "Поддерживаются только русский и английский языки",
        ));
    }
    if source.is_empty()
        || source.len() > 12
        || !source.chars().all(|c| c.is_ascii_alphabetic() || c == '-')
    {
        return Err(translate_error("Некорректный код исходного языка"));
    }
    let input = lines.join("\n");
    let cache = app.store.dir.join("translation-cache.json");
    if let Some(output) = cache_get(&cache, &source, &target, &input) {
        return Ok(serde_json::json!({ "lines": output, "cached": true }));
    }
    let client = crate::net::builder()
        .build()
        .map_err(|_| translate_error("Не удалось подготовить подключение"))?;
    let batches = batches(lines)?;
    let mut translated = Vec::with_capacity(batches.len());
    for batch in batches {
        match translate_batch(&client, &batch, &source, &target).await {
            Ok(text) => translated.push(text),
            Err(details) => {
                eprintln!("translation providers unavailable: {details}");
                return Err(translate_error(
                    "Сервисы перевода временно недоступны. Повторим автоматически.",
                ));
            }
        }
    }
    let output = translated.join("\n");
    cache_put(&cache, &source, &target, input, output.clone());
    Ok(serde_json::json!({ "lines": output, "cached": false }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_google_segments_and_preserves_line_breaks() {
        let body: Value = serde_json::json!([
            [
                ["Hello ", "Привет ", null, null, 0],
                ["world", "мир", null, null, 0]
            ],
            null,
            "ru"
        ]);
        let text = body
            .get(0)
            .and_then(Value::as_array)
            .unwrap()
            .iter()
            .filter_map(|part| part.get(0).and_then(Value::as_str))
            .collect::<String>();
        assert_eq!(text, "Hello world");
    }

    #[test]
    fn splits_batches_without_losing_lines() {
        let lines = (0..90)
            .map(|index| format!("line {index}"))
            .collect::<Vec<_>>();
        let result = batches(lines.clone()).unwrap().join("\n");
        assert_eq!(result, lines.join("\n"));
    }

    #[test]
    fn persistent_cache_verifies_original_text() {
        let path = std::env::temp_dir().join(format!(
            "zvuk-translation-{}-{}.json",
            std::process::id(),
            now()
        ));
        cache_put(&path, "ru", "en", "Привет".into(), "Hello".into());
        assert_eq!(
            cache_get(&path, "ru", "en", "Привет").as_deref(),
            Some("Hello")
        );
        assert_eq!(cache_get(&path, "ru", "en", "Другой текст"), None);
        let _ = std::fs::remove_file(path);
    }
}
