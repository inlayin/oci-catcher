use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{DateTime, Duration, Utc};
use tauri::{AppHandle, Emitter};

use crate::types::{LogEntry, LogFilter, PagedLogs};

const MAX_ENTRIES: usize = 20_000;
const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;

pub struct LogStore {
    path: PathBuf,
    entries: Mutex<VecDeque<LogEntry>>,
    app: Mutex<Option<AppHandle>>,
}

impl LogStore {
    pub fn new(path: PathBuf) -> Self {
        let mut entries = VecDeque::new();
        if let Ok(text) = fs::read_to_string(&path) {
            let cutoff = Utc::now() - Duration::days(7);
            for line in text.lines().rev() {
                if let Ok(entry) = serde_json::from_str::<LogEntry>(line) {
                    let recent = DateTime::parse_from_rfc3339(&entry.ts)
                        .map(|d| d.with_timezone(&Utc) >= cutoff)
                        .unwrap_or(true);
                    if recent && entries.len() < MAX_ENTRIES {
                        entries.push_front(entry);
                    }
                }
            }
        }
        Self {
            path,
            entries: Mutex::new(entries),
            app: Mutex::new(None),
        }
    }

    pub fn attach(&self, app: AppHandle) {
        *self.app.lock().expect("log app lock") = Some(app);
    }

    pub fn push(&self, entry: LogEntry) {
        if let Some(app) = self.app.lock().expect("log app lock").as_ref() {
            let _ = app.emit("log://append", &entry);
        }
        {
            let mut guard = self.entries.lock().expect("logs lock");
            guard.push_back(entry.clone());
            while guard.len() > MAX_ENTRIES {
                guard.pop_front();
            }
        }
        if let Ok(line) = serde_json::to_string(&entry) {
            if let Some(parent) = self.path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let too_big = fs::metadata(&self.path)
                .map(|m| m.len() > MAX_FILE_BYTES)
                .unwrap_or(false);
            if too_big {
                self.rewrite_file();
            } else if let Ok(mut file) = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.path)
            {
                let _ = writeln!(file, "{line}");
            }
        }
    }

    fn rewrite_file(&self) {
        let guard = self.entries.lock().expect("logs lock");
        let text = guard
            .iter()
            .filter_map(|e| serde_json::to_string(e).ok())
            .collect::<Vec<_>>()
            .join("\n");
        drop(guard);
        let tmp = self.path.with_extension("jsonl.tmp");
        let _ = fs::write(&tmp, format!("{text}\n"));
        let _ = fs::rename(tmp, &self.path);
    }

    pub fn clear(&self) {
        self.entries.lock().expect("logs lock").clear();
        let _ = fs::remove_file(&self.path);
    }

    fn filtered(&self, filter: &LogFilter) -> Vec<LogEntry> {
        let needle = filter.search.trim().to_lowercase();
        let cutoff = filter
            .since_hours
            .filter(|h| *h > 0)
            .map(|h| Utc::now() - Duration::hours(h as i64));
        let guard = self.entries.lock().expect("logs lock");
        let mut items: Vec<LogEntry> = guard
            .iter()
            .rev()
            .filter(|e| {
                if !filter.level.is_empty() && filter.level != "all" && e.level != filter.level {
                    return false;
                }
                if !filter.source.is_empty()
                    && filter.source != "all"
                    && e.source != filter.source
                {
                    return false;
                }
                if let Some(cutoff) = cutoff {
                    if let Ok(d) = DateTime::parse_from_rfc3339(&e.ts) {
                        if d.with_timezone(&Utc) < cutoff {
                            return false;
                        }
                    }
                }
                if needle.is_empty() {
                    return true;
                }
                e.message.to_lowercase().contains(&needle)
                    || e.request_id
                        .as_deref()
                        .map(|r| r.to_lowercase().contains(&needle))
                        .unwrap_or(false)
                    || e.source.to_lowercase().contains(&needle)
            })
            .cloned()
            .collect();
        items.sort_by(|a, b| b.ts.cmp(&a.ts));
        items
    }

    pub fn query(&self, filter: &LogFilter) -> PagedLogs {
        let items = self.filtered(filter);
        let total = items.len();
        let page_size = if filter.page_size == 0 {
            100
        } else {
            filter.page_size.min(500)
        };
        let page = filter.page.max(1);
        let start = ((page - 1) as usize).saturating_mul(page_size as usize);
        let page_items = items
            .into_iter()
            .skip(start)
            .take(page_size as usize)
            .collect();
        PagedLogs {
            items: page_items,
            total,
            page,
            page_size,
        }
    }

    pub fn recent(&self, limit: usize) -> Vec<LogEntry> {
        let guard = self.entries.lock().expect("logs lock");
        guard.iter().rev().take(limit).cloned().collect()
    }

    pub fn export(&self, filter: &LogFilter, format: &str, dir: &Path) -> Result<String, String> {
        let items = self.filtered(filter);
        fs::create_dir_all(dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
        let stamp = Utc::now().format("%Y%m%d-%H%M%S");
        let path = dir.join(format!("oci-arm-catcher-logs-{stamp}.{format}"));
        let text = if format == "json" {
            serde_json::to_string_pretty(&items).map_err(|e| e.to_string())?
        } else {
            items
                .iter()
                .map(|e| {
                    format!(
                        "{} [{}] [{}] {}{}",
                        e.ts,
                        e.level.to_uppercase(),
                        e.source,
                        e.message,
                        e.duration_ms
                            .map(|d| format!(" ({d}ms)"))
                            .unwrap_or_default()
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        fs::write(&path, text).map_err(|e| format!("写入日志文件失败：{e}"))?;
        Ok(path.display().to_string())
    }
}
