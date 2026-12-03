//! Локальный журнал годовых итогов: SQLite, идемпотентный импорт Zvuk и объединение источников.
//! Токены здесь не используются и не сохраняются — только музыкальные события и их метаданные.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use chrono::DateTime;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

pub struct RecapStore {
    conn: Mutex<Connection>,
    pub remote_sync: tokio::sync::Mutex<()>,
}

#[derive(Debug)]
struct LocalRow {
    id: String,
    track_id: String,
    started_ms: i64,
    last_active_ms: i64,
    listened_ms: i64,
    completed: bool,
    source: String,
    track: Value,
}

#[derive(Debug)]
struct RemoteRow {
    key: String,
    track_id: String,
    played_ms: i64,
    track: Value,
}

pub fn parse_api_time(value: &Value) -> Option<i64> {
    if let Some(ms) = value.as_i64() {
        return Some(if ms > 10_000_000_000 { ms } else { ms * 1000 });
    }
    let text = value.as_str()?.trim();
    if let Ok(ms) = text.parse::<i64>() {
        return Some(if ms > 10_000_000_000 { ms } else { ms * 1000 });
    }
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

impl RecapStore {
    pub fn open(dir: &Path) -> Result<Self, rusqlite::Error> {
        std::fs::create_dir_all(dir).ok();
        let conn = Connection::open(dir.join("year-recap.db"))?;
        conn.busy_timeout(Duration::from_secs(4))?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS local_events (
               id TEXT PRIMARY KEY,
               track_id TEXT NOT NULL,
               started_ms INTEGER NOT NULL,
               last_active_ms INTEGER NOT NULL,
               listened_ms INTEGER NOT NULL DEFAULT 0,
               completed INTEGER NOT NULL DEFAULT 0,
               source TEXT NOT NULL DEFAULT '',
               track_json TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS local_track_time ON local_events(track_id, started_ms, last_active_ms);
             CREATE TABLE IF NOT EXISTS remote_events (
               event_key TEXT PRIMARY KEY,
               track_id TEXT NOT NULL,
               played_ms INTEGER NOT NULL,
               track_json TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS remote_track_time ON remote_events(track_id, played_ms);
             CREATE TABLE IF NOT EXISTS recap_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS release_genres (
               release_id TEXT PRIMARY KEY,
               genres_json TEXT NOT NULL,
               fetched_ms INTEGER NOT NULL
             );",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
            remote_sync: tokio::sync::Mutex::new(()),
        })
    }

    pub fn upsert_local(&self, event: &Value) -> Result<(), rusqlite::Error> {
        let id = event.get("id").and_then(Value::as_str).unwrap_or("");
        let track_id = event.get("trackId").and_then(Value::as_str).unwrap_or("");
        let started_ms = event.get("startedMs").and_then(Value::as_i64).unwrap_or(0);
        let last_active_ms = event
            .get("lastActiveMs")
            .and_then(Value::as_i64)
            .unwrap_or(started_ms);
        let listened_ms = event
            .get("listenedMs")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .clamp(0, 86_400_000);
        let completed = event
            .get("completed")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let source = event.get("source").and_then(Value::as_str).unwrap_or("");
        let track = event.get("track").cloned().unwrap_or(Value::Null);
        if id.is_empty()
            || id.len() > 100
            || track_id.is_empty()
            || started_ms <= 0
            || !track.is_object()
        {
            return Ok(());
        }
        let track_json = serde_json::to_string(&track).unwrap_or_else(|_| "{}".into());
        self.conn.lock().unwrap().execute(
            "INSERT INTO local_events
               (id, track_id, started_ms, last_active_ms, listened_ms, completed, source, track_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
               last_active_ms = MAX(local_events.last_active_ms, excluded.last_active_ms),
               listened_ms = MAX(local_events.listened_ms, excluded.listened_ms),
               completed = MAX(local_events.completed, excluded.completed),
               source = excluded.source,
               track_json = excluded.track_json",
            params![
                id,
                track_id,
                started_ms,
                last_active_ms.max(started_ms),
                listened_ms,
                completed as i64,
                source,
                track_json
            ],
        )?;
        Ok(())
    }

    pub fn import_remote(&self, items: &[Value]) -> Result<usize, rusqlite::Error> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let mut inserted = 0;
        for item in items {
            let Some(played_ms) = parse_api_time(item.get("playedAt").unwrap_or(&Value::Null))
            else {
                continue;
            };
            let track = item.get("track").cloned().unwrap_or(Value::Null);
            let track_id = track.get("id").and_then(Value::as_str).unwrap_or("");
            if track_id.is_empty() {
                continue;
            }
            let key = format!("{track_id}:{played_ms}");
            let track_json = serde_json::to_string(&track).unwrap_or_else(|_| "{}".into());
            inserted += tx.execute(
                "INSERT OR IGNORE INTO remote_events (event_key, track_id, played_ms, track_json)
                 VALUES (?1, ?2, ?3, ?4)",
                params![key, track_id, played_ms, track_json],
            )?;
        }
        tx.commit()?;
        Ok(inserted)
    }

    pub fn latest_remote_ms(&self) -> Option<i64> {
        self.conn
            .lock()
            .unwrap()
            .query_row("SELECT MAX(played_ms) FROM remote_events", [], |row| {
                row.get(0)
            })
            .unwrap_or(None)
    }

    pub fn counts(&self) -> (usize, usize) {
        let conn = self.conn.lock().unwrap();
        let local = conn
            .query_row("SELECT COUNT(*) FROM local_events", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap_or(0) as usize;
        let remote = conn
            .query_row("SELECT COUNT(*) FROM remote_events", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap_or(0) as usize;
        (local, remote)
    }

    pub fn set_last_sync(&self, ms: i64) {
        let _ = self.conn.lock().unwrap().execute(
            "INSERT INTO recap_meta (key, value) VALUES ('lastSyncMs', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![ms.to_string()],
        );
    }

    pub fn last_sync(&self) -> Option<i64> {
        self.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT value FROM recap_meta WHERE key = 'lastSyncMs'",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .and_then(|v| v.parse().ok())
    }

    fn local_rows(&self) -> Vec<LocalRow> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = match conn.prepare(
            "SELECT id, track_id, started_ms, last_active_ms, listened_ms, completed, source, track_json
             FROM local_events ORDER BY started_ms",
        ) {
            Ok(v) => v,
            Err(_) => return Vec::new(),
        };
        let rows = stmt
            .query_map([], |row| {
                let raw: String = row.get(7)?;
                Ok(LocalRow {
                    id: row.get(0)?,
                    track_id: row.get(1)?,
                    started_ms: row.get(2)?,
                    last_active_ms: row.get(3)?,
                    listened_ms: row.get(4)?,
                    completed: row.get::<_, i64>(5)? != 0,
                    source: row.get(6)?,
                    track: serde_json::from_str(&raw).unwrap_or(Value::Null),
                })
            })
            .ok();
        rows.into_iter().flatten().filter_map(Result::ok).collect()
    }

    fn remote_rows(&self) -> Vec<RemoteRow> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = match conn.prepare(
            "SELECT event_key, track_id, played_ms, track_json FROM remote_events ORDER BY played_ms",
        ) {
            Ok(v) => v,
            Err(_) => return Vec::new(),
        };
        let rows = stmt
            .query_map([], |row| {
                let raw: String = row.get(3)?;
                Ok(RemoteRow {
                    key: row.get(0)?,
                    track_id: row.get(1)?,
                    played_ms: row.get(2)?,
                    track: serde_json::from_str(&raw).unwrap_or(Value::Null),
                })
            })
            .ok();
        rows.into_iter().flatten().filter_map(Result::ok).collect()
    }

    /// Объединяем до агрегации: один серверный запуск может соответствовать только одной локальной сессии.
    /// Повторяющийся трек не склеивается в одно событие — каждая сессия получает отдельное совпадение.
    pub fn canonical_events(&self, start_ms: i64, end_ms: i64) -> (Vec<Value>, usize) {
        let locals = self.local_rows();
        let remotes = self.remote_rows();
        let mut by_track: HashMap<&str, Vec<usize>> = HashMap::new();
        for (index, local) in locals.iter().enumerate() {
            by_track.entry(&local.track_id).or_default().push(index);
        }
        let mut used_local = vec![false; locals.len()];
        let mut matched_remote = vec![false; remotes.len()];
        let mut matched_pairs: HashMap<usize, usize> = HashMap::new();
        const TOLERANCE: i64 = 90_000;

        for (remote_index, remote) in remotes.iter().enumerate() {
            let Some(candidates) = by_track.get(remote.track_id.as_str()) else {
                continue;
            };
            let mut best: Option<(i64, usize)> = None;
            for &local_index in candidates {
                if used_local[local_index] {
                    continue;
                }
                let local = &locals[local_index];
                if remote.played_ms < local.started_ms - TOLERANCE
                    || remote.played_ms > local.last_active_ms + TOLERANCE
                {
                    continue;
                }
                let distance = if remote.played_ms < local.started_ms {
                    local.started_ms - remote.played_ms
                } else if remote.played_ms > local.last_active_ms {
                    remote.played_ms - local.last_active_ms
                } else {
                    0
                };
                // Внутри длинной сессии ближайший старт помогает правильно развести последовательные повторы.
                let score = distance * 1_000_000 + (remote.played_ms - local.started_ms).abs();
                if best.is_none_or(|(current, _)| score < current) {
                    best = Some((score, local_index));
                }
            }
            if let Some((_, local_index)) = best {
                used_local[local_index] = true;
                matched_remote[remote_index] = true;
                matched_pairs.insert(remote_index, local_index);
            }
        }

        let mut events = Vec::new();
        for (remote_index, remote) in remotes.iter().enumerate() {
            if remote.played_ms < start_ms || remote.played_ms >= end_ms {
                continue;
            }
            let pair = matched_pairs.get(&remote_index).map(|&i| &locals[i]);
            events.push(json!({
                "id": format!("zvuk:{}", remote.key),
                "trackId": remote.track_id,
                "playedMs": remote.played_ms,
                "track": remote.track,
                "sources": if pair.is_some() { json!(["zvuk", "app"]) } else { json!(["zvuk"]) },
                "listenedMs": pair.map(|v| v.listened_ms),
                "completed": pair.map(|v| v.completed),
                "source": pair.map(|v| v.source.as_str()),
            }));
        }
        for (local_index, local) in locals.iter().enumerate() {
            if used_local[local_index] || local.started_ms < start_ms || local.started_ms >= end_ms
            {
                continue;
            }
            events.push(json!({
                "id": format!("app:{}", local.id),
                "trackId": local.track_id,
                "playedMs": local.started_ms,
                "track": local.track,
                "sources": ["app"],
                "listenedMs": local.listened_ms,
                "completed": local.completed,
                "source": local.source,
            }));
        }
        events.sort_by_key(|event| event.get("playedMs").and_then(Value::as_i64).unwrap_or(0));
        let matched = matched_pairs.len();
        (events, matched)
    }

    pub fn remote_ids_missing_metadata(&self) -> Vec<String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = match conn.prepare("SELECT track_id, track_json FROM remote_events") {
            Ok(v) => v,
            Err(_) => return Vec::new(),
        };
        let rows = stmt
            .query_map([], |row| {
                let raw: String = row.get(1)?;
                Ok((
                    row.get::<_, String>(0)?,
                    serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null),
                ))
            })
            .ok();
        rows.into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter(|(_, track)| {
                track
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .is_empty()
            })
            .map(|(id, _)| id)
            .collect()
    }

    pub fn update_remote_tracks(&self, tracks: &[Value]) -> Result<usize, rusqlite::Error> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let mut updated = 0;
        for track in tracks {
            let Some(id) = track.get("id").and_then(Value::as_str) else {
                continue;
            };
            let raw = serde_json::to_string(track).unwrap_or_else(|_| "{}".into());
            updated += tx.execute(
                "UPDATE remote_events SET track_json = ?1 WHERE track_id = ?2",
                params![raw, id],
            )?;
        }
        tx.commit()?;
        Ok(updated)
    }

    pub fn save_genres(
        &self,
        release_id: &str,
        genres: &[String],
        now_ms: i64,
    ) -> Result<(), rusqlite::Error> {
        let text = serde_json::to_string(genres).unwrap_or_else(|_| "[]".into());
        self.conn.lock().unwrap().execute(
            "INSERT INTO release_genres (release_id, genres_json, fetched_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT(release_id) DO UPDATE SET genres_json = excluded.genres_json, fetched_ms = excluded.fetched_ms",
            params![release_id, text, now_ms],
        )?;
        Ok(())
    }

    pub fn genre_map(&self, release_ids: &[String]) -> HashMap<String, Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut out = HashMap::new();
        for id in release_ids {
            if let Ok(raw) = conn.query_row(
                "SELECT genres_json FROM release_genres WHERE release_id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            ) {
                if let Ok(genres) = serde_json::from_str::<Vec<String>>(&raw) {
                    out.insert(id.clone(), genres);
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(id: &str) -> Value {
        json!({"id": id, "title": "Тест", "duration": 180, "artists": [], "release": null})
    }

    fn ms(time: &str) -> i64 {
        DateTime::parse_from_rfc3339(time)
            .unwrap()
            .timestamp_millis()
    }

    fn store(name: &str) -> (RecapStore, std::path::PathBuf) {
        let dir = std::env::current_dir()
            .unwrap()
            .join("target/test-data")
            .join(format!("recap-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        (RecapStore::open(&dir).unwrap(), dir)
    }

    fn local(id: &str, start: &str, listened: i64) -> Value {
        let started = ms(start);
        json!({
            "id": id, "trackId": "t1", "startedMs": started,
            "lastActiveMs": started + 180_000, "listenedMs": listened,
            "completed": true, "source": "test", "track": track("t1")
        })
    }

    #[test]
    fn merges_same_listen_and_reimport_is_idempotent() {
        let (store, dir) = store("merge");
        store
            .upsert_local(&local("a", "2026-12-02T12:00:00Z", 181_000))
            .unwrap();
        let page = json!([{"playedAt": "2026-12-02T12:00:02Z", "track": track("t1")}]);
        assert_eq!(store.import_remote(page.as_array().unwrap()).unwrap(), 1);
        assert_eq!(store.import_remote(page.as_array().unwrap()).unwrap(), 0);
        let (events, matched) =
            store.canonical_events(ms("2026-12-01T00:00:00Z"), ms("2027-12-01T00:00:00Z"));
        assert_eq!(events.len(), 1);
        assert_eq!(matched, 1);
        assert_eq!(events[0]["listenedMs"], 181_000);
        assert_eq!(events[0]["sources"].as_array().unwrap().len(), 2);
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn repeated_track_keeps_three_distinct_plays() {
        let (store, dir) = store("repeat");
        for (index, start) in [
            "2026-12-02T12:00:00Z",
            "2026-12-02T12:03:00Z",
            "2026-12-02T12:06:00Z",
        ]
        .iter()
        .enumerate()
        {
            store
                .upsert_local(&local(&format!("l{index}"), start, 180_000))
                .unwrap();
        }
        let page = json!([
            {"playedAt": "2026-12-02T12:00:02Z", "track": track("t1")},
            {"playedAt": "2026-12-02T12:03:02Z", "track": track("t1")},
            {"playedAt": "2026-12-02T12:06:02Z", "track": track("t1")}
        ]);
        store.import_remote(page.as_array().unwrap()).unwrap();
        let (events, matched) =
            store.canonical_events(ms("2026-12-01T00:00:00Z"), ms("2027-12-01T00:00:00Z"));
        assert_eq!(events.len(), 3);
        assert_eq!(matched, 3);
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn remote_only_listen_is_not_lost() {
        let (store, dir) = store("remote-only");
        let page = json!([{"playedAt": "2026-12-02T12:00:02Z", "track": track("other")}]);
        store.import_remote(page.as_array().unwrap()).unwrap();
        let (events, matched) =
            store.canonical_events(ms("2026-12-01T00:00:00Z"), ms("2027-12-01T00:00:00Z"));
        assert_eq!(events.len(), 1);
        assert_eq!(matched, 0);
        assert_eq!(events[0]["sources"], json!(["zvuk"]));
        assert!(events[0]["listenedMs"].is_null());
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn lightweight_history_is_enriched_without_changing_event_identity() {
        let (store, dir) = store("enrich");
        let page = json!([{"playedAt": "2026-12-02T12:00:02Z", "track": {"id": "light", "duration": 180}}]);
        store.import_remote(page.as_array().unwrap()).unwrap();
        assert_eq!(store.remote_ids_missing_metadata(), vec!["light"]);
        store.update_remote_tracks(&[track("light")]).unwrap();
        assert!(store.remote_ids_missing_metadata().is_empty());
        let (events, _) =
            store.canonical_events(ms("2026-12-01T00:00:00Z"), ms("2027-12-01T00:00:00Z"));
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["track"]["title"], "Тест");
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }
}
